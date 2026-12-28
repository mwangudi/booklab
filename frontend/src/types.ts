// API response shapes. Decimal columns arrive as strings over JSON, so numeric
// money/price fields are typed `number | string` and coerced with `num()`.

import type { CustomerType, ExpenseCategory, InvoiceStatus, PaymentChannel, PaymentMethod, PriceTier, Role } from './lib/categories';

export type Money = number | string;

export interface Branch {
  id: number;
  name: string;
  /** Short code used in goods receipt numbers (GRN-KAP-0007) and in invoices raised on this branch's laptop (INV-2026-KAP-0007). */
  code: string;
  location: string;
  createdAt?: string;
  uuid?: string;
}

/** A pack a product is also sold in, besides its own unit. A price left null is worked out (lib/packs.ts). */
export interface Pack {
  unit: string;
  size: number;
  price: Money | null;
  priceWholesale: Money | null;
  priceSchool: Money | null;
}

export interface Book {
  id: number;
  title: string;
  author: string | null;
  isbn: string | null;
  sku: string;
  category: string | null;
  /** Selling unit — Piece, Dozen, Ream, Carton, Metre, Litre… */
  unit: string;
  /** VAT percentage applied when invoicing; printed books are commonly zero-rated. */
  vatRate: Money;
  unitPrice: Money;
  priceWholesale: Money | null;
  priceSchool: Money | null;
  costPrice: Money;
  /** Present only on products also sold by the pack. */
  packs?: Pack[];
  /** Set when the product has been archived (soft-deleted). */
  deletedAt?: string | null;
  /** Set when this product was merged into another as a duplicate (it is then archived). */
  mergedIntoId?: number | null;
  /** The product it was merged into, sent with the archived list. */
  mergedInto?: { id: number; sku: string; title: string } | null;
  createdAt?: string;
  uuid?: string;
}

export interface AuditEntry {
  id: number;
  createdAt: string;
  user: string;
  email: string | null;
  role: string | null;
  entity: string;
  entityId: number | null;
  action: string;
  branchId: number | null;
  ip: string | null;
  details: string | null;
}

export type EmploymentType = 'PERMANENT' | 'CONTRACT' | 'CASUAL' | 'INTERN';

export interface Employee {
  id: number;
  staffNo: string;
  firstName: string;
  lastName: string;
  nationalId: string | null;
  kraPin: string | null;
  nssfNo: string | null;
  shifNo: string | null;
  phone: string | null;
  email: string | null;
  jobTitle: string | null;
  employmentType: EmploymentType;
  branchId: number | null;
  userId: number | null;
  basicSalary: Money;
  houseAllowance: Money;
  transportAllowance: Money;
  otherAllowance: Money;
  otherDeductions: Money;
  bankName: string | null;
  bankAccount: string | null;
  hiredAt: string | null;
  active: boolean;
  deletedAt: string | null;
  branch?: { name: string } | null;
  user?: { id: number; name: string; email: string } | null;
}

export interface PayrollRun {
  id: number;
  /** Short random code used in this record's page address, e.g. XR56LK. */
  ref?: string | null;
  year: number;
  month: number;
  status: 'DRAFT' | 'CLOSED';
  note: string | null;
  grossTotal: Money;
  deductionsTotal: Money;
  netTotal: Money;
  employerTotal: Money;
  closedAt: string | null;
  createdAt: string;
  _count?: { payslips: number };
  payslips?: Payslip[];
}

export interface Payslip {
  id: number;
  runId: number;
  employeeId: number;
  branchId: number | null;
  basicSalary: Money;
  allowances: Money;
  grossPay: Money;
  nssf: Money;
  shif: Money;
  housingLevy: Money;
  taxablePay: Money;
  paye: Money;
  otherDeductions: Money;
  totalDeductions: Money;
  netPay: Money;
  employerNssf: Money;
  employerHousingLevy: Money;
  employee?: {
    staffNo: string;
    firstName: string;
    lastName: string;
    jobTitle: string | null;
    branch?: { name: string } | null;
  };
}

export interface PayeBand {
  upTo: number | null;
  rate: number;
}

export interface Customer {
  id: number;
  /** Short random code used in this record's page address, e.g. XR56LK. */
  ref?: string | null;
  name: string;
  type: CustomerType;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  kraPin: string | null;
  notes: string | null;
  chargeVat: boolean;
  vatMode: 'EXCLUSIVE' | 'INCLUSIVE';
  openingBalance: Money;
  openingBalanceDate: string | null;
  paymentTermsDays: number;
  active: boolean;
  deletedAt: string | null;
  _count?: { invoices: number };
}

