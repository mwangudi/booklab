import { useLocation } from 'react-router-dom';
import { syncedWhen, useCoverage, useLaptop } from '../lib/laptop';

/** Pages listing sales, documents, payments, expenses or stock history, and the figures made from them. */
const RECORDS = /^\/(dashboard|sales|invoices|quotations|customers(\/[^/]+\/statement)?|suppliers(\/[^/]+\/statement)?|goods-receipts|expenses|stock\/movements|reports\/(pnl|sales|stock|zreport))$/;
/** Of those, the ones a branch laptop fills with its branch's website sales and expenses. */
const WITH_BRANCH = /^\/(dashboard|sales|expenses|reports\/(pnl|sales|zreport))$/;
/** Pages whose records never come down to any laptop. */
const NEVER_HERE = /^\/(requests|payroll|people\/employees|settings\/audit)$/;

/** On a laptop, says when a page does not show what the website shows. */
export function LaptopNotice() {
  const { pathname } = useLocation();
  const laptop = useLaptop();
  const coverage = useCoverage();
  if (!laptop || !coverage) return null;
  const { holds, recordsAt, recordsFrom, leftOut } = coverage;

  let text: string | null = null;
  if (NEVER_HERE.test(pathname)) text = 'This page shows only what was recorded on this laptop. See www.booklabbookshop.co.ke for everything.';
  else if (RECORDS.test(pathname)) {
    const missed = leftOut > 0 ? ` ${leftOut} record${leftOut === 1 ? '' : 's'} could not be copied here yet, so totals may differ from the website.` : '';
    if (holds === 'branch' && WITH_BRANCH.test(pathname)) {
      const since = recordsFrom ? ` since ${syncedWhen(recordsFrom).split(',')[0]}` : '';
      const asOf = recordsAt ? `, as of ${syncedWhen(recordsAt)}` : '';
      text = `Includes this branch's website sales and expenses${since}${asOf}. They can be viewed here and changed only on the website.${missed}`;
    } else if (holds === 'own' || holds === 'branch') text = `${holds === 'own' ? 'Sales and other records' : 'Records'} here are only those made on this laptop. See www.booklabbookshop.co.ke for everything.`;
    else if (holds === 'loading') text = 'Records from the website and the other branches are still coming down, so figures here are not complete yet.';
    else {
      text = `Figures here are for every branch${recordsAt ? `, as of ${syncedWhen(recordsAt)}` : ''}. Records made on the website or at another branch can be viewed here and changed only on the website.`;
      text += missed;
    }
  }
  if (!text) return null;
  return (
    <p data-laptop-notice className="mb-4 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
      {text}
    </p>
  );
}
