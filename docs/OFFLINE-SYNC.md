# Offline-first sales & sync

Branch desktops run the **same app** against a **local SQLite database**, so cashiers keep
selling and receiving stock with no internet. A background daemon reconciles with the cloud
whenever a connection is available (store-and-forward).

```
Branch desktop (offline)                     Cloud (master)
┌───────────────────────────┐                ┌──────────────────────┐
│ SPA → local Fastify API    │                │ Fastify API + MySQL  │
│         │                  │                │   /api/sync/push     │
│         ▼                  │  push (events) │   /api/sync/pull     │
│   SQLite DB  ──► Outbox ───┼───────────────►│  ingest idempotently │
│         ▲          ▲       │  pull (master) │  return master data  │
│         └── sync runner ◄──┼────────────────┤                      │
└───────────────────────────┘                └──────────────────────┘
```

## Core rules
1. **Foreign keys travel as `uuid`.** Cloud and branch keep independent autoincrement ids;
   the receiver resolves each `uuid` to its local id on ingest.
2. **Idempotent by `uuid`.** Re-sending an event is safe — if a row with that `uuid` already
   exists, it's a no-op (`duplicate`), so stock effects apply exactly once.
3. **Stock syncs as movements, not counts.** Sales carry decrement events; intake/adjustments
   are `StockMovement` events with a `delta`. Each side re-applies deltas, so two branches can
   never overwrite each other's stock.
4. **Master data flows cloud → branch.** Books, branches and users (incl. `passwordHash` for
   offline login) are pulled down; they're never edited on the branch.
   Customers are the exception: they go both ways.

