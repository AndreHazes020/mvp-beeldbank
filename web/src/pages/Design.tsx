/**
 * `/_design`: every shared component in every state, for reviewers and for the people who build
 * the features. It is a tool, not a page for visitors: its own headings are plain English and
 * are not in the translation files. The sample texts are the Dutch a visitor would read.
 *
 * `?lang=en` (or the switch at the top) shows the texts the components bring themselves in
 * English. The pictures are drawn here, so the page never asks another site for anything.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge } from '../components/Badge.tsx';
import { Banner } from '../components/Banner.tsx';
import { Button } from '../components/Button.tsx';
import { Card } from '../components/Card.tsx';
import { Chip } from '../components/Chip.tsx';
import { Icon, ICON_NAMES } from '../components/Icon.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { Notice } from '../components/Notice.tsx';
import { Sheet, type SheetRest } from '../components/Sheet.tsx';
import { Skeleton } from '../components/Skeleton.tsx';
import '../design/base.css';
import '../design/components.css';
import '../design/layout.css';
import { ScreenFrame, type ScreenSize } from '../design/screen.ts';
import { useT } from '../i18n/index.ts';
import { loadMapLibrary } from '../map/handle.ts';
import { addSlots, SLOTS } from '../map/slots.ts';
import { useApp, type Lang } from '../store/store.ts';
import { firstLanguage } from '../store/url.ts';
import './design.css';

/* ---- Pictures drawn here: a row of canal houses in greys, different for every number ---- */