export interface CustomerBalance {
  id: number;
  /** Short random code used in this record's page address, e.g. XR56LK. */
  ref?: string | null;
  name: string;
  type: CustomerType;
  phone: string | null;
  contactPerson: string | null;
  invoices: number;
  invoiced: number;
  received: number;
  balance: number;
}

export interface InvoiceItem {
  id?: number;
  bookId: number | null;
  description: string;
  unit: string;
  /** How many of the product's own unit one of `unit` is. */
  packSize?: number;
  quantity: Money;
  unitPrice: Money;
  vatRate: Money;
  netAmount: Money;
  vatAmount: Money;
  total: Money;
  /** How much of the quantity has already left the shelf (delivered invoices stay open). */
  deliveredQty?: Money;
  sortOrder?: number;
}

export interface Invoice {
  id: number;
  number: string;
  /** Short random code used in the invoice's address, e.g. XR56LK. */
  ref?: string | null;
  deliveryNoteNo: string | null;
  customerId: number;
  branchId: number | null;
  status: InvoiceStatus;
  priceTier: PriceTier;
  issueDate: string;
  dueDate: string | null;
  deliveredAt: string | null;
  receivedBy: string | null;
  receivedIdNo: string | null;
  receivedDesignation: string | null;
  notes: string | null;
  chargeVat: boolean;
  vatMode: 'EXCLUSIVE' | 'INCLUSIVE';
  subtotal: Money;
  vatTotal: Money;
  total: Money;
  saleId: number | null;
  customer?: Customer;
  branch?: { id?: number; name: string; location?: string } | null;
  items?: InvoiceItem[];
  _count?: { items: number };
  updatedAt?: string;
  /** Received against this invoice so far (reversed payments excluded). */
  paid?: number;
  /** Still owed: nothing on a draft or a cancelled invoice. */
  balance?: number;
  /** The quotation it was made from, if any. */
  quotation?: { id: number; ref?: string | null; number: string; deletedAt?: string | null } | null;
  payments?: Array<{ id: number; amount: Money; paidAt: string; method: string; reference: string | null; note: string | null }>;
}

export type QuotationStatus = 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED';

/** A price offer to a customer, made on its own (not from an invoice). */
export interface Quotation {
  id: number;
  number: string;
  ref?: string | null;
  customerId: number;
  branchId: number | null;
  status: QuotationStatus;
  priceTier: PriceTier;
  issueDate: string;
  /** Days the prices hold from the issue date. */
  validDays: number;
  /** For the shop's records; not printed. */
  notes: string | null;
  chargeVat: boolean;
  vatMode: 'EXCLUSIVE' | 'INCLUSIVE';
  subtotal: Money;
  vatTotal: Money;
  total: Money;
  customer?: Customer;
  branch?: { id?: number; name: string; location?: string } | null;
  items?: InvoiceItem[];
  /** The invoice made from it (Make invoice), if one is standing. */
  invoices?: Array<{ id: number; ref?: string | null; number: string; status: InvoiceStatus }>;
  _count?: { items: number };
}

export interface CustomerPayment {
  id: number;
  customerId: number;
  invoiceId: number | null;
  amount: Money;
  paidAt: string;
  method: PaymentChannel;
  reference: string | null;
  note: string | null;
  customer?: { name: string };
  invoice?: { number: string } | null;
}

export interface Statement {
  customer: Customer;
  period: { from: string; to: string };
  openingBalance: number;
  closingBalance: number;
  amountDue: number;
  ageing: { current: number; d1_30: number; d31_60: number; d61_90: number; over90: number };
  rows: Array<{ date: string; kind: 'INVOICE' | 'PAYMENT'; label: string; amount: number; balance: number }>;
  totals: { invoiced: number; received: number };
}

export interface Supplier {
  id: number;
  /** Short random code used in this record's page address, e.g. XR56LK. */
  ref?: string | null;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  kraPin: string | null;
  notes: string | null;
  openingBalance: Money;
  openingBalanceDate: string | null;
  paymentTermsDays: number;
  active: boolean;
  deletedAt: string | null;
  _count?: { receipts: number };
}

