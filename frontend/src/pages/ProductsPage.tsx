import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Archive, ArchiveRestore, BookOpen, CheckCircle2, Copy, Download, ExternalLink, FileUp, GitMerge, Grid3x3, Pencil, Plus, Upload } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/useApi';
import { useAuth } from '../lib/auth';
import { LAPTOP_ON_WEBSITE, LAPTOP_PRODUCTS, onWebsite, productOnWebsite, useLaptop } from '../lib/laptop';
import { useCan } from '../lib/permissions';
import { fmt, money, num, pct } from '../lib/format';
import { PRODUCT_CATEGORIES } from '../lib/categories';
import { csvToItems, type ImportItem } from '../lib/csv';
import { downloadCsv } from '../lib/reportExport';
import { useBranches, BranchSelect } from '../components/BranchSelect';
import type { Book, Money, Stock } from '../types';
import { DataTable, type Column, type RemoteQuery } from '../components/DataTable';
import { Alert, Button, Card, KpiCard, Loading, Modal, PageHeader, Pill, RowAction, RowActions, Td, Th } from '../components/ui';
import { Select2 } from '../components/Select2';
import { ProductGrid } from '../components/ProductGrid';
import { MergeProductModal } from '../components/MergeProductModal';
import { findDuplicates } from '../lib/duplicates';

/** A row of the Products table as the server pages it. */
type BookRow = Book & { onHand?: number; branchPrice?: Money | null; dupSet?: number | null };
interface BookPage {
  rows: BookRow[];
  total: number;
  /** Products in the chosen list (category, duplicates) before the search and price filters. */
  base: number;
  summary: { products: number; categoriesUsed: number; avgRetail: number; dupGroups: number };
}

