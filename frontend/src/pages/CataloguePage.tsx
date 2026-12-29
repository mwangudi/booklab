import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, ChevronLeft, ChevronRight, ClipboardList, Minus, Plus, Search } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useRequestList } from '../lib/requestList';
import { PublicHeader, SiteFooter } from '../components/PublicHeader';

interface Item {
  id: number;
  sku: string;
  title: string;
  author: string | null;
  category: string | null;
  unit: string;
  inStock: boolean;
}

interface Page {
  items: Item[];
  total: number;
  page: number;
  pages: number;
  all: number;
  categories: Array<{ category: string; count: number }>;
}

/** True on a phone-width screen (Tailwind's sm breakpoint), following rotation. */
function usePhone() {
  const query = '(max-width: 639px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

/**
 * Public catalogue: every product the shop lists, to add to a request. No prices: Booklab
 * quotes. The server searches and pages it (48 a page, 20 on a phone so a page is a short
 * scroll), so only one page is ever loaded.
 */
export default function CataloguePage() {
  const [data, setData] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The header's search box and the category links arrive as ?q= and ?category=.
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [category, setCategory] = useState(params.get('category') ?? '');
  useEffect(() => {
    setQ(params.get('q') ?? '');
    setCategory(params.get('category') ?? '');
  }, [params]);
  const [inStock, setInStock] = useState(false);
  const [page, setPage] = useState(0);
  const [qty, setQty] = useState<Record<number, number>>({});
  const [added, setAdded] = useState<number | null>(null);
  const list = useRequestList();
  const top = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const size = phone ? 20 : 48;

  // Typing waits a moment before asking the server, so each letter is not a request.
  const [search, setSearch] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => setPage(0), [search, category, inStock]);
  // Turning a phone can change the page size; stay on the page holding the same first item.
  const shownSize = useRef(size);
  useEffect(() => {
    if (shownSize.current === size) return;
    const was = shownSize.current;
    shownSize.current = size;
    setPage((p) => Math.floor((p * was) / size));
  }, [size]);

  // Only the latest answer is shown, however the replies arrive.
  const asked = useRef(0);
  useEffect(() => {
    const n = ++asked.current;
    const qs = new URLSearchParams();
    if (search) qs.set('q', search);
    if (category) qs.set('category', category);
    if (inStock) qs.set('inStock', '1');
    if (page) qs.set('page', String(page));
    if (size !== 48) qs.set('size', String(size));
    setLoading(true);
    api
      .get<Page>(`/api/public/catalogue${qs.toString() ? `?${qs}` : ''}`)
      .then((r) => { if (n === asked.current) { setData(r); setError(null); } })
      .catch((e) => { if (n === asked.current) setError(e instanceof ApiError ? e.message : 'The catalogue could not be loaded. Check your connection.'); })
      .finally(() => { if (n === asked.current) setLoading(false); });
  }, [search, category, inStock, page, size]);

  const go = (to: number) => {
    setPage(to);
    top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // Keep the chosen category in the box even if the list has none of it.
  const categories = [...(data?.categories ?? [])];
  if (category && !categories.some((c) => c.category === category)) categories.push({ category, count: 0 });
  const rows = data?.items ?? [];
  const total = data?.total ?? 0;
  const pages = data?.pages ?? 1;
  const safe = data?.page ?? 0;
  const inList = new Map(list.lines.map((l) => [l.bookId, l.quantity]));

  const add = (i: Item) => {
    list.add({ bookId: i.id, title: i.title, sku: i.sku, unit: i.unit }, qty[i.id] ?? 1);
    setQty((p) => ({ ...p, [i.id]: 1 }));
    setAdded(i.id);
    setTimeout(() => setAdded((a) => (a === i.id ? null : a)), 1500);
  };

  return (
    <div className="min-h-screen bg-site-canvas text-site-ink font-site">
      <PublicHeader />

      <section className="bg-site-navy text-white">
        <div className="max-w-[1720px] mx-auto px-4 sm:px-6 lg:px-10 py-5 sm:py-10">
          <p className="font-display text-[12px] font-semibold uppercase tracking-wider text-[#ffb691]">For schools and offices</p>
          <h1 className="mt-1 font-display text-[26px] sm:text-[40px] font-bold tracking-tight">Our catalogue</h1>
          <p className="mt-2 max-w-2xl text-white/75 hidden sm:block">
            Find the textbooks, story books and supplies you need, add them to your request and send it. We will send you a
            quotation, then arrange delivery.
          </p>
          <p className="mt-1 text-sm text-white/75 sm:hidden">Add what you need and send it. We will send you a quotation.</p>
        </div>
      </section>

      <main ref={top} className="max-w-[1720px] mx-auto px-4 sm:px-6 lg:px-10 py-4 sm:py-8 space-y-3 sm:space-y-5 scroll-mt-20">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              maxLength={120}
              placeholder="Search by title, author, code or ISBN…"
              className="w-full rounded border border-site-line-strong bg-white py-2.5 pl-9 pr-3 text-[16px] sm:text-sm text-site-navy outline-none focus:border-site-ochre focus:ring-2 focus:ring-site-ochre/30"
            />
          </div>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="rounded border border-site-line-strong bg-white px-3 py-2.5 text-[16px] sm:text-sm text-site-navy outline-none focus:border-site-ochre focus:ring-2 focus:ring-site-ochre/30 sm:w-64"
            aria-label="Category"
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.category} value={c.category}>{c.category}{c.count ? ` (${c.count.toLocaleString()})` : ''}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-site-muted">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} className="h-4 w-4 accent-[#c2410c]" />
            In stock now only
          </label>
          {data && <span>{loading ? 'Searching…' : `${total.toLocaleString()} item${total === 1 ? '' : 's'}${pages > 1 ? ` · page ${safe + 1} of ${pages}` : ''}`}</span>}
        </div>

        {error && <div className="rounded-lg bg-[#fdf0f0] px-4 py-3 text-sm text-[#9b2626]">{error}</div>}
        {!data && !error && <p className="py-16 text-center text-muted-foreground">Loading the catalogue…</p>}
        {data && !loading && rows.length === 0 && (
          <p className="py-16 text-center text-muted-foreground">
            {data.all === 0
              ? 'Our catalogue is being updated. Please check back soon, or call us.'
              : 'Nothing matches your search. Send us your list and we will source it for you.'}
          </p>
        )}

        <div className={`grid transition-opacity ${loading && data ? 'opacity-60' : ''} grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-3`}>
          {rows.map((i) => (
            <div key={i.id} className="flex flex-col rounded-lg border border-site-line bg-white p-3 sm:p-4 shadow-site-1 transition hover:border-site-line-strong hover:shadow-site-2">
              <div className="flex-1">
                <div className="font-display font-semibold leading-snug text-site-navy line-clamp-3 sm:line-clamp-none" title={i.title}>{i.title}</div>
                <div className="mt-1 sm:mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-site-muted">
                  {i.category && <span className="rounded border border-site-line bg-site-alt px-2 py-0.5 text-site-navy/80">{i.category}</span>}
                  <span className="min-w-0 break-words text-[11px] sm:hidden"><span className="font-mono">{i.sku}</span>{i.author ? ` · ${i.author}` : ''}</span>
                  {/* A phone shows the unit only when it is not a single piece, where it changes what a quantity means. */}
                  <span className={i.unit.toLowerCase() === 'piece' ? 'hidden sm:inline' : 'font-semibold text-site-navy/80 sm:font-normal sm:text-site-muted'}>Per {i.unit.toLowerCase()}</span>
                  {i.inStock && <span className="inline-flex items-center gap-1 rounded border border-[#bbf7d0] bg-site-sage px-1.5 py-0.5 font-display text-[10px] font-bold uppercase tracking-wider text-site-sage-ink"><Check className="h-3 w-3" /> In stock</span>}
                </div>
                <div className="mt-1 text-[11px] text-site-muted font-mono hidden sm:block">
                  {i.sku}{i.author ? <span className="font-sans"> · {i.author}</span> : null}
                </div>
              </div>
              <div className="mt-2 sm:mt-3 flex items-center gap-2">
                <div className="inline-flex items-center rounded border border-site-line-strong">
                  <button type="button" aria-label="Fewer" className="p-1.5 sm:p-2 hover:bg-muted" onClick={() => setQty((p) => ({ ...p, [i.id]: Math.max(1, (p[i.id] ?? 1) - 1) }))}>
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    inputMode="numeric"
                    value={qty[i.id] ?? 1}
                    onChange={(e) => setQty((p) => ({ ...p, [i.id]: Math.max(1, Math.min(100000, Number(e.target.value.replace(/\D/g, '')) || 1)) }))}
                    className="w-12 sm:w-14 bg-transparent text-center text-[16px] sm:text-sm outline-none"
                    aria-label={`Quantity of ${i.title}`}
                  />
                  <button type="button" aria-label="More" className="p-1.5 sm:p-2 hover:bg-muted" onClick={() => setQty((p) => ({ ...p, [i.id]: (p[i.id] ?? 1) + 1 }))}>
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => add(i)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded bg-site-ochre px-3 py-1.5 sm:py-2 font-display text-sm font-semibold text-white hover:bg-site-ochre-dark"
                >
                  {added === i.id ? <><Check className="h-4 w-4" /> Added</> : <><Plus className="h-4 w-4" /> Add to request</>}
                </button>
              </div>
              {inList.has(i.id) && <p className="mt-1.5 sm:mt-2 text-xs text-muted-foreground">{inList.get(i.id)} in your request</p>}
            </div>
          ))}
        </div>

        {pages > 1 && (
          <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <button type="button" disabled={safe === 0 || loading} onClick={() => go(0)} className="rounded-md border border-input px-2.5 py-1.5 disabled:opacity-40">First</button>
            <button type="button" disabled={safe === 0 || loading} onClick={() => go(safe - 1)} className="rounded-md border border-input p-1.5 disabled:opacity-40" aria-label="Previous page">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-1">Page {safe + 1} of {pages.toLocaleString()}</span>
            <button type="button" disabled={safe >= pages - 1 || loading} onClick={() => go(safe + 1)} className="rounded-md border border-input p-1.5 disabled:opacity-40" aria-label="Next page">
              <ChevronRight className="h-4 w-4" />
            </button>
            <button type="button" disabled={safe >= pages - 1 || loading} onClick={() => go(pages - 1)} className="rounded-md border border-input px-2.5 py-1.5 disabled:opacity-40">Last</button>
          </div>
        )}
        <p className="pt-4 text-sm text-site-muted">
          Can’t find what you need? <Link to="/#quote" className="font-semibold text-site-ochre hover:underline">Send us your list</Link> and we will quote for it.
        </p>
      </main>

      <SiteFooter />

      {list.count > 0 && (
        <div className="sticky bottom-0 z-20 border-t border-site-line bg-white/95 backdrop-blur shadow-site-3">
          <div className="max-w-[1720px] mx-auto px-4 sm:px-6 lg:px-10 py-3 flex items-center justify-between gap-3">
            <span className="text-sm">
              <b>{list.count}</b> item{list.count === 1 ? '' : 's'} in your request
            </span>
            <Link to="/catalogue/request" className="inline-flex items-center gap-1.5 rounded bg-site-ochre px-4 py-2 font-display text-sm font-semibold text-white hover:bg-site-ochre-dark">
              <ClipboardList className="h-4 w-4" /> Review and send
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
