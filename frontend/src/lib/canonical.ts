/**
 * The shop's one real address. Every page tells search engines to list it here, so a
 * copy reached through any other hostname is credited to www.booklabbookshop.co.ke.
 */
export const SITE_ORIGIN = 'https://www.booklabbookshop.co.ke';

function setCanonical(pathname: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.appendChild(link);
  }
  link.href = SITE_ORIGIN + (pathname === '' ? '/' : pathname);
}

/** Keeps the canonical tag on the page being shown (index.html holds the homepage's). */
type PathRouter = {
  state: { location: { pathname: string } };
  subscribe: (fn: (state: { location: { pathname: string } }) => void) => unknown;
};

export function trackCanonical(router: PathRouter) {
  setCanonical(router.state.location.pathname);
  router.subscribe((state) => setCanonical(state.location.pathname));
}
