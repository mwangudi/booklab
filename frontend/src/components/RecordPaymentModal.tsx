import { useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { money, today } from '../lib/format';
import { PAYMENT_CHANNELS, titleCase } from '../lib/categories';
import { Alert, Button, FormField, Input, Modal } from './ui';
import { Select2 } from './Select2';

/** The invoice a payment is taken against: enough to show what is owed and post it. */
export interface PayableInvoice {
  id: number;
  number: string;
  customerId: number;
  customerName?: string;
  total: number;
  balance: number;
}

/**
 * Take a payment against one invoice. The amount starts at what is still owed; the
 * server refuses more than that, and marks the invoice paid once it is covered.
 */
export function RecordPaymentModal({ invoice, onClose, onSaved }: { invoice: PayableInvoice | null; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState('');
  const [paidAt, setPaidAt] = useState(today());
  const [method, setMethod] = useState('BANK_TRANSFER');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!invoice) return;
    setAmount(invoice.balance > 0 ? invoice.balance.toFixed(2) : '');
    setPaidAt(today());
    setMethod('BANK_TRANSFER');
    setReference('');
    setError(null);
  }, [invoice]);

  const save = async () => {
    if (!invoice) return;
    const value = Number(amount);
    if (!(value > 0)) return setError('Enter the amount received.');
    if (value > invoice.balance + 0.01) return setError(`Only ${money(invoice.balance)} is left on this invoice.`);
    setSaving(true);
    setError(null);
    try {
      await api.post('/api/invoices/payments', {
        customerId: invoice.customerId,
        invoiceId: invoice.id,
        amount: value,
        paidAt,
        method,
        reference: reference.trim() || null,
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record the payment.');
    } finally {
      setSaving(false);
    }
  };

  const settles = invoice != null && Number(amount) + 0.01 >= invoice.balance;

  return (
    <Modal
      open={!!invoice}
      onClose={onClose}
      title={invoice ? `Record payment — ${invoice.number}` : ''}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving}>
            <Wallet className="h-4 w-4" /> Record payment
          </Button>
        </>
      }
    >
      {invoice && (
        <div className="space-y-4">
          <Alert tone="blue">
            {invoice.customerName ? <>{invoice.customerName} · </> : null}
            Invoice total {money(invoice.total)}, still owed <b>{money(invoice.balance)}</b>.
            {settles ? ' This payment settles it, so it will be marked paid.' : ' A part payment leaves the rest owing.'}
          </Alert>
          {error && <Alert tone="red">{error}</Alert>}
          <div className="grid sm:grid-cols-2 gap-4">
            <FormField label="Amount received">
              <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="font-mono" autoFocus />
            </FormField>
            <FormField label="Date received">
              <Input type="date" value={paidAt} max={today()} onChange={(e) => setPaidAt(e.target.value)} />
            </FormField>
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            <FormField label="Paid by">
              <Select2
                value={method}
                onChange={setMethod}
                options={PAYMENT_CHANNELS.map((m) => ({ value: m, label: titleCase(m.replace('_', ' ')) }))}
                searchable={false}
              />
            </FormField>
            <FormField label="Reference" hint="Cheque no., M-Pesa or bank reference.">
              <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} className="font-mono" />
            </FormField>
          </div>
        </div>
      )}
    </Modal>
  );
}
