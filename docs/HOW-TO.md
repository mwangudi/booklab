# Booklab how-to guide

**Version 1.8, 29 December 2026**

Step-by-step instructions for each job. Find the job in the list, then follow its number. The numbers in orange circles on the pictures match **(1)**, **(2)** and so on in the steps. Names and figures in the pictures are made up.

If you cannot see a button described here, your account does not have that right. The admin can give it to you: see number 28.

## Find your job

| Selling | Stock | Customers | Admin |
|---|---|---|---|
| 1. Sign in | 9. Which way to add stock | 17. Add a customer | 27. Add a person or reset a password |
| 2. Make a sale | 10. Receive a supplier's delivery | 18. Make a quotation | 28. Give someone a right |
| 3. Take M-Pesa | 11. Add stock quickly | 19. Make an invoice | 29. Cash up at the end of the day |
| 4. Give a discount | 12. Transfer stock to another branch | 20. Deliver an invoice | 30. Record an expense |
| 5. Change a price on a sale | 13. Correct one product's quantity | 21. Record a customer's payment | 31. Pay a supplier |
| 6. Reprint a receipt | 14. Count the whole branch | 22. Print a customer's statement | 32. Run payroll |
| 7. Correct a sale | 15. See what needs re-ordering | 23. Answer a website request | 33. See who did what |
| 8. Sell when the internet is off | 16. See why a quantity changed | **Products** | 34. Read the reports and see the best sellers |
| | | 24. Add a product | **Branch laptops** |
| | | 25. Change a price | 35. Sync a laptop |
| | | 26. Sell by the dozen or box | 36. Update a laptop |
| | | | 37. Connect or replace a laptop |

# Selling

## 1. Sign in

1. Open **www.booklabbookshop.co.ke/login**. On a branch laptop, use the Booklab shortcut on the desktop.
2. Type your username **(1)** and password **(2)**, then press **Sign in (3)**.
3. When you finish, press the sign-out button at the top right. Booklab also signs you out after 15 minutes without use.

![Sign in](how-to/login.png)

Forgot your password? Ask the admin: see number 27. To put Booklab on a phone's home screen, open **Administration → Install the app** and follow the steps shown.

## 2. Make a sale

1. Open **Point of Sale**. The admin chooses the branch first.
2. Search by name, code or ISBN **(1)** and tap the product. Tap again to add one more.
3. If it is also sold by the dozen, box or bundle, choose that on its cart line **(2)**.
4. Choose the **Payment method (3)**. For cash, type the cash received to see the change.
5. Give a discount if there is one **(4)**: see number 4.
6. Press **Complete sale (5)**. Check the total, then press **Yes, record sale**.
7. If the receipt does not print by itself, press **Print receipt**.

![The till](how-to/till.png)

![Confirm the sale](how-to/till-confirm.png)

The till refuses a product that has no price, or is out of stock. The admin can add the price (number 25). If the goods are on the shelf, add the stock (number 9) or correct the quantity (number 13).

## 3. Take M-Pesa

1. The customer pays to the shop's M-Pesa first.
2. Choose **MPESA** as the payment method.
3. Type the 10-character code from the customer's message, for example SLK4H7XY2Q.
4. Press **Record M-Pesa sale**, then **Yes, record sale**.

Check the customer's message yourself. Booklab does not yet check the code with Safaricom.

## 4. Give a discount

1. Beside **Discount**, choose **%** or **KES** and type the number.
2. Type the reason.
3. Check the new total before completing the sale.

A cashier can give up to 10%. More needs the **Discount past the cap** right.

## 5. Change a price on a sale

1. On the cart line, type the new price after **@**.
2. A higher price is always accepted.
3. A lower price needs the **Sell below the set price** right. The admin always has it.

This changes the price for that sale only. To change it for good, see number 25.

## 6. Reprint a receipt

1. Open **Sales** and find the sale. Change the dates if it is older.
2. Press the printer **(1)**.

The copy is marked DUPLICATE and recorded in the audit log.

![Sales](how-to/sales.png)

