import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { Unit } from '../lib/units';
import { Alert, Button, FormField, Input, Modal } from './ui';

/** Add a unit of measure, or rename `unit` when one is given. */
export function UnitModal({ open, unit, products = 0, onClose, onSaved }: {
  open: boolean;
  unit?: Unit | null;
  /** How many products a rename will change. */
  products?: number;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(unit?.name ?? '');
    setError(null);
  }, [open, unit]);

  const save = async () => {
    if (saving) return;
    if (!name.trim()) return setError('Enter the name of the unit.');
    setError(null);
    setSaving(true);
    try {
      const saved = unit
        ? await api.patch<Unit>(`/api/units/${unit.id}`, { name })
        : await api.post<Unit>('/api/units', { name });
      onSaved(saved.name);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the unit.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={unit ? 'Rename unit' : 'Add a unit of measure'}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={save} loading={saving}>
            <Save className="h-4 w-4" /> {unit ? 'Rename' : 'Add unit'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="red">{error}</Alert>}
        <FormField label="Name *" hint="As it should print on invoices, e.g. Tray, Pad, Gross, Tube.">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                save();
              }
            }}
            maxLength={40}
            autoFocus
          />
        </FormField>
        {unit && products > 0 && (
          <Alert tone="amber">
            {products === 1 ? '1 product' : `${products.toLocaleString()} products`} sold in {unit.name} will change to the new name.
            Invoices already raised keep the old one.
          </Alert>
        )}
      </div>
    </Modal>
  );
}
