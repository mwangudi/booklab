import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, Loader2, Lock, LogIn, User } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { setAuthUser, useAuth } from '../lib/auth';
import { cn } from '../lib/utils';
import { FALLBACK_SLIDE, inSeason, slideImageUrl, type PromoSlide } from '../lib/promo';
import type { LoginResponse } from '../types';
import { IDLE_FLAG_KEY } from '../lib/idleLogout';

/** One picture in the login carousel. */
interface Slide {
  key: string;
  src: string;
  alt: string;
  title: string | null;
  subtitle: string | null;
  /** A full photo or poster rather than a cut-out product picture. */
  photo: boolean;
  /**
   * Fills the whole panel, edge to edge (cropped, not shrunk). Only for pictures drawn for it:
   * wide (6:5), with the words kept well inside the edges so a crop trims background only.
   */
  fill?: boolean;
  /** For a fill picture: the colours at its sides, top and bottom band, painted around it when shown whole. */
  edge?: { side: string; top: string; band: string };
}

/** The website's brochure photos — always in the rotation, after any slides set up by the admin. */
const SHOWCASE: Slide[] = [
  {
    key: 'stationery',
    src: '/site/hero-stationery.webp',
    alt: 'Files, exercise books, pens and a calculator',
    title: 'Stationery & office supplies',
    subtitle: 'Exercise books, files, pens, calculators and everything for the office.',
    photo: false,
  },
  {
    key: 'lab',
    src: '/site/hero-lab.webp',
    alt: 'Flasks, test tubes and a microscope',
    title: 'School lab equipment',
    subtitle: 'Glassware, microscopes and apparatus for school laboratories.',
    photo: false,
  },
  {
    key: 'computer',
    src: '/site/hero-computer.webp',
    alt: 'Desktop computer, monitor, keyboard and mouse',
    title: 'Computers & printers',
    subtitle: 'Desktops, printers and accessories for schools and offices.',
    photo: false,
  },
];

/**
 * Holiday cards. Until SEASON_UNTIL (lib/promo.ts) they are the only pictures on the sign-in
 * screen; from that day the admin's slides and the brochure photos come back by themselves.
 */
const card = (key: string, alt: string, side: string, top: string, band: string): Slide => ({
  key: `season-${key}`,
  src: `/promo/season/${key}-wide.jpeg`,
  alt,
  title: null,
  subtitle: null,
  photo: true,
  fill: true,
  edge: { side, top, band },
});
const SEASON: Slide[] = [
  card('1-christmas', "Season's greetings: Merry Christmas and a Happy New Year 2027 from Booklab Bookshop", '#0a2c21', '#0c3326', '#f0821f'),
  card('2-book-tree', 'Merry Christmas from Booklab Bookshop, with a Christmas tree made of books', '#fbf2e2', '#f7ead4', '#f0821f'),
  card('3-new-year', 'Happy New Year 2027 from Booklab Bookshop: new year, new chapters', '#0d1839', '#0e1a3c', '#f0821f'),
  card('4-back-to-school', 'Back to school 2027: textbooks, exercise books, stationery, lab equipment and computers at Booklab', '#e67313', '#ef8220', '#5a1f06'),
];

const fromPromo = (p: PromoSlide): Slide => ({
  key: `promo-${p.id}-${p.v}`,
  src: slideImageUrl(p),
  alt: p.title ?? 'Booklab Bookshop',
  title: p.title,
  subtitle: p.subtitle,
  photo: true,
});

const INTERVAL_MS = 6000;

/**
 * The holiday cards are 6:5 with their words inside x 10–92% and y 9–90%, so filling the panel
 * (object-cover) only trims background while the panel's width/height stays in this range.
 * Outside it they are shown whole, with their own edge colours painted around them.
 */
const FILL_MIN = 1.0;
const FILL_MAX = 1.38;
/** Where a card's bottom band starts, as a share of its height (905 of 1250 px). */
const BAND_AT = 72.4;