## 7. Correct a sale

Open **Sales**, find the sale and choose the button on its row, numbered as in the picture above.

| What went wrong | Button | Who can |
|---|---|---|
| Cash and M-Pesa mixed up | **Fix payment (2)** | Cashiers: their own sales, same day. Managers and admin: any |
| Item missed or wrong quantity | **Reopen in till (3)** | Managers and admin. Cashiers with the right: their own, within 30 minutes |
| The sale should not exist | **Void sale (4)** | Managers and admin |

**Fix payment:** choose how it was really paid **(1)**. For M-Pesa, type the code. Give a reason **(2)** and press **Save payment (3)**. The items and stock do not change.

![Fix payment](how-to/fixpay.png)

**Reopen in till:** give a reason and press **Reopen in till**. The old sale is cancelled and its items go back into the cart. Correct them, then **record the sale again**. If you stop halfway, the customer's purchase is not recorded.

**Void sale:** give a reason. The stock goes back and the money is taken off the day's sales.

## 8. Sell when the internet is off

- **On a branch laptop:** carry on as normal. Everything is sent when the internet returns.
- **On a phone or computer using the website:** you can sell for up to two hours. Keep Booklab open. When the internet returns, the waiting sales are sent. If a message still says sales are not yet sent, press **Send now**.

Do not sign out or clear the browser while sales are waiting.

# Stock

## 9. Which way to add stock

| Where the goods came from | Use |
|---|---|
| A supplier, with a delivery note or invoice | **Goods received**, number 10. It records the cost and what you owe |
| A supplier, but you only want to add the quantity | **Receive stock**, number 11. It records no cost and no debt |
| Another Booklab branch | **Transfer**, number 12 |
| Nowhere: the system's figure is wrong | **Correct the quantity**, number 13 |

Use only one of them for each delivery. Using two counts the goods twice.

## 10. Receive a supplier's delivery

Who can: admin and managers. Cashiers with the **Receive supplier deliveries** right.

1. Open **Suppliers & Purchasing → Goods received** and press **Receive goods**.
2. Choose the supplier **(1)** and the branch receiving the goods **(2)**. If the supplier is new, add them first: see the note below.
3. Type their delivery note and invoice numbers.
4. Type a product's name or code **(3)** and press Enter to add it. Do this for each product.
5. For each one, type the quantity **(4)** and what one costs **(5)**. If it came by the box or dozen, change **Unit**; the quantity and cost are then per box or dozen.
6. Compare **Total cost** with the supplier's invoice.
7. Press **Receive into stock (6)**, then **Post to stock**.

![Receive goods](how-to/grn.png)

The stock goes up at once, and the total is added to what you owe the supplier. **It cannot be edited after posting**, so check first. To finish later, press **Create draft**: nothing reaches stock until you open it and press **Post to stock**.

**New supplier:** open **Suppliers → New supplier** **on the website**, then press **Sync now** on the laptop. Suppliers cannot be added on a laptop.

## 11. Add stock quickly

Who can: everyone, for their own branch. The admin chooses the branch.

1. Open **Catalogue & Stock → Stock levels** and press **Receive stock**.
2. Search for the product **(1)** and tap it.
3. Type how many **pieces** arrived **(2)**, not boxes.
4. Press **Receive stock (3)**. Repeat for the next product.

![Receive stock](how-to/intake.png)

## 12. Transfer stock to another branch

Who can: the admin, from any branch. Managers, from their own branch.

**Do transfers on the website or on the Admin laptop.** A branch laptop does not show the button. It gets the new quantity at its next sync.

1. Open **Catalogue & Stock → Stock levels**.
2. Choose the branch **sending** the goods **(1)**. The button does not show while **All branches** is chosen.
3. Find the product **(2)** and press the two arrows at the end of its row **(5)**.

![Stock levels](how-to/stock.png)

4. Choose the branch receiving it **(1)**, type the number of pieces **(2)** and add a note if you wish.
5. Press **Transfer (3)**.

![Transfer](how-to/transfer.png)