function standIn(seed: number, w: number, h: number): string {
  let state = seed * 7919 + 17;
  const next = (): number => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  const grey = (light: number): string => `hsl(40 5% ${Math.round(light)}%)`;
  const n = (value: number): string => value.toFixed(1);
  const quay = h * 0.8;
  let houses = '';
  let x = -w * 0.03;
  while (x < w) {
    const width = w * (0.11 + next() * 0.07);
    const height = h * (0.36 + next() * 0.24);
    const top = quay - height;
    const light = 34 + next() * 24;
    houses += `<rect x="${n(x)}" y="${n(top)}" width="${n(width + 0.5)}" height="${n(height)}" fill="${grey(light)}"/>`;
    const gable = next();
    if (gable < 0.4) houses += `<path d="M${n(x)} ${n(top + 0.5)}L${n(x + width / 2)} ${n(top - width * 0.5)}L${n(x + width)} ${n(top + 0.5)}z" fill="${grey(light)}"/>`;
    else if (gable < 0.8) houses += `<rect x="${n(x + width * 0.28)}" y="${n(top - width * 0.42)}" width="${n(width * 0.44)}" height="${n(width * 0.44)}" fill="${grey(light)}"/>`;
    const rows = Math.max(2, Math.floor(height / (h * 0.11)));
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < 3; col++) {
        houses += `<rect x="${n(x + width * (0.14 + col * 0.27))}" y="${n(top + h * 0.035 + row * h * 0.1)}" width="${n(width * 0.17)}" height="${n(h * 0.06)}" fill="${grey(light - 16 + next() * 8)}"/>`;
      }
    }
    x += width;
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">` +
    `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${grey(88)}"/><stop offset="1" stop-color="${grey(78)}"/></linearGradient></defs>` +
    `<rect width="${w}" height="${h}" fill="url(#s)"/>${houses}` +
    `<rect y="${n(quay)}" width="${w}" height="${n(h * 0.035)}" fill="${grey(30)}"/>` +
    `<rect y="${n(quay + h * 0.035)}" width="${w}" height="${n(h - quay)}" fill="${grey(62)}"/>` +
    `<rect y="${n(quay + h * 0.09)}" width="${w}" height="${n(h * 0.012)}" fill="${grey(70)}"/>` +
    `<rect y="${n(quay + h * 0.14)}" width="${w}" height="${n(h * 0.01)}" fill="${grey(56)}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** A piece of pale map to lay the floating parts on: water rings and a few streets. */
function MapStandIn() {
  return (
    <svg className="d-map" viewBox="0 0 400 700" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="400" height="700" fill="var(--map-pale)" />
      <g fill="none" stroke="#dbe2e3" strokeLinecap="round">
        <path d="M-40 250C80 330 300 330 440 240" strokeWidth="16" />
        <path d="M-40 330C90 420 310 420 440 320" strokeWidth="12" />
        <path d="M-40 410C100 510 310 510 440 400" strokeWidth="12" />
        <path d="M-40 500C110 610 320 600 440 490" strokeWidth="14" />
        <path d="M190 -20C200 200 210 420 230 720" strokeWidth="10" />
      </g>
      <g fill="none" stroke="#ffffff" strokeWidth="5" strokeLinecap="round">
        <path d="M-20 120L420 170M60 -20L40 720M330 -20L350 720M-20 640L420 600M120 300L150 560M270 290L290 540" />
      </g>
      <path d="M118 372L282 352" fill="none" stroke="var(--ink)" strokeWidth="3" strokeLinecap="round" />
      <circle cx="205" cy="361" r="46" fill="rgb(27 26 23 / 0.06)" stroke="var(--ink)" strokeWidth="1" strokeDasharray="3 4" />
    </svg>
  );
}

/* ---- Small helpers for laying out the page ---- */

function Section({ id, title, note, children }: { id: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="d-section" id={id} data-design-section={id}>
      <h2>{title}</h2>
      {note !== undefined && <p className="d-note">{note}</p>}
      {children}
    </section>
  );
}

function State({ name, children, wide = false }: { name: string; children: ReactNode; wide?: boolean }) {
  return (
    <figure className="d-state" data-wide={wide ? 'true' : undefined}>
      <div className="d-state-sample">{children}</div>
      <figcaption>{name}</figcaption>
    </figure>
  );
}

function Swatch({ token, name, use, dark = false }: { token: string; name: string; use: string; dark?: boolean }) {
  return (
    <li className="d-swatch">
      <span className="d-swatch-colour" style={{ background: `var(${token})` }} data-dark={dark ? 'true' : undefined} />
      <span className="d-swatch-name">{name}</span>
      <code>{token}</code>
      <span className="d-swatch-use">{use}</span>
    </li>
  );
}

const FOCUS_RING = { outline: '2px solid var(--ink)', outlineOffset: '2px', boxShadow: '0 0 0 2px var(--paper)' } as const;

/* ---- Sample content ---- */

const COUNT_LINE = '15 beelden op of bij Lindengracht 93 en 60 meer in de Lindengracht. 4 zijn als print te bestellen. 23 andere staan in het archief, hier zonder beeld.';

const SAMPLE_CARDS = [
  { title: 'Lindengracht 93, gezien naar de Brouwersgracht', meta: 'Jacob Olie, 1894', where: 'op dit adres, 40 m', forSale: true, seed: 3, ratio: 4 / 3 },
  { title: 'Noordermarkt met de Noorderkerk', meta: 'Onbekende maker, ca. 1910', where: 'op dit adres, 120 m', forSale: true, seed: 8, ratio: 3 / 4 },
  { title: 'Brouwersgracht, hoek Lindengracht, tijdens het ijsvermaak', meta: 'Onbekende maker, 1917', where: 'ergens in deze straat', forSale: false, seed: 12, ratio: 3 / 2 },
  { title: 'Palmgracht gezien naar de Lijnbaansgracht', meta: 'Onbekende maker, 1921', where: 'ergens in deze straat', forSale: false, seed: 21, ratio: 4 / 3 },
] as const;

function SampleCards({ count = SAMPLE_CARDS.length }: { count?: number }) {
  return (
    <div className="card-grid">
      {SAMPLE_CARDS.slice(0, count).map((card) => (
        <Card key={card.seed} title={card.title} meta={card.meta} where={card.where} forSale={card.forSale} ratio={card.ratio} picture={standIn(card.seed, 400, Math.round(400 / card.ratio))} onOpen={() => {}} />
      ))}
    </div>
  );
}

function SampleHead() {
  const [sale, setSale] = useState(false);
  const [photos, setPhotos] = useState(false);
  return (
    <div className="d-results-head">
      <p className="text-sm">{COUNT_LINE}</p>
      <div className="chip-row">
        <Chip pressed={sale} onPressedChange={setSale}>
          Alleen als print te bestellen
        </Chip>
        <Chip pressed={photos} onPressedChange={setPhotos}>
          Alleen foto's
        </Chip>
      </div>
    </div>
  );
}

function SampleSearch() {
  return (
    <div className="d-search float">
      <Icon name="search" />
      <span>Lindengracht 93</span>
      <IconButton icon="close" label="Wis het zoekveld" size="sm" />
    </div>
  );
}

function SampleTimebar() {
  return (
    <div className="d-timebar">
      <p className="period-label">1900–1925</p>
      <p className="text-sm text-quiet">kaart van 1909</p>
      <div className="d-decades" aria-hidden="true">
        {[2, 3, 5, 4, 9, 14, 22, 30, 26, 18, 12, 9, 7, 5, 6, 4].map((height, index) => (
          <span key={index} style={{ height: `${height * 1.4}px` }} data-in={index >= 6 && index <= 8 ? 'true' : undefined} />
        ))}
      </div>
      <div className="chip-row">
        <Chip>17e eeuw</Chip>
        <Chip selected>rond 1900</Chip>
        <Chip>tussen de oorlogen</Chip>
        <Chip>wederopbouw</Chip>
        <Chip>nu</Chip>
      </div>
    </div>
  );
}

/** A phone in small: the map, the search field, the sheet at one rest, the time bar under it. */
function PhoneFrame({ start }: { start: SheetRest }) {
  const [rest, setRest] = useState<SheetRest>(start);
  return (
    <State name={`Sheet, phone, starts ${start} (now ${rest}): drag the bar, press it, or use the arrow keys on it`}>
      <ScreenFrame.Provider value="phone">
        <div className="d-phone" data-size="phone" data-sheet-frame={start}>
          <div className="d-stage sheet-host">
            <MapStandIn />
            <div className="app-search">
              <SampleSearch />
            </div>
            <Sheet label={`Beelden van deze plek (${start})`} mode="phone" rest={rest} onRestChange={setRest} head={<SampleHead />}>
              <SampleCards />
            </Sheet>
          </div>
          <div className="app-timebar">
            <SampleTimebar />
          </div>
        </div>
      </ScreenFrame.Provider>
    </State>
  );
}

function DesktopFrame() {
  return (
    <State name="Sheet, desktop: a panel in the left column under the search field; the time bar floats on the map" wide>
      <ScreenFrame.Provider value="desktop">
        <div className="d-desktop sheet-host" data-size="desktop">
          <MapStandIn />
          <div className="app-side">
            <div className="app-search">
              <SampleSearch />
            </div>
            <Sheet label="Beelden van deze plek (desktop)" mode="desktop" head={<SampleHead />}>
              <SampleCards />
            </Sheet>
          </div>
          <div className="app-timebar">
            <SampleTimebar />
          </div>
        </div>
      </ScreenFrame.Provider>
    </State>
  );
}

/**
 * Fetches the map library the way the app does and draws one small map with a shape on it. The
 * shape only shows when the library's worker script runs, so "ok" means the split-off script,
 * its worker and the four slot layers all work in this build.
 */
function MapCheck() {
  const [result, setResult] = useState<'idle' | 'loading' | 'ok' | 'failed'>('idle');
  const [detail, setDetail] = useState('');
  const box = useRef<HTMLDivElement | null>(null);

  async function run(): Promise<void> {
    if (box.current === null) return;
    setResult('loading');
    try {
      const lib = await loadMapLibrary();
      const map = new lib.Map({
        container: box.current,
        style: {
          version: 8,
          sources: {
            shape: {
              type: 'geojson',
              data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[4.87, 52.365], [4.915, 52.365], [4.915, 52.382], [4.87, 52.382], [4.87, 52.365]]] } },
            },
          },
          layers: [
            { id: 'paper', type: 'background', paint: { 'background-color': '#f4f3ee' } },
            { id: 'shape', type: 'fill', source: 'shape', paint: { 'fill-color': '#b3272d', 'fill-opacity': 0.8 } },
          ],
        },
        center: [4.8925, 52.3731],
        zoom: 11,
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
      });
      const failed = new Promise<never>((_, reject) => {
        map.on('error', (event) => reject(event.error));
        window.setTimeout(() => reject(new Error('the map did not finish drawing in 20 seconds')), 20_000);
      });
      await Promise.race([map.once('idle'), failed]);
      addSlots(map);
      const drawn = map.queryRenderedFeatures({ layers: ['shape'] }).length;
      const slots = SLOTS.filter((slot) => map.getLayer(slot) !== undefined).length;
      setDetail(`${drawn} shape drawn, ${slots} of ${SLOTS.length} slot layers`);
      setResult(drawn > 0 && slots === SLOTS.length ? 'ok' : 'failed');
    } catch (error) {
      setDetail(error instanceof Error ? error.message : String(error));
      setResult('failed');
    }
  }

  return (
    <div className="d-mapcheck">
      <Button onClick={() => void run()} busy={result === 'loading'}>
        Load the map library
      </Button>
      <p className="text-sm" data-map-check={result}>
        {result === 'idle' && 'Not asked for yet: the page works without it.'}
        {result === 'loading' && 'Fetching the library and its worker…'}
        {result === 'ok' && `ok: ${detail}`}
        {result === 'failed' && `failed: ${detail}`}
      </p>
      <div className="d-mapcheck-box" ref={box} />
    </div>
  );
}

function LanguageToggle() {
  const lang = useApp((s) => s.lang);
  const setLang = useApp((s) => s.setLang);
  return (
    <div className="chip-row">
      {(['nl', 'en'] as const).map((code) => (
        <Chip key={code} selected={lang === code} onClick={() => setLang(code)}>
          {code === 'nl' ? 'Nederlands' : 'English'}
        </Chip>
      ))}
    </div>
  );
}

function initialLanguage(): Lang {
  const asked = new URLSearchParams(window.location.search).get('lang');
  return asked === 'nl' || asked === 'en' ? asked : firstLanguage();
}

export default function Design() {
  const t = useT();
  const lang = useApp((s) => s.lang);
  const [sale, setSale] = useState(true);
  const [photos, setPhotos] = useState(false);

  useEffect(() => {
    useApp.setState({ lang: initialLanguage() });
    document.title = 'Components';
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const sizes: ScreenSize[] = ['phone', 'desktop'];

  return (
    <div className="d-page">
      <Banner />
      <header className="d-header">
        <h1>Components</h1>
        <p className="d-note">
          Every shared part of the app in every state. The look in one line: a quiet gallery. Paper-white walls, ink text, and one red that means two things only: this can become a print, and this is where you are in time. What you touch is round; what you look at is square.
        </p>
        <LanguageToggle />
      </header>

      <Section id="colour" title="Colour" note="All text pairs reach at least 4.5 to 1 on paper. Red is never used for an error, a link or decoration.">
        <ul className="d-swatches">
          <Swatch token="--paper" name="Paper" use="every surface" />
          <Swatch token="--white" name="Mat white" use="the mat of a framed picture, fields" />
          <Swatch token="--ink" name="Ink" use="text, frames, the focus ring, a chip that is on" dark />
          <Swatch token="--ink-2" name="Ink, second" use="makers, years, credits" dark />
          <Swatch token="--ink-3" name="Ink, quiet" use="hints, where-lines; never under 12 px" dark />
          <Swatch token="--line-strong" name="Edge" use="the edge of a control" dark />
          <Swatch token="--wash-2" name="Wash" use="a notice, a waiting picture (shown at double strength)" />
          <Swatch token="--red" name="Map red" use="the print button, the sale mark, the time handle" dark />
          <Swatch token="--red-deep" name="Map red, pressed" use="the red button pointed at or pressed" dark />
          <Swatch token="--map-pale" name="Pale map" use="today's map under the old ones" />
          <Swatch token="--map-age-tone" name="Age tone" use="fades in over the map before 1900" />
        </ul>
      </Section>

      <Section id="type" title="Type" note="Fraunces for the name, titles and the period; Libre Franklin for everything you press or scan. Latin letters only, both served from this site.">
        <div className="d-type">
          <p className="period-label">1900–1925</p>
          <p className="d-type-name">.period-label, the period on the time bar: lining figures of equal width</p>
          <p className="app-name">Working title</p>
          <p className="d-type-name">.app-name, the name in the header</p>
          <h1>De Lindengracht in 1894</h1>
          <p className="d-type-name">h1 or .title-lg, 36 / 40</p>
          <h2>Op of bij dit adres</h2>
          <p className="d-type-name">h2 or .title-md, 28 / 32</p>
          <h3>Elders in deze straat</h3>
          <p className="d-type-name">h3 or .title-sm, 21 / 26</p>
          <p className="text-lg">Typ een adres, straat of plek. Deze maat is voor het zoekveld en voor korte inleidingen.</p>
          <p className="d-type-name">.text-lg, 18 / 26</p>
          <p>{COUNT_LINE}</p>
          <p className="d-type-name">body, 16 / 24</p>
          <p className="text-sm text-quiet">Jacob Olie, 1894. Collectie Stadsarchief Amsterdam, publiek domein.</p>
          <p className="d-type-name">.text-sm .text-quiet, 14 / 20</p>
          <p className="text-xs">op dit adres, 40 m</p>
          <p className="d-type-name">.text-xs, 12 / 16: the smallest size</p>
        </div>
      </Section>

      <Section id="shape" title="Space, corners, shadows" note="Space goes in steps of 4 px. Pictures and cards have square corners; controls are round.">
        <div className="d-row">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((step) => (
            <State key={step} name={`--space-${step}`}>
              <span className="d-space" style={{ width: `var(--space-${step})` }} />
            </State>
          ))}
        </div>
        <div className="d-row">
          <State name="--r-look: 0, pictures and cards">
            <span className="d-corner" style={{ borderRadius: 'var(--r-look)' }} />
          </State>
          <State name="--r-panel, paper on the map">
            <span className="d-corner" style={{ borderRadius: 'var(--r-panel)' }} />
          </State>
          <State name="--r-touch, buttons and fields">
            <span className="d-corner" style={{ borderRadius: 'var(--r-touch)' }} />
          </State>
          <State name="--r-sheet, the top of the sheet">
            <span className="d-corner" style={{ borderRadius: 'var(--r-sheet) var(--r-sheet) 0 0' }} />
          </State>
          <State name="--r-pill, chips and round buttons">
            <span className="d-corner" style={{ borderRadius: 'var(--r-pill)' }} />
          </State>
          <State name="--shadow-float (.float)">
            <span className="d-corner float" style={{ border: 0 }} />
          </State>
          <State name="--shadow-frame, with --mat and --frame">
            <span className="d-corner" style={{ border: 'var(--frame)', background: 'var(--mat-color)', boxShadow: 'var(--shadow-frame)' }} />
          </State>
        </div>
      </Section>

      <Section id="icon" title="Icon" note="Thin ink lines on a 24 px grid, in the colour of the text around them.">
        <ul className="d-icons">
          {ICON_NAMES.map((name) => (
            <li key={name}>
              <Icon name={name} size={24} />
              <code>{name}</code>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="button" title="Button" note="One red button per screen at most: the step towards a print.">
        <div className="d-row">
          <State name="primary, large">
            <Button variant="primary" size="lg">
              Lijst deze foto in, vanaf € 100
            </Button>
          </State>
          <State name="primary">
            <Button variant="primary">Lijst deze prent in</Button>
          </State>
          <State name="primary, busy">
            <Button variant="primary" busy>
              Lijst deze prent in
            </Button>
          </State>
          <State name="primary, disabled">
            <Button variant="primary" disabled>
              Lijst deze prent in
            </Button>
          </State>
        </div>
        <div className="d-row">
          <State name="secondary (the default)">
            <Button>Laat het me weten</Button>
          </State>
          <State name="secondary, icon">
            <Button icon="share">Deel deze plek</Button>
          </State>
          <State name="secondary, large">
            <Button size="lg">Gebruik mijn locatie</Button>
          </State>
          <State name="secondary, keyboard focus">
            <Button style={FOCUS_RING}>Laat het me weten</Button>
          </State>
          <State name="secondary, busy">
            <Button busy>Laat het me weten</Button>
          </State>
          <State name="secondary, disabled">
            <Button disabled>Laat het me weten</Button>
          </State>
        </div>
        <div className="d-row">
          <State name="quiet">
            <Button variant="quiet">Meld een probleem</Button>
          </State>
          <State name="quiet, icon after">
            <Button variant="quiet" iconAfter="external">
              Bekijk bij de bron
            </Button>
          </State>
          <State name="a link that looks like a button">
            <Button href="#button" icon="link">
              Kopieer de link
            </Button>
          </State>
          <State name="block: as wide as its room" wide>
            <Button variant="primary" size="lg" block>
              Lijst deze foto in, vanaf € 100
            </Button>
          </State>
        </div>
      </Section>

      <Section id="icon-button" title="IconButton" note="Always 44 px to hit. The label is its name for screen readers and its tooltip.">
        <div className="d-row">
          <State name="plain">
            <IconButton icon="close" label={t('action.close')} />
          </State>
          <State name="plain, small drawing">
            <IconButton icon="close" label={t('action.close')} size="sm" />
          </State>
          <State name="float, for on the map">
            <span className="d-on-map">
              <IconButton icon="locate" label="Gebruik mijn locatie" variant="float" />
            </span>
          </State>
          <State name="float, pair">
            <span className="d-on-map">
              <IconButton icon="plus" label="Zoom in" variant="float" />
              <IconButton icon="minus" label="Zoom uit" variant="float" />
            </span>
          </State>
          <State name="pressed (a switch that is on)">
            <IconButton icon="filter" label="Filters" pressed />
          </State>
          <State name="not pressed">
            <IconButton icon="filter" label="Filters" pressed={false} />
          </State>
          <State name="keyboard focus">
            <IconButton icon="share" label="Deel" style={FOCUS_RING} />
          </State>
          <State name="disabled">
            <IconButton icon="left" label="Vorige" disabled />
          </State>
        </div>
      </Section>

      <Section id="badge" title="Badge" note="The sale badge is the only mark on a card that uses the red. It never sits on a sensitive image.">
        <div className="d-row">
          <State name="sale">
            <Badge kind="sale" />
          </State>
          <State name="quiet">
            <Badge>verdwenen straat</Badge>
          </State>
          <State name="quiet, a place name">
            <Badge>Weesp</Badge>
          </State>
        </div>
      </Section>

      <Section id="chip" title="Chip" note="A filter that is on turns ink and gets a tick. The red is not used here.">
        <div className="d-row">
          <State name="filter, on (press it)">
            <Chip pressed={sale} onPressedChange={setSale}>
              Alleen als print te bestellen
            </Chip>
          </State>
          <State name="filter, off (press it)">
            <Chip pressed={photos} onPressedChange={setPhotos}>
              Alleen foto's
            </Chip>
          </State>
          <State name="one of a row, chosen">
            <Chip selected>rond 1900</Chip>
          </State>
          <State name="one of a row">
            <Chip>tussen de oorlogen</Chip>
          </State>
          <State name="shortcut with an icon">
            <Chip icon="pin">Lindengracht</Chip>
          </State>
          <State name="keyboard focus">
            <Chip style={FOCUS_RING}>wederopbouw</Chip>
          </State>
          <State name="disabled">
            <Chip disabled>17e eeuw</Chip>
          </State>
        </div>
        <State name=".chip-row: scrolls sideways when the row is too long" wide>
          <div className="d-narrow">
            <div className="chip-row">
              <Chip>17e eeuw</Chip>
              <Chip selected>rond 1900</Chip>
              <Chip>tussen de oorlogen</Chip>
              <Chip>wederopbouw</Chip>
              <Chip>nu</Chip>
            </div>
          </div>
        </State>
      </Section>

      <Section id="notice" title="Notice" note="One calm line when something is missing. No red, no alarm; the rest of the page keeps working.">
        <div className="d-column">
          <State name="plain" wide>
            <Notice>{t('missing.maps')}</Notice>
          </State>
          <State name="with a way to try again" wide>
            <Notice onRetry={() => {}}>{t('missing.cell')}</Notice>
          </State>
          <State name="in a narrow room: the line wraps, the action stays" wide>
            <div className="d-narrow">
              <Notice onRetry={() => {}}>Adressen zoeken lukt nu even niet. Straten, plekken en buurten vind je nog wel.</Notice>
            </div>
          </State>
        </div>
      </Section>

      <Section id="skeleton" title="Skeleton" note="Holds the place of what is still loading. The slow pulse stops when the visitor asked for less motion.">
        <div className="d-row">
          <State name="lines">
            <div className="d-skeleton-lines">
              <Skeleton />
              <Skeleton width="70%" />
              <Skeleton width="40%" />
            </div>
          </State>
          <State name="picture, 4 to 3">
            <div className="d-card-room">
              <Skeleton shape="picture" />
            </div>
          </State>
          <State name="card">
            <div className="d-card-room">
              <Skeleton shape="card" />
            </div>
          </State>
        </div>
      </Section>

      <Section id="card" title="Card" note="An image that can be ordered hangs framed: white mat, thin dark frame, the frame's shadow on the wall. Every other image lies plain on the paper.">
        <div className="d-row">
          <State name="for sale, landscape">
            <div className="d-card-room">
              <Card {...cardProps(0)} />
            </div>
          </State>
          <State name="for sale, portrait">
            <div className="d-card-room">
              <Card {...cardProps(1)} />
            </div>
          </State>
          <State name="for sale, pointed at from the map">
            <div className="d-card-room">
              <Card {...cardProps(0)} active />
            </div>
          </State>
          <State name="plain">
            <div className="d-card-room">
              <Card {...cardProps(2)} />
            </div>
          </State>
          <State name="plain, pointed at from the map">
            <div className="d-card-room">
              <Card {...cardProps(3)} active />
            </div>
          </State>
          <State name="plain, keyboard focus">
            <div className="d-card-room d-card-focus">
              <Card {...cardProps(3)} />
            </div>
          </State>
          <State name="picture did not load">
            <div className="d-card-room">
              <BrokenCard />
            </div>
          </State>
          <State name="for sale, picture did not load">
            <div className="d-card-room">
              <BrokenCard forSale />
            </div>
          </State>
          <State name="no picture given">
            <div className="d-card-room">
              <Card title="Lindengracht 93, bouwtekening van de voorgevel" meta="Onbekende maker, 1887" onOpen={() => {}} />
            </div>
          </State>
          <State name="still loading">
            <div className="d-card-room">
              <Skeleton shape="card" />
            </div>
          </State>
        </div>
        {sizes.map((size) => (
          <State key={size} name={size === 'phone' ? '.card-grid in a phone sheet: 390 px wide, 16 px at the sides' : '.card-grid in the desktop panel: 420 px wide, 24 px at the sides'} wide>
            <div className="d-grid-room" data-size={size}>
              <SampleCards />
            </div>
          </State>
        ))}
      </Section>

      <Section
        id="sheet"
        title="Sheet"
        note="On a phone the list of images slides up over the map and rests low, half or full; the time bar stays under it, in reach of the thumb. On a desktop it is a panel beside the map. The search field, the count line, the chips and the time bar in these frames are stand-ins that show the intended look; the features build the real ones."
      >
        <div className="d-frames">
          <PhoneFrame start="low" />
          <PhoneFrame start="half" />
          <PhoneFrame start="full" />
        </div>
        <div className="d-frames">
          <DesktopFrame />
        </div>
      </Section>

      <Section id="banner" title="Banner" note="On every page, above the header.">
        <State name="the prototype line" wide>
          <Banner />
        </State>
        <State name="in a phone's width" wide>
          <div className="d-narrow">
            <Banner />
          </div>
        </State>
      </Section>

      <Section id="map-library" title="Map library" note="The map library is a script of its own that the first page does not wait for. This button fetches it the way the app does and draws one shape through its worker.">
        <MapCheck />
      </Section>
    </div>
  );
}

function cardProps(index: number) {
  const card = SAMPLE_CARDS[index];
  return { title: card.title, meta: card.meta, where: card.where, forSale: card.forSale, ratio: card.ratio, picture: standIn(card.seed, 400, Math.round(400 / card.ratio)), onOpen: () => {} };
}

/** A card whose picture cannot load: the address is not a picture at all. */
function BrokenCard({ forSale = false }: { forSale?: boolean }) {
  return <Card title="Lindengracht, gezien naar de Lijnbaansgracht" meta="Onbekende maker, 1902" where="ergens in deze straat" forSale={forSale} picture="data:image/png;base64,AAAA" onOpen={() => {}} />;
}
