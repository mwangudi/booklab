# Changelog

All notable changes to Booklab Bookshop. Dates are release dates to production
(`https://www.booklabbookshop.co.ke`).

## 2026-12-29 (version 1.8.1) — Website catalogue shorter on phones

- On a phone the catalogue shows 20 products a page (48 on a computer or a phone turned sideways); `GET /api/public/catalogue` takes an optional `size` from 10 to 48, default 48.
- Phone cards are compact: the title is cut at three lines; the code, author, category and stock share one line; the quantity box and Add button are smaller. The unit shows on phones when it is not a piece (for example "Per packet"), so a quantity is not misread.
- Turning the phone keeps the same products on screen instead of going back to page 1. The top banner is shorter on phones.
- A phone page is about 4,000 pixels of scrolling instead of about 10,000.

## 2026-12-29 (version 1.8) — Schools order from the website, Booklab quotes

- The website catalogue (`/catalogue`) lists **every active product**, not only what is in stock,
  still with no prices. Products held at a branch show **In stock**; **In stock now only** filters
  to them. Search (title, author, code, ISBN; any word order) and paging (48 a page) run on the
  server, so a phone loads one page at a time.
- A website request is answered with **Make quotation for this customer**: a draft quotation at the
  school tier by default, VAT off, the request's details and typed list in the notes. The request
  shows **Quoted** and links to it; it cannot be quoted twice, and an invoice comes from the
  quotation (**Make invoice**, 1.6), not from the request. The website's wording now says a
  quotation comes first.
- Migration `20261229140000_request_quotation` (additive): request status `QUOTED` and
  `CustomerRequest.quotationId`.

## 2026-12-29 (versions 1.7–1.7.3) — Price rounding rules

- **Retail** and **wholesale**: a price with cents rounds **up** to the next **10 shillings** when
  saved (264.48 → 270); a whole-shilling price is never changed (412 stays 412).
- **School, textbooks and story books**: every price rounds **up** to the next **100 shillings**
  (264.48 → 300, 412 → 500, 15 → 100); one already on a hundred stays.
- **School, every other product**: a price with cents rounds **up** to the next **shilling**
  (264.48 → 265); a whole-shilling price is never changed. The product's category decides, for its
  packs and branch prices too.
- This covers product prices, pack prices and branch prices, whichever screen or upload saves
  them; the product form shows what a price will be saved as. The how-to guide (number 25,
  "How prices are rounded") has the full table and examples. Cost prices and documents already
  written are not changed.
- Existing prices were rounded with `backend/scripts/round-prices.mjs` (lists of changes kept;
  `ROUND_PRICES` entries in the audit trail). Laptops get the new prices on their next sync.
- Earlier the same day a first version also rounded whole retail and wholesale prices (retail to
  the next 5, wholesale and school to the next 10). It was undone with
  `backend/scripts/undo-round-to-5.mjs`: every price it changed went back to exactly what it was.
  School prices then went to the next shilling, then every school price to the next 100, and
  finally (`backend/scripts/restore-school-non-books.mjs`) only textbooks and story books kept the
  100s; other products' school prices went back.

## 2026-12-28 (version 1.6) — Make an invoice from a quotation

- A quotation has a **Make invoice** button. It saves the quotation, then makes a draft invoice with
  the same customer, branch, price tier, VAT settings and lines, at the prices quoted, and marks the
  quotation accepted. Lines whose price has changed since are listed on the invoice for checking.
- A quotation with an invoice shows **Open invoice INV-…** instead, so it is not invoiced twice; the
  invoice shows **From quotation QTN-…**. A declined quotation must have its status changed first.
- Laptops send the link with the invoice; the website keeps it (migration
  20261228100000_invoice_from_quotation, additive). Make the invoice where the quotation was made.
- Cashiers: saving a quotation or invoice checks the minimum price only on lines that are new,
  re-priced, raised in quantity, or when the customer or price tier changes. A quoted line kept as it
  was no longer blocks the save.

## 2026-12-25 (version 1.5) — Balance sheet report; neater Profit & Loss PDF

- The balance sheet can be shown as at the end of any earlier day: pick a date, or press End of last
  week, End of last month, End of last quarter or End of last year. Stock that day is worked out from
  the stock movements since, at today's cost prices; payments, deliveries, expenses and sales count
  only up to that day.
- New report, **Reports → Balance sheet** (admin only, on the website; laptops refuse it because they
  hold only part of the records). As at the moment it is opened, it shows stock at cost by branch,
  what customers owe on delivered invoices, cash worked out from till sales and customer payments
  less expenses and supplier payments, what is owed to suppliers, customers' advance payments, and
  equity (profit to date plus capital and other). **CSV** and **PDF** buttons download it.
- Opening cash, bank deposits, loans, equipment, owner's money and VAT paid to KRA are not recorded
  in Booklab, so they show under "Capital and other".
- Profit & Loss PDF: two-column parts (name and amount) are now a compact table with the amounts
  in a right-aligned column under a right-aligned heading, instead of stretched across the page.

## 2026-12-24 (version 1.4) — Best sellers report and dashboard card

- New report, **Reports → Best sellers** (admin and manager). It ranks products by units sold or by
  sales value for any dates and branch, with quick buttons for this month, the last 30 or 90 days,
  and this year. For each product it shows units, how many sales it was in, sales value after
  discounts, profit and margin, and stock on hand ("Out" in red). It also gives totals by category.
- It counts till sales and delivered invoices, and leaves out voided sales. Invoice lines that are
  no product (services) are shown on their own as service charges, not added to any product.
- **CSV** and **PDF** buttons download the full list, named with the branch and the dates.
- The dashboard has a **Best sellers in <month>** card with this month's top 5 and a link to the full
  report. Stock valuation by branch now runs the full width below it.
- PDF reports: headings of number columns now sit over the numbers, on the right.
- Sales report: its totals now cover every sale in the period. Before, a period with more than
  5,000 sales showed totals for only the latest 5,000.

## 2026-12-23 — Holiday cards on the sign-in screen

- Until 10 January 2027 the staff sign-in screen shows only four holiday cards in turn: Christmas,
  a Christmas tree of books, Happy New Year 2027, and Back to school 2027. From 11 January it goes
  back by itself to the admin's pictures (Administration → Login screen) and the brochure photos.
- The Madaraka Day poster is gone. When the admin has added no pictures, a plain Booklab poster
  shows instead.

## 2026-12-22 (version 1.3) — "On website" buttons for products on laptops

- On a laptop, Products has **New product on website**, **Edit in grid on website** and a pencil on
  each row, **Edit on website**. Each opens the same page on www.booklabbookshop.co.ke in a new tab,
  so the change reaches every branch. Before, the laptop only said to use the website.
- The website finds the product from its code, because a laptop numbers products differently.
- The laptop's own grid, for counted quantities, is now called **Quantities in grid**.

## 2026-12-20 (version 1.2) — Branch laptops show their branch's website sales

- A branch laptop now receives its own branch's sales and expenses recorded on the website, at each
  sync: the last 90 days the first time, then every change. They show as "Web #59", can be viewed
  there and are changed only on the website. Other branches' records are still never sent to it.
- So its Daily Z-report, Profit & Loss and sales report match the website as of the last sync. A
  delivered website invoice is marked INVOICE there, so it is not counted as cash in the drawer.
- An M-Pesa code already used on the website for that branch is refused at the laptop's till.
- Transfers are refused on a branch laptop, and the button is hidden. The website would have refused
  the receiving half, and the laptop would then have stopped receiving stock figures.
- Suppliers are added and changed on the website only. One added on a laptop never reached it, and
  the website then refused that supplier's deliveries.
- The user form asks for a password of at least 8 characters, as the system requires. It said 6.
- A how-to guide with pictures, docs/HOW-TO.md.

## 2026-12-20 (version 1.1) — The same item joins its line; save from the bottom of an invoice

- Invoices and quotations: picking a product again adds to its line even when that line is by the
  pack (Bundle of 25). Since packs came in on 15 December it started a second line instead.
- It adds packs, says how many pieces that is, and offers a button to put that number of single
  pieces on a separate line.
- Changing a line's unit to match another line of the same product, at the same price, joins the two.
- Invoices and quotations have the save button under the items too, beside Add line. It says
  "Saved", or why it could not save, right there.
- Fixed: a line total of KES 1,000 or more ran into the VAT % box.

## 2026-12-17 (version 1.0) — Discount in % or KES; selling below the set price; versioned documentation

- Till: a discount can be typed as a percentage or as shillings, with a % / KES switch that the till
  remembers. The cashier cap (10%) applies to both. Receipts and reports are unchanged: the sale has
  always kept the shillings.
- New permission, **Sell below the set price** (Administration → Permissions). Admins have it;
  managers and cashiers only when an admin grants it, for a set time or until switched off. Before,
  nobody could go below the set price at the till, the admin included. Cashiers who hold it can also
  go below on invoices and quotations.
- The till warns before recording such a sale, and the audit log keeps each one (`BELOW_SET_PRICE`)
  with the set price and the price charged. A price of zero is still refused.