export interface SupplierBalance {
  id: number;
  name: string;
  phone: string | null;
  contactPerson: string | null;
  receipts: number;
  billed: number;
  paid: number;
  balance: number;
}

export interface GoodsReceiptItem {
  id?: number;
  bookId: number;
  description: string;
  unit: string;
  /** How many of the product's own unit one of `unit` is. */
  packSize?: number;
  quantity: number;
  unitCost: Money;
  total: Money;
  book?: { sku: string; title: string; unit: string };
}

export interface GoodsReceipt {
  id: number;
  /** Short random code used in this record's page address, e.g. XR56LK. */
  ref?: string | null;
  number: string;
  supplierId: number;
  branchId: number;
  deliveryNoteNo: string | null;
  invoiceNo: string | null;
  receivedAt: string;
  status: 'DRAFT' | 'POSTED';
  notes: string | null;
  totalCost: Money;
  postedAt: string | null;
  supplier?: Supplier;
  branch?: { id?: number; name: string };
  items?: GoodsReceiptItem[];
  _count?: { items: number };
}

export interface SupplierStatement {
  supplier: Supplier;
  period: { from: string; to: string };
  openingBalance: number;
  closingBalance: number;
  amountDue: number;
  ageing: { current: number; d1_30: number; d31_60: number; d61_90: number; over90: number };
  rows: Array<{ date: string; kind: 'BILL' | 'PAYMENT'; label: string; amount: number; balance: number }>;
  totals: { billed: number; paid: number };
}

export type StockTakeFrequency = 'WEEKLY' | 'MONTHLY' | 'QUARTERLY';

/** A branch's stock take schedule and how it stands today (GET /api/stock/take-schedules). */
export interface StockTakeScheduleRow {
  branchId: number;
  branchName: string;
  frequency: StockTakeFrequency | null;
  nextDue: string | null;
  active: boolean;
  lastDoneAt: string | null;
  lastDoneBy: string | null;
  status: 'scheduled' | 'due' | 'overdue' | 'off';
  /** Negative when overdue. */
  daysUntilDue: number | null;
}

export interface StockTakeRow {
  bookId: number;
  sku: string;
  title: string;
  unit: string;
  category: string;
  onHand: number;
}

export interface PayrollSettings {
  id: number;
  payeBands: PayeBand[];
  personalRelief: number;
  insuranceRelief: number;
  nssfTier1Limit: number;
  nssfTier2Limit: number;
  nssfRate: number;
  shifRate: number;
  shifMinimum: number;
  housingLevyRate: number;
}

export interface Stock {
  id: number;
  branchId: number;
  bookId: number;
  quantity: number;
  /** Optional per-branch prices; when null the catalogue value on the book applies. */
  price: Money | null;
  priceWholesale?: Money | null;
  priceSchool?: Money | null;
  costPrice?: Money | null;
  /** Units sold at this branch in the recent window; used to rank the till catalogue. */
  sold?: number;
  /** Quantity corrections the signed-in user has already made to this product today. */
  adjustedToday?: number;
  book: Book;
}

/** One page of the Stock levels table (GET /api/stock/page). */
export interface StockPageData {
  /** The branch the rows belong to. */
  branchId: number | 'all';
  rows: Stock[];
  total: number;
  /** Rows before any search or filter. */
  base: number;
  /** Over every product at the branch, whatever the filters. */
  totals: { units: number; retail: number; cost: number; low: number; out: number };
  categories: string[];
}

export interface BranchValuation {
  branchId: number;
  name: string;
  skuCount: number;
  units: number;
  retailValue: number;
  costValue: number;
  lowCount: number;
  outCount: number;
}

export interface StockValuation {
  totals: Omit<BranchValuation, 'branchId' | 'name'>;
  branches: BranchValuation[];
}

export interface SaleItem {
  id: number;
  bookId: number;
  quantity: number;
  unitPrice: Money;
  costPrice: Money;
  /** Sold by the pack: quantity still counts pieces (see soldAs in lib/packs.ts). */
  packUnit?: string | null;
  packSize?: number;
  packPrice?: Money | null;
  book?: Book;
}