The stock leaves one branch and joins the other at once; the other branch has nothing to confirm. Transfer one product at a time. Count the goods again when they arrive. If you sent the wrong number, transfer the difference back.

## 13. Correct one product's quantity

Who can: admin and managers. Cashiers with the **Change stock counts** right, up to 3 times a day for each product.

1. Count the product on the shelf.
2. Open **Catalogue & Stock → Stock levels** and find it.
3. Press the first button on its row, **(3)** in the Stock levels picture.
4. Type the **total you counted**, not the difference, and press **Save quantity**.

## 14. Count the whole branch

Who can: the same people as number 13. Count while the branch is closed. On a laptop, press **Sync now** first.

1. Open **Catalogue & Stock → Stock take** and choose the branch **(1)**.
2. Press **Download count sheet (2)**. It opens in Excel.
3. Type what you counted in the **Counted qty** column. Type **0** if there are none. A blank row is skipped.
4. Save it as **CSV**, not as an Excel workbook.
5. Press **Upload counted sheet (3)** and choose the file.
6. Read **Differences to apply**. Recount anything that looks wrong.
7. Press **Apply adjustments (4)**.

![Stock take](how-to/take.png)

The admin can press **Set a schedule** to be reminded weekly, monthly or every quarter.

## 15. See what needs re-ordering

Who can: admin and managers.

1. Open **Reports → Re-order report**.
2. Choose the branch **(1)**. Change **Low-stock threshold** if 5 is too low.
3. Press **PDF (2)** for a list to send to the supplier.

![Re-order report](how-to/reorder.png)

Before ordering, look at **Reports → Best sellers** too (number 34): a best seller marked **Out** should go on the order first.

## 16. See why a quantity changed

Who can: admin and managers.

1. Open **Catalogue & Stock → Stock history**.
2. Choose the branch and dates, then search for the product.
3. Each row shows the change, the reason and, where known, who made it: a sale, stock received, a count or a transfer.

# Customers

## 17. Add a customer

Who can: admin and managers. Cashiers with the **Add or edit customers** right.

1. Open **Customers & Invoicing → Customers** and press **New customer**.
2. Type the name, phone and payment terms.
3. If they already owed you before Booklab, type it under **Amount owed** with the date.
4. Press **Create customer**.

## 18. Make a quotation

1. Open **Customers & Invoicing → Quotations** and press **New quotation**.
2. Choose the customer, the branch and the price tier: retail, wholesale or school.
3. Add the products and quantities. VAT is off unless you tick it.
4. Press **Create quotation**.
5. Press **Download PDF**, or **Send** on a phone to share it by WhatsApp or email.

A quotation does not move stock.

### Turn an accepted quotation into an invoice

1. Open the quotation and press **Make invoice**. Any changes on the page are saved first.
2. A draft invoice opens with the same customer, branch, price tier, VAT and items, at the **prices quoted**. The quotation is marked **Accepted**.
3. If a price has changed since the quotation, a yellow note lists it. The quoted price stays; change the line if today's price should apply.
4. Check the invoice and press **Issue invoice** (number 19).

Once it has an invoice, the quotation shows **Open invoice INV-…** instead, so one quotation never gets two invoices. The invoice shows **From quotation QTN-…** with a link back. A declined quotation cannot be turned into an invoice: change its status first.

Make the invoice where the quotation was made: a quotation made on a branch laptop on that laptop, one made on the website on the website. The two cannot see each other's invoices.

## 19. Make an invoice

1. Open **Customers & Invoicing → Invoices** and press **New invoice**.
2. Choose the customer, branch, price tier and due date.
3. Choose a product **(1)**, then its quantity **(2)** and unit **(3)**.
4. Press **Add line (4)** for the next one. Choosing a product already on the invoice adds to its line.
5. Press **Create invoice**. Later changes are saved with **Save changes (5)**.
6. Press **Issue invoice** near the bottom of the page when it is final.

![Invoice](how-to/invoice.png)