## Direction by entity
| Entity | Direction | How |
|--------|-----------|-----|
| Sale, StockMovement, Expense | branch → cloud | outbox → `POST /api/sync/push`, idempotent by uuid |
| Invoice (+ items), Quotation (+ items), GoodsReceipt (+ items) | branch → cloud | upserted by uuid; lines replaced wholesale |
| CustomerPayment, SupplierPayment | branch → cloud | idempotent by uuid |
| AuditLog | branch → cloud | append-only, idempotent by uuid |
| Customer | both | added on a laptop: `customer`, once by uuid; edited there: `customerEdit`, changed fields with their old values, and a field the cloud has since changed keeps the cloud's (`src/lib/customerSync.ts`). Comes down by pull |
| Book, Branch, User, Supplier | cloud → branch | `GET /api/sync/pull?since=`, upsert by uuid |
| Sale, StockMovement, Invoice, Quotation, GoodsReceipt, payments, Expense | cloud → **head-office laptop** | `GET /api/sync/history`, view-only copies; see [Head-office laptop](#head-office-laptop) |
| Sale, Expense | cloud → **branch laptop** | the same feed, **that branch's only**; see [Branch laptops' history](#branch-laptops-history) |
| Stock on-hand | cloud → branch (snapshot) | full snapshot of **that branch only** (every branch for a head-office laptop); see below |

### Why documents are upserted, not append-only
A sale is final the moment it is rung up, so it is written once and any repeat is
a duplicate. An invoice is not: it is edited as a draft, then issued, then
delivered. The same uuid therefore arrives repeatedly and the branch that raised
it is the authority, so documents are upserted and their lines replaced. Push
reports `applied` for a new document and `updated` for one that was overwritten,
so a branch log distinguishes the two.

Ingesting a document deliberately **does not touch stock**. Posting a receipt or
delivering an invoice writes its own `StockMovement` and `Sale` events, which
travel separately — applying stock here as well would count the goods twice.

### Document numbering
Invoices and delivery notes raised on the cloud are one company-wide series a
year — `INV-2026-0007`, `DN-2026-0007` — so customers do not see a branch or town
in the number (from November 2026; earlier ones keep their `INV-LUA-0001` form).
A **branch laptop** keeps its `Branch.code` inside the number, `INV-2026-KAP-0007`,
so what it mints while offline can never collide with the cloud's series. Goods
receipts stay per branch, `GRN-KAP-0007`. Each sequence is read back from the
numbers already issued with that stem; two cloud saves racing for the same invoice
number retry with the next one.

### Pull completeness
`/api/sync/pull` returns every row changed since the laptop's cursor in one response
(a guard caps each type at 50,000 rows) and says `complete: true`. The runner moves its
cursor to the reply's `serverTime` only when the reply is complete. Until November 2026
the pull stopped at 500 rows a type while the cursor still advanced, so a fresh laptop
received only the first 500 products; a laptop installed before then should be reset
(`reset-branch-data.ps1`) to fill the gap.

### Numbers after a rebuild
A laptop numbers from what its own database holds, so a rebuilt (empty) laptop would
start its series again at 0001 and repeat numbers the cloud already has; those documents
would then fail to upload on the unique number. Each pull therefore returns `series`: the
highest number the cloud holds in the laptop's own series (`INV-<year>-<code>-`,
`DN-…`, `QTN-…`, `GRN-<code>-`, where the code is `SYNC_DOC_CODE`, sent as `?code=`, or the
token's branch code). The runner keeps them in `SyncState` rows `series:<stem>`, and
numbering continues above the higher of the local and the cloud's figure. A laptop still
needs one successful sync after a rebuild before it numbers documents — the reset script
already waits for that first pull.

### Why stock is a snapshot, not a cursor
`Stock` is a derived table with no `uuid` or `updatedAt`, so it cannot be pulled
incrementally. The cloud sends the branch its complete on-hand list every pull.

The runner **pushes before it pulls**, and only writes cloud quantities down when
the outbox has fully drained. Until the cloud has seen the sales a branch made
offline, its numbers are stale, and applying them would silently undo those
sales. Rows the branch has never seen are always created, so a fresh install
seeds correctly.

## What is verified
A complete branch install was built and run against production on 2026-08-13:
SQLite database, the real Fastify API, the real web app, and the sync runner.

- **The app runs on SQLite.** 22 checks covering the till, back office and
  reports all pass: offline login against the pulled bcrypt hash, a wrong
  password still refused, the POS catalogue, a sale with a discount, stock
  intake and history, an invoice raised and issued, a goods receipt raised and
  posted, the Z-report, P&L, re-order report, audit log, an expense and a
  customer statement.
- **Roles still hold offline** — a cashier is refused the P&L with a 403.
- **A day's trading pushed cleanly on reconnect**: 8 events, 4 new and 4
  updates, no errors, and the outbox drained to nothing. Pushing again sent
  nothing.
- **Stock agreed exactly.** The branch started at 283, sold 2, received 7 and
  posted a receipt for 5; the cloud landed on 293. Nothing was double-counted,
  because a sale's own movement is deliberately not queued — the cloud's sale
  ingest already decrements — while a receipt's movement is.
- Documents arrived intact: `INV-KAP-0001` with its delivery note `DN-KAP-0001`
  and its line, and `GRN-KAP-0001` posted, neither duplicated.
- Earlier probes confirmed a branch token cannot read or write another branch's
  data, and an ordinary staff token cannot reach the sync endpoints at all.

Three scripts keep this testable:

| Script | What it does |
|---|---|
| `node scripts/sync-readiness.mjs` | which models carry the sync columns |
| `node scripts/branch-query-test.mjs` | every query shape the routes use, against SQLite |
| `node scripts/branch-outbox.mjs` | what a branch is holding for the cloud |

`CLOUD_URL=… node scripts/branch-cycle-test.mjs <token>` replays the whole
offline→online cycle. It writes a real sale to whichever cloud you point it at
and prints the uuids to remove afterwards.

## Not yet syncing
`node scripts/sync-readiness.mjs` lists which models carry the sync columns.
These have **no `uuid`**, so they cannot travel between branch and cloud:

> Stock*, MpesaPayment, PayrollRun, Payslip, PayrollSetting

\* Stock is deliberate — it is derived, and is snapshotted instead.

None of these need to run at a branch: payroll is head-office work, and M-Pesa
cannot work offline anyway because it needs Safaricom. **During an outage a till
takes cash only.**

## Head-office laptop
A sync token issued for **Head office (all branches)** has no branch (`SyncToken.branchId`
null, and the JWT carries `scope: "all"`; the guard refuses a branch-less token without
it). Such a laptop pulls every branch's stock and every user's permissions, and may push
documents for any branch, as an admin's own token already could. Its numbers carry `SYNC_DOC_CODE` (e.g. `ADM`) instead of a branch code, so a
Kapsabet invoice raised on it is `INV-2026-ADM-0001`, never colliding with the Kapsabet
till's `INV-2026-KAP-…`. Install and conversion steps: [BRANCH-INSTALL.md](BRANCH-INSTALL.md).

After each complete pull it also fetches history (`src/lib/historyFeed.ts` on the cloud,
`src/sync-runner/history.ts` on the laptop):
- Rows changed since a cursor per type (`SyncState` `history:<type>`: `updatedAt|id`), 500 at a
  time, re-reading the last five minutes each round. Any write to these tables must therefore
  move the row's `updatedAt`, including one that changes only its lines (see the product merge).
- A copy's id is the cloud's, **negated**, so it never takes an id the laptop gives out, and
  routes refuse to change it (`src/lib/copies.ts`). A new route that changes one of these
  records needs the same check.
- A record made on the laptop keeps its id and takes later changes from the cloud.
- A row that names something not here yet is left out, listed in `SyncState` `history:left-out`,
  asked for again the next round and then every ten minutes, and counted in the notice on each page.
- It waits while the laptop has anything unsent, and it never touches stock on hand.

## Branch laptops' history
Since version 1.2 a branch laptop uses the same feed, limited by its token (`BRANCH_HISTORY`):
- Only `sale` and `expense`, only its own branch's. Any other type it asks for is ignored.
- First load: the last 90 days (`SyncState` `history:from`); then every change. A sale or expense
  made before that date is not copied, even if it is changed later. A
  cloud that does not offer it yet answers 403, and the laptop carries on without.
- The cloud keeps a delivered invoice as a CASH sale, and reports tell it apart by its invoice. The
  laptop has no website invoices, so such a sale arrives with `onAccount` and the copy is stored with
  `paymentMethod` `INVOICE`. A sale made on the laptop keeps its own method.
- Invoices, payments, goods receipts and stock history are still only the laptop's own.

Two things are refused on a laptop because the cloud would refuse the result, leave it in the outbox
and so hold back stock figures (`src/lib/mainSite.ts`): transfers on a branch laptop, since its token
may not write another branch's half; and suppliers on any laptop, since they only come down.

## Revoking a branch
A branch token lasts ten years, so possession alone is not enough. Each one is
backed by a `SyncToken` row and the JWT carries its `jti`; every sync request
checks the row is still active and stamps `lastUsedAt`. Revoking it from
**Administration → Branch sync** stops that laptop at the next request without
rotating `JWT_SECRET`, which would sign every other user out.

Revoking does not erase what the laptop is holding. Anything it has not yet sent
stays in its outbox until a new token is put in place, so a machine that is
coming back should be re-issued rather than left revoked.

## Branch runtime
1. `SYNC_ROLE=branch` makes every write also append a portable event to the **Outbox**.
2. The **sync runner** (`npm run sync`, or the `PharmaBranch*`-style services) loops:
   `pushOutbox()` then `pullMaster()`.
   **Sync now** in the app's top bar (laptops only) asks for a round at once. The app and the
   runner are separate processes and share two `SyncState` rows, `sync:request` and
   `sync:status`; the runner looks for a request every second between rounds
   (`src/lib/syncStatus.ts`). Only the runner ever syncs.
3. **Offline auth**: pulled users include their bcrypt `passwordHash`, so the existing
   login flow authenticates locally with no internet.
4. **The branch serves the web app itself.** There is no nginx on a branch laptop,
   so set `SERVE_WEB` to the built frontend and the API serves it, falling back to
   `index.html` for client-side routes. In the cloud, nginx does this instead and
   `SERVE_WEB` is left unset.

### Enums and the branch build
SQLite has no enums, so the generated branch client exports none. Anything that
imported an enum type from `@prisma/client` compiled in the cloud but broke the
branch build. The domain enums live in `src/lib/enums.ts` as plain unions and
work against either client — import them from there, never from Prisma.

## Building a branch
**Installing one: [BRANCH-INSTALL.md](BRANCH-INSTALL.md)** — the step-by-step
runbook, one pass per branch. What follows is just what the pieces are.

Requires **Node 24 LTS** (Node 20 is end of life).

A fresh Windows install refuses to run unsigned `.ps1` files, so the first of
these will fail with "running scripts is disabled on this system" until you
allow them once:

```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

- `.env.branch.example` — `BRANCH_DATABASE_URL=file:./branch.db`, `SYNC_ROLE=branch`,
  `CLOUD_URL`, `SYNC_TOKEN` (mint via `POST /api/sync/token`), `SYNC_LOOP=1`.
- `setup-branch.ps1` — generates the SQLite Prisma client to the **default** `@prisma/client`
  (`BRANCH_BUILD=1 node scripts/gen-sqlite-schema.mjs` + `prisma generate/db push`), builds.
  Branch machines only — it overwrites the MySQL client.
- `run-branch.ps1` — foreground API + sync runner.
- `install-services.ps1` — NSSM Windows services (API + sync loop); run elevated.

The SQLite schema is derived from `schema.prisma` automatically (enums → String, `@db.*`
stripped); Decimal is supported on SQLite.