- A sale made offline below the current set price is now kept and marked in the audit log. It used to
  be refused when it was sent, for example after a price went up, and the till then dropped it.
  A zero price or a product with no set price is still refused.
- The price box on a cart line no longer snaps back while a price is being typed.
- Documentation now carries a version, starting at 1.0: an index (docs/README.md), a staff guide and
  a checklist for starting all branches in January 2027.

## 2026-12-17 — The Admin laptop shows every branch's sales and records

- The head-office laptop now receives sales, stock history, invoices, quotations, goods receipts,
  customer and supplier payments and expenses from every branch at each sync, so its dashboard,
  lists and reports match the website as of the last sync. Branch laptops do not receive them.
- Records made elsewhere can be viewed there but changed only on the website. Their sale numbers
  show as "Web #59", because the laptop numbers its own sales separately.
- Pages on a laptop say what they cover: every branch, or only what was recorded on that laptop.
- A payment reversed on a laptop is now reversed on the website too.

## 2026-12-16 — Customers added on a laptop reach the website

- A customer added on a branch laptop was never sent to the website, and the website refused their
  invoices. New customers, edits, archiving and restoring on a laptop are now sent.
- Customers added on a laptop before this are sent once, after that laptop updates.
- If the same detail was changed on both, the website's stays and the activity log notes it.
- Notes and the opening balance date now come down to laptops too.

## 2026-12-16 — Products and prices are changed on the website only, not on a laptop

- A branch laptop never sent product or price changes to the website, but let staff make them, so
  they looked saved and reached nobody. A laptop now refuses them and says to use the website:
  new products, edits, names, catalogue and branch prices, archiving, restoring and CSV import.
  The buttons for them are hidden there, and Edit in grid shows quantities only.
- Stock takes, receiving stock, sales, invoices and payments on a laptop work and sync as before.

## 2026-12-16 — Sync now button on branch laptops

- The top bar on a branch laptop has a **Sync now** button, for anyone signed in. It shows the date and time the
  laptop last synced and how many sales, stock changes and documents are waiting to be sent, and
  says what happened: synced, no connection, token refused, or items the main system turned down.
- The laptop still syncs by itself every minute. The button asks the same sync service to go now,
  so two syncs never run at once. It is not shown on the website, where there is nothing to sync.

## 2026-12-16 — Stock levels and Products open faster

- Stock levels asks the server for one page at a time, as Products does: search, filters, sort and
  the totals above the table are worked out there. It used to download every product at the branch
  (about 600 KB, three times over for All branches) to show 12.
- Products no longer pauses for a second or more when the server's copy of the list is over a
  minute old: the copy is used at once and read again in the background. It is also read again
  right after a product is saved.
- Opening a product to edit fetches that product only, not the whole catalogue. An archived or
  missing product says so instead of showing an empty form.
- The till, invoices and quotations download a branch's list again only when something in it changed.

## 2026-12-15 — VAT on quotations

- The quotation form has the invoice's VAT section again: charge VAT or not, prices exclusive or
  inclusive of VAT, and a VAT % per item (from the product, changeable; 0 exempts the line). The
  printed quotation shows the VAT % column, subtotal and VAT when it is charged.
- Unlike an invoice, a new quotation starts with VAT off even when the customer is set to charge
  it; tick the box to add it. Quotations already saved stay without VAT.
- Quotations made on branch laptops carry their VAT to the main system.
- Fixed: the product form's VAT rate was not being saved, so every product stayed at 16%.

## 2026-12-15 — Packs (dozens, boxes, bundles)

- A product can also be sold by the pack. On the product form, "Also sold by the pack" takes the
  unit (Dozen, Bundle, Packet…), how many are in it, and optional retail, wholesale and school
  prices. A blank price is the single price times the number in the pack: envelopes at 10 in a
  bundle of 25 come to 250. Only an admin changes packs on an existing product.
- Till: a product with packs shows them, and its cart line has a button for each. Selling 1 bundle
  of 25 takes 25 off stock. Receipts and Sales show the pack sold.
- Invoices, quotations and goods received: choosing a pack fills in its price (or cost) and shows
  how many pieces it is. A unit that is not a pack of the product still counts as one, and the
  line now says so.
- Stock, costs and reports stay in single pieces. Documents keep the pack size they were saved with.
- Branch laptops receive packs when they sync; packs are set on the main website only.

## 2026-12-15 — Units of measure

- New page, Catalogue & Stock → Units of measure: add a unit (Tray, Pad, Gross…) and it is
  offered on products, invoices, quotations and goods received. The product form has a + beside
  "Sold in" for adding one on the spot. Anyone who can add products can add a unit.
- Admins can rename a unit (its products change with it; documents already raised keep the old
  name) and remove one no product uses. Piece is the standard unit and stays.
- Branch laptops receive the list when they sync. Units are changed on the main website only.
- Price list imports match a listed unit whatever its capitals (PACKET is Packet).

## 2026-12-12 — Delivery notes numbered DLV

- New delivery notes are numbered DLV-YYYY-NNNN (branch laptops DLV-YYYY-<BRANCH>-NNNN),
  carrying on the count of the older DN numbers: after DN-2026-0006 comes DLV-2026-0007.
  Delivery notes already numbered DN-… keep their numbers.
- A draft invoice's delivery note shows "NO: DRAFT" instead of the invoice number.

## 2026-12-10 — Faster product loading and search

- Products: the page now fetches one page of products at a time from the server. Search,
  category, price filters, sorting, branch columns, Duplicates and Archived are worked out
  on the server, so the page no longer downloads the whole catalogue (about 8,500 products).
- The server keeps the product list ready in memory (refreshed whenever a product changes, and
  at least every 30 seconds), so the till and Stock levels load it in milliseconds; an
  unchanged list is not downloaded again.
- Till: draws the first 60 matches with "show more", so it opens and searches quickly.
  Invoice and quotation product pickers draw the first 100 matches.
- Search: a word typed must match the start of a word, so "graph book" no longer lists Geography
  textbooks ("graph" inside "geography", "book" inside "Textbook"). Words with a digit (codes,
  ISBNs, sizes like 96PGS) still match anywhere.

## 2026-12-08 — Category filter finds every spelling; Products shows the whole catalogue

- Choosing a category now finds its products however a price list spelt it: "TEXTBOOK",
  "TEXT BOOK" and "Textbook" are all Textbook. Applies to Products, Stock levels, the low
  stock report and the website catalogue. New imports are saved with the standard spelling.
- Products (and receiving goods) listed only the first 5,000 products by name; the limit is gone.
- Searching for a product in the till, an invoice or a quotation lists what is in stock first and
  out-of-stock matches last. In the till, past sales no longer affect the order of search results.

## 2026-12-05 — Correct a sale, follow invoices to payment, quicker goods received

Why: in the first weeks of trading, 3 of 4 voided sales were till slips (cash rung up for
an M-Pesa payment, items missed) that only the admin could undo, 8 invoice drafts worth
KES 482k sat unissued, and only one customer payment had ever been recorded.

### Correct a sale without starting over
- **Fix payment** (Sales → a sale): switch cash, M-Pesa or card after the fact. The items,
  amount and stock stay as they are. A cashier can fix their own sales from today; managers
  and admins any sale at their branch. An M-Pesa code is checked as at the till (10
  characters, not already on another sale). Logged as `PAYMENT_CORRECTED` with before and
  after, and laptops send it to the cloud (`salePayment` sync event).
- **Reopen in till**: voids the sale and opens the till with its items, payment and M-Pesa
  code loaded, to add what was missed and record it again. The new sale's audit entry names
  the sale it corrects. Managers and admins can reopen any sale; cashiers only their own,
  within 30 minutes, once an admin grants **Reopen own sales in the till** (Administration →
  Permissions). The basket is kept on the device until it is recorded or discarded, so a
  refresh or a closed tab cannot lose it.

### Invoices followed through to payment
- Invoices show what has been received and what is still owed (under the total in the list,
  and on the invoice with each payment), with **overdue** and **not issued** tags.
- **Record payment** on the invoice and in the list replaces **Mark as paid**, which changed
  the status without recording any money. The amount starts at what is owed.
- A payment must match the invoice's customer and branch and cannot be more than is owed;
  an invoice already marked paid owes nothing.
- An invoice paid before delivery stays issued (so it can still be delivered) and becomes
  paid on delivery. Reversing a payment re-opens a paid invoice.
- Dashboard: **Invoices to follow up**: what customers owe, overdue invoices, and drafts
  untouched for 3+ days.

### Goods received
- Type a product name, code or ISBN and press Enter to add it; the same product again adds
  one more. The receiving branch starts as your own.
- **Receive into stock** saves and posts a new delivery in one step.

