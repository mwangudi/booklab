import { useLocation } from 'react-router-dom';
import { syncedWhen, useCoverage, useLaptop } from '../lib/laptop';

/** Pages listing sales, documents, payments, expenses or stock history, and the figures made from them. */
const RECORDS = /^\/(dashboard|sales|invoices|quotations|customers(\/[^/]+\/statement)?|suppliers(\/[^/]+\/statement)?|goods-receipts|expenses|stock\/movements|reports\/(pnl|sales|stock|zreport))$/;
/** Pages whose records never come down to any laptop. */
const NEVER_HERE = /^\/(requests|payroll|people\/employees|settings\/audit)$/;

/** On a laptop, says when a page does not show what the website shows. */
export function LaptopNotice() {
  const { pathname } = useLocation();
  const laptop = useLaptop();
  const coverage = useCoverage();
  if (!laptop || !coverage) return null;
  const { holds, recordsAt, leftOut } = coverage;

  let text: string | null = null;
  if (NEVER_HERE.test(pathname)) text = 'This page shows only what was recorded on this laptop. See www.booklabbookshop.co.ke for everything.';
  else if (RECORDS.test(pathname)) {
    if (holds === 'own') text = 'Sales and other records here are only those made on this laptop. See www.booklabbookshop.co.ke for everything.';
    else if (holds === 'loading') text = 'Records from the website and the other branches are still coming down, so figures here are not complete yet.';
    else {
      text = `Figures here are for every branch${recordsAt ? `, as of ${syncedWhen(recordsAt)}` : ''}. Records made on the website or at another branch can be viewed here and changed only on the website.`;
      if (leftOut > 0) text += ` ${leftOut} record${leftOut === 1 ? '' : 's'} could not be copied here yet, so totals may differ from the website.`;
    }
  }
  if (!text) return null;
  return (
    <p data-laptop-notice className="mb-4 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
      {text}
    </p>
  );
}