From the list of invoices you can start a new one **(1)**, record a payment **(2)**, print the invoice **(3)** or the delivery note **(4)**, or cancel it **(5)**. Only a manager or the admin can cancel an issued invoice. A delivered one cannot be cancelled.

![List of invoices](how-to/invoices.png)

## 20. Deliver an invoice

Who can: admin and managers. Cashiers with the **Deliver invoices** right.

1. Open the invoice and press **Delivery note** to print it. The customer signs it.
2. When the goods go out, press **Confirm delivery (1)**.
3. Type who received them and press **Confirm delivery** again.

![Deliver and record payment](how-to/invoice-flow.png)

The stock goes down now, not when the invoice is made. If there is not enough stock, the delivery is refused: receive the goods first.

## 21. Record a customer's payment

Who can: admin and managers. Cashiers with the **Record customer payments** right.

1. Open the invoice and press **Record payment**, **(2)** in the picture above.
2. Type the amount **(1)**. A part payment leaves the rest owing.
3. Choose how it was paid **(2)** and type the M-Pesa code or cheque number **(3)**.
4. Press **Record payment (4)**.

![Record a payment](how-to/payment.png)

Check the amount first: there is no button to change a payment after saving it. If one is wrong, tell the admin.

## 22. Print a customer's statement

1. Open **Customers & Invoicing → Customers** and press the statement button on the customer's row.
2. Choose the dates **(1)**.
3. Press **Print statement (2)**.

![Customer statement](how-to/statement.png)

To record money not tied to one invoice, press **Record payment (3)** and leave **Against invoice** on **General payment on account**.

## 23. Answer a website request

Schools and offices order on the website: the catalogue at **booklabbookshop.co.ke/catalogue** lists every product (no prices), they add what they need or type their list, and send a request. Booklab answers with a quotation. Do this on the website; requests do not come to the laptops.

1. Open **Customers & Invoicing → Website requests** and open the one marked new.
2. Call the customer and agree the items, then press **Mark contacted**.
3. Choose the customer (or press **New customer … and quotation** to add the school from the request), the branch supplying it and the price tier (school by default).
4. Press **Make quotation for this customer**. A draft quotation opens with the items at that tier's prices, VAT off, and the request's details and typed list in the notes. Items with no price yet come in at 0: price them.
5. Add anything from the typed list, save, and send the quotation to the school (number 18).
6. When the school accepts, open the quotation and press **Make invoice** (number 18), then issue it as in number 19.

The request shows **Quoted** with a link to its quotation, and cannot be quoted twice. On the website, schools can search by title, author, code or ISBN, choose a category, or tick **In stock now only**.

# Products

**Products and prices are changed on the website only.** On a laptop, the same buttons say **on website**: **New product on website**, **Edit in grid on website**, and the pencil on each row. They open the website in a new tab; sign in there if asked. Laptops receive the change at their next sync.

## 24. Add a product

Who can: admin and managers. Cashiers with the **Add or edit products** right.

1. Search for it first, so it is not added twice.
2. Open **Catalogue & Stock → Products** and press **New product (3)**.
3. Type the name and choose the category. The code fills in by itself.
4. Set the VAT rate: printed books are usually 0, stationery 16.
5. Type the cost and retail price. Leave wholesale and school blank to charge the retail price. Prices round up when saved: see **How prices are rounded** under number 25.
6. Press **Create product**, then add its stock (number 9).

![Products](how-to/products.png)

For a long list, the admin can press **Import CSV (2)**, then **Download template** to get the right columns. To stop selling a product, the admin presses the archive button on its row. Its past sales are kept.

## 25. Change a price

**For every branch.** Who can: the admin.

1. Open **Products** and press the pencil on its row, **(4)** in the picture above.
2. Change the price and press **Save changes**. For many products at once, use **Edit in grid (1)**.

**For one branch only.** Who can: admin and managers, and cashiers with the **Change branch prices** right, who cannot go below the main price.

1. Open **Stock levels**, choose the branch and find the product.
2. Press the price tag, **(4)** in the Stock levels picture under number 12.
3. Type the price and press **Save price**. **Reset to catalogue** goes back to the main price.

