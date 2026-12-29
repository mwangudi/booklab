# Booklab documentation

**Current version: 1.8 (29 December 2026).**

## Which document to read

| You are | Read |
|---|---|
| Selling or working in a branch | [STAFF-GUIDE.md](STAFF-GUIDE.md) |
| Looking for the steps of one job, with pictures | [HOW-TO.md](HOW-TO.md) |
| Getting the branches ready for January | [JANUARY-START.md](JANUARY-START.md) |
| Checking what changed and when | [../CHANGELOG.md](../CHANGELOG.md) |
| Installing or updating a branch laptop | [BRANCH-INSTALL.md](BRANCH-INSTALL.md), [ADMIN-LAPTOP-SETUP.md](ADMIN-LAPTOP-SETUP.md) |
| Changing or deploying the system | [RUNBOOK.md](RUNBOOK.md), [SETUP.md](SETUP.md), [DEPLOY.md](DEPLOY.md) |
| Understanding how it is built | [ARCHITECTURE.md](ARCHITECTURE.md), [OFFLINE-SYNC.md](OFFLINE-SYNC.md), [CATALOGUE.md](CATALOGUE.md), [ROADMAP.md](ROADMAP.md) |

[GO-LIVE.md](GO-LIVE.md) is the original plan from August 2026, kept for reference.

## Versions

| Version | Date | What it covers |
|---|---|---|
| 1.6 | 28 December 2026 | Make invoice on a quotation: a draft invoice with the same items at the quoted prices |
| 1.7 | 29 December 2026 | Price rounding: retail and wholesale with cents up to the next 10; school prices of textbooks and story books up to the next 100, others' cents up to the next shilling |
| 1.8 | 29 December 2026 | Website catalogue lists every product, searched and paged on the server; website requests are answered with a quotation |
| 1.5 | 25 December 2026 | Balance sheet report for admins, as at today or the end of any earlier day. Profit & Loss PDF amounts in a neat right-hand column |
| 1.4 | 24 December 2026 | Best sellers report and the dashboard's best-sellers card. Report PDFs put number headings on the right |
| 1.3 | 22 December 2026 | On a laptop, product buttons marked "on website" open the same page on the website |
| 1.2 | 20 December 2026 | Branch laptops show their branch's website sales and expenses. Transfers and suppliers are done on the website, not on a branch laptop |
| 1.1 | 20 December 2026 | The same item joins its line on invoices and quotations, also when sold by the pack. Save button under the items |
| 1.0 | 17 December 2026 | First numbered version: everything released up to this date |

How the numbers work:

- **Second number** (1.0 to 1.1): staff will notice something new or different.
- **First number** (1.x to 2.0): the way the shop works changes, so staff need to be shown.
- A fix that changes nothing staff do keeps the number. It is still listed by date in the changelog.

With each new version, in the same commit as the change:

1. Put the version beside the date in the changelog heading.
2. Update the pages of the staff guide that the change affects, its version line and its "What changed" table.
3. Add a row to the table above.

Each version is tagged in git (`v1.0`), so the guide for any earlier version can be read again:
`git show v1.0:docs/STAFF-GUIDE.md`.
