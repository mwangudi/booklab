# Turning the "Admin Laptop" into the head-office laptop

Step-by-step for the Windows laptop at `C:\booklab`, done in VS Code with Claude Code
helping. Read **For Claude on this laptop** first if you are Claude.

## What this laptop is now, and what it becomes

| | Now | After this guide |
|---|---|---|
| Sync token | "Admin Laptop", tied to **Kapsabet** | **Head office (all branches)** |
| Stock it holds | Kapsabet only (and only part of the catalogue) | **All three branches**, full catalogue (~2,111 products) |
| Documents it can raise | Kapsabet only | Any branch: invoices, quotations, payments, expenses, goods receipts |
| Its document numbers | INV-2026-KAP-… | **INV-2026-ADM-…, QTN-2026-ADM-…, GRN-ADM-…** |
| Data on it | Pilot test data | Pilot data discarded |

It keeps working when the internet is down and uploads what it raised when it
reconnects. It also shows every branch's sales, documents, payments and expenses as of
the last sync. Those recorded elsewhere can only be viewed on it; change them on
https://www.booklabbookshop.co.ke.

Why the pilot data is discarded: the live site holds no Kapsabet sales, invoices or
goods receipts from this laptop (checked 29 Nov 2026). Anything still queued here is
pilot test data and must **not** be uploaded into the live records.

The laptop stopped syncing on 28 Oct 2026, when the old web address was retired.

---

## For Claude on this laptop

You are helping the owner convert this machine. The code and the main system are
maintained elsewhere. On this laptop:

- **Run, don't develop.** Do not edit, commit or push any tracked file in `C:\booklab`.
  `update-branch.ps1` updates with `git pull --ff-only` and on failure runs
  `git reset --hard`. Local edits would block updates, or be wiped by them.
  The only file to change is `C:\booklab\backend\.env`, which git ignores.
- **Never run `npx prisma generate` or `prisma migrate` by hand** here. The laptop uses a
  SQLite client built by the branch scripts.
- **The sync token is a secret.** Write it only into `backend\.env`. Do not echo it back
  in chat, logs or commands more than needed.
- **Ask the owner before anything destructive.** That means before typing `DISCARD` in
  step 6, and before any reset or service reinstall.
- **Stop and report instead of improvising** if a step's check fails. Show the owner the
  exact output. The "If something goes wrong" section covers the known cases.
- Steps 1 and 2 are done by the owner in a web browser on the live site. You cannot do
  them.
- Elevated commands (steps 3 and 6) need **PowerShell opened with "Run as
  administrator"**. VS Code's terminal is usually not elevated. If a script says it needs
  elevation, ask the owner to run it in an admin PowerShell window, then paste the
  output back.

---

## Steps

### 0. Get this guide onto the laptop

In VS Code, open the folder `C:\booklab`, then in the terminal:

```powershell
cd C:\booklab
git status            # expect: on branch develop, nothing to commit
git pull --ff-only origin develop
```

If `git status` shows modified files, stop: something was changed on this laptop. Show
the owner the list before going on.

### 1. Revoke the old Kapsabet token (owner, in the browser)

On https://www.booklabbookshop.co.ke, signed in as admin, go to **Administration → Branch
sync**. On the row **Kapsabet / "Admin Laptop"**, click **Revoke**.

From then on this laptop cannot upload anything with its old token, so the pilot data
can never reach the live records.

### 2. Issue the head-office token (owner, in the browser)

Same page: **Issue token**.
- Branch: **Head office (all branches): admin laptop**
- Machine: `Admin laptop`

Copy the token shown. **It is shown only once.** If it is lost, revoke it and issue
another.

### 3. Update the code (elevated PowerShell)

```powershell
cd C:\booklab\branch
.\update-branch.ps1
```

This stops the services, backs up `branch.db`, pulls, rebuilds and restarts. It may take
several minutes. It rolls itself back if the update fails.

**Check:** it finishes without a red "Update failed" message.

The sync service will log `403 … revoked` errors from now until step 5. That is expected:
the old token was revoked in step 1.

### 4. Look at what the laptop is holding (optional, for the record)

```powershell
cd C:\booklab\backend
node scripts\branch-outbox.mjs
```

It lists anything **QUEUED (not yet sent)** and the local counts of sales and invoices.
Anything queued is pilot data. Note the numbers for the owner. Nothing is uploaded.

### 5. Change the laptop's settings

Open `C:\booklab\backend\.env` in VS Code and make sure these three lines read exactly as
below. Change existing lines rather than adding duplicates.