### Backups
- `deploy/booklab-offsite.sh` copies each night's dump to DigitalOcean Spaces with curl
  (nothing to install). Not switched on yet: it needs a Spaces bucket and key (see the
  script's header).

Deploy the cloud before laptops update: an older cloud refuses the new `salePayment` event.

Deployed 5 Dec 2026 09:23 (cloud first, then pushed for the laptops). Database backup
`/root/backups/nightly/booklab-20261205-092136.sql.gz`; rollback copies of the replaced
files and both builds in `/root/deploy-bak-20261205-092136`, previous frontend in
`frontend/dist_old_20261205-092258`. No database migration.

## 2026-11-29 (evening) — Invoice numbers follow the invoice date's year

- An invoice's number now carries the year of its **invoice date**, not the year it was
  typed in: an old invoice dated 1 Sep 2025 keyed in today is **INV-2025-0001**, and
  2026-dated invoices stay in INV-2026-…. Its delivery note follows the same year
  (DN-2025-…).
- A **draft** whose date is changed to another year moves to that year's series when it is
  saved (the editor says so under the date). Once issued, an invoice keeps its number,
  because it is already on paper.
- The draft INV-2026-0008 (dated 1 Sep 2025) was renumbered INV-2025-0001.
- Laptops learn the highest number of every year's series, so a rebuilt laptop never
  repeats an old year's number.
- The admin laptop: use the live site in the browser whenever there is internet, so its
  invoices share the main series; its offline copy (INV-2026-ADM-…) is for outages.

## 2026-11-29 (later) — Sign-out after inactivity; laptops update themselves

### Sign-out after inactivity
- After 15 minutes with no mouse, keyboard or touch, a warning counts down for 60 seconds
  (**Stay signed in**, or Escape, keeps you in). Then you are signed out and the login
  page says why. Working in one tab keeps the other tabs signed in; a laptop that slept
  past the limit signs out when it wakes. While the till has no internet the sign-out
  waits until the connection is back, because a live-site till could not sign in again
  offline.

### Laptops update themselves
- `update-branch.ps1 -Schedule` switches on automatic updates: every night at 03:20, or
  shortly after start-up if the laptop was off, as SYSTEM with nobody at the machine.
  New installs switch it on automatically. Each unattended run is logged in
  `backend\logs\update.log`.
- Every step is now checked: a failed download, build or database step rolls back to the
  previous code and database instead of being reported as a success. An update cut off
  part-way (power cut) is undone by the next run. Old backups are pruned first.

### Fixes
- The laptop scripts looked for the database at `backend\branch.db`; it is
  `backend\prisma\branch.db`. Updates were not really backing it up, and
  `reset-branch-data.ps1` did not really rebuild it.
- `reset-branch-data.ps1`'s "anything unsent?" check could not run and counted as
  "nothing pending", so it could have wiped unsent sales without asking. It now refuses
  whenever the check fails. (The live site holds no pilot data from the admin laptop.)

## 2026-11-29 — Head-office (admin) laptop; laptops receive the whole catalogue

### Head-office laptop
- **Administration → Branch sync** can issue a **Head office (all branches)** token for
  one admin laptop. Offline it keeps every branch's products, prices, customers,
  suppliers and stock, and can raise invoices, quotations, payments, expenses and goods
  receipts for any branch; they upload when it is back online. It holds no history:
  use the live site for past records.
- Its documents carry its own code (`SYNC_DOC_CODE=ADM`): INV-2026-ADM-0001,
  QTN-2026-ADM-0001, GRN-ADM-0001, so they never clash with a till or the live site.
  Without the code (or with a branch's code) it refuses to number documents or sync.
- Quotations made on any laptop now upload to the live site (QTN-2026-KAP-0001 on the
  Kapsabet till).
- `reset-branch-data.ps1 -DiscardUnsent` rebuilds a laptop while dropping unsent
  pilot/test data, after listing it and asking you to type DISCARD.
- Steps to convert the pilot "Admin Laptop" (a Kapsabet till): docs/BRANCH-INSTALL.md.

### Fixes
- A laptop's sync stopped at the first 500 products and then counted itself up to date,
  so a new laptop never received most of the catalogue (2,111 products) or their stock,
  and a bulk price change over 500 products only partly reached the tills. Each sync now
  receives everything that changed.
- A laptop rebuilt with an empty database started its document numbers again at 0001,
  repeating numbers the live site already had, so those documents could never upload.
  Each sync now tells the laptop the highest number used in its own series, and it
  continues above it.

## 2026-11-24 (later) — Quotations without VAT; bolder school name on invoices

- Quotations carry no VAT: the New quotation form has no VAT box or VAT % column, the
  total is quantity × price, and the printed quotation no longer mentions VAT. A
  quotation saved earlier with VAT drops it the next time it is saved.
- The school name on the printed invoice is larger and heavier.
- Drop-down lists show their options in full on larger screens (the item Unit list no
  longer reads "P…", "Do…"), and the Unit box on invoice and quotation lines is wider.

## 2026-11-24 — Quotations on their own; badge titles; compact delivery note

### Quotations
- **Quotations** has its own page under Customers & Invoicing, with a **New quotation**
  form like a new invoice: customer, branch, price tier, date, how many days it is valid,
  status (draft, sent, accepted, declined), VAT and items. Products picked twice add to
  one line; repeated lines can be combined.
- Each quotation is saved with its own number (QTN-2026-0001, one series a year) and a
  short link (/quotations/RN7QAJ). **Download PDF** and, on phones, **Send** (WhatsApp,
  email…) save first and print what was saved; a draft becomes "sent". The notes are for
  the shop only and are not printed.
- Quotations are no longer made from an invoice: the invoice page's Quotation and Send
  buttons are gone. Quotations are made on the main system, not on branch laptops.

### Printed documents
- INVOICE and DELIVERY NOTE titles are printed on the same dark-brown badge as QUOTATION.
- The delivery note puts its number, the school and the date on one line.

### Checks
- Invoice and quotation lines refuse impossible quantities and prices with a clear message
  instead of a server error.

## 2026-11-20 — Duplicate items on invoices; quotations

### Duplicate items
- Picking a product that is already on the invoice adds to that line's quantity instead
  of making a second line, and says so. The product list shows "on this invoice (qty N)".
- An invoice that already has the same product on several lines shows a notice with
  **Combine duplicates** (same price, VAT and unit; lines already delivered are kept).
  Repeats that can't be combined (different price, or both partly delivered) are listed
  to check by hand.

### Quotations
- Draft and issued invoices have a **Quotation** button that downloads a PDF quotation
  (QTN-2026-NNNN) with the shop header and a dark-brown QUOTATION badge, the customer,
  items and totals, 30-day validity, terms, and prepared-by / accepted-by / school stamp
  boxes. On phones (and browsers that support it) **Send** shares the PDF straight to
  WhatsApp, email and other apps.

### More items per page
- Invoices, delivery notes and quotations fit about a quarter more items per page (tighter
  rows, same fonts and layout): about 27 items on a one-page invoice, 45 on each following
  page. Invoice totals print once at the end, the signature block stays on the last page
  when it fits, a long item name is no longer split across two pages, and long invoice
  notes no longer run into the signature block.

### Layout
- The school (customer) name is centred on invoices, quotations and delivery notes, and the
  school stamp box sits at the far right. Invoice and quotation notes are no longer printed
  (they stay on the invoice in the system); the quotation keeps its standard terms.

## 2026-11-18 — Filters on every grid; low-stock alert opens the low stock

### Filters
- Every grid has a **Filters** button after the search box (with the number active). It
  opens a pop-up with that grid's filters — dropdowns of a column's values (with "(none)"
  for blanks), from/to ranges, and named filters such as stock level. Nothing changes
  until **Apply**; Cancel or Escape discards. Active filters show as removable chips with
  "Clear all", and the count reads "of 27 (filtered from 4,956)".
- Filters live in the page address (/stock?level=low&category=Stationery), so a link can
  open a grid already filtered, a filtered view can be bookmarked, and it survives reload
  and signing in. Added to 15 grids (stock, products, sales, invoices, customers,
  expenses, goods receipts, stock movements, users, employees, payroll, sync tokens and
  the low-stock, sales and stock reports); filters a page already had are not repeated.

### Low-stock alert
- The dashboard's "Low / out of stock" card opens Stock filtered to **Low or out** (all
  branches for an admin); each branch's "N low" / "N out" pill opens that branch filtered.
  Stock's level filter: Low or out, Low (under 5), Ran out, In stock, Never stocked here.
- Stock's own Low/out figure now counts like the dashboard (a product never stocked at a
  branch is "Never stocked", not "out"). Stock takes `?branchId=` (or `all`) in its address.

### Dialogs
- Every pop-up in the app now closes with Escape, takes keyboard focus when it opens,
  returns it when it closes, and is announced as a dialog to screen readers.

## 2026-11-18 — Link codes for customers, suppliers, receipts, requests and payroll

- The pages of customers (edit and statement), supplier statements, goods receipts,
  website requests and payroll runs are addressed by a short random code, like invoices:
  /customers/YRUMCN/statement, /goods-receipts/V2GFWG, /payroll/W4PECU. Old numeric
  links still open and switch to the code.
- Existing records get codes in migration `20261118160000_record_refs`, which also marks
  customers and suppliers as changed so branch laptops pick up their codes on next sync.
  Goods receipts carry their code from laptops to the cloud.

## 2026-11-18 — Invoice links use a short code; change runbook

