import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/useApi';
import { useAuth } from '../lib/auth';
import { LAPTOP_UNITS, useLaptop } from '../lib/laptop';
import type { Unit } from '../lib/units';
import { Alert, Button, Card, Loading, Modal, PageHeader, Pill, RowAction, RowActions } from '../components/ui';
import { DataTable, type Column } from '../components/DataTable';
import { UnitModal } from '../components/UnitModal';

interface UnitRow extends Unit {
  products: number;
  isDefault: boolean;
}

export default function UnitsPage() {
  const { isAdmin } = useAuth();
  const laptop = useLaptop();
  const { data: units, loading, error: loadError, refresh } = useApi<UnitRow[]>('/api/units?usage=1');
  const [editing, setEditing] = useState<UnitRow | 'new' | null>(null);
  const [removing, setRemoving] = useState<UnitRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const renaming = editing && editing !== 'new' ? editing : null;

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setError(null);
    try {
      await api.delete(`/api/units/${removing.id}`);
      setNotice(`${removing.name} removed.`);
      setRemoving(null);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove the unit.');
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<UnitRow>[] = [
    {
      key: 'name', header: 'Unit', sortable: true, accessor: (u) => u.name,
      render: (u) => (
        <span className="inline-flex items-center gap-2 font-medium text-foreground">
          {u.name} {u.isDefault && <Pill tone="blue">Standard</Pill>}
        </span>
      ),
    },
    {
      key: 'products', header: 'Products', align: 'right', sortable: true, accessor: (u) => u.products,
      render: (u) => <span className="font-mono">{u.products.toLocaleString()}</span>,
    },
  ];
  if (isAdmin && !laptop) {
    columns.push({
      key: 'actions', header: '', align: 'right',
      render: (u) =>
        u.isDefault ? null : (
          <RowActions>
            <RowAction label="Rename" onClick={() => setEditing(u)} icon={<Pencil className="h-4 w-4" />} />
            {u.products === 0 && (
              <RowAction label="Remove" tone="danger" onClick={() => { setError(null); setRemoving(u); }} icon={<Trash2 className="h-4 w-4" />} />
            )}
          </RowActions>
        ),
    });
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Units of measure"
        subtitle="What products are sold in. These appear on products, invoices, quotations and goods received."
      />
      {laptop && <Alert tone="blue">{LAPTOP_UNITS}</Alert>}
      {notice && <Alert tone="green">{notice}</Alert>}
      {loadError && <Alert tone="red">{loadError}</Alert>}
      <Card className="p-4">
        {loading && !units ? (
          <Loading />
        ) : (
          <DataTable
            data={units ?? []}
            columns={columns}
            searchable={(u) => u.name}
            searchPlaceholder="Search units…"
            emptyText="No units yet."
            rowKey={(u) => u.id}
            actionSlot={
              laptop ? undefined : (
                <Button onClick={() => setEditing('new')}>
                  <Plus className="h-4 w-4" /> Add unit
                </Button>
              )
            }
          />
        )}
      </Card>

      <UnitModal
        open={editing != null}
        unit={renaming}
        products={renaming?.products}
        onClose={() => setEditing(null)}
        onSaved={(name) => {
          setNotice(renaming ? `${renaming.name} is now ${name}.` : `${name} added. It can now be picked on products and documents.`);
          setEditing(null);
          refresh();
        }}
      />

      <Modal
        open={!!removing}
        onClose={() => setRemoving(null)}
        title="Remove this unit?"
        footer={
          <>
            <Button variant="outline" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="danger" onClick={remove} loading={busy}>
              <Trash2 className="h-4 w-4" /> Remove
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {error && <Alert tone="red">{error}</Alert>}
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{removing?.name}</span> will no longer be offered. No product uses it,
            and documents already raised keep it.
          </p>
        </div>
      </Modal>
    </div>
  );
}