export default function ProductsPage() {
  const { canManage, isAdmin, branchId: myBranch } = useAuth();
  const can = useCan();
  // A branch laptop's products come from the main website; only quantities are edited there.
  const laptop = useLaptop();
  const canEditProducts = can('product.create') && !laptop;
  // On a laptop the same buttons open the website, where the change reaches every branch.
  const editOnWebsite = can('product.create') && laptop;
  // Spreadsheet editing of prices and stock: admins, and anyone they grant it to.
  const mayGridEdit = can('product.gridEdit');
  // A laptop's "Edit in grid on website" opens this page with ?grid=1.
  const [params, setParams] = useSearchParams();
  const [gridMode, setGridMode] = useState(() => params.get('grid') === '1' && !laptop && mayGridEdit);
  // Taken once: leaving the grid and reloading shows the list.
  useEffect(() => {
    if (params.has('grid')) setParams((p) => { p.delete('grid'); return p; }, { replace: true });
  }, [params, setParams]);
  const [gridDirty, setGridDirty] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  // Merging duplicates: admins, and anyone they grant it to.
  const canMerge = can('product.merge') && !laptop;
  const [dupMode, setDupMode] = useState(false);
  const [mergeTarget, setMergeTarget] = useState<Book | null>(null);
  const [mergeNotice, setMergeNotice] = useState<string | null>(null);
  const [category, setCategory] = useState('');

  // Optional branch lens: pick one and the table gains that branch's on-hand
  // quantity and price override, so the catalogue can be read per shop.
  const { data: branches } = useBranches();
  const [branchId, setBranchId] = useState<number | null>(isAdmin ? null : myBranch);
  // With no branch chosen the grid edits catalogue prices alone.
  const canGridEdit = mayGridEdit && (!laptop || branchId != null);
  const showDups = dupMode && !showArchived;

  // The table asks the server for one page at a time; search, filters and sort are applied there.
  // Which list the table shows; a change starts a fresh table, and a page asked for by the
  // previous one is not fetched for the new list.
  const listKey = `${showDups ? 'dups' : 'all'}|${showArchived}|${category}`;
  const [tableQuery, setTableQuery] = useState<(RemoteQuery & { listKey: string }) | null>(null);
  const pagePath = useMemo(() => {
    if (!tableQuery || tableQuery.listKey !== listKey) return null;
    const p = new URLSearchParams({ offset: String(tableQuery.offset), limit: String(tableQuery.limit) });
    if (tableQuery.q) p.set('q', tableQuery.q);
    if (category) p.set('category', category);
    if (showArchived) p.set('archived', 'only');
    else if (branchId) p.set('branchId', String(branchId));
    if (showDups) p.set('dups', '1');
    if (tableQuery.sort) {
      p.set('sort', tableQuery.sort.key);
      p.set('dir', tableQuery.sort.dir);
    }
    for (const [k, v] of Object.entries(tableQuery.filters)) p.set(k, v);
    return `/api/books/page?${p.toString()}`;
  }, [tableQuery, listKey, category, showArchived, branchId, showDups]);
  const { data: pageData, loading, error: pageError, refresh: refreshPage } = useApi<BookPage>(gridMode ? null : pagePath);

  // The whole catalogue, only while something needs all of it: the grid, or choosing a product
  // to merge into. Fetched afresh each time one opens; a refresh while open keeps the list shown.
  const wantAll = gridMode || !!mergeTarget;
  const [books, setBooks] = useState<Book[] | null>(null);
  const [allError, setAllError] = useState<string | null>(null);
  const [allTick, setAllTick] = useState(0);
  useEffect(() => {
    if (!wantAll) {
      setBooks(null);
      return;
    }
    let cancelled = false;
    setAllError(null);
    api
      .get<Book[]>('/api/books')
      .then((r) => !cancelled && setBooks(r))
      .catch((e) => !cancelled && setAllError(e instanceof ApiError ? e.message : 'Could not load the products.'));
    return () => {
      cancelled = true;
    };
  }, [wantAll, allTick]);
  const refresh = () => {
    refreshPage();
    if (wantAll) setAllTick((n) => n + 1);
  };
  // The chosen branch's shelf, for the grid only. Cleared whenever the branch or the grid
  // changes, so the grid never edits against another branch's figures.
  const [branchStock, setBranchStock] = useState<Stock[] | null>(null);
  const [stockTick, setStockTick] = useState(0);
  const refreshStock = () => setStockTick((n) => n + 1);
  const shelfFor = useRef<number | null>(null);
  useEffect(() => {
    if (!gridMode || !branchId) {
      setBranchStock(null);
      shelfFor.current = null;
      return;
    }
    // A new branch starts empty; a refresh of the same one keeps its figures shown.
    if (shelfFor.current !== branchId) setBranchStock(null);
    let cancelled = false;
    api
      .get<Stock[]>(`/api/stock/branch/${branchId}`)
      .then((r) => {
        if (cancelled) return;
        shelfFor.current = branchId;
        setBranchStock(r);
      })
      .catch((e) => !cancelled && setAllError(e instanceof ApiError ? e.message : 'Could not load the branch stock.'));
    return () => {
      cancelled = true;
    };
  }, [gridMode, branchId, stockTick]);
  const stockByBook = useMemo(
    () => new Map((branchStock ?? []).map((s) => [s.bookId, s])),
    [branchStock],
  );
  const [archiveTarget, setArchiveTarget] = useState<Book | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [parsed, setParsed] = useState<{ items: ImportItem[]; unmapped: string[] } | null>(null);
  const [fileName, setFileName] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<{ created: number; updated: number; errors: { row: number; error: string }[]; total: number; assigned?: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const openImport = () => {    setParsed(null);
    setResult(null);
    setImportError(null);
    setFileName('');
    setImportOpen(true);
  };

  const onFile = async (file: File) => {
    setImportError(null);
    setResult(null);
    try {
      const { items, unmapped } = csvToItems(await file.text());
      setFileName(file.name);
      setParsed({ items, unmapped });
      if (items.length === 0) setImportError('No product rows found. The file needs a header row with at least an “Item name” column.');
    } catch {
      setImportError('Could not read that file.');
    }
  };

  const doImport = async () => {
    if (!parsed || parsed.items.length === 0) return;
    setImporting(true);
    setImportError(null);
    try {
      const res = await api.post<{ created: number; updated: number; errors: { row: number; error: string }[]; total: number; assigned?: string[] }>('/api/books/import', {
        items: parsed.items,
      });
      setResult(res);
      setParsed(null);
      setFileName('');
      refresh();
    } catch (err) {
      setImportError(err instanceof ApiError ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  const archive = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      await api.delete(`/api/books/${archiveTarget.id}`);
      setArchiveTarget(null);
      refresh();
    } catch (err) {
      setArchiveError(err instanceof ApiError ? err.message : 'Could not archive this product.');
    } finally {
      setArchiving(false);
    }
  };

  const restore = async (b: Book) => {
    setArchiveError(null);
    try {
      await api.post(`/api/books/${b.id}/restore`);
      refresh();
    } catch (err) {
      setArchiveError(err instanceof ApiError ? err.message : 'Could not restore this product.');
    }
  };

  const downloadTemplate = () =>
    downloadCsv(
      'booklab-catalogue-template.csv',
      ['Item name', 'Category', 'Cost', 'Retail', 'Wholesale', 'School', 'SKU'],
      [
        ['Bic Ballpoint Pen Blue', 'Stationery', 12, 25, '', '', 'SN-0001'],
        ['A4 Exercise Book 200pg', 'Exercise Book', 75, 120, 100, 90, ''],
        ['Oxford English Dictionary', 'Reference', 1700, 2500, '', 2300, ''],
      ],
    );

  const all = books ?? [];
  const summary = pageData?.summary;
  const dupGroups = summary?.dupGroups ?? 0;
  // The grid edits the whole category, so it works from the full list.
  const gridRows = useMemo(() => (category ? all.filter((b) => b.category === category) : all), [all, category]);
  // Possible duplicates of the product being merged, suggested first in the merge window.
  const mergeSuggestions = useMemo(
    () => (mergeTarget && books ? findDuplicates(books).get(mergeTarget.id)?.others : undefined),
    [mergeTarget, books],
  );

  const columns: Column<BookRow>[] = [
    {
      key: 'title',
      header: 'Title',
      accessor: (b) => b.title,
      sortable: true,
      render: (b) => (
        <div>
          <div className="font-medium text-foreground">{b.title}</div>
          {b.author && <div className="text-[11px] text-muted-foreground">{b.author}</div>}
          {b.mergedInto && (
            <div className="text-[11px] text-muted-foreground">
              Merged into {b.mergedInto.title} <span className="font-mono">({b.mergedInto.sku})</span>
            </div>
          )}
        </div>
      ),
    },    { key: 'sku', header: 'SKU', accessor: (b) => b.sku, sortable: true, render: (b) => <span className="font-mono text-xs">{b.sku}</span> },
    {
      key: 'category',
      header: 'Category',
      accessor: (b) => b.category ?? '',
      render: (b) => (b.category ? <Pill tone="blue">{b.category}</Pill> : <span className="text-muted-foreground">—</span>),
    },
    { key: 'isbn', header: 'ISBN', render: (b) => <span className="font-mono text-xs text-muted-foreground">{b.isbn ?? '—'}</span> },
    { key: 'cost', filter: 'range', header: 'Cost', align: 'right', accessor: (b) => num(b.costPrice), sortable: true, render: (b) => <span className="font-mono">{money(b.costPrice)}</span> },
    { key: 'price', filter: 'range', header: 'Price', align: 'right', accessor: (b) => num(b.unitPrice), sortable: true, render: (b) => <span className="font-mono">{money(b.unitPrice)}</span> },
    {
      key: 'margin',
      header: 'Margin',
      align: 'right',
      accessor: (b) => (num(b.unitPrice) > 0 ? (num(b.unitPrice) - num(b.costPrice)) / num(b.unitPrice) : 0),
      sortable: true,
      render: (b) => {
        const up = num(b.unitPrice);
        const ratio = up > 0 ? (up - num(b.costPrice)) / up : 0;
        return <Pill tone={ratio >= 0.3 ? 'green' : ratio > 0 ? 'amber' : 'red'}>{pct(ratio)}</Pill>;
      },
    },
  ];

  // Archived products are off every till, so there is no branch stock to show for them.
  if (branchId && !showArchived) {
    const branchName = branches?.find((b) => b.id === branchId)?.name ?? 'Branch';
    columns.splice(4, 0, {
      key: 'onHand',
      header: `${branchName} qty`,
      align: 'right',
      accessor: (b) => b.onHand ?? 0,
      sortable: true,
      render: (b) => {
        const q = b.onHand ?? 0;
        return <Pill tone={q <= 0 ? 'red' : q < 5 ? 'amber' : 'green'}>{fmt(q)}</Pill>;
      },
    });
    columns.splice(5, 0, {
      key: 'branchPrice',
      header: `${branchName} price`,
      align: 'right',
      accessor: (b) => num(b.branchPrice ?? b.unitPrice),
      sortable: true,
      render: (b) => {
        const override = b.branchPrice;
        return override == null
          ? <span className="text-muted-foreground text-xs">retail</span>
          : <span className="font-mono">{money(override)}</span>;
      },
    });
  }

  // Added last so the branch columns above keep their places.
  if (showDups) {
    columns.unshift({
      key: 'dupSet',
      header: 'Set',
      accessor: (b) => b.dupSet ?? 0,
      sortable: true,
      render: (b) => <span className="font-mono text-xs text-muted-foreground">#{b.dupSet}</span>,
    });
  }

  if (canEditProducts || canMerge || editOnWebsite) {
    columns.push({
      key: 'actions',
      header: '',
      align: 'right',
      render: (b) => (
        <RowActions>
          {b.deletedAt ? (
            // A merged duplicate's stock and history live on the product kept: nothing to restore.
            isAdmin && b.mergedIntoId == null && <RowAction onClick={() => restore(b)} icon={<ArchiveRestore className="h-4 w-4" />} label="Restore product" />
          ) : (
            <>
              {canEditProducts && <RowAction to={`/products/${b.id}/edit`} icon={<Pencil className="h-4 w-4" />} label="Edit product" />}
              {editOnWebsite && <RowAction href={productOnWebsite(b.sku)} icon={<Pencil className="h-4 w-4" />} label="Edit on website (opens a new tab)" />}
              {canMerge && (
                <RowAction
                  onClick={() => {
                    setMergeTarget(b);
                    setMergeNotice(null);
                  }}
                  icon={<GitMerge className="h-4 w-4" />}
                  label="Merge into another product"
                />
              )}
              {/* Archiving takes a product off every branch's till, so it is an admin decision. */}
              {isAdmin && <RowAction
                onClick={() => {
                  setArchiveTarget(b);
                  setArchiveError(null);
                }}
                icon={<Archive className="h-4 w-4" />}
                label="Archive product"
                tone="danger"
              />}
            </>
          )}
        </RowActions>
      ),
    });
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={showArchived ? 'Archived products' : 'Products'}
        subtitle={
          showArchived
            ? 'Products removed from sale. Their sales history is kept intact.'
            : 'Books, textbooks, exercise books, story books and stationery.'
        }
        right={
          <div className="flex items-center gap-2">
            {isAdmin && (branches?.length ?? 0) > 0 && !showArchived && (
              <BranchSelect
                value={branchId}
                onChange={(v) => {
                  // The grid edits one branch at a time; switching would drop what is typed.
                  if (gridMode && gridDirty > 0 && !window.confirm(`Discard ${gridDirty} unsaved change${gridDirty === 1 ? '' : 's'} and switch?`)) return;
                  setBranchId(v);
                }}
                includeAll={!(laptop && gridMode)}
                allLabel={gridMode ? 'Catalogue (all branches)' : 'All branches'}
                className="w-52"
              />
            )}
            {canMerge && !showArchived && !gridMode && (
              <Button variant={dupMode ? 'primary' : 'outline'} onClick={() => setDupMode((v) => !v)} aria-pressed={dupMode}>
                <Copy className="h-4 w-4" /> {dupMode ? 'Show all' : `Duplicates${dupGroups ? ` (${dupGroups})` : ''}`}
              </Button>
            )}
            {canGridEdit && !showArchived && !gridMode && (
              <Button variant="outline" onClick={() => setGridMode(true)}>
                <Grid3x3 className="h-4 w-4" /> {laptop ? 'Quantities in grid' : 'Edit in grid'}
              </Button>
            )}
            {laptop && mayGridEdit && !showArchived && !gridMode && (
              <a href={onWebsite('/products?grid=1')} target="_blank" rel="noopener">
                <Button variant="outline">
                  <ExternalLink className="h-4 w-4" /> Edit in grid on website
                </Button>
              </a>
            )}
            {canManage && !gridMode && (
              <>
                <Button variant="outline" onClick={() => setShowArchived((v) => !v)}>
                  {showArchived ? <BookOpen className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                  {showArchived ? 'Live catalogue' : 'Archived'}
                </Button>
                {isAdmin && !laptop && (
                  <Button variant="outline" onClick={openImport}>
                    <Upload className="h-4 w-4" /> Import CSV
                  </Button>
                )}
              </>
            )}
          </div>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
        <KpiCard label="Products" value={summary ? fmt(summary.products) : '…'} tone="blue" icon={<BookOpen className="h-4 w-4" />} />
        <KpiCard label="Categories in use" value={summary ? fmt(summary.categoriesUsed) : '…'} tone="purple" />
        <KpiCard label="Avg. retail price" value={summary ? money(summary.avgRetail) : '…'} tone="green" />
      </div>

      {laptop && !gridMode && <Alert tone="blue">{LAPTOP_PRODUCTS}{(editOnWebsite || mayGridEdit) && ` ${LAPTOP_ON_WEBSITE}`}</Alert>}
      {(pageError || allError) && <Alert tone="red">{pageError || allError}</Alert>}
      {mergeNotice && (
        <Alert tone="green">
          <div className="flex items-start justify-between gap-3">
            <span>{mergeNotice}</span>
            <button type="button" className="text-xs underline shrink-0" onClick={() => setMergeNotice(null)}>
              Dismiss
            </button>
          </div>
        </Alert>
      )}
      {showDups && (
        <Alert tone="blue">
          Products whose names have the same words, in any order (“EX BK” and “EXE BOOK” count as the same). Products in the
          same set are listed together. Use <GitMerge className="inline h-3.5 w-3.5" /> on the duplicate to merge it into
          the one you keep. A name that differs by one word (a brand, a colour) is treated as a different product.
        </Alert>
      )}

      <Card className="p-4">
        {/* Only the first load shows the spinner: a refresh after saving the grid must
            not unmount it, or the "Saved" confirmation would vanish with it. */}
        {gridMode && (!books || (branchId != null && branchStock == null)) ? (
          <Loading />
        ) : gridMode ? (
          <div className="space-y-3">
          <Select2
            className="sm:w-56"
            value={category}
            onChange={(v) => {
              if (gridDirty > 0 && !window.confirm(`Discard ${gridDirty} unsaved change${gridDirty === 1 ? '' : 's'}?`)) return;
              setCategory(v);
            }}
            options={[{ value: '', label: 'All categories' }, ...PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c }))]}
          />
          <ProductGrid
            books={gridRows}
            branchId={branchId}
            branchName={branches?.find((b) => b.id === branchId)?.name ?? 'this branch'}
            shelf={stockByBook}
            onSaved={() => {
              refresh();
              if (branchId) refreshStock();
            }}
            onClose={() => {
              setGridMode(false);
              setGridDirty(0);
            }}
            onDirty={setGridDirty}
            resetKey={category}
          />
          </div>
        ) : (
          // Dimmed while the next page loads, so rows of the page before are not acted on.
          <div className={loading && pageData ? 'pointer-events-none opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={loading}>
          <DataTable
            // Duplicates sort by set so the copies of one product sit together. A new list
            // (category, archived, duplicates) starts again on page 1.
            key={listKey}
            data={pageData?.rows ?? []}
            remote={{ total: pageData?.total ?? 0, unfiltered: pageData?.base, onQuery: (q) => setTableQuery({ ...q, listKey }) }}
            columns={columns}
            searchable={(b) => `${b.title} ${b.author ?? ''} ${b.sku} ${b.isbn ?? ''} ${b.category ?? ''}`}
            searchPlaceholder="Search title, author, SKU, ISBN…"
            initialSort={showDups ? { key: 'dupSet', dir: 'asc' } : { key: 'title', dir: 'asc' }}
            emptyText={!pageData ? (pageError ? 'The products could not be loaded.' : 'Loading…') : showDups ? 'No likely duplicates found.' : 'No products yet. Add your first product to get started.'}
            pageSize={12}
            rowKey={(b) => b.id}
            rightSlot={
              <Select2
                className="sm:w-48"
                value={category}
                onChange={setCategory}
                options={[{ value: '', label: 'All categories' }, ...PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c }))]}
              />
            }
            actionSlot={
              canEditProducts ? (
                <Link to="/products/new">
                  <Button>
                    <Plus className="h-4 w-4" /> New product
                  </Button>
                </Link>
              ) : editOnWebsite ? (
                <a href={onWebsite('/products/new')} target="_blank" rel="noopener">
                  <Button>
                    <ExternalLink className="h-4 w-4" /> New product on website
                  </Button>
                </a>
              ) : null
            }
          />
          </div>
        )}
      </Card>

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import catalogue from CSV"
        wide
        footer={
          <>
            <Button variant="outline" onClick={() => setImportOpen(false)}>
              Close
            </Button>
            {parsed && parsed.items.length > 0 && !result && (
              <Button onClick={doImport} loading={importing}>
                <FileUp className="h-4 w-4" /> Import {parsed.items.length} products
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Upload a CSV with a header row. Recognised columns: <b>Item name</b>, Category, Cost, Retail, Wholesale, School, SKU,
            Author, ISBN. Existing products are matched by SKU (or name) and updated; new ones are added. Missing prices default to 0.
            Leave SKU blank and each new product gets the next free code in the series its category already uses (textbooks:
            BS-…); a new category, or a row with none, gets the next code in the main series. An Excel
            sheet must first be saved as CSV (File → Save As → CSV).
          </p>

          <div className="flex flex-wrap gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onFile(f);
                e.target.value = '';
              }}
            />
            <Button variant="outline" onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" /> Choose CSV file
            </Button>
            <Button variant="ghost" onClick={downloadTemplate}>
              <Download className="h-4 w-4" /> Download template
            </Button>
          </div>

          {importError && <Alert tone="red">{importError}</Alert>}

          {parsed && parsed.items.length > 0 && (
            <div className="space-y-2">
              <div className="text-sm text-foreground">
                <b>{parsed.items.length}</b> products found in <span className="font-mono">{fileName}</span>.
              </div>
              {parsed.unmapped.length > 0 && <Alert tone="amber">Ignored unrecognised columns: {parsed.unmapped.join(', ')}.</Alert>}
              <div className="rounded-lg border border-border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      <Th>Item</Th>
                      <Th>Category</Th>
                      <Th num>Cost</Th>
                      <Th num>Retail</Th>
                      <Th num>Wholesale</Th>
                      <Th num>School</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.items.slice(0, 6).map((it, i) => (
                      <tr key={i} className="border-t border-border">
                        <Td>{it.title}</Td>
                        <Td>{it.category ?? '—'}</Td>
                        <Td num>{it.costPrice ?? '—'}</Td>
                        <Td num>{it.unitPrice ?? '—'}</Td>
                        <Td num>{it.priceWholesale ?? '—'}</Td>
                        <Td num>{it.priceSchool ?? '—'}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {parsed.items.length > 6 && <div className="text-xs text-muted-foreground">…and {parsed.items.length - 6} more.</div>}
            </div>
          )}

          {result && (
            <div className="rounded-lg border border-[#1a7a4a]/20 bg-[#e8f5ee] px-4 py-3 text-sm text-[#1a7a4a]">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="h-4 w-4" /> Import complete
              </div>
              <div className="mt-1">
                {result.created} added · {result.updated} updated{result.errors.length ? ` · ${result.errors.length} skipped` : ''} (of {result.total}).
              </div>
              {result.assigned && result.assigned.length > 0 && (
                <div className="mt-1 text-xs">
                  New SKUs given: {result.assigned.length === 1 ? result.assigned[0] : `${result.assigned.length} codes, first ${result.assigned[0]}, last ${result.assigned[result.assigned.length - 1]}`}.
                </div>
              )}
              {result.errors.length > 0 && (
                <ul className="mt-1 text-xs text-[#8a5a00] list-disc pl-5">
                  {result.errors.slice(0, 5).map((e, i) => (
                    <li key={i}>
                      Row {e.row}: {e.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </Modal>
      <Modal open={!!mergeTarget && !books} onClose={() => setMergeTarget(null)} title="Merge into another product">
        {allError ? <Alert tone="red">{allError}</Alert> : <Loading />}
      </Modal>
      <MergeProductModal
        // Opens once the products to choose from have loaded, so the likely match is preselected.
        source={books ? mergeTarget : null}
        books={all}
        suggested={mergeSuggestions}
        onClose={() => setMergeTarget(null)}
        onMerged={(message) => {
          setMergeTarget(null);
          setMergeNotice(message);
          refresh();
          if (branchId) refreshStock();
        }}
      />
      <Modal
        open={!!archiveTarget}
        onClose={() => setArchiveTarget(null)}
        title="Archive product"
        footer={
          <>
            <Button variant="outline" onClick={() => setArchiveTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={archive} loading={archiving}>
              <Archive className="h-4 w-4" /> Archive
            </Button>
          </>
        }
      >
        {archiveTarget && (
          <div className="space-y-4">
            <div>
              <div className="text-sm font-medium text-foreground">{archiveTarget.title}</div>
              <div className="text-[11px] text-muted-foreground font-mono">{archiveTarget.sku}</div>
            </div>
            <Alert tone="amber">
              The product is removed from the till, stock lists and reports, but nothing is deleted — past sales keep
              their detail and you can restore it at any time from the Archived view.
            </Alert>
            {archiveError && <Alert tone="red">{archiveError}</Alert>}
          </div>
        )}
      </Modal>
    </div>
  );
}