- Invoice pages are addressed by a short random code, **/invoices/XR56LK**, instead of
  the sequential id (/invoices/4), so a link reveals nothing about how many invoices
  exist. Codes are 6 characters, always starting with a letter, from an alphabet without
  look-alikes (0/O, 1/I/L). Existing invoices get codes in migration
  `20261118140000_invoice_ref`; old numeric links still open and switch to the code.
- Invoices from branch laptops sync with their code; once an invoice has a code it
  never changes, and a malformed or clashing code from a laptop is replaced.
- **docs/RUNBOOK.md**: the change process from request to production — local build and
  tests, an independent read-only audit, commit/push, pre-deploy drift checks and
  backups, deploy, verification, rollback and direct data fixes.

## 2026-11-18 — Rename products in the grid; invoice numbers by year

### Product names in the grid
- Admins can edit **Product name** in the products grid (with or without a branch). A
  **Find & replace names** bar changes text across the products shown (search, category
  and filters apply), e.g. "EXE BOOK" → "EXERCISE BOOK"; the replacement is used exactly
  as typed. Changes are drafts until Save; Esc undoes a cell.
- Names cannot be blank and are at most 190 characters (what an invoice line holds).
  Every rename is in the audit log (GRID_RENAME, old and new). Past invoices keep the
  name they were raised with. Other roles see names read-only.

### Invoice and delivery-note numbers
- New invoices are **INV-2026-0001**, one company-wide series a year (Kenya time), so the
  number no longer shows the branch or town. Delivery notes follow: **DN-2026-0001**.
  Numbers already issued (INV-LUA-0001) are unchanged; goods receipts keep GRN-<branch>.
- A branch laptop working offline keeps its branch code in the number
  (INV-2026-KAP-0001), so offline numbers never collide with the main system's.
- Delivery-note numbers are now unique in the database (migration
  `20261118120000_unique_delivery_note_no`); invoices or delivery notes saved at the same
  moment take the next free number instead of failing or sharing one.

## 2026-11-10 — One "Item description" column on invoices; Add stock in the grid

### Invoice lines
- Product and Description are one wide **Item description** column: a searchable product
  picker that shows the product's full name (wrapping if long). Its first option, **Free
  text**, turns the line into a text box for services and charges, with "Pick a product"
  to go back (it asks before discarding typed text).
- A catalogue line's description is the product's name; it can no longer be retyped.

### Products grid: Add stock
- With a branch chosen, an **Add stock** column takes the units that arrived. They are
  added to what is on hand and recorded as a stock intake (stock history "Grid intake:
  16 + 7", audit log), needing the same right as the Stock intake page. Quantity still
  sets the exact count; a product cannot have both in one save.
- Saving clears each batch's edits as it is stored, so a retry after a partial failure
  never receives the same goods twice.

## 2026-11-07 — Printed invoice: no contact person, no row numbers

- The printed invoice no longer shows the customer's contact person under the school's
  name (it stays on the customer record); phone and address still print when set.
- The item table has no "#" row-number column. The invoice number is unchanged. The
  delivery note keeps its numbering.

## 2026-11-07 — Invoices: out of stock is a notice, not a block

- Every product can be invoiced. Out-of-stock and short lines are named in an amber notice
  ("Not enough stock at Luanda: …") and marked "No stock" on the line, but a draft or
  issued invoice saves normally.
- Stock is still required where goods leave the shelf: confirming delivery (the dialog
  warns, the server refuses) and adding to an already-delivered invoice.
- With no branch chosen the picker lists the whole catalogue, without stock levels,
  instead of nothing.

## 2026-11-07 — Cost editable in the price grid; invoice picker lists every product

### Cost in the products grid
- **Cost** is now an editable column in the products grid, before the three prices. With
  no branch chosen it sets the catalogue cost; with a branch, that branch's own cost (blank
  falls back to the catalogue cost shown in grey). A catalogue cost cannot be cleared.
- The margins under each price follow the cost as it is typed. A **No cost yet** filter
  lists the products still missing one.
- Cashiers still cannot set costs, even when granted the grid (as on the stock page).
  Cost changes are in the audit log with before and after, and the save message counts them.

### Invoice product picker
- Lists the whole catalogue again: what the branch has on hand first ("N in stock"), then
  the rest marked **OUT OF STOCK**. Picking one with no stock shows a notice naming the
  branch and a red "No stock" under its quantity; the invoice still cannot be saved with
  more than the shelf holds.

## 2026-11-07 — New staff sign-in page

- The sign-in page is split 8 / 4: a large picture carousel on the left, the form on the
  right. Pictures are shown whole (never cropped) — cut-outs on a soft tint, photos and
  posters over a blurred copy of themselves — with the title and description beneath.
- The carousel shows the slides from Administration → Login screen (the built-in poster
  until there are any), then the website's four brochure photos. It turns every 6 seconds,
  pauses while pointed at, and has arrows, dots with a timer bar, swipe and arrow keys;
  no animation for reduced motion.
- The form has larger inputs with icons, show/hide password, a Caps Lock warning, a
  "Signing in…" state and a message for empty fields. Phones still see the form alone.

## 2026-11-07 — Invoices from stock, open until paid; cost in the price grid

### Invoices pick from stock
- The product picker on an invoice lists only what the invoicing branch has on hand,
  with "N in stock" beside each, at that branch's price for the invoice's tier. A line
  asking for more than the shelf holds is outlined in red and the invoice will not save.
  Free-text lines (services, delivery charges) are unchanged.

### Delivered invoices stay open until paid
- Customers who keep collecting before they pay are added to the same invoice. On a
  delivered invoice, new lines and extra quantities are booked out of the branch's stock
  when it is saved, as a further sale, so stock, COGS and the P&L follow the invoice.
- What has already left the shelf is fixed: a delivered line cannot be removed, reduced
  below what went out, or repriced (add a new line for a different price). Customer,
  branch, price tier and VAT settings are locked after delivery. A short shelf rolls the
  whole edit back.
- Needs *Confirm deliveries*; paid and cancelled invoices stay locked.
- New column `InvoiceItem.deliveredQty` (migration `20261107120000_invoice_delivered_qty`
  marks lines of already-delivered invoices as delivered in full). Branch sync carries it;
  laptops not yet updated keep syncing. **Update the cloud before the branch laptops.**