A branch with its own price keeps it when the main price changes.

### How prices are rounded

Booklab rounds a price **up** when it is saved, whichever screen or upload saves it: the product form, **Edit in grid**, **Import CSV**, a branch price or a pack price. You do not need to round prices yourself.

| Price | Textbooks and story books | Every other product |
|---|---|---|
| Retail | With cents: up to the next 10 shillings. Whole: saved as typed. | The same |
| Wholesale | With cents: up to the next 10 shillings. Whole: saved as typed. | The same |
| School | **Always** up to the next 100 shillings. | With cents: up to the next shilling. Whole: saved as typed. |

Examples:

| Typed | Textbook or story book | Stationery and other products |
|---|---|---|
| Retail 264.48 | 270 | 270 |
| Retail 412 | 412 | 412 |
| School 264.48 | 300 | 265 |
| School 412 | 500 | 412 |
| School 15 | 100 | 15 |
| School 300 | 300 | 300 |

- The **category** decides which column applies, for the product's packs and branch prices too. Textbook and Story Book count however they are spelt (TEXTBOOK, Text Book, Story Books).
- On the product form, a line under each price shows what it will be saved as, for example *Will be saved as 300*.
- If you move a product into Textbook or Story Book, its school price goes up to the next 100 when you save. Its branch school prices follow the next time they are saved. Only the admin can make this change if it raises the price.
- A product with no school price charges schools its retail price. Give it a school price if schools should pay more.
- A pack with no school price of its own charges schools the lower of the school piece price times the number in the pack and the pack's retail price. Give the pack its own school price if schools should pay more.
- Cost prices are never rounded. Invoices, quotations and sales already made keep their prices.

## 26. Sell by the dozen or box

Who can: the admin.

1. Open **Products** and press the pencil on the product's row. Check that the retail price **(1)** is for one piece.
2. Under **Also sold by the pack**, press **Add a pack**.
3. Choose the pack **(2)**, type how many are in it **(3)** and its price **(4)**.
4. Press **Save changes**.

![Packs](how-to/product.png)

Stock is still counted in pieces: selling 1 bundle of 25 takes 25 off. If the pack name you need is missing, press **+** beside it.

# Admin

## 27. Add a person or reset a password

Who can: the admin, on the website.

1. Open **Administration → Users** and press **New user**.
2. Type their name, email and a short username **(1)**.
3. Choose the role **(2)** and their branch **(3)**.
4. Type a password of **at least 8 characters (4)** and press **Create user (5)**.

![New user](how-to/user.png)

- **To reset a password:** press the pencil on their row, type a **New password** and press **Save changes**.
- **When someone leaves:** press the pencil and untick **Account is active**. Their past sales stay.

Give each person their own account. On a branch laptop, the change works after its next sync.

## 28. Give someone a right

Who can: the admin, on the website.

1. Open **Administration → Permissions**.
2. Find the person's row and the right's column. Scroll sideways to see them all.
3. Tick the box **(1)** and choose how long it lasts, from **Until end of today** to **Until I turn it off**.

![Permissions](how-to/perm.png)

To take it back, untick the box. The person must refresh the page or open Booklab again. On a branch laptop, sync first.

These are what each role has before any change:

| Role | What they can do |
|---|---|
| Cashier | Sell, add stock, correct a quantity, raise their branch's prices, see customers, make quotations and invoices |
| Manager | All that, plus deliveries, payments, goods received, expenses, transfers, voids and reports for their branch |
| Admin | Everything, in every branch |

## 29. Cash up at the end of the day

Who can: admin and managers.

1. On a laptop, press **Sync now** first (number 35).
2. Open **Reports → Daily Z-report**. Choose the branch **(1)** and date **(2)**.
3. Count the cash in the drawer and take away the starting cash.
4. Compare it with **Expected cash**. That is cash sales, less the day's expenses recorded for the branch.
5. Compare the MPESA total with the shop's M-Pesa messages.
6. Press **PDF (3)** to keep a copy. Write down any difference the same day.

