/**
 * Keeps the store and the address bar the same.
 *
 *  - When the page opens, the state is read from the address (`urlToState`). Without a
 *    language in the address the visit starts in `firstLanguage()`.
 *  - When the store changes, the address is rewritten: a new entry in the browser's history
 *    when a place or an image was chosen (so Back returns to the place or image before it),
 *    and the same entry replaced for everything else (the period while the handle is dragged or
 *    an animation plays, the filters, the language). Those rewrites wait until the state has
 *    been still for a moment: browsers allow only so many per second.
 *  - Back and Forward put the state of that address in the store again.
 */
import { DEFAULT_PERIOD, useApp, type AppState } from './store.ts';
import { firstLanguage, stateToUrl, urlToState, type UrlState } from './url.ts';

/** How long the state has to be still before the address is rewritten in place. */
const SETTLE_MS = 250;

/** The state an address stands for: what it carries, and the starting value for what it does not. */
function stateOfAddress(url: string): Partial<AppState> {
  const read = urlToState(url);
  return {
    lang: read.lang ?? firstLanguage(),
    place: read.place ?? null,
    period: read.period ?? { ...DEFAULT_PERIOD },
    periodFromLink: read.periodFromLink === true,
    filters: read.filters ?? { saleOnly: false, photosOnly: false },
    imageId: read.imageId ?? null,
    radiusM: 150,
    hover: null,
  };
}

function samePlace(a: UrlState, b: UrlState): boolean {
  return JSON.stringify(a.place) === JSON.stringify(b.place) && a.imageId === b.imageId;
}

/**
 * Starts the mirroring. Call it once, before the first render, in a browser. Returns a function
 * that stops it (used by tests).
 */
export function startUrlSync(): () => void {
  const here = (): string => window.location.pathname + window.location.search;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let applying = false;

  const write = (how: 'push' | 'replace'): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const url = stateToUrl(useApp.getState());
    if (url === here()) return;
    try {
      if (how === 'push') window.history.pushState(null, '', url);
      else window.history.replaceState(null, '', url);
    } catch {
      // The browser refused (too many rewrites in a short time): the next change tries again.
    }
  };

  // 1. The address decides how the page starts. The language goes into the address right away.
  applying = true;
  useApp.setState(stateOfAddress(here() + window.location.hash));
  applying = false;
  write('replace');

  // 2. The store decides what the address says from then on.
  const unsubscribe = useApp.subscribe((state, before) => {
    if (applying) return;
    document.documentElement.lang = state.lang;
    if (!samePlace(state, before)) {
      // Whatever was waiting belongs to the place before: write it first, then add the new entry.
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        const waiting = stateToUrl({ ...state, place: before.place, imageId: before.imageId });
        try {
          if (waiting !== here()) window.history.replaceState(null, '', waiting);
        } catch {
          // see above
        }
      }
      write('push');
      return;
    }
    if (stateToUrl(state) === stateToUrl(before)) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => write('replace'), SETTLE_MS);
  });

  // 3. Back and Forward.
  const onPop = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    applying = true;
    const next = stateOfAddress(here() + window.location.hash);
    // Going back is the visitor's own doing: no intro plays over it.
    useApp.setState({ ...next, periodFromLink: true, touched: true });
    applying = false;
    document.documentElement.lang = useApp.getState().lang;
  };
  window.addEventListener('popstate', onPop);
  document.documentElement.lang = useApp.getState().lang;

  return () => {
    if (timer !== undefined) clearTimeout(timer);
    unsubscribe();
    window.removeEventListener('popstate', onPop);
  };
}