### Price grid shows cost
- The inline product grid has a read-only **Cost** column (the branch's purchase cost,
  else the catalogue's) and, under each Retail / Wholesale / School price, its margin
  over cost as amount and percentage — amber under 10%, red below cost.

## 2026-10-28 — New products get the next SKU in a series
- **Products → New product** fills in the next free code in a SKU series: `BS-` (Bhavinn
  stationery), `PL-` (brochure price list), `ST` (older codes) or any other series in use.
  It follows the series most used for the chosen category (Stationery → BS, Lab Equipment
  → PL) until a series is picked or a code typed by hand; "Own code" clears the box.
- The next code is one past the highest in the series; archived products keep their codes,
  so those are never suggested again. If the code is taken meanwhile, the form refetches the
  next one. `GET /api/books/sku-series` (needs *Add products*); logic in
  `backend/src/lib/skuSeries.ts`. Editing a product is unchanged.

## 2026-10-28 — New address www.booklabbookshop.co.ke; Roboto; bigger hero pictures

### New domain
- The system is now at **https://www.booklabbookshop.co.ke**. `booklabbookshop.co.ke` and
  plain HTTP redirect there (vhost `deploy/nginx/booklabbookshop.co.ke.conf`, Let's Encrypt
  certificate via webroot `/var/www/letsencrypt`, auto-renewal tested).
- The previous address is **retired**: its vhost and certificate are deleted and
  the server refuses the name. `CORS_ORIGIN` and the M-Pesa callback use the new address.
- Installed apps (PWA) belong to the old address: staff reinstall from the new one. Branch
  laptops need `CLOUD_URL="https://www.booklabbookshop.co.ke"` (the Kapsabet laptop is
  being reinstalled afresh).
- Install page, branch `.env` template, deploy scripts and docs use the new address;
  `deploy/provision.sh` gets the certificate before installing the vhost and needs
  `LE_EMAIL` set.

### Website
- Public pages use **Roboto** (Plus Jakarta Sans and Space Grotesk are no longer loaded).
  The staff app keeps Inter.
- Hero carousel: taller (up to 30rem), brochure photos upscaled 2.5× and served as WebP;
  the stationery photo's white background removed; cut-outs on a per-slide tint, the
  portrait desk photo over a blurred copy of itself; fade-and-zoom between slides.
- Contact email **info@booklabbookshop.co.ke** in the top bar (wide screens), under the
  hero's phone numbers and in the footer (`EMAIL` in `PublicHeader.tsx`).

## 2026-10-27 — Website: wider layout, pinned header, hero carousel
- Public pages use up to 1,720 px of width (was 1,280) with wider side margins; the hero
  splits 50/50 on wide screens and the catalogue shows 4 cards per row.
- The header and category row stay pinned while scrolling; the navy top bar scrolls away.
  Jump links (`#quote`, `#branches`) land below the pinned header.
- The hero picture is a carousel of the brochure photos (stationery, lab equipment,
  computers, furniture): every 5 s, arrows and dots, each caption opens that category;
  paused on hover or focus and for reduced motion.

## 2026-10-27 — Website redesign and quotation form

### Website: new design
- Public pages (`/`, `/catalogue`, `/catalogue/request`) follow the Stitch design in
  `docs/DESIGN-website.md` (mockup `docs/design-website-mockup.png`): navy top bar with
  the phone numbers, sticky header with search and the request basket, a category row,
  Plus Jakarta Sans and Space Grotesk, ochre and navy tokens (`colors.site` in Tailwind).
- Home page: hero, fact tiles (3 branches, 11 supply areas, logo exercise books,
  delivery), six supply-division cards linking to the filtered catalogue, a "Prices on
  request" band, branches with landmarks, and a shared footer. Only confirmed facts are
  shown; no prices anywhere; "KRA tax compliant" without the PIN.
- **Download 2026 price list** serves `/site/booklab-price-catalogue-2026.pdf`: brochure
  pages 2–4 only (the page with the tax certificate is left out).
- Catalogue reads `?q=` and `?category=`; the category row highlights the one shown, and
  an empty category says nothing in it is in stock and points to the quotation form.

### Quotation form (typed list)
- The home page form takes a school's list as typed text plus a preferred branch
  (Luanda, Kapsabet, Mumias), with no catalogue items needed. Requests need items or a
  list of at least 3 characters (list up to 5,000).
- Staff see the typed list and preferred branch on the request (list shows "typed list").
  **Make invoice** on such a request creates an empty draft whose notes carry the branch
  and the list; staff add the lines. An empty invoice still cannot be issued.
- Migration `20261027220000_request_typed_list`: `CustomerRequest.listText`,
  `CustomerRequest.preferredBranch` (both nullable).

## 2026-10-27 — Online catalogue and customer requests; tidy sidebar

### Website: catalogue and order requests
- **Catalogue** at `/catalogue` (linked from the home page): the products the shop holds
  in stock — total across all branches above zero — with search and a category filter.
  No prices, quantities or branches are shown.
- Visitors add items and quantities to **a request** and send it with their name, phone,
  school/organisation, delivery location and a note; no account is needed. They get a
  reference (`REQ-0001`, …). Public endpoints `GET /api/public/catalogue` and
  `POST /api/public/requests` expose names, codes, categories and units only.
- Abuse guards: a hidden bot trap, 5 requests per address per 10 minutes, item and
  quantity caps, and only in-stock products accepted. Each request is audited with the
  sender's address.
- Home page footer shows the shop's numbers (0728 492 372 · 0737 452 210).

### Staff: Website requests
- **Customers & Invoicing → Website requests**: list and detail (contact, delivery
  location, items against stock held), mark contacted, cancel or reopen; the dashboard
  shows how many new ones are waiting. Visible with *See customers* or *Create invoices*.
- **Make invoice** turns a request into a draft invoice — for an existing customer, or a
  new one built from the request (needs *Add or edit customers*) — at the school,
  wholesale or retail price for the branch (`POST /api/invoices/from-request/:id`). A
  request can be invoiced once. Then the usual flow: issue, delivery note, deliver.
- **An invoice cannot be issued while a catalogue line is priced 0** (any invoice). Items
  without a selling price come into a request's invoice at 0 and are flagged.
- New tables `CustomerRequest`, `CustomerRequestItem` (migration
  `20261027200000_customer_requests`).

### Sidebar
- The menu is an accordion: only the section holding the current page is open, opening
  another closes it, and nothing is remembered between visits. It used to keep every
  section ever opened, so over time all of them stood open.

### Deployed
- `778bd52` deployed 2026-10-27 20:36 EAT with migration `20261027200000_customer_requests`.
  Tested first on a copy of the live data: API 26/26, headless-Chrome journey 15/15.
  **Rollback point:** `/root/deploy-bak-20261027-203636` (database dump, backend, frontend
  source and dist); previous build at `frontend/dist-old-20261027-203636`.
- The website shows only products in stock. At deploy time only one was (Kapsabet, 284 ×
  EX BK A4 120 PGS SQ), so the catalogue fills as opening stock is entered.

### Data changes on production (2026-10-27, owner request)
- **1 October test sales cleared**: sales #1–#4 (KES 6,040; #1 already voided "TEST") and
  their lines, test invoices INV-LUA-0001 and INV-LUA-0002 and their lines, and the 12
  stock-history entries that existed only because of them — the sale and void entries, the
  19 Oct PL-0123 transfer correction and the 5 Oct Luanda stock takes that set PL-0021,
  PL-0085 and PL-0090 back to 0. Three Kapsabet reset entries (PL-0089, PL-0123, PL-0369)
  now read "10 -> 0". Stock remains 0 and equal to its history; the customer and the audit
  log are kept, with a `CLEAR_TEST_DATA` entry. Backup
  `/root/pre-clear-oct1-sales-20261027-204457.sql.gz`.
- **Known timestamp offset, left as recorded.** Rows written by direct database operations
  on 2026-10-19 and 2026-10-27 (the PL-0123 correction, the stock reset, the catalogue
  import, the duplicate merges, the Retail-column costs, the price clear and restore) were
  stamped with Nairobi time where the app stores UTC, so they display **3 hours later**
  than they happened. Audit entries are not rewritten; a `system` / `NOTE` audit entry
  records the offset. Later database operations use UTC.

## 2026-10-27 — Edit prices and stock in a grid; catalogue import; stock reset

### Products grid
- **Edit in grid** on the Products page: spreadsheet-style editing of retail,
  wholesale and school prices, and — with a branch chosen — that branch's own prices
  and quantities. Arrow keys / Enter move, Esc undoes a cell, a block pasted from
  Excel fills down and across; changed cells are highlighted, invalid ones block
  Save. One Save sends everything, all or nothing (`POST /api/stock/grid`): prices
  are audited, quantities are recorded as stock-history adjustments.
- Pages of 100 rows with edits kept across pages, and a **No price yet** filter.
- New permission **Edit prices & stock in a grid** (`product.gridEdit`): admins only by
  default — managers do not get it either — and grantable to anyone under
  Administration → Permissions. A granted cashier edits only their own branch; catalogue prices stay
  admin-only.
- Deployed `d3dba19` 2026-10-27 18:06 EAT. Tested first on a copy of the live data:
  grid endpoint 23/23, headless-Chrome grid 23/23, permissions 36/36. **Rollback
  point:** `/root/deploy-bak-20261027-180631`; previous build at
  `frontend/dist-old-20261027-180631`.

### Data changes on production (2026-10-27, owner request)
- **Stock zeroed at every branch**: Kapsabet's 671 products / 6,708 units (Luanda and
  Mumias were already 0), each with a stock-history adjustment and an audit entry.
  Backup `/root/pre-zero-stock-20261027-162628.sql.gz`.
- **Catalogue 671 → 1,899 products** from `Booklab Catalogue 2026.pdf` and Bhavinn
  Stationers' `Stationery List.xls`, with no duplicate names: 225 brochure products
  renamed to their full names ("LARGE" → "FLAG LARGE"), 87 recategorised, 55 brochure
  items the first load had lost created at brochure prices, and 1,173 stationery items
  added (BS-0001…) with no selling price yet. See [docs/CATALOGUE.md](docs/CATALOGUE.md).
  Record: [docs/catalogue-import-2026-10-27.csv](docs/catalogue-import-2026-10-27.csv).
  Backup `/root/pre-catalogue-import-20261027-172802.sql.gz`.
