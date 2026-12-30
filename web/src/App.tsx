/**
 * The frame of the app: where each part stands, on a phone and on a desktop. It draws nothing of
 * its own besides the banner and the header; every other part is a feature.
 *
 * The places, each marked with `data-slot` so tests and browser scripts can find them:
 *
 *   banner     the prototype line
 *   header     the name of the site (from the settings) and the language switch
 *   map        features/map (in a script of its own, fetched after the page shows), and
 *              features/pins drawn inside the same place
 *   search     features/search: on the map, at the top (desktop: at the top of the left column)
 *   results    features/results, inside the Sheet: `ResultsHead` at its top (the count line and
 *   filters    the filter chips, marked `filters`), `Results` below it. Only once a place is chosen
 *   timebar    features/timebar: under the map on a phone, floating on it on a desktop
 *   image      features/image (in a script of its own): over everything under the header
 *
 * The outer element says which layout is drawn: `data-size="phone"` or `"desktop"`.
 * The map's place is marked `data-map-area`, and whatever lies over the map is marked
 * `data-map-cover` with its side: `mapPadding()` in `map/handle.ts` reads those.
 */
import { Component, lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type MouseEvent, type ReactNode } from 'react';
import { Banner } from './components/Banner.tsx';
import { Notice } from './components/Notice.tsx';
import { Sheet } from './components/Sheet.tsx';
import { useSettings } from './data/settings.ts';
import './design/base.css';
import './design/components.css';
import './design/layout.css';
import { useScreen } from './design/screen.ts';
import Pins from './features/pins/index.tsx';
import Results, { ResultsHead } from './features/results/index.tsx';
import Search from './features/search/index.tsx';
import Timebar from './features/timebar/index.tsx';
import { useT } from './i18n/index.ts';
import { useApp, type Lang } from './store/store.ts';

const LANGS: readonly Lang[] = ['nl', 'en'];

const loadMapFeature = () => import('./features/map/index.tsx');
const loadImagePage = () => import('./features/image/index.tsx');

/** Shows `fallback` instead of its children when drawing them fails (a script that did not arrive). */
class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * A part that comes in a script of its own. While the script is on its way `waiting` shows; when
 * it does not arrive, `missing` shows with a way to ask again, and the rest of the page works on.
 */
function Later({ load, waiting, missing }: { load: () => Promise<{ default: ComponentType }>; waiting: ReactNode; missing: (retry: () => void) => ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  // A new attempt needs a new `lazy`, because the old one remembers that it failed: `attempt`
  // is in the list below for that reason only.
  const Part = useMemo(() => lazy(load), [load, attempt]);
  return (
    <Boundary key={attempt} fallback={missing(() => setAttempt((n) => n + 1))}>
      <Suspense fallback={waiting}>
        <Part />
      </Suspense>
    </Boundary>
  );
}

function LanguageSwitch() {
  const t = useT();
  const lang = useApp((s) => s.lang);
  const setLang = useApp((s) => s.setLang);
  return (
    <div className="lang-switch" role="group" aria-label={t('lang.label')}>
      {LANGS.map((code) => (
        <button key={code} type="button" lang={code} aria-pressed={lang === code} onClick={() => setLang(code)}>
          {t(`lang.short.${code}`)}
          <span className="visually-hidden"> {t(`lang.${code}`)}</span>
        </button>
      ))}
    </div>
  );
}

export default function App() {
  const t = useT();
  const size = useScreen();
  const desktop = size === 'desktop';
  const settings = useSettings();
  const lang = useApp((s) => s.lang);
  const hasPlace = useApp((s) => s.place !== null);

  useEffect(() => {
    document.title = settings.name;
  }, [settings.name]);

  // The name leads back to the start: no place, no image. A click that asks for a new tab is left alone.
  function goHome(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const app = useApp.getState();
    app.openImage(null);
    app.setPlace(null);
  }

  return (
    <div className="app" data-size={size}>
      <a className="skip-link" href="#search">
        {t('layout.skip')}
      </a>
      <Banner />
      <header className="app-header" data-slot="header">
        <a className="app-name" href={`/${lang}/`} onClick={goHome}>
          {settings.name}
        </a>
        <LanguageSwitch />
      </header>
      <main className="app-main">
        <div className="app-stage sheet-host">
          <section className="app-map" data-slot="map" data-map-area="" aria-label={t('layout.map')}>
            <Later
              load={loadMapFeature}
              waiting={<p className="app-map-note">{t('layout.mapLoading')}</p>}
              missing={(retry) => (
                <div className="app-map-note">
                  <Notice onRetry={retry}>{t('missing.map-library')}</Notice>
                </div>
              )}
            />
            <Pins />
          </section>
          <div className="app-side" data-map-cover={desktop ? 'left' : undefined}>
            <section className="app-search" id="search" tabIndex={-1} data-slot="search" aria-label={t('layout.search')} data-map-cover={desktop ? undefined : 'top'}>
              <Search />
            </section>
            <Sheet open={hasPlace} label={t('layout.results')} head={<ResultsHead />}>
              <Results />
            </Sheet>
          </div>
        </div>
        <section className="app-timebar" data-slot="timebar" aria-label={t('layout.timebar')} data-map-cover={desktop ? 'bottom' : undefined}>
          <Timebar />
        </section>
        <div className="app-image" data-slot="image">
          <Later
            load={loadImagePage}
            waiting={null}
            missing={(retry) => (
              <div className="app-map-note">
                <Notice onRetry={retry}>{t('missing.image')}</Notice>
              </div>
            )}
          />
        </div>
      </main>
    </div>
  );
}