/** Quiet carousel: each picture in turn; ordinary pictures whole on the plain panel, holiday cards filling it. */
function Showcase({ slides }: { slides: Slide[] }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchX = useRef<number | null>(null);
  const n = slides.length;
  // Holiday cards fill the panel edge to edge; the dots then sit over the bottom of the picture.
  const full = slides.every((sl) => sl.fill);
  const stageRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(1.2);
  useEffect(() => {
    const el = stageRef.current;
    if (!full || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      if (width > 0 && height > 0) setRatio(width / height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [full]);
  // 'cover' fills edge to edge; 'wide' and 'tall' show the card whole with its colours around it.
  const fit = ratio > FILL_MAX ? 'wide' : ratio < FILL_MIN ? 'tall' : 'cover';
  const around = (sl: Slide): React.CSSProperties | undefined => {
    if (!sl.fill || !sl.edge || fit === 'cover') return undefined;
    const { side, top, band } = sl.edge;
    // Wide: colour beside the card, its band continuing at the same height. Tall: colour above and below.
    return fit === 'wide'
      ? { background: `linear-gradient(to bottom, ${side} 0 ${BAND_AT}%, ${band} ${BAND_AT}% 100%)` }
      : { background: `linear-gradient(to bottom, ${top} 0 50%, ${band} 50% 100%)` };
  };
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => setI(0), [n]);
  useEffect(() => {
    if (paused || reduced || n <= 1) return;
    const t = setTimeout(() => setI((x) => (x + 1) % n), INTERVAL_MS);
    return () => clearTimeout(t);
  }, [i, paused, reduced, n]);

  const go = useCallback((d: number) => setI((x) => (x + d + n) % n), [n]);
  const s = slides[i] ?? slides[0];

  return (
    <section
      className={cn(
        'group flex h-full min-h-0 flex-col outline-none',
        // Filling the panel leaves no room for an outer ring, so the ring is drawn inside (below).
        !full && 'rounded-xl focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-8',
      )}
      aria-roledescription="carousel"
      aria-label="Booklab Bookshop"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') go(-1);
        if (e.key === 'ArrowRight') go(1);
      }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {/* Stage: one picture at a time; no frame or shadow. */}
      <div
        ref={stageRef}
        className="relative min-h-0 flex-1"
        onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchX.current == null) return;
          const dx = e.changedTouches[0].clientX - touchX.current;
          if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
          touchX.current = null;
        }}
      >
        {slides.map((sl, k) => (
          <img
            key={sl.key}
            src={sl.src}
            alt={k === i ? sl.alt : ''}
            aria-hidden={k !== i}
            // Loaded up front (a few hundred KB in all), so no slide turns to an empty frame on a slow line.
            decoding="async"
            className={cn(
              'absolute inset-0 h-full w-full transition-opacity duration-700',
              sl.fill && fit === 'cover' ? 'object-cover' : 'object-contain',
              k === i ? 'opacity-100' : 'opacity-0',
            )}
            style={around(sl)}
          />
        ))}
        {full && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 ring-inset group-focus-visible:ring-4 group-focus-visible:ring-white/80"
          />
        )}
      </div>

      {/* Caption and position */}
      <div
        className={cn(
          'flex items-end gap-6 text-[#2a1a10]',
          full ? 'absolute inset-x-0 bottom-3 justify-center' : 'mt-8 justify-between',
        )}
      >
        <div aria-live="polite" className={cn('min-w-0', full ? 'sr-only' : 'min-h-[3.5rem]')}>
          {s.title && <h2 className="text-xl font-semibold leading-tight">{s.title}</h2>}
          {s.subtitle && <p className="mt-1 max-w-xl text-sm leading-relaxed text-[#2a1a10]/65">{s.subtitle}</p>}
        </div>
        {n > 1 && (
          <div className="flex shrink-0 items-center gap-2 pb-1">
            {slides.map((sl, k) => (
              <button
                key={sl.key}
                type="button"
                onClick={() => setI(k)}
                aria-label={`Show picture ${k + 1} of ${n}`}
                aria-current={k === i}
                className={cn(
                  'h-2 rounded-full transition-all duration-300',
                  s.fill
                    ? k === i
                      ? 'w-6 bg-white'
                      : 'w-2 bg-white/40 hover:bg-white/70'
                    : k === i
                      ? 'w-6 bg-[#C25608]'
                      : 'w-2 bg-[#2a1a10]/20 hover:bg-[#2a1a10]/40',
                )}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export default function LoginPage() {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [promo, setPromo] = useState<PromoSlide[]>([]);
  // Set by the inactivity sign-out; shown once, then forgotten.
  const [idleNotice] = useState(() => {
    try {
      return sessionStorage.getItem(IDLE_FLAG_KEY) === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.removeItem(IDLE_FLAG_KEY);
    } catch {
      /* nothing to forget */
    }
  }, []);

  // Return to the page that sent us here — the installed app starts at /app, which
  // then picks the dashboard or the till for the person who signed in.
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  const next = from && from !== '/login' ? from : '/dashboard';

  useEffect(() => {
    if (isAuthenticated) navigate(next, { replace: true });
  }, [isAuthenticated, navigate, next]);

  // Sign-in has to work on a cold, offline start, so a failure here is not an
  // error — the built-in pictures simply keep showing.
  useEffect(() => {
    let cancelled = false;
    api
      .get<PromoSlide[]>('/api/promo')
      .then((rows) => {
        if (!cancelled) setPromo(rows);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // In the holiday season, only the holiday cards. Otherwise the admin's slides
  // (Administration → Login screen) lead; the built-in poster stands in until there
  // are any. The brochure photos always follow.
  const slides: Slide[] =
    inSeason()
      ? SEASON
      : [...(promo.length ? promo : [FALLBACK_SLIDE]).map(fromPromo), ...SHOWCASE];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter your username and password.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.post<LoginResponse>('/api/auth/login', { email: email.trim(), password });
      setAuthUser(res.user, res.token);
      navigate(next, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Check your connection.');
    } finally {
      setLoading(false);
    }
  };

  const watchCaps = (e: React.KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.('CapsLock') ?? false);

  const inputCls =
    'w-full rounded-xl border border-input bg-background py-3 pl-10 pr-3 text-[15px] text-foreground outline-none transition placeholder:text-muted-foreground/60 focus:border-primary focus:ring-4 focus:ring-primary/15';

  return (
    <div className="min-h-screen bg-background md:grid md:h-screen md:grid-cols-12">
      {/* Carousel — 8 of 12 columns */}
      {/* A plain, light panel with room around each picture; holiday cards fill it instead. */}
      <aside
        className={cn(
          'relative hidden overflow-hidden bg-white md:col-span-8 md:flex md:flex-col',
          slides.every((sl) => sl.fill) ? '' : 'md:px-16 md:py-14 lg:px-24 lg:py-16 xl:px-32',
        )}
      >
        <div className="min-h-0 flex-1">
          <Showcase slides={slides} />
        </div>
      </aside>

      {/* Sign-in — 4 of 12 columns */}
      <main className="flex min-h-screen flex-col justify-center border-l border-border bg-white px-6 py-10 sm:px-10 md:col-span-4 md:min-h-0 md:overflow-y-auto md:px-8 lg:px-10 xl:px-14">
        <div className="mx-auto w-full max-w-[380px]">
          <div className="flex items-center gap-3">
            <img src="/logo.jpeg" alt="" className="h-12 w-12 rounded-xl object-cover ring-1 ring-border" />
            <div>
              <div className="text-base font-semibold leading-tight text-foreground">Booklab Bookshop</div>
              <div className="text-xs text-muted-foreground">Staff portal</div>
            </div>
          </div>

          <h1 className="mt-10 text-[28px] font-semibold leading-tight tracking-tight text-foreground">Welcome back</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">Sign in with your username or email to continue.</p>

          <form onSubmit={submit} noValidate className="mt-8 space-y-5">
            {idleNotice && !error && (
              <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                You were signed out because Booklab wasn’t used for a while. Sign in again to continue.
              </div>
            )}
            {error && (
              <div role="alert" className="rounded-xl border border-[#9b2626]/20 bg-[#fdf0f0] px-4 py-3 text-sm text-[#9b2626]">
                {error}
              </div>
            )}

            <div>
              <label htmlFor="login-user" className="mb-1.5 block text-sm font-medium text-foreground">
                Username or email
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  id="login-user"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoFocus
                  spellCheck={false}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputCls}
                  placeholder="e.g. mumias.cashier"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-password" className="mb-1.5 block text-sm font-medium text-foreground">
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyUp={watchCaps}
                  onKeyDown={watchCaps}
                  onBlur={() => setCapsLock(false)}
                  className={cn(inputCls, 'pr-11')}
                  placeholder="Your password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {capsLock && <p className="mt-1.5 text-xs text-[#a26a00]">Caps Lock is on.</p>}
            </div>

            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-[15px] font-semibold text-primary-foreground shadow-sm transition hover:bg-primary/90 focus:outline-none focus:ring-4 focus:ring-primary/25 disabled:opacity-60"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          <p className="mt-6 text-center text-xs text-muted-foreground">Forgot your password? Ask your manager or the administrator.</p>

          <div className="mt-10 border-t border-border pt-6">
            <a href="/" className="inline-flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-primary">
              <ArrowLeft className="h-3.5 w-3.5" /> Back to booklabbookshop.co.ke
            </a>
          </div>
        </div>
      </main>
    </div>
  );
}