export interface Sale {
  id: number;
  branchId: number;
  userId: number;
  total: Money;
  subtotal?: Money;
  discount?: Money;
  discountReason?: string | null;
  paymentMethod: PaymentMethod;
  priceTier?: PriceTier;
  mpesaRef: string | null;
  voidedAt?: string | null;
  voidReason?: string | null;
  voidedBy?: { id: number; name: string } | null;
  reprintCount?: number;
  createdAt: string;
  branch?: Branch;
  user?: { id: number; name: string };
  items: SaleItem[];
}

export type StockMoveType = 'INTAKE' | 'ADJUST' | 'SALE' | 'VOID' | 'TRANSFER_IN' | 'TRANSFER_OUT';

export interface StockMovement {
  id: number;
  createdAt: string;
  branch: string;
  title: string;
  sku: string;
  delta: number;
  type: StockMoveType;
  note: string | null;
  user: string;
}

export interface Expense {
  id: number;
  branchId: number | null;
  category: ExpenseCategory;
  description: string | null;
  amount: Money;
  incurredAt: string;
  branch?: Branch | null;
}

export interface TodayByBranch {
  branchId: number;
  name: string;
  txn: number;
  net: number;
}

export interface PnlReport {
  summary: {
    revenue: number;
    cogs: number;
    grossProfit: number;
    grossMargin: number;
    expenses: number;
    netProfit: number;
    netMargin: number;
  };
  byBranch: Array<{ branchId: number | null; name: string; revenue: number; cogs: number; expenses: number; grossProfit: number; netProfit: number }>;
  byCategory: Array<{ category: string; amount: number }>;
}

export interface SalesReport {
  summary: { revenue: number; txns: number; itemsSold: number; avgBasket: number };
  byBranch: Array<{ branchId: number; name: string; txns: number; revenue: number }>;
  rows: Array<{ id: number; date: string; branch: string; cashier: string; payment: string; items: number; total: number }>;
}

export interface StockReport {
  summary: { skuCount: number; units: number; retailValue: number; costValue: number };
  rows: Array<{ branch: string; title: string; sku: string; quantity: number; unitPrice: number; value: number; status: string }>;
}

export interface ZReport {
  date: string;
  branch: string | null;
  summary: {
    revenue: number;
    cogs: number;
    grossProfit: number;
    txns: number;
    itemsSold: number;
    avgBasket: number;
    discounts: number;
    voidedCount: number;
    voidedAmount: number;
    expenses: number;
    expectedCash: number;
  };
  byMethod: Array<{ method: string; txns: number; amount: number }>;
  byCashier: Array<{ name: string; txns: number; amount: number }>;
  voids: Array<{ id: number; total: number; reason: string | null; by: string; at: string | null }>;
}

export interface TopSellersReport {
  sort: 'qty' | 'revenue';
  summary: { products: number; units: number; revenue: number; profit: number; txns: number; otherCharges: number };
  byCategory: Array<{ category: string; products: number; qty: number; revenue: number }>;
  rows: Array<{
    rank: number;
    bookId: number;
    title: string;
    sku: string;
    category: string;
    unit: string;
    qty: number;
    salesCount: number;
    revenue: number;
    profit: number;
    margin: number;
    onHand: number;
  }>;
}

export interface LowStockReport {
  threshold: number;
  summary: { skuCount: number; outCount: number; lowCount: number; reorderCost: number };
  rows: Array<{
    branch: string;
    title: string;
    sku: string;
    category: string;
    quantity: number;
    unitPrice: number;
    costPrice: number;
    suggestedOrder: number;
    status: string;
  }>;
}

export interface User {
  id: number;
  email: string;
  username?: string | null;
  name: string;
  role: Role;
  active?: boolean;
  branchId: number | null;
  branch?: { name: string } | null;
  branchName?: string | null;
}

export interface LoginResponse {
  token: string;
  user: {
    id: number;
    email: string;
    name: string;
    role: Role;
    branchId: number | null;
    branchName: string | null;
  };
}

export interface BalanceSheet {
  asAt: string;
  /** True when worked out as at now, not the end of an earlier day. */
  today: boolean;
  assets: { stock: number; stockByBranch: Array<{ branchId: number; name: string; value: number }>; receivables: number; debtors: number; supplierAdvances: number; cash: number; total: number };
  liabilities: { payables: number; creditors: number; customerCredit: number; total: number };
  equity: { profitToDate: number; other: number; total: number };
  cashIn: { sales: number; customerPayments: number; settledInvoices: number };
  cashOut: { expenses: number; supplierPayments: number };
  profit: { revenue: number; cogs: number; expenses: number };
}