```
CLOUD_URL="https://www.booklabbookshop.co.ke"
SYNC_TOKEN="<the head-office token from step 2>"
SYNC_DOC_CODE=ADM
```

Leave everything else as it is: `SYNC_ROLE=branch`, `HOST=127.0.0.1`, `PORT=4000`,
`JWT_SECRET` and so on.

`SYNC_DOC_CODE=ADM` is required. Without it, a head-office laptop refuses to sync or
number documents, so its numbers can never clash with a till's.

### 6. Rebuild the data for all branches, dropping the pilot data (elevated PowerShell)

```powershell
cd C:\booklab\branch
.\reset-branch-data.ps1 -DiscardUnsent
```

- If anything is unsent, it lists it and asks you to type `DISCARD`. That is the pilot
  data. **Confirm with the owner, then type `DISCARD`.**
- It keeps the old database as `backend\prisma\branch.db.<date>.bak`, builds an empty one, starts
  the services and waits for the first download.

**Check:** it ends with `Done: <n> products`, and `<n>` is about **2,111**, the size of the
live catalogue.

### 7. Check it works

1. Open **http://127.0.0.1:4000** and sign in with your usual admin account. The password
   is the same as on the live site.
2. **Stock:** switch between Luanda, Kapsabet and Mumias. Each shows its real figures.
   Spot-check two or three products against the live site.
3. **Numbering:** create a quotation for any school with one item. Its number must be
   **QTN-2026-ADM-0001** (or higher). Save it, then delete it.
4. Wait two minutes for a sync. On the live site, **Administration → Branch sync** shows
   the Head office token with a recent **Last used** time.
5. The services are running:
   ```powershell
   Get-Service BookshopBranchApi, BookshopBranchSync
   ```
   Both should be `Running`.

Done. From now on the laptop syncs every minute in the background.

### 8. Switch on automatic code updates (elevated PowerShell, once)

```powershell
cd C:\booklab\branch
.\update-branch.ps1
.\update-branch.ps1 -Schedule
```

The first line brings in the newest updater; the second switches automatic updates on
(it registers a task and changes nothing else). After this, new versions install themselves at 03:20, or a few minutes after start-up if
the laptop was off overnight. A failed update rolls itself back. Nobody needs to run
`git pull` or reinstall again. Details: "Automatic updates" in
[BRANCH-INSTALL.md](BRANCH-INSTALL.md).

**Check:** `Get-ScheduledTask BookshopBranchUpdate` shows State `Ready`.

From now on, don't run `git pull` or edit files by hand on this laptop.

---

## If something goes wrong

| What you see | What it means and what to do |
|---|---|
| `running scripts is disabled on this system` | Run once: `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`, answer `Y`. |
| `Run this from an elevated PowerShell` | Open PowerShell with **Run as administrator** and run the same command there. |
| Step 3 says `Update failed …` and rolled back | Show the owner the full output. Do not retry repeatedly. |
| Step 6: `N item(s) still waiting to reach the cloud` | You ran it without `-DiscardUnsent`. Run it again with the switch. |
| Step 6: `Nothing arrived. Check SYNC_TOKEN and CLOUD_URL` | Check `backend\.env` (step 5): exact token, no extra spaces or quotes inside, the right web address. Then read `C:\booklab\backend\logs\BookshopBranchSync.err.log`. |
| Sync log: `Head-office token but no SYNC_DOC_CODE` | Add `SYNC_DOC_CODE=ADM` to `backend\.env`, then `Restart-Service BookshopBranchApi, BookshopBranchSync`. |
| Creating a document says `…is Kapsabet's branch code` (or another branch's) | `SYNC_DOC_CODE` was set to a branch code. Set it to `ADM` and restart the services. |
| Sync log: `403 … revoked` **after** step 5 | The token in `.env` is the old one, or the new one was revoked. Issue a new head-office token (step 2) and put it in `.env`. |
| Product count far below ~2,111 | The code was not updated before the reset. Run step 3 again, then step 6 again (plain `.\reset-branch-data.ps1` is fine now). |
| Stock shows only Kapsabet | The token is still a Kapsabet token. Check step 2: the branch chosen must be **Head office (all branches)**. |

Logs: `C:\booklab\backend\logs\` (`BookshopBranchApi.err.log`,
`BookshopBranchSync.log`, `BookshopBranchSync.err.log`).

Background: [BRANCH-INSTALL.md](BRANCH-INSTALL.md) (installing tills, the head-office
section) and [OFFLINE-SYNC.md](OFFLINE-SYNC.md) (how sync works).
