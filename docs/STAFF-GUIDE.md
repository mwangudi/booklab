# Booklab staff guide

**Version 1.8, 29 December 2026**

How to use Booklab day to day. Sign in at **www.booklabbookshop.co.ke/login** with your own username and password.

If you do not see a page or button described here, your account does not have that right. Ask the admin.

## Selling at the till

1. Open **Point of Sale** and search by name, code or ISBN. Products in stock are listed first.
2. Tap a product to add it. Change the quantity in the cart.
3. If the product is also sold by the dozen, box or bundle, choose that on its cart line. Stock goes down by the right number of pieces.
4. Choose how the customer is paying. For M-Pesa, the customer pays first; then type the 10-character code from their M-Pesa message.
5. Press **Complete sale**, check the total, then **Yes, record sale**.

### Giving a discount

Beside **Discount**, choose **%** or **KES**, then type the number. For example, on a sale of KES 1,000, 5% and KES 50 are the same discount. The till shows both before you record the sale, and remembers which one you last used.

- A cashier can give up to 10% of the sale. More than that needs the **Discount past the cap** right.
- Type the reason, so the admin can see later why it was given. The till does not insist on one.

### Selling below the set price

Every product has a set price. Anyone can type a higher price on a cart line. Going lower needs the **Sell below the set price** right:

- The **admin** always has it.
- **Managers and cashiers** have it only if the admin grants it.

When a price is lower, the till shows the set price and warns you before recording. The sale goes into the audit log with the product, the set price and the price charged. A price of zero is never accepted, and a product with no set price cannot be sold until it has one.

The **Change branch prices** right is separate: it changes the set price itself. A manager can lower a branch's price with it; a cashier can too, but not below the main price list.

### If the internet goes off

- **On a branch laptop**, carry on as normal. It sends everything when the internet returns.
- **On a phone or computer using the website**, the till keeps selling for up to two hours, then asks you to reconnect. Keep it open until the waiting sales have been sent.

## Correcting a sale

Open **Sales** and choose the sale.

| What went wrong | What to do | Who can |
|---|---|---|
| Cash and M-Pesa mixed up | **Fix payment** | Cashiers: their own sales from the same day. Managers and admin: any |
| Item missed or wrong quantity | **Reopen in till**, correct it, record it again | Managers and admin. Cashiers with the right: their own, within 30 minutes |
| The sale should not exist | **Void**, with a reason. The stock goes back | Managers and admin |

## Quotations, invoices and payments

- **Quotation:** a price offer. It does not move stock. VAT is off unless you tick it. When the customer accepts, press **Make invoice** on it: the invoice keeps the quoted prices. Do it where the quotation was made (laptop or website).
- **Invoice:** saved as a draft, then issued, then delivered. Stock goes down on delivery.
- **Adding an item twice:** pick the product again and it joins the line already there. If that line is by the bundle or dozen, one more bundle or dozen is added; press the button under the line if you meant single pieces.
- **Payment:** open the invoice and press **Record payment**. Type what was received; the invoice shows what is still owed.
- **Customer statement:** open the customer to see everything invoiced, paid and owed.

Cashiers cannot go below the set price on invoices and quotations either, unless they have the right above.

## Stock

- **Goods received** (Suppliers & Purchasing): type each product, its quantity and its cost, then **Receive into stock**. This updates stock and cost together.
- **Stock take:** download the count sheet, fill in what you counted, upload it, check the differences and confirm.
- **Stock levels** shows what each branch has.

## Branch laptops

- The laptop syncs by itself every minute when it has internet. **Sync now**, at the top, does it at once, and shows when it last synced and what is waiting.
- **Prices round up when saved.** Retail and wholesale with cents go up to the next 10 shillings. School prices of textbooks and story books always go up to the next 100; other products' school prices with cents go up to the next shilling. Whole prices are saved as typed, apart from textbook and story-book school prices. The how-to guide (number 25) has examples.
- **Products and prices are changed on the website only.** On a laptop, the buttons marked **on website** open the right page there. The laptop receives the change at its next sync.
- **Suppliers are added on the website only**, and stock is transferred between branches there, or on the Admin laptop.
- Sales, stock takes, goods received, invoices, payments and customers entered on the laptop go to the website.
- A branch laptop also shows its own branch's sales and expenses made on the website. The **Admin laptop** shows every branch's records.
- Records made elsewhere can be viewed on a laptop but changed only on the website. Website sales show as "Web #59".
- Leave the laptop on and connected overnight at least once a week, so it can update itself.

## For the admin

### Giving someone a right

1. Open **Administration → Permissions**.
2. Find the person and tick the box under the right, for example **Sell below the set price**.
3. Choose how long it lasts: until the end of the day, a number of days, or until you turn it off.

It works from the next time that person opens or refreshes the app with internet. On a branch laptop, the laptop must sync first. To take it back, click the box again or the word **exception** under it.

### Each day

- Print the **Daily Z-report** for each branch and compare it with the cash in the drawer and the M-Pesa messages.
- Check that each branch laptop has synced today: **Administration → Branch sync**.

### Each week

- Look through **Administration → Audit log** for voids, discounts, price changes and "below set price" sales. One marked `withoutPermission` was sold offline, and the person signed in when it was sent does not have the right: ask about it.
- On the **Dashboard**, follow up unpaid invoices and drafts that were never issued.
- Open **Reports → Best sellers** and re-order any best seller that is running out.
- At each month's end, open **Reports → Balance sheet**, press **End of last month** and keep the PDF.

## What changed

| Version | Date | Changes |
|---|---|---|
| 1.6 | 28 Dec 2026 | **Make invoice** on a quotation: a draft invoice with the same items at the quoted prices |
| 1.7 | 29 Dec 2026 | **Price rounding**: retail and wholesale with cents up to the next 10 (whole prices stay as typed); **school** prices of textbooks and story books up to the next 100 (other products: cents up to the next shilling) |
| 1.8 | 29 Dec 2026 | Website catalogue shows **every product**; a website request gets **Make quotation**, then **Make invoice** on the quotation when the school accepts |
| 1.5 | 25 Dec 2026 | Admins: **Reports → Balance sheet**, as at today or the end of any earlier day. Download as CSV or PDF |
| 1.4 | 24 Dec 2026 | **Reports → Best sellers**, with a top-5 card on the Dashboard. Download as CSV or PDF |
| 1.3 | 22 Dec 2026 | Product buttons on a laptop open the website: New product, Edit, Edit in grid |
| 1.2 | 20 Dec 2026 | Branch laptops show their branch's website sales. Transfers and new suppliers: on the website, not on a branch laptop |
| 1.1 | 20 Dec 2026 | The same item joins its line on invoices and quotations, also by the bundle or dozen. Save button under the items too |
| 1.0 | 17 Dec 2026 | Discount as % or KES. Selling below the set price, for the admin and anyone they choose. Admin laptop shows every branch's records |
| Before 1.0 | 16 Dec 2026 | **Sync now** button. Customers added on a laptop reach the website. Products and prices changed on the website only. Faster stock pages |
| | 15 Dec 2026 | Selling by the dozen, box or bundle. Your own units of measure. VAT on quotations |
| | 12 Dec 2026 | Delivery notes numbered DLV |
| | 5 Dec 2026 | Fix payment, Reopen in till, Record payment on invoices, quicker goods received |

The full list is in the [changelog](../CHANGELOG.md).
