# Installing a branch till

A runbook for putting the Bookshop on a Windows laptop at a branch. Every step
here has been done on real hardware; the traps at the bottom are ones that were
actually hit, not hypothetical.

Repeat this whole document once per branch. The only thing that differs between
branches is the **sync token** in step 5.

---

## What a branch till is

The laptop runs the whole system against its **own local SQLite database**, so it
keeps selling when the internet is down. A sync runner reconciles with the cloud
whenever it can: sales, stock movements, expenses and trading documents go up;
products, prices, users, branches and a stock snapshot come down.

It is not a thin client. If the cloud is unreachable the till carries on, and
nothing is lost — it queues in an outbox until the connection returns.

**Payroll and M-Pesa do not run on a branch.** Payroll is head-office work, and
M-Pesa needs a connection anyway.

---

## Before you start

| | |
|---|---|
| **Node 24 LTS** | https://nodejs.org — **not** Node 20, which is end of life |
| **Git** | https://git-scm.com |
| A browser | Chrome or Edge, for kiosk mode |
| Cloud admin login | to mint the branch's token |

NSSM is fetched automatically at step 7.

Do not run these steps on a development machine — see
[Do not run setup-branch.ps1 on a dev machine](#do-not-run-setup-branchps1-on-a-dev-machine).

---

## 1. Allow PowerShell to run scripts

A fresh Windows install refuses to run unsigned `.ps1` files, so the first
script fails with *"running scripts is disabled on this system"*.

```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

Answer `Y`. `RemoteSigned` still blocks unsigned scripts downloaded from the
internet, which is why it is preferred over `Bypass`.

## 2. Get the code

```powershell
git clone https://github.com/mwangudi/booklab.git C:\booklab
cd C:\booklab
git checkout develop
```

## 3. Create the configuration

```powershell
Copy-Item C:\booklab\branch\.env.branch.example C:\booklab\backend\.env
notepad C:\booklab\backend\.env
```

Set these four. The rest of the file can stay as it is.

| Setting | Value |
|---|---|
| `HOST` | `127.0.0.1` — **without this the till answers to every device on the shop wifi** |
| `CLOUD_URL` | `https://www.booklabbookshop.co.ke` |
| `SYNC_TOKEN` | filled in at step 5 |
| `JWT_SECRET` | a long random string, **different on every laptop and different from the cloud** |

A quick way to generate the secret:

```powershell
[Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Max 256 }))
```

## 4. Build

```powershell
cd C:\booklab\branch
.\setup-branch.ps1
```

Installs dependencies, generates the SQLite client, creates `branch.db` and
builds both the API and the web app. First run takes a few minutes.

## 5. Mint this branch's sync token

On the cloud, signed in as an admin:

**Administration → Branch sync → Issue token**

Choose the branch, and name the machine something you will recognise later
("Kapsabet front till"). Copy the token straight into `backend\.env`:

```
SYNC_TOKEN="<the token>"
```

**The token is shown once and never again.** If you lose it, revoke it and issue
another — that is safer than hunting for it.

Tokens are per branch. A Kapsabet token cannot read or write Mumias data.

## 6. Prove it works before making it permanent

```powershell
cd C:\booklab\branch
.\run-branch.ps1
```

Open `http://127.0.0.1:4000` and sign in with a cloud account.

Check all four before continuing:

- the log says `Server listening at http://127.0.0.1:4000` — **not** `0.0.0.0`
- you can sign in
- **the stock figures are not zero** — a fresh branch showing zero stock is the
  single worst failure this system has had; it means the pull did not happen
- products and prices look right

If stock is zero, stop and fix the token or the connection. Do not install the
services on top of a broken install.

Stop it with `Ctrl+C`.

## 7. Install the services

Open an **elevated** PowerShell — services need administrator rights.

```powershell
cd C:\booklab\branch
.\install-services.ps1
```

If NSSM is missing it is downloaded from nssm.cc, placed in `C:\tools` and added
to the PATH automatically. The script prints the download's SHA256 so you can
compare it against the site if you want that assurance.

You should see both services reach `Running`:

```
  BookshopBranchApi    Running
  BookshopBranchSync   Running
```

They now start with Windows. Logs are in `C:\booklab\backend\logs\`.

## 8. Set up the till browser

Create a desktop shortcut in kiosk mode:

```
"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk http://127.0.0.1:4000
```

Then set the laptop to never sleep, and to sign the till user in automatically
if it lives behind the counter.

---

## Updating a branch later

**Data looks after itself.** New products, price changes, new staff and stock
figures all reach the till through the sync runner without anyone touching it.
Products and prices only come down: change them on the website. A laptop refuses the change.
Only a *code* change needs the steps below.

```powershell
cd C:\booklab\branch
.\update-branch.ps1 -Check     # is there anything to update? changes nothing
.\update-branch.ps1            # elevated: pull, rebuild, restart, verify
```

The updater stops the services so nothing writes mid-update, backs up
`branch.db`, pulls, reinstalls dependencies only if the lock files moved,
rebuilds the schema and both applications, restarts, and then checks the till
actually answers on `/health`. If it does not — or a service fails to start — it
puts the previous commit and database back and restarts. It keeps the last five
database backups.

### Automatic updates (no one at the machine)

New installs get this automatically: `install-services.ps1` ends by switching it on.
On a till or laptop installed before 29 Nov 2026, do this **once**, in an elevated
PowerShell. The first line brings in the new updater; the second switches it on:

```powershell
cd C:\booklab\branch
.\update-branch.ps1
.\update-branch.ps1 -Schedule
```

`-Schedule` only registers the task; it does not update anything itself.

That first `.\update-branch.ps1` still runs the old updater, which backs up the wrong file
(it looked for `backend\branch.db`; the database is `backend\prisma\branch.db`). Copy
`backend\prisma\branch.db` somewhere safe first if the machine holds unsent sales.

From then on every code change pushed to `develop` reaches the machine by itself:

- The update runs at **03:20** each night, after closing. If the laptop was switched off
  then, it runs once, a few minutes after the laptop is next turned on. The till is
  unavailable for those few minutes while it rebuilds.
- It runs as SYSTEM, needs no password and no one at the keyboard, and works on battery.
  With no network it waits for one; if GitHub still can't be reached it changes nothing.
- If an update fails, or the till does not answer afterwards, it puts the previous code
  and database back by itself, so the till keeps working on the old version. An update
  cut off part-way (power cut) is undone by the next run.
- SYSTEM must find git (2.31 or later) and Node.js on the machine-wide PATH. The standard
  installers do this; a per-user Node install (nvm) does not. `update.log` says if either
  is missing.
- A browser window left open on the till notices the new version within an hour and
  offers **Reload**. It never reloads by itself in the middle of a sale.
- Each run is logged in `C:\booklab\backend\logs\update.log`.

Check it is switched on: `Get-ScheduledTask BookshopBranchUpdate` (State `Ready`).
To see when it last ran and whether it worked:
`Get-ScheduledTaskInfo BookshopBranchUpdate` (`LastTaskResult` 0 means success), then
read `update.log`.

Once automatic updates are on, don't edit files or run `git pull` by hand on that
machine. A local change makes every update fail and roll back, so the machine stays on
its old version (the log says why).

Turn it off: `Unregister-ScheduledTask BookshopBranchUpdate -Confirm:$false`.

If a code update ever needs a database change, the updater handles it — the
manual equivalent is:

```powershell
$env:BRANCH_BUILD='1'; node scripts/gen-sqlite-schema.mjs
npx prisma db push --schema prisma/schema.sqlite.prisma --skip-generate
```

### When an update is not enough

A sync only **adds and updates**. It never deletes. So if products have been
**removed** from the cloud catalogue, they live on at the branch forever — and
selling one fails to push, because the cloud no longer knows that product.

After any central clear-out, reset the branch instead of updating it:

```powershell
cd C:\booklab\branch
.\reset-branch-data.ps1     # elevated
```

It refuses to run if the till is holding sales it has not sent yet, keeps the
old database as a `.bak`, rebuilds an empty one, and waits for the first pull
before reporting how many products arrived.

---

## The head-office (admin) laptop

One laptop can be set up for head office instead of a branch. It works offline
like a till, but holds **every branch**:

- every product, price, customer, supplier and user, and the **stock of all
  branches**, refreshed each sync;
- it can raise invoices, quotations, payments, expenses and goods receipts for
  **any** branch, and they upload when it is back online.

It also holds every branch's history as of the last sync: sales, stock history,
invoices, quotations, goods receipts, payments and expenses, so its lists and
reports match the main system. What was recorded elsewhere can only be viewed on
the laptop (sales show as **Web #59**); change it on www.booklabbookshop.co.ke.
The activity log, website requests, payroll and M-Pesa are online-only.

It is installed exactly like a till (steps 1–8 above), with two differences:

1. **The token** (step 5): choose **Head office (all branches)** instead of a branch.
2. **Its own number series**: add to `backend\.env`
   ```
   SYNC_DOC_CODE=ADM
   ```
   so what it numbers offline (`INV-2026-ADM-0001`, `QTN-2026-ADM-0001`,
   `GRN-ADM-0001`) can never take a number a till or the main system uses.

### Turning an existing till laptop into the head-office laptop

A fuller walk-through for the pilot "Admin Laptop", written to be followed with
Claude in VS Code on that machine: [ADMIN-LAPTOP-SETUP.md](ADMIN-LAPTOP-SETUP.md).

The laptop labelled "Admin Laptop" was installed as a Kapsabet till during the
pilot. First decide what happens to anything it is still holding that never
reached the main system:

- **Pilot/test data only** (the November 2026 case: the main system holds no
  Kapsabet sales, invoices or receipts from it) — it must **not** be uploaded.
  Follow the steps as written; step 5 discards it.
- **Real trading** — it must be uploaded first. Before step 1, set
  `CLOUD_URL="https://www.booklabbookshop.co.ke"` in `backend\.env`, restart the
  services, and wait until `node scripts\branch-outbox.mjs` shows
  `QUEUED (not yet sent): nothing`. Then follow the steps, using plain
  `.\reset-branch-data.ps1` at step 5.

1. **Revoke the old Kapsabet token** on the main system: Administration → Branch
   sync → the "Admin Laptop" (Kapsabet) row → Revoke. From now on the laptop
   cannot upload anything with it, so pilot data can never leak into the live
   records, whatever happens next.
2. **Update the code** — elevated PowerShell:
   ```powershell
   cd C:\booklab\branch
   .\update-branch.ps1
   ```
3. **Issue the head-office token** on the main system: Administration → Branch
   sync → Issue token → **Head office (all branches): admin laptop**, machine
   "Admin laptop". Copy it — it is shown once.
4. **Change the laptop's settings** in `C:\booklab\backend\.env`:
   ```
   CLOUD_URL="https://www.booklabbookshop.co.ke"
   SYNC_TOKEN="<the new head-office token>"
   SYNC_DOC_CODE=ADM
   ```
   (The old address was retired on 28 October, which is when this laptop
   stopped syncing.)
5. **Rebuild its data for all branches**, dropping the pilot data — elevated:
   ```powershell
   cd C:\booklab\branch
   .\reset-branch-data.ps1 -DiscardUnsent
   ```
   It lists anything unsent and asks you to type `DISCARD`; with nothing unsent
   it just carries on. The old database is kept as `backend\prisma\branch.db.<date>.bak`. It
   then waits for the first pull; the product count it reports should match the
   main system.
6. **Check it**: open `http://127.0.0.1:4000`, sign in as an admin, and confirm:
   - Stock shows **all three branches** with real (non-zero) figures;
   - a test quotation is numbered `QTN-2026-ADM-0001` (delete it afterwards);
   - on the main system, Administration → Branch sync shows the head-office
     token with a recent "last used" time.

---

## If a laptop is lost or replaced

Revoke its token: **Administration → Branch sync → Revoke**. That machine stops
syncing immediately.

Anything it had not yet sent stays stranded on it until a new token is issued,
so revoke *and* re-issue if the laptop is being replaced rather than binned.

---

## Traps

### "running scripts is disabled on this system"
Step 1. If it persists, the files carry the internet download mark:
`Get-ChildItem C:\booklab -Recurse -Filter *.ps1 | Unblock-File`

### `nssm : Can't open service!`
Fixed — `git pull`. The installer used to ask NSSM whether a service existed,
but NSSM writes to stderr when it does not, and PowerShell turns native stderr
into a terminating error. Update and re-run.

### `install-services.ps1` exits saying it needs elevation
Right-click PowerShell → **Run as administrator**. A normal terminal cannot
create services.

### The till is reachable from other machines on the network
`HOST=127.0.0.1` is missing from `backend\.env`, or the backend was not rebuilt
after adding it. Set it, `npm run build` in `backend\`, restart the services.

### Stock shows zero everywhere
The master pull has not run. Check `SYNC_TOKEN` is set and not revoked, that
`CLOUD_URL` is right, and that the laptop can reach the cloud. Look in
`backend\logs\BookshopBranchSync.err.log`.

### Sales are not reaching the cloud
Press **Sync now** in the top bar: it says whether the connection, the token or an item is the
problem. If it says the sync has not finished after a minute, restart the `BookshopBranchSync` service.

Look at the outbox: `node backend\scripts\branch-outbox.mjs`. A queue that never
drains usually means a revoked or wrong token.

### Do not run setup-branch.ps1 on a dev machine
It sets `BRANCH_BUILD=1`, which **overwrites `@prisma/client` with the SQLite
client**. On a development machine that breaks all work against the cloud MySQL
database until you run `npx prisma generate` in `backend\` to put it back.

### A phone or tablet cannot sell offline until it has connected once
The catalogue is cached on first load. Open the app once on the shop wifi before
relying on it away from a connection.

---

## Related

- [OFFLINE-SYNC.md](OFFLINE-SYNC.md) — how sync actually works, and its limits
- [GO-LIVE.md](GO-LIVE.md) — what must be true before real trading
- [DEPLOY.md](DEPLOY.md) — the cloud side