![Z-report](how-to/zreport.png)

Payments from customers on invoices are not in the expected cash. If one was paid in cash into the drawer, add it yourself.

## 30. Record an expense

Who can: admin and managers. Cashiers with the **Manage expenses** right.

1. Open **Catalogue & Stock → Expenses** and press **Record expense**.
2. Choose the branch and category **(1)**, type the amount **(2)** and say what it was for.
3. Press **Save expense (3)**.

![Record an expense](how-to/expense.png)

Check first: there is no button to change or delete an expense. It also lowers that day's **Expected cash**, even if it was paid from the bank, so allow for that when cashing up.

## 31. Pay a supplier

Who can: admin and managers.

1. Open **Suppliers & Purchasing → Suppliers**. The **We owe** column shows each balance.
2. Press the statement button on the supplier's row and compare it with the statement they sent you.
3. Press **Record payment**, type the amount, method and reference, and choose the delivery it pays for.

## 32. Run payroll

Who can: the admin, on the website.

1. Add each person once under **People & Payroll → Employees → New employee**, with their salary.
2. Each month, open **Payroll runs** and press **New payroll run**. Choose the month and press **Create draft**.
3. Check every payslip. If a salary changed, press **Recalculate**.
4. Press **Close payroll**. A closed payroll cannot be changed or deleted.

Before the first run, have your accountant check the tax rates under **Payroll settings**.

## 33. See who did what

Who can: the admin, on the website.

1. Open **Administration → Audit log**.
2. Choose the dates and, if you wish, the action, or search for a person's name.

Look every week for voids, discounts, price changes and sales below the set price.

## 34. Read the reports

Who can: admin and managers. All are under **Reports**, and each can be saved as a **PDF** or **CSV** for Excel.

| Report | What it tells you |
|---|---|
| **Daily Z-report** | One day's takings, by payment method and cashier |
| **Profit & Loss** | Sales, less the cost of the goods and expenses |
| **Sales report** | Every sale in a period, and how each branch did |
| **Stock report** | What each branch holds and what it is worth |
| **Best sellers** | Which products sell most, and how much stock of each is left |
| **Re-order report** | What has run out or is running low |
| **Balance sheet** | What the business owns, what it owes, and what is left (admin only, on the website) |

Profit is only right if each product's cost is right. **Products → Edit in grid** has a **No cost yet** box that lists those missing one.

### See the best sellers

The **Dashboard** shows this month's five best sellers. Press **Full report (1)** or **See all** for the whole list.

![Best sellers on the dashboard](how-to/best-sellers-card.png)

1. Open **Reports → Best sellers**.
2. Choose the branch and the dates **(1)**, or press a quick button **(2)**: **This month**, **Last 30 days**, **Last 90 days** or **This year**.
3. Under **Rank by (3)**, choose **Units sold** for what moves most, or **Sales value** for what brings in the most money.
4. Read the list. **Times sold** is how many sales a product was in. **On hand** is the stock left; **Out** in red means none.
5. Press **CSV (4)** for Excel or **PDF** to print or send. Either one holds the whole list, with the branch and dates in its name.

![Best sellers report](how-to/best-sellers.png)

It counts till sales and delivered invoices, after discounts, and leaves out voided sales. Invoice lines that are not a product, such as a service, are not given to any product; the report shows them on their own as service charges.

### See the balance sheet

Who can: admin only, on www.booklabbookshop.co.ke. A laptop holds only part of the records, so it does not show one.