- **13 same-product pairs merged** across the two files (e.g. the brochure's "STAPLER HD
  23S24 (GIANT)" and the sheet's "KANGARO STAPLER HD 23 S 24"): the brochure product
  keeps its selling price and takes the sheet's buying price as cost; the copy, which
  had no sales or stock, is archived. The two Kangaro quotation products (DP 700 punch,
  HD 45S stapler) kept their own costs. Backup `/root/pre-duplicate-merge-20261027-175317.sql.gz`.
- **Buying price = the sheet's Retail column.** The import first took the W/Sale column
  as cost; the owner confirmed the Retail column is Booklab's buying price, so 801
  costs were changed to it (e.g. Acrylic Paint 100ml 150 → 170; the HD 23S24 stapler
  3,495 → 3,540). Only costs still as imported were touched. Backup
  `/root/pre-cost-retail-20261027-180522.sql.gz`.
- **Retail and school prices were cleared on every product and then restored.** A
  request to remove them was withdrawn minutes later ("from the Bhavinn sheet only pick
  cost, the rest remain"), so all 726 retail prices and 12 school prices went back to
  their previous values. Net effect: none. Both steps are in the audit log
  (`CLEAR_PRICES`, `RESTORE_PRICES`); the old prices are also in
  `/root/prices-before-clear-20261027-180943.tsv`.

## 2026-10-19 — Audit log shows nested details instead of "[object Object]"

- Entries holding a before/after record — permission changes, branch price changes,
  stock take schedules — printed `[object Object]` on the audit log page and in its
  CSV export. Nested values are now spelled out, booleans read yes/no, dates are
  formatted, and a before/after pair reads as one arrow, e.g. `role default →
  allowed until 20 Oct 2026, 23:59`. The stored records were always complete; only
  the display was wrong, so existing entries read correctly too.
- Deployed `cbde105` 2026-10-19 17:53 EAT (frontend only). **Rollback point:**
  `/root/deploy-bak-20261019-175318`; previous build at `frontend/dist-old-20261019-175318`.

## 2026-10-19 — Cashiers see customers and raise invoices; per-person permissions

### Cashiers and invoicing
- **Cashiers can see customers** — list, balances, statements and their branch's
  invoices — and **create, edit and issue invoices** for their own branch, and
  throw away their own drafts.
- A cashier's catalogue lines cannot go below the price for the invoice's tier: the
  lower of the branch's and the catalogue's, so the price the editor suggests is
  always accepted. Lines with no catalogue product are not checked.
- Delivering an invoice (it books the stock out), recording payments, adding or
  editing customers and cancelling an issued invoice stay with managers by default.

### Permissions, ported from PharmaCare
- **Administration → Permissions**: a searchable, paged grid of people against 13
  switches — see customers, create invoices, add/edit customers, deliver invoices,
  record payments, wholesale & school prices, discount past the cap, change branch
  prices, change stock counts, record stock intake, receive supplier deliveries,
  add/edit products, manage expenses.
- Each role has a default (cashiers: the two invoicing rights plus what they could
  already do; managers: everything). Tick to grant one person a switch, untick to
  refuse it, for the rest of today, 1/3/7/30 days, a typed number of days, or until
  turned off. An expired exception lapses on its own. Admins always have everything.
- Enforced on the server; every change is audited. The till's tiers and discount cap
  now follow the person's switches, and the app refreshes them when opened online.
- New table `UserPermission` (migration `20261019140000_user_permissions`).
  Exceptions sync down to branch laptops on their next pull.
- Deployed `31fa692` 2026-10-19 17:45 EAT. Tested first on a throwaway copy of the
  live database: earlier security suite 43/43, permissions 36/36. **Rollback point:**
  `/root/deploy-bak-20261019-174536` (database dump, backend, frontend source and dist).

## 2026-10-19 — Install the app on a phone, as in PharmaCare

- **Install the app** page (Administration → Install the app, every role): a
  one-tap **Install now** where Chrome allows it, step-by-step instructions for the
  browser the phone is using, and an explanation when a link was opened inside
  WhatsApp or Facebook, whose built-in browser can never install apps.
- The browser's install offer is caught at startup. Chrome fires it once, often on
  the sign-in page, and the app used to listen only after sign-in, so it was missed.
- **The installed app opens where you work:** admins and managers on the
  dashboard, cashiers on the till (start URL `/app`). Long-press the icon for
  Dashboard, Sell and Stock shortcuts. Signing in now returns you to the page you
  were heading for.
- Phones that already installed it keep the old start screen until Android
  refreshes the app's settings; reinstalling applies it at once.
- Deployed `276ca42` 2026-10-19 13:24 EAT (frontend only). **Rollback point:**
  `/root/deploy-bak-20261019-132400`; previous build at `frontend/dist-old-20261019-132400`.

## 2026-10-19 — Scheduled stock takes

- **Each branch can have a stock take schedule** — weekly, monthly or quarterly,
  from a chosen date — set by an admin on Stock → Stock take. Changes are audited.
- From a week before the date the dashboard shows **Stock take due**, and
  **overdue** once it has passed. Cashiers see their own branch; admins see all.
- Uploading a count completes it when it is within that week and covers at least
  90% of the products the branch holds — a one-line correction does not. It
  records who counted and when, and moves the date on by whole periods so it
  stays on the same day of the cycle.
- New table `StockTakeSchedule` (migration `20261019120000_stock_take_schedule`).
  Branch laptops pick it up on their next update.
- Deployed `fdcec71` 2026-10-19 13:17 EAT. Tested first on a throwaway copy of the
  live database (15/15). **Rollback point:** `/root/deploy-bak-20261019-131715`
  (database dump, backend without `node_modules`, frontend source and dist).

### Data correction
- PL-0123 (4Q) stood at −1 at Luanda: invoice INV-LUA-0001 (1 Oct) was delivered
  from Luanda, which had none, before delivery checked stock. The goods came from
  Kapsabet, so a transfer of 1 Kapsabet → Luanda was recorded (Kapsabet 10 → 9,
  Luanda −1 → 0), with paired movements and an audit entry. Backup taken first:
  `/root/pre-pl0123-fix-20261019-130744.sql.gz`.

## 2026-10-19 — Security, stock and P&L audit

Brought into line with the PharmaCare October audit, plus fixes found in Booklab's
own stock and reporting.

### Sign-in and accounts
- **Sales responses no longer carry password hashes.** Every sale included the
  cashier's full account record, hash and all, for anyone signed in to read.
- Deactivating, archiving, demoting or moving a user takes effect on their next
  request, not when their 12-hour token runs out.
- The login rate limit can no longer be dodged by rotating `X-Forwarded-For`: only
  nginx on 127.0.0.1 is trusted. Audit IPs are now the real client.
- A wrong password is always a flat 401. Account state is checked only after the
  password, so sign-in no longer reveals which accounts exist.
- The API refuses to start without a real `JWT_SECRET` (32+ characters), and
  listens on 127.0.0.1 unless `HOST` says otherwise. New passwords need 8 characters.
- Fastify 5 and current plugins: clears the critical `fast-jwt` advisory and the
  high ones in `@fastify/static` and `fast-uri`. `npm audit` is clean.

### Selling
- **No selling what the branch does not have.** An online sale or invoice delivery
  larger than the shelf is refused, and stock is taken off atomically so two tills
  cannot both sell the last copy. A sale the till recorded **offline** is still
  accepted — the goods have gone — and the shortfall shows as negative stock and is
  audited (`OVERSOLD_OFFLINE`).
- **Cashiers discount at most 10%** of the basket (`CASHIER_MAX_DISCOUNT_PCT`), and
  sell at retail only; wholesale and school prices need a manager or admin. Refused
  attempts are audited. The till applies the same rules, offline too.
- The till offers the branch's own wholesale and school prices, as the server checks.
- A double click can no longer void a sale twice, post a goods receipt twice or
  deliver an invoice twice.

### Profit & loss and stock
- **The sales report under-counted revenue** past the first 1,000 sales in a range.
- **The Z-report counted delivered invoices as cash in the drawer**, and took the
  month's payroll off expected cash on its last day. Invoices now show on their own
  `INVOICE` line; payroll is excluded.
- A delivered invoice books revenue **net of VAT**, includes non-catalogue lines,
  and is costed at the branch's own cost.
- Posting a goods receipt sets the receiving branch's cost; only an admin's receipt
  also changes the catalogue cost. Valuation and re-order cost use the branch cost.

### Who can see and change what
- Invoices, customers, suppliers and goods receipts are manager/admin on the API, as
  they already were on screen. Managers act only on their own branch's documents.
- Catalogue prices and costs, CSV import and archiving are admin-only. Managers set
  their own branch's prices on the stock page.

### Branch laptops
- A void made on a laptop now reaches the cloud.
- A delivery made on a laptop no longer comes off the cloud's stock twice.
- Synced movements are no longer floored at zero, so cloud stock equals its history.
- A laptop's token can only change its own branch's invoices and goods receipts, and
  its payments must match that branch's documents.

### Deployed
- `2b0c9b8` deployed 2026-10-19 12:18 EAT by file upload (prod is not a git checkout).
  Before it, prod's source matched `806ec93` except a server-regenerated
  `package-lock.json`, which this release replaces. Production's `JWT_SECRET` was
  checked first (64 characters), so nobody was signed out.
- Tested beforehand against a throwaway copy of the live database: 44/44 checks.
- **Rollback point:** `/root/deploy-bak-20261019-121805` (backend with
  `node_modules`, frontend source and dist); the previous build is also at
  `frontend/dist-old-20261019-121805`.
- Still to do: tills must accept the "Update available" prompt (an old build's
  offline sale that oversold would be refused and dropped), and the branch laptop
  needs this backend before its voids reach the cloud.

## 2026-08-14

### The app installs on a phone and keeps selling offline

Booklab is now a progressive web app. On a phone it can be installed to the home
screen and opened like any other app — full screen, its own icon, no browser bar.

- **The app shell is cached**, so it opens without a connection instead of
  showing a browser error. The catalogue, stock and branch list a till last saw
  are kept too, so there is something to sell from.
- **Sales made offline are held on the device** and sent when the connection
  returns. Each one carries the id it will be created with, so a sale that is
  retried on a flaky line is only ever rung up once — the server returns the
  existing sale rather than charging the customer again.
- **Two hours of trading, then it must reconnect.** The longer a till runs blind
  the further its stock drifts from the shop's and the more unsent money sits on
  one phone, so past the budget selling is paused until the device has
  reconciled. The countdown is on screen, and the clock runs from the last
  successful contact rather than from when the signal dropped.
- The strip at the top of every page shows what is unsent and offers to send it,
  and **M-Pesa is refused offline** rather than failing at the customer — it
  needs Safaricom, so an outage means cash.
- **Updates are offered, not forced.** A till must not reload itself mid-sale, so
  a new version raises a prompt and the user chooses when to take it. The app
  checks hourly, which matters for a device left open all day.
- Phone polish: safe-area padding so it paints correctly under a notch, no
  rubber-band scrolling, no accidental double-tap zoom, and 16px inputs so iOS
  does not zoom the page when a field takes focus.

A receipt printed offline keeps its logo: the receipt renders in an iframe the
service worker does not control, so the image is embedded rather than fetched.
A sale still queued shows an `OFFLINE-` reference and cannot be reprinted as a
duplicate, because the shop has not issued it a number yet.

### Receipts match the letterhead

The receipt header now mirrors the invoice: the logo sits to the left with the
shop name centred beside it, followed by the phone number and the branch.

Thermal printers cannot render colour, so receipts use a hard black-and-white
copy of the logo rather than the colour one, which dithered into grey. Both
print variants are derived from the source artwork by
`frontend/scripts/make-print-logos.ps1`, so they can be regenerated if the
branding ever changes.

### Cashiers can correct stock and prices, within limits

Waiting for a manager to fix an obvious miscount slows the shop down, so
cashiers can now do it themselves — with the controls that makes necessary.

- A cashier can **set a quantity**, **run a stock take** and **receive stock in
  bulk**, all recorded against their name in the stock history exactly as a
  manager's changes are.
- **Three corrections per product per day.** Repeatedly adjusting the same line
  is how stock loss gets papered over, so the fourth is refused and the attempt
  is written to the audit trail for a manager to see. A stock take counts
  towards the same limit and reports which lines it had to skip, so it cannot be
  used to go around it. Managers and admins are not limited.
- The stock screen shows a cashier how many corrections they have left on each
  product, so a refusal never comes as a surprise mid-count.
- A cashier can **raise** a branch price but **not drop it below the catalogue
  price**, and cannot clear one. The branch price is what the till's floor is
  measured against, so a cashier who could lower it could also sell below the
  price the shop set — which would have undone the price floor added on
  2026-08-11. Blocked attempts are audited.

## 2026-08-13

A branch can now trade through an internet outage. Two rounds of work: making the
sync engine actually function, then closing the two gaps that would have made
handing out laptops unwise.

### A branch laptop can be cut off

A branch token lasts ten years, and each laptop holds one. Losing a laptop
previously meant rotating the server secret and signing **everyone** out.

- Each token is now backed by a record, and every sync request checks it is still
  active. Revoking one from **Administration → Branch sync** stops that machine
  at its next request and leaves every other branch working.
- The screen shows which machine a token was issued for and when it last synced,
  so a branch that has quietly stopped reconciling is visible.
- A token is shown once, when issued. Issuing and revoking are both audited.

### Actions taken offline reach the audit trail

`AuditLog` had no global identity, so a void, price change or stock take made
during an outage stayed on the laptop. Entries now carry a `uuid` and travel with
everything else, keeping the original timestamp, user and IP. For a system where
the audit trail is a control, that gap mattered.

### The offline engine actually works now

It had been written but never run — production held no outbox or sync-state rows
at all — and it predated price tiers, VAT, units and discounts. Built a complete
branch install against production and repaired what it turned up:

- **A fresh branch showed nothing in stock.** On-hand was never sent, and a new
  branch database has no movement history to derive it from.
- Books arrived without their **unit, VAT rate or tier prices**, so a branch
  would have priced goods differently from the shop.
- Sale **discounts and price tier** were dropped in transit.
- **Stock takes, adjustments, transfers and the movements behind posting a goods
  receipt or delivering an invoice** were written without being queued, so those
  corrections never left the branch.
- The runner now **pushes before it pulls**, and only accepts the cloud's stock
  once its own queue has drained — otherwise reconnecting would quietly reverse
  sales made during the outage.
- **Trading documents could not sync at all.** Invoices, delivery notes, goods
  received and both payment tables had no `uuid`. They now do, and are upserted
  rather than appended, because a document is edited as a draft, issued, then
  delivered — the same one legitimately arrives more than once.
- **The branch had nothing to open.** A shop laptop has no nginx, so the API now
  serves the web app itself.
- **The branch build did not compile.** SQLite has no enums, so the branch client
  exports none. The domain enums moved to plain unions that work either side.

### Documents are numbered per branch

Numbers came from the cloud's autoincrement, so **two branches working offline
would both have issued `INV-0007`**. Each branch now has a code and its own
sequence — `INV-KAP-0007` — read back from what that branch has already issued.

### Database migrations

| Migration | Purpose |
|---|---|
| `20260813090000_document_sync_identity` | `Branch.code`; `uuid` on the invoice, goods receipt and payment tables |
| `20260813140000_audit_sync_and_revocable_tokens` | `AuditLog.uuid`; the `SyncToken` table |

### Verified

A real branch install — SQLite, the real API, the real web app, the sync runner —
run against production. 22 checks across the till, back office and reports pass,
including offline login and a cashier still being refused the P&L. A day's
trading pushed on reconnect as 8 events with no errors, and re-pushing sent
nothing. Stock agreed exactly: 283 on the branch, less 2 sold, plus 7 received,
plus 5 posted, landing at 293 in the cloud. A revoked token is refused on both
push and pull while a replacement for the same branch keeps working.

## 2026-08-12

Discounts at the till, a catalogue that puts the fast movers first, and branded
print documents.

### Point of sale

- **Discounts** — a cash amount can be taken off the basket at the till, with an
  optional reason. The sale stores the `subtotal` (what the lines came to), the
  `discount` and the reason alongside the `total`, so a giveaway is recorded
  rather than hidden inside edited line prices.
  - Revenue, gross profit and the P&L are all **net of the discount**, so takings
    are never overstated.
  - The server caps the discount at the basket total and rejects anything larger
    or negative — the till cannot be talked past it.
  - The audit entry for the sale carries the subtotal, discount and reason.
  - The till shows *Subtotal / Discount / Total*, the receipt prints the same
    three lines, and the discount clears with the cart so it can never carry over
    to the next customer.
  - The daily Z-report reports **discounts given** for the day.

  This complements the price floor added on 2026-08-11: prices still cannot be
  quietly dropped below the admin's price, but staff can give an explicit,
  recorded discount.

- **Best sellers first** — the catalogue is ordered by units sold at that branch
  over the last 60 days, so the products the shop actually moves are on screen
  without scrolling. Voided sales do not count towards popularity, products that
  have never sold fall back to alphabetical order, and the leading few are
  flagged *Top seller*.

### Printing and documents

- **The shop logo now appears on receipts** and on the invoice, delivery note,
  customer statement and supplier statement PDFs.
  - The source artwork sits on a black field, which would print as a solid black
    block on white paper and waste a thermal roll. A print-safe copy
    (`frontend/public/logo-print.png`) with the background knocked out to white
    is used for all printing instead; `docs/logo.jpeg` remains the original.
  - The receipt waits for the logo to decode before opening the print dialog, and
    prints without it if it cannot be fetched, so printing never blocks on the
    image.
- **Invoice and statement totals no longer sprawl.** Subtotal, VAT and total are
  now a compact footer on the items table rather than separate full-height rows,
  which also stops narrow columns wrapping headings like `SUBTO TAL`.

### Interface

- The **shop logo replaces the generic book icon** at the top of the staff
  sidebar, on both the desktop rail and the mobile drawer.
- The **primary add action now sits beside the search box**, directly above the
  table it acts on, instead of at the top of the page: search across nine
  columns, the action across three, stacking to full width on a phone. Applies to
  products, stock, sales, branches, users, expenses, customers, invoices,
  employees, payroll, suppliers and goods received. Secondary actions (exports,
  archive toggles, filters and cross-links) stay in the page header.

### Database migrations

| Migration | Purpose |
|---|---|
| `20260811120000_sale_discount` | `Sale.subtotal`, `Sale.discount` and `Sale.discountReason`; backfills `subtotal` from `total` for existing sales |

### API

- `POST /api/sales` accepts optional `discount` (a non-negative amount, capped at
  the basket total) and `discountReason`, and returns `subtotal` and `discount`
  on the sale.
- `GET /api/stock/branch/:branchId` returns `sold` per product — units moved at
  that branch in the ranking window.
- `GET /api/reports/zreport` returns `summary.discounts`.

## 2026-08-11

Trading on credit: invoicing schools, receiving goods from suppliers, and
statements in both directions.

### Selling to schools and institutions

- **Customers** — schools, institutions, businesses and individuals, each with a
  contact, KRA PIN, payment terms and an opening balance for debt carried over
  from before the system. Archive and restore like products.
- **Invoices** — fully editable while in draft, with lines taken from the
  catalogue or typed free-hand. Workflow is *draft → issued → delivered → paid*;
  a delivered or paid invoice locks and can no longer be edited.
- **Confirming delivery books the goods out as a real sale**, so stock, cost of
  goods and profit all update through the normal reporting rather than sitting
  outside it.
- **Invoice and delivery note PDFs** matching the shop's existing templates —
  the delivery note deliberately carries no prices, and both end with the
  *Received by / school stamp / ID no / designation* block.
- **Customer statements** with a brought-forward balance, every invoice and
  receipt as a running balance, and ageing across current / 1–30 / 31–60 /
  61–90 / over 90 days. Printable, exportable, and payments can be recorded
  against a specific invoice or on account.

### Buying from suppliers

- **Suppliers** with payment terms and an opening balance.
- **Goods received** — key in the supplier's delivery note as a draft, then post
  it. Posting adds the quantities to branch stock as attributable intake
  movements and updates product cost prices so margins stay accurate. A posted
  receipt cannot be edited or deleted.
- **Supplier statements** — the mirror image of the customer statement, so the
  statement a supplier sends can be reconciled against ours line by line, with
  the same ageing buckets. Payments out are recorded against a receipt or on
  account.

### VAT

- VAT is **configurable rather than assumed**, because some customers are
  charged and others are not:
  - each **customer** has a charge-VAT switch and an inclusive/exclusive default
  - each **invoice** inherits that and can override it
  - each **product** carries its own rate, and each **invoice line** can be
    edited, so zero-rated printed books sit happily on the same invoice as
    standard-rated stationery
- Both inclusive and exclusive pricing are supported; the invoice PDF shows a
  VAT column with subtotal, VAT and total, or states that VAT does not apply.

### Stock

- **Units of measure** on every product — pieces, dozens, reams, quires,
  cartons, boxes, packets, bundles, rolls, sets, pairs, metres, litres and
  kilograms — carried through to invoices and delivery notes.
- **Stock take** — download a count sheet for a branch listing every product and
  the quantity the system holds, fill in the counted column, and upload it back.
  Differences are previewed before they are applied and each one becomes an
  attributable adjustment in the stock history. Unrecognised SKUs are reported
  and skipped.

### Point of sale

- **Prices can no longer be dropped below the price set by the admin.** The till
  may charge more, never less, and this is enforced on the server as well as in
  the till so it cannot be bypassed. Changing a price at the till affects only
  that sale — it never alters the catalogue or branch price.
- The retail / wholesale / school selector is now a **tab strip** rather than a
  dropdown, so switching customer type is a single tap.

### Database migrations

| Migration | Purpose |
|---|---|
| `20260811000000_invoicing_and_units` | customers, invoices, invoice items, customer payments, suppliers, goods receipts, supplier payments, product units and VAT rates |

## 2026-07-25

A large release covering a full system audit, financial controls, payroll,
navigation and EPOS receipt printing.

### Security

- **Fixed: secrets were world-readable in production.** `backend/.env` was mode
  `644` on a shared server, exposing the database password, JWT secret and
  M-Pesa credentials to any other local account. Now `600`.
- **Fixed: forged M-Pesa callbacks could mark a sale as paid.**
  `POST /api/mpesa/callback` is public (Safaricom posts to it) and previously
  trusted `ResultCode: 0` outright. A claimed success is now independently
  re-confirmed with Daraja's STK query API before the payment is marked paid;
  unverifiable callbacks stay `PENDING` and are retried by polling. Verified: a
  forged callback creates **zero** paid records.
- **Fixed: only login was rate limited.** A global limit now applies to every
  route (default 300/min, `RATE_LIMIT_MAX`), on top of the stricter per-route
  limits for login (10/min), M-Pesa STK (20/min) and the callback (60/min).
- **Fixed: cashiers could read expenses**, including salary amounts.
  `GET /api/expenses` is now restricted to admins and managers.
- **Fixed: real client IPs were not recorded.** Fastify now runs with
  `trustProxy`, so audit entries and rate-limit buckets use the true client
  address instead of `127.0.0.1`.
- **Fixed: invalid input returned HTTP 500.** A central error handler maps
  validation failures to `400` with a readable message and never leaks
  internals on unexpected errors.
- **Added: last-administrator guard.** Demoting or deactivating the only
  remaining active admin is rejected instead of locking everyone out.

### Financial controls

- **Sale void / reversal.** Managers and admins can void a sale with a required
  reason. Stock is returned, the sale stays on record marked as voided, and it
  is excluded from all revenue reporting. Voiding twice is rejected; cashiers
  cannot void.
- **Stock audit trail.** Every quantity change now writes an attributable
  movement — stock takes, sales, voids, intake and transfers — each recording
  the user and a note. Previously only intake was tracked, so shrinkage had no
  accountability.
- **Inter-branch stock transfers.** Move stock between branches as a paired
  out/in movement. Managers may only send stock out of their own branch;
  over-transfers and same-branch transfers are rejected.
- **System-wide audit log.** Logins (including failed and blocked attempts),
  user and branch administration, catalogue changes, sales, voids, reprints,
  stock takes, price overrides, transfers and payroll actions are all recorded
  with the user, IP address and field-level before/after values. Credentials are
  stripped before anything is written.

### Reporting

- **Daily Z-report** (`/reports/zreport`) — end-of-day cash-up by payment method
  and by cashier, voided sales with reasons, and expected cash in the drawer
  (cash sales less expenses paid from the till).
- **Re-order report** (`/reports/low-stock`) — items at or below an adjustable
  threshold, with suggested order quantities and the estimated restock cost.
- **Stock history** (`/stock/movements`) — every movement, filterable by branch
  and date, with CSV export.
- **Admin audit log viewer** (`/settings/audit`) — filter by area, action and
  date; shows failed sign-ins; CSV export.
- Sales list gained **CSV and PDF export**; voided sales are excluded from the
  revenue totals.

### Catalogue

- **Archive (soft delete) for products.** Archived products disappear from the
  till, stock lists and reports but are never deleted, so historical sales keep
  their detail. They can be restored at any time, and re-importing a product via
  CSV un-archives it.

### Payroll

- **Employees** are a separate record from login accounts, so staff who never
  sign in can still be paid. An optional link connects an employee to their
  login. Employees support archive and restore.
- **Monthly payroll runs** — draft, review, then close. Closing locks the
  figures permanently and posts **one SALARY expense per branch**, dated the last
  day of the period and linked back to the run, so the cost flows into the P&L.
  Drafts can be discarded; closed runs cannot be deleted.
- **Kenyan statutory deductions**, calculated in the correct legal order — NSSF,
  SHIF and the Housing Levy are deducted before PAYE is applied:
  - PAYE bands 10 / 25 / 30 / 32.5 / 35% with personal relief
  - NSSF Tier I and Tier II, employee contribution matched by the employer
  - SHIF as a percentage of gross, subject to a monthly minimum
  - Housing Levy on gross, matched by the employer
- **All rates are editable** in *Payroll settings*, with a live preview, so
  statutory changes never require a code release. Closed payslips are snapshots
  and are never altered by a later rate change.
- Payroll is **admin only**. Every action is audited.

### Point of sale & receipts

- **EPOS paper width** is selectable per till — 80mm (standard desktop) or 58mm
  (compact/mobile) — with the layout and font scaled to suit. Settings are
  stored per terminal because each till has its own printer.
- **Receipt & printer page** (`/settings/receipt`) with a test print, an optional
  extra footer line, an auto-print toggle, driver setup guidance and live
  previews of both an original and a duplicate.
- **Receipt reprinting** from the sales list, the sale detail and the POS
  confirmation. Reprints are **never** identical copies: they carry a
  `*** DUPLICATE ***` banner with the copy number and who reprinted it, so a copy
  cannot be passed off as an original. Voided sales print
  `*** VOIDED — NOT A VALID SALE ***`. Every reprint increments a counter and is
  written to the audit log, and cashiers may only reprint their own branch's
  sales.

### Navigation & layout

- Everyday actions (Dashboard, Point of Sale, Sales) are pinned at the top of
  the sidebar; everything else is organised into **collapsible groups** — Till,
  Catalogue & Stock, Reports, People & Payroll, Administration.
- The active page is highlighted, the group containing it opens automatically,
  and a collapsed group that holds the active page is marked with a dot. Open
  and closed sections are remembered between visits.
- **Small screens**: a bottom tab bar for the three everyday actions plus a full
  menu, a sliding drawer that closes on Escape or navigation, a compact header,
  larger touch targets and safe-area padding.
- **Forms now use the full page width** with multi-column layouts, instead of
  being confined to a narrow column.

### Database migrations

| Migration | Purpose |
|---|---|
| `20260725000000_void_and_audit` | sale void fields, stock movement actor and wider movement types, `AuditLog` |
| `20260725120000_audit_ip_and_archive` | audit IP address, audit and soft-delete indexes |
| `20260725140000_payroll` | `Employee`, `PayrollRun`, `Payslip`, `PayrollSetting`, expense to payroll-run link |
| `20260725160000_receipt_reprint` | receipt reprint counter |

## Earlier

- **2026-07-14** — CSV catalogue import; price tiers (retail / wholesale /
  school); per-branch price overrides; searchable dropdowns throughout.
- **2026-07-13** — Per-branch stock pricing.
- **2026-07-10** — Production deployment, TLS, M-Pesa STK push against Daraja,
  branch scoping verified end to end.
- **2026-07-04** — Initial release: catalogue, stock, POS, expenses, P&L / sales
  / stock reports, branches, users and the offline sync engine.