1. Open **Reports → Balance sheet**. It shows the business as at now.
2. To see an earlier day, choose a date under **As at the end of (1)**, or press a quick button **(2)**: **End of last week**, **End of last month**, **End of last quarter** or **End of last year**. **Today** goes back to now.
3. Read the three cards at the top **(3)**: **Total assets**, **Total liabilities** and **Equity (net worth)**, which is assets less liabilities.
4. Read the statement below them:
   - **Stock at cost**: every branch's stock at what it cost. The table at the bottom splits it by branch. On an earlier day it is the stock held that day, at today's cost prices.
   - **Customers owe us**: opening balances plus what is left on invoices already delivered, less payments not tied to an invoice.
   - **Cash, M-Pesa and bank**: till sales and customer payments, less expenses and supplier payments. **How cash is worked out** shows each part.
   - **We owe suppliers**: opening balances plus posted deliveries, less payments.
   - **Customers paid in advance**: money paid on invoices not delivered yet, or more than a customer owed.
5. Press **CSV (4)** for Excel or **PDF** to print or send. The file is named with the day.

![Balance sheet as at the end of last month](how-to/balance-sheet.png)

Booklab has no opening cash figure and does not record bank deposits, loans, equipment, money the owner puts in or takes out, or VAT paid to KRA. All of these land in **Capital and other**, so read that line with care.

# Branch laptops

## 35. Sync a laptop

The laptop syncs by itself every minute when it has internet. To do it at once:

1. Press **Sync now (1)** at the top of any page.
2. Wait for **Synced**. The button shows when it last synced. A number on it is how many items are still waiting to be sent.

![Sync now](how-to/sync.png)

| Goes to the website | Comes to the laptop |
|---|---|
| Sales, stock changes, invoices, quotations, goods received, payments, expenses, customers | Products, prices, stock figures, people and their rights, customers, suppliers, this branch's website sales and expenses |

A branch laptop also shows its own branch's sales and expenses made on the website. They are marked **Web**, for example Web #59, and can be changed only on the website. Other branches' sales are not shown. The **Admin laptop** shows every branch's records.

Nothing is deleted after syncing: sales made on the laptop stay on it permanently, and the website keeps its own copy. Website sales go back 90 days from when the laptop first received them.

| Message | What to do |
|---|---|
| Could not reach the main system | Check the internet. Nothing is lost |
| The main system refused this laptop's sync token | Tell the admin: see number 37 |
| The main system did not accept everything | Send the admin a photo of the whole message |
| The sync has not finished after a minute | Restart the laptop. If it happens again, tell the admin |

## 36. Update a laptop

Laptops update themselves at night, at 03:20. If the laptop was off, it updates soon after it is next turned on. Leave it on and connected at least one night a week.

When Booklab says **A new version is ready**, finish the sale you are on and press **Update now**.

To update at once, open PowerShell as administrator on the laptop and run:

`C:\booklab\branch\update-branch.ps1`

Booklab cannot be used on that laptop for a few minutes while it updates.

## 37. Connect or replace a laptop

Who can: the admin, on the website.

1. Open **Administration → Branch sync**. It shows when each laptop last synced.
2. For a new laptop, press **Issue token (1)** and choose the branch. The token is shown **once**, so copy it at once. The person installing Booklab needs it. Do not share it in a group chat.
3. If a laptop is lost or stolen, press **Revoke (2)** on its row. It stops syncing at once.

![Branch sync](how-to/tokens.png)

Never reset or wipe a laptop that shows items waiting: those sales exist only on that laptop.

# If something is not working

| What you see | Likely reason | What to do |
|---|---|---|
| A button or page is missing | Your account does not have the right | Ask the admin: number 28 |
| The transfer button is missing | **All branches** is chosen, the product has no stock, you are a cashier, or you are on a branch laptop | Use the website and choose the sending branch: number 12 |
| A new price does not show on a laptop | It has not synced, or the branch has its own price | Press **Sync now**, then see number 25 |
| A new feature is missing on one computer | It still has the old version open | Press **Update now** or refresh the page |
| Stock is too high after a delivery | It was entered twice, for example under numbers 10 and 11 | Look at the stock history (16), then correct it (13) |
| A sale is missing on the website | The laptop has not sent it yet | Press **Sync now** on that laptop |
| Stock went down but there is no sale at the till | An invoice was delivered or stock was transferred | Look at the stock history: number 16 |

If you still need help, send the admin a photo of the whole screen, with the time and the branch.
