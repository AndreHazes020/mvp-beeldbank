# The web app

A static single-page app: a map of Amsterdam, a time bar, and the images of the place you chose.
This file is for whoever builds a feature on top of the foundation. It says what is already
there, what each feature has to keep to, and which choices were made once so that nobody has to
make them again.

Contents: [Running it](#running-it) · [Where things are](#where-things-are) ·
[The look](#the-look) · [The layout and its places](#the-layout-and-its-places) ·
[What a feature file must give](#what-a-feature-file-must-give) · [Components](#components) ·
[The sheet](#the-sheet) · [Words](#words) · [The store and the address](#the-store-and-the-address) ·
[Data](#data) · [Shared logic](#shared-logic) · [The map](#the-map) ·
[What a visitor downloads](#what-a-visitor-downloads) · [Tests](#tests) ·
[Browser checks](#browser-checks) · [The design page](#the-design-page) ·
[Measured](#measured) · [Open points](#open-points)

## Running it

All from the top folder of the repository.

| What | Command |
| --- | --- |
| The app while you work on it | `npm run dev` |
| The build, into `web/dist/` | `npm run build` |
| The build, served | `npm run preview` |
| Every unit test (pipeline and web) | `npm test` |
| The web tests only, or one file | `npx vitest run --root web` · `npx vitest run --root web test/logic/period.test.ts` |
| Types of the app and its tests | `npm run typecheck` |
| Types of `vite.config.ts` and `server/` | `npx tsc -p web/tsconfig.node.json --noEmit` |
| The made-up data, written to a folder | `node web/e2e/make-fixture.mjs [folder]` |
| Does the browser harness still guard the network? | `node web/e2e/harness-selftest.mjs` |
| The browser checks of the foundation | `node web/e2e/foundation.mjs` |

Both servers also serve the pipeline's files (`data/out/`) at `/data/`: see [Data](#data).
`/nl/` and `/en/` open the app, `/_design` the page with every component.

## Where things are

```
web/
  index.html
  vite.config.ts             build, dev server, and the settings of the unit tests
  tsconfig.json              the app, its tests, ../shared
  tsconfig.node.json         vite.config.ts and server/ (they run in Node)
  server/data-files.ts       serves data/out/ at /data/ (dev and preview)
  src/
    main.tsx                 /_design opens the design page, everything else the app
    App.tsx                  the layout: banner, header, and a place for every feature
    store/                   types.ts, store.ts (the one store), url.ts (state <-> address), sync.ts
    data/                    loaders.ts, settings.ts, fetch.ts, prices.example.json, examples.json
    logic/                   filters, period, places, map-chooser, format, geo: no React, no fetch
    i18n/                    index.ts, common.nl.json, common.en.json
    map/                     handle.ts (the one map, the map library), slots.ts (layer order)
    design/                  tokens.css, base.css, components.css, layout.css, screen.ts
    components/              Button, IconButton, Badge, Banner, Card, Chip, Icon, Notice, Sheet, Skeleton
    features/<name>/         map, pins, timebar, search, results, image: one folder per feature task
    pages/Design.tsx         the /_design page
  test/                      unit tests, in the same folders as src/
  e2e/                       harness.mjs, make-fixture.mjs, harness-selftest.mjs, foundation.mjs
```

## The look

A quiet gallery, not a nostalgia theme. The map is the room. Everything else is paper laid on
it: paper-white surfaces, ink-black text, and one accent. The pictures and the old maps bring
the colour; the interface stays out of their way. All numbers are in `src/design/tokens.css`
as custom properties. **Use those names in every stylesheet. Do not write a colour, a size, a
radius, a shadow or a duration by hand.**

### The two typefaces

| Role | Family | Token | Where |
| --- | --- | --- | --- |
| Titles, the name of the site, the large period | Fraunces (variable, with its optical-size axis) | `--font-serif` | `h1`–`h3`, `.title-lg`, `.title-md`, `.title-sm`, `.period-label`, the name in the header |
| Everything else | Libre Franklin (variable) | `--font-sans` | text, buttons, chips, labels, numbers |

Why these two: Fraunces has the character the design asks for, and its optical-size axis draws
the large period with fine, sharp strokes and a small title with sturdier ones, from one
file. Libre Franklin is a plain, even sans-serif that stays readable at 12 px and has figures
of equal width for counts that change in place.

They come from the packages `@fontsource-variable/fraunces` and
`@fontsource-variable/libre-franklin`. Only the Latin file of each is in the build (one file
per family, upright only). So:

- **There is no italic.** `font-synthesis: none` is set, so an `<em>` stays upright. Do not
  rely on slanted text; use weight or the quiet colour instead.
- Weights are free between 100 and 900. Use the tokens: `--weight-text` 400, `--weight-label`
  550 (buttons, chips, badges), `--weight-strong` 650, `--weight-title` 430 (the serif).
- A letter outside Latin (Greek, Cyrillic) falls back to the system's font. Titles of images
  are Dutch, so that is rare.

The scale is 12, 14, 16, 18 (sans) and 21, 28, 36 (serif), each with its line height:

| Class or element | Size / line | Use |
| --- | --- | --- |
| `.text-xs` | 12 / 16 | credits, the smallest labels. Never smaller than this |
| `.text-sm` | 14 / 20 | second lines, chips, the count line |
| body | 16 / 24 | text, buttons, fields |
| `.text-lg` | 18 / 26 | a lead sentence |
| `h3`, `.title-sm` | 21 / 26 | the title of a section, the title of an image on its page |
| `h2`, `.title-md` | 28 / 32 | a page title on a phone |
| `h1`, `.title-lg` | 36 / 40 | a page title on a desktop |
| `.period-label` | 28 to 44 px, grows with the window | the period on the time bar: the largest letters of the app |

`.text-quiet` gives the second-line colour. `.numbers` gives figures of equal width: put it on
every number that changes while you look at it (a count, a distance). `.period-label` has them
built in, so the label does not wobble while the handle moves.

### Colours

| Token | Value | For | Contrast |
| --- | --- | --- | --- |
| `--paper` | `#fbfbf8` | every surface | |
| `--white` | `#ffffff` | the mat of a framed picture, a field you type in | |
| `--ink` | `#1b1a17` | text, frames, the focus ring | 16.8 on paper |
| `--ink-2` | `#55514a` | second-line text: makers, years, credits | 7.6 on paper |
| `--ink-3` | `#6f6a62` | quiet text: hints, placeholders | 5.2 on paper, 4.7 on a wash, 4.8 on the pale map |
| `--line` | ink at 14% | hairlines between parts | |
| `--line-strong` | `#8a867f` | the edge of a control | 3.5 on paper |
| `--wash`, `--wash-2` | ink at 5.5% and 10% | a quiet fill (chip, notice, waiting picture), and the same pointed at | |
| `--red` | `#b3272d` | the one accent | 6.2 on paper; white on it 6.5 |
| `--red-deep` | `#8f1d23` | the accent pointed at or pressed | white on it 8.9 |
| `--red-wash` | red at 8% | a faint red ground | |
| `--scrim` | ink at 45% | over the map when something opens on top of it | |
| `--map-pale`, `--map-age-tone`, `--map-grain` | | for the map feature: the ground of today's map, the warm tone and the paper grain that fade in before 1900 | |

The contrast numbers come from `node data/work/scratch-b1/contrast.mjs` (see [Measured](#measured)).
Text is never lighter than `--ink-3`; `--line-strong` is for edges, not for text.

**The rule for red.** The accent is the red old maps were coloured in by hand, and it means
two things only:

1. *This leads to a print*: the red button (`<Button variant="primary">`, at most one on a
   screen), the little frame in the sale badge, and whatever else marks "for sale" (a pin, a
   count).
2. *This is where you stand in time*: the handle of the time bar.

Red is never an error colour, never a link colour, never the focus ring, never decoration.
A problem is said in one calm grey line (`Notice`). A chip that is on is ink, not red.

### Space, shape, shadow

- **Space** goes in steps of 4 px: `--space-1` 4, `-2` 8, `-3` 12, `-4` 16, `-5` 24, `-6` 32,
  `-7` 48, `-8` 64. `--edge` is the distance from the side of the screen to what floats on
  the map (12 px on a phone, 16 px on a desktop). `--touch` is 44 px: the smallest thing a thumb
  has to hit. `--panel-w` is the 420 px column of a desktop.
- **Shape follows use.** What you touch is round: buttons and fields `--r-touch`, chips and
  round buttons `--r-pill`, the top of the sheet `--r-sheet`. What you look at keeps the square
  corners of paper and frames: pictures and cards `--r-look` (0). Paper that floats on the map
  has `--r-panel`.
- **Two shadows, with two meanings.** `--shadow-float` says "this paper lies on the map"
  (search field, panel, time bar on a desktop, a round button on the map): use the class
  `.float`. `--shadow-frame` says "this picture hangs framed on the wall" and belongs to the
  for-sale card only, together with `--mat`, `--mat-bevel` and `--frame`. A plain card has no
  box, no border and no shadow. Do not put a shadow on anything else.
- **Layers**: `--z-map` 0, `--z-map-ui` 10 (credits and controls on the map), `--z-timebar` 20,
  `--z-sheet` 30, `--z-search` 40, `--z-image` 50, `--z-top` 60.

### Motion

| Token | Time | For |
| --- | --- | --- |
| `--dur-quick` | 120 ms | a press, a colour |
| `--dur` | 220 ms | a chip, a notice, the panel appearing |
| `--dur-sheet` | 340 ms, with `--ease-sheet` | the sheet between its rests |
| `--dur-map` | 600 ms | one map fading into the next |
| `--dur-fly` | 1200 ms | the map flying to a place |

`--ease` is the curve for everything but the sheet. Motion answers what the visitor did; nothing
moves to draw attention. When the visitor asked the system for less motion, every one of these
tokens is 0, so a stylesheet that uses them needs no rule of its own. A script asks
`reducedMotion()` or `useReducedMotion()` from `src/design/screen.ts` (a map flight becomes a
jump, an animation that plays the centuries does not start by itself). The one case that needs
a rule of its own is a loop (the waiting shimmer of a skeleton, the line on a busy button):
switch it off under `@media (prefers-reduced-motion: reduce)`, as `components.css` does.

### Focus and touch

One focus ring everywhere, for the keyboard only: 2 px ink, 2 px away, with a paper line under
it so it also shows on the map and on a dark frame. It is set once in `base.css` on
`:focus-visible`; do not restyle it and do not remove it. Everything a finger presses is at
least 44 px high and wide (`min-height: var(--touch)`), also when the drawing inside it is
smaller.

## The layout and its places

`App.tsx` draws the banner and the header and gives every feature a place. The outer element
carries `data-size="phone"` or `data-size="desktop"`; a desktop is a window at least 900 px wide.

```
phone (data-size="phone")                 desktop (data-size="desktop")
+--------------------------------+        +----------------------------------------------------+
| banner                         |        | banner                                             |
| header: name          NL  EN   |        | header: name                               NL  EN  |
+--------------------------------+        +----------------------------------------------------+
| [ search                     ] |        | [ search        ]                                  |
|                                |        | +---------------+                                  |
|             map                |        | | results       |             map                  |
|            (pins)              |        | | (a panel:     |            (pins)                |
|  .---------------------------. |        | |  head, then   |                                  |
|  | results (the sheet:       | |        | |  the list)    |                                  |
|  |  handle, head, the list)  | |        | |               |   +----------------------------+ |
+--------------------------------+        | +---------------+   | time bar                   | |
| time bar                       |        |                     +----------------------------+ |
+--------------------------------+        +----------------------------------------------------+
```

The page itself never scrolls: the list scrolls inside the sheet or panel, the map pans.

**Tell the two layouts apart with `data-size`, not with a media query:**

```css
.my-part { ... }                                 /* phone first */
[data-size='desktop'] .my-part { ... }
```

In a component, `useScreen()` from `src/design/screen.ts` gives `'phone'` or `'desktop'`.
That is the one place where "desktop" is decided, and it lets the design page show a phone
layout on a wide screen.

Every place is marked with `data-slot`, so tests and browser scripts can find it:

| `data-slot` | Who fills it | Where it is, and what the place itself brings |
| --- | --- | --- |
| `banner` | `Banner` (done) | the prototype line, on every page |
| `header` | App (done) | the name from the settings (a link back to the start: no place, no image) and the language switch |
| `map` | `features/map`, and `features/pins` in the same place | the whole area under the header (phone: above the time bar). Its ground is `--map-pale`. Also marked `data-map-area` |
| `search` | `features/search` | phone: on the map at the top, `--edge` from the sides. Desktop: at the top of the 420 px column. The place has no look: the feature draws its own paper (`.float`, `.field`). It has `id="search"` for the skip link |
| `results` | `features/results`, inside the `Sheet` | phone: the sheet over the map. Desktop: a panel in the column under the search field. **Only there once a place is chosen** (`place !== null`) |
| `filters` | `ResultsHead` of `features/results` | the top of the sheet or panel, always in view |
| `timebar` | `features/timebar` | phone: a strip under the map, paper with a line above it, clear of the home bar of the phone. Desktop: floating paper at the bottom of the map, to the right of the column. The feature decides its height |
| `image` | `features/image` | over the map, the search field, the list and the time bar; the banner and the header stay in view above it |

Things to know about a place:

- **Search on a phone.** The sheet at its highest rest stops `--search-room` (68 px) under the
  top of the map area, so the closed search field stays in view above it. Keep the closed field
  at most 48 px high (`.field` is 44). The list of suggestions may hang down over the sheet:
  the search place lies above it (`--z-search`).
- **The image place** takes no room and no clicks while the image feature draws nothing. When
  it draws, its outer element should fill the place (`position: absolute; inset: 0` or
  `height: 100%`), bring its own paper ground, take the keyboard focus when it opens, give it
  back when it closes, and close with Escape (`openImage(null)`). The place has no look and no
  behaviour of its own.
- **What covers the map.** The map's place is marked `data-map-area`, and App marks what lies
  over it with `data-map-cover="top|left|bottom"` (phone: search field and sheet; desktop: the
  column and the time bar). `mapPadding()` reads those marks: see [The map](#the-map). If your
  feature lays something large over the map, mark it the same way.

## What a feature file must give

Each feature owns its folder `src/features/<name>/`. The foundation put a stand-in in each
`index.tsx` that only shows its name; replace the file, keep its exports:

| File | Export | Note |
| --- | --- | --- |
| `features/map/index.tsx` | default: the component | fetched in a script of its own after the page shows (App loads it lazily). Creates the map and calls `registerMap` |
| `features/pins/index.tsx` | default | drawn inside the map's place, at once, before the map is there: use `useMap()`, which gives `null` until the map is ready |
| `features/timebar/index.tsx` | default | |
| `features/search/index.tsx` | default | |
| `features/results/index.tsx` | default `Results` (the list) and the named `ResultsHead` (count line and filter chips) | both drawn inside the `Sheet`, only once a place is chosen |
| `features/image/index.tsx` | default | fetched in a script of its own. Always drawn: return `null` while `imageId` is `null` |

Rules for every feature:

- **Mark the outer element your feature draws with `data-feature="<name>"`** (`map`, `pins`,
  `timebar`, `search`, `results`, `results-head`, `image`), as the stand-ins do. The browser
  checks of the foundation wait for those marks, and the whole-journey checks can use them.
- Your texts go in `messages.nl.json` and `messages.en.json` in your folder: see [Words](#words).
- Your styles go in a stylesheet in your folder, imported by your component. Class names start
  with your feature's name (`.timebar-handle`), so two features never meet. `base.css`,
  `components.css` and `layout.css` are loaded by App; do not import them again and do not
  change them from a feature.
- Do not import `maplibre-gl` itself outside `features/map/` and `map/handle.ts`: see
  [The map](#the-map). `import type { ... } from 'maplibre-gl'` is always fine.
- A file that fails to load never empties the page: show a `Notice` in your own place and work
  on with what you have (see [Data](#data)).
- If a script that App loads lazily does not arrive, App shows the notice with "try again" in
  that place by itself; you do not have to.

## Components

All in `src/components/`, all shown in every state on `/_design`. Each file starts with a
comment that shows how to use it.

| Component | Props (default first) | What it is |
| --- | --- | --- |
| `Button` | `variant: 'secondary' \| 'primary' \| 'quiet'`, `size: 'md' \| 'lg'`, `icon`, `iconAfter`, `block`, `busy`, `href`, and everything a button (or, with `href`, a link) takes | a button with words. `primary` is the red one: the step towards a print, at most one on a screen. With `href` it is a link that looks the same. `busy` shows a moving line and blocks the press |
| `IconButton` | `icon`, `label` (required: what it does, in words), `variant: 'plain' \| 'float'`, `size: 'md' \| 'sm'`, `pressed` | a round button with only an icon. `float` is a paper disc with a shadow, for on the map. Always 44 px to hit. Give `pressed` for a switch |
| `Badge` | `kind: 'quiet' \| 'sale'`, `children` | `kind="sale"` without children says "Als print te bestellen" with the little red frame. Never on a sensitive image (rule 12) |
| `Banner` | `children` | the prototype line. App shows it. A page App does not draw must show it too |
| `Card` | `title`, `titleLang` ('nl'), `picture`, `ratio` (4/3), `meta`, `where`, `forSale`, `href`, `onOpen`, `active`, and everything an `article` takes | one image in a list. See below |
| `Chip` | `pressed` + `onPressedChange`, or `selected`, or just `onClick`; `icon` | a small round-ended button in a row: a filter (on or off, with a tick when on), one of a row of periods (`selected`), a shortcut. Put chips in an element with the class `chip-row` |
| `Icon` | `name`, `size` (20), `label` | one of 29 line drawings; `ICON_NAMES` lists them. Without `label` a screen reader skips it |
| `Notice` | `children`, `onRetry`, `action` | the calm one-line message of Review Focus 2. With `onRetry` it ends in "Probeer opnieuw" |
| `Sheet` | `label`, `head`, `children`, `open` (true), `mode`, `rest`, `onRestChange` | the list beside or over the map: see [The sheet](#the-sheet) |
| `Skeleton` | `shape: 'line' \| 'picture' \| 'card'`, `width`, `ratio` | a quiet grey shape that holds the place of what is loading. Screen readers skip it: say `state.loading` once in words |

Icons: `search`, `close`, `back`, `forward`, `left`, `right`, `up`, `down`, `plus`, `minus`,
`check`, `locate`, `pin`, `frame`, `share`, `link`, `copy`, `external`, `mail`, `bell`, `info`,
`warning`, `retry`, `play`, `pause`, `clock`, `layers`, `filter`, `list`. If you need another,
add it to `Icon.tsx` in the same hand (a 24 by 24 box, strokes of 1.6, round ends, no fill)
and it shows on the design page by itself.

### The card

```tsx
<Card
  title={img.t}
  picture={pictureUrl(img, 200 * devicePixelRatio, settings)}
  ratio={img.w / img.h}
  meta="Jacob Olie, 1894"
  where="op dit adres, 40 m"
  forSale={forSale}
  href={stateToUrl({ ...state, imageId: img.id })}
  onOpen={(e) => { e.preventDefault(); openImage(img.id); }}
  active={hover?.imageId === img.id}
  onPointerEnter={() => setHover({ imageId: img.id })}
/>
```

- `forSale` makes it a framed picture: a white mat with a cut edge, a thin ink frame, the
  shadow of the frame on the wall, and the sale badge. Every other image is plain: the picture
  straight on the paper, no box. That difference is the one loud thing in the list; keep the
  rest of a list quiet.
- The whole card is one link (with `href`) or one button (with only `onOpen`). With both, the
  link keeps working for "open in a new tab" and `onOpen` opens the image in place.
- The title is the text of the picture (`alt`) and is marked as Dutch (`lang="nl"`), because
  titles stay in the source's language.
- Without `picture`, or when the picture does not load, a quiet block says so
  (`card.pictureMissing`) and the card still works.
- `ratio` keeps the list from jumping while pictures arrive: always give it when you know it.
- `active` draws the ink outline of "the map points at this one" (the store's `hover`).
- Cards hang two in a row in an element with the class `card-grid`, in the sheet as in the
  panel. Use `<Skeleton shape="card" />` in the same grid while a list loads.

### Small helpers

In `base.css`: `.float` (paper on the map: ground, corner, shadow), `.field` (a field to type
in: white, 44 px, ink edge on hover), `.rule` (a hairline), `.card-grid`, `.visually-hidden`
(for screen readers only), `.numbers`, `.text-quiet`, and the type classes above. In
`components.css`: `.chip-row` (a row of chips that scrolls sideways when it does not fit).

## The sheet

`Sheet` holds the list of images. App already draws it, with `ResultsHead` as its head and
`Results` as its children, and only while a place is chosen.

**On a phone** it slides up over the map and stops at three rests:

| Rest | What shows | The list |
| --- | --- | --- |
| `low` | the handle, the head (count line, filter chips) and a 56 px strip of the first cards; never more than 46% of the map area | does not scroll; a drag on the cards moves the sheet |
| `half` | half of the map area | scrolls |
| `full` | everything up to 68 px under the top, so the search field stays in view | scrolls |

How it moves:

- **Drag** the handle or the head, or at `low` the cards that peek out. The sheet follows the
  finger once it has moved 6 px and more up or down than sideways. Let go slowly and it goes to
  the nearest rest; flick (faster than 0.5 px per ms) and it goes one rest further in that
  direction. The move between rests takes `--dur-sheet` (340 ms) on `--ease-sheet`, a curve
  that starts fast and lands softly. With reduced motion it jumps.
- **Press** the handle: one rest up; from `full` back to `low`.
- **Keyboard**: the handle is a button; Arrow Up and Arrow Down move one rest. When the
  keyboard reaches a card while the sheet is `low`, the sheet comes up to `half` so the card
  can be seen.
- From `half` and `full` the list scrolls by itself; a drag on the list never moves the sheet
  there (only the handle and head do). Back at `low` the list starts at its top again.

**On a desktop** it is a panel in the column: no handle, no rests, as high as its list needs
and no higher than the column; the list scrolls inside it.

The rest lives in a small store of its own, so another feature can read or set it:

```ts
import { useSheet } from '../../components/Sheet.tsx';
useSheet.getState().setRest('low');          // for example when a pin on the map is chosen
const rest = useSheet((s) => s.rest);        // 'low' | 'half' | 'full'
```

`setPlace` does not change the rest; a feature that wants the sheet low after a new search sets
it. The phone sheet marks itself `data-map-cover="bottom"`, so `mapPadding()` knows how much of
the map it hides at its rest.

Technical notes: the element a sheet sits in needs the class `sheet-host` (App's map area has
it; it makes the element positioned and a size container). That class also cuts off what
hangs below the element's edge with `overflow: clip`. Do not turn that into `overflow: hidden`
on a sheet host: a browser scrolls a hidden box to show whatever gets the keyboard focus, and
that pushes the map and the search field off the screen. At the half rest the lower part of
the list is below the edge; the list knows (`scroll-padding-bottom`), so a card that gets the
focus is scrolled into the part that shows. `node web/e2e/foundation.mjs` walks a list of 14
cards with the Tab key to check both. The rests are written in the
stylesheet with container units (`cqh`), so they follow the map area without a script; only
the height of the low rest is measured, because it depends on how high your head is. `Sheet`
can also be steered from outside with `rest` and `onRestChange`, and forced to a layout with
`mode`; the design page does both.

## Words

Every text a visitor reads comes from a translation file (design rule 27).

- `src/i18n/common.nl.json` and `common.en.json`: words several features share.
- `src/features/<name>/messages.nl.json` and `messages.en.json`: the texts of one feature. Its
  keys get `<name>.` in front by themselves: `placeholder` in the search feature is
  `search.placeholder`.
- A file is a flat or nested object; nested keys are joined with dots. A text can hold blanks:
  `"Bekijk bij {label}"`.
- A plural is an object: `{ "one": "{count} beeld", "other": "{count} beelden" }`, picked by
  the blank `count`. Add `"zero"` when "none" needs its own wording.

```ts
import { t, useT, formatNumber, formatEuro } from '../../i18n/index.ts';

const t = useT();                              // in a component: draws again when the language changes
t('search.placeholder');
t('count.images', { count: 12345 });           // "12.345 beelden" / "12,345 images"
t('missing.' + error.what);                    // the calm line for a LoadError
formatNumber(1900, 'nl');                      // "1900": four digits are never split, so a year stays a year
formatEuro(90, 'en');                          // "€ 90"
```

Outside a component, `t()` (imported, not from the hook) uses the language of the store.
A number in a blank is written the way the language does. A key that does not exist comes back
as the key, with an error on the console (so a browser check fails on it). `test/i18n/` fails
when a key exists in one language only, or when two files give the same key.

Already in the common files: `banner.text`, `lang.*`, `layout.*` (names of the places for
screen readers), `sheet.raise`, `sheet.lower`, `badge.sale`, `card.pictureMissing`,
`action.retry`, `action.close`, `state.loading`, `count.images` (a plural), and one
`missing.<what>` line for every kind of file a loader can miss. Put a word in the common files
only when a second feature needs it too.

Dutch says "je". Titles of images are not translated. Years and periods are written the same
in both languages: `periodText({ from: 1900, to: 1925 })` gives `1900–1925`, and
`yearsText(img, lang)` gives `1895`, `1890–1900` or `ca. 1895`.

## The store and the address

One store, `useApp` in `src/store/store.ts`, exactly as "Shared contracts" in the plan gives
it: `lang`, `place`, `period`, `periodFromLink`, `radiusM`, `filters`, `imageId`, `groupIds`,
`hover`, `mapShown`, `intro`, `touched`, and a setter for each. Also exported from there:
the types `Lang`, `Place`, `Period`, `Filters`, `Radius`, `AppState`, and `RADII`,
`PERIOD_MIN` (1550), `PERIOD_MAX` (this year), `PERIOD_STEP` (5), `DEFAULT_PERIOD`
(1900–1925).

```ts
const period = useApp((s) => s.period);        // in a component
useApp.getState().setPlace({ type: 'street', slug: 'lindengracht-11' });
```

What the setters do besides setting:

- `setPlace(p)` puts the radius back to 150 m and clears `hover`. It does not touch the period.
- `setPeriod(p)` clamps to 1550 … this year and keeps `from < to` (`clampPeriod`).
- `setLang(l)` also remembers the choice for the next visit.
- `touch()` marks that the visitor has used something. Call it on the first real action in
  your feature (a drag of the handle, a typed letter, a pan of the map); it ends the drift for
  good and lets the period into the address.

**The address** mirrors the store (`store/url.ts`, `store/sync.ts`; `main.tsx` starts it):

```
/<lang>/?p=<place>&t=<from>-<to>&i=<image id>&f=<s|p|sp>
p:  a~<lon>~<lat>~<label>~<streetSlug>~<houseNumber>     s~<slug>     r~<slug>     h~<code>     x~<lon>~<lat>~<label>
```

- You never write the address yourself. Change the store; the address follows. For a link
  (`href` of a card, a share link) use `stateToUrl({ ...state, imageId })`.
- Choosing a place or an image adds an entry to the browser's history, so Back returns to the
  one before. Everything else (the period while the handle is dragged or an animation plays,
  the filters, the language) rewrites the current entry, once the state has been still for
  250 ms: browsers allow only so many rewrites per second.
- Back and Forward put the state of that address back in the store.
- The period is in the address only once there is a place, the visitor has touched something,
  or the link carried one. Until then the address stays `/<lang>/`, so the slow drift through
  the centuries on arrival does not turn into a link with a fixed period.
- `periodFromLink` is true when the page opened with a period in its address. The intro must
  not fight such a link (Review Focus 3): do not start the drift, do not move the period.
- A first visit without a language in the address follows the choice remembered from an
  earlier visit, and without one the browser's language: Dutch for `nl*`, English otherwise
  (`firstLanguage()`).
- Reading never throws: a part that is unknown or broken is dropped and the rest is read.

## Data

Dev and preview serve the pipeline's folder `data/out/` at `/data/`
(`server/data-files.ts`): the right type for `.pbf`, `.webp`, `.bin`, `.geojson` and the rest,
zipped on the way when the browser accepts it, and **404 in plain text for a file that is not
there**, never the page of the app. Every other unknown path gives the app. To serve another
folder, set the environment variable `PHOTO_MAP_DATA` to its path (the browser harness does).

### Loaders

`src/data/loaders.ts` has one function per file. Each asks once and keeps the answer (calling
again gives the same promise), rejects with a `LoadError { what, status? }` when the file
cannot be read, and tries again at the next call after a failure.

| Loader | File under `/data/` | Gives | `what` |
| --- | --- | --- | --- |
| `loadTimeline()` | `app/timeline.bin` | `Timeline` (every place with its images' years and flags) | `timeline` |
| `loadStreets()` | `index/streets.json` | `IndexStreet[]` (streets with images) | `streets` |
| `loadAreas()` | `index/areas.json` | `IndexArea[]` | `areas` |
| `loadStreetsAll()` | `app/streets-all.json` | `StreetAll[]` (every street, for search) | `streets-all` |
| `loadStreetLines()` | `app/streets-all.geojson` | `Map<slug, shape>`; `streetLines(shape)` turns one into lines | `street-lines` |
| `loadSpots()` | `app/spots.json` | `Spot[]` (well-known places) | `spots` |
| `loadHoods()` | `app/hoods.geojson` | the outlines of districts and neighbourhoods | `hoods` |
| `loadCellIndex()` | `index/cells.json` | `IndexCell[]` | `cells` |
| `cellsCovering(cells, bbox)` | | the `[z, x, y]` of the cells that touch a box | |
| `loadCell(z, x, y)` | `index/cells/<z>/<x>/<y>.json` and its further pages | `IndexImage[]`, all pages | `cell` |
| `loadStreetPage(id, page)` | `index/street/<id>.json`, `<id>.2.json`, … | `IndexImage[]` (page counts from 1) | `street-page` |
| `loadAreaPage(id, page)` | `index/area/<id>.json`, … | `IndexImage[]` | `area-page` |
| `loadImage(id)` | `app/image/<bucket>.json` | `IndexImage \| undefined` (for a link opened cold) | `image` |
| `loadMaps()` | `maps.json` | `MapsFile` | `maps` |
| `loadSettings()` | `settings.json` | `Settings`; the fall-back when the file is not there | `settings` |
| `loadPrices()` | `prices.json` | `Prices`; the made-up example when the file is not there | `prices` |
| `loadIndexManifest()`, `loadAppManifest()` | the two `manifest.json` | counts and sizes | `index-manifest`, `app-manifest` |

When a loader rejects:

```tsx
catch (error) {
  if (error instanceof LoadError) setMissing(error.what);     // then: <Notice onRetry={again}>{t('missing.' + missing)}</Notice>
}
```

`LOAD_KINDS` lists every `what`; the common files have a `missing.<what>` line for each.
"Retries on the next action" (Review Focus 2) is simply calling the loader again.

The shapes of the index files are in `shared/index-format.ts`, of the timeline in
`shared/timeline-format.ts`, of the maps in `shared/maps-config.ts`. The shapes of the files
under `app/` that have no shared type yet (`StreetAll`, `Spot`, `Hoods`, `StreetShape`,
`Prices`) are typed in `loaders.ts`, as the plan describes them.

In a unit test, stub `fetch` and call `resetLoaders()` between tests, so one test's answer is
not kept for the next.

### Settings

`src/data/settings.ts`. The name of the site, the switches, the contact address and how
archive pictures and links are written are read at run time from `/data/settings.json`; the
repository's own `settings.json` ("Working title") is the fall-back and what tests use.

```ts
const settings = useSettings();          // in a component: the fall-back first, then the file
currentSettings();                       // outside a component
applySettings({ ...DEFAULT_SETTINGS, archivePictures: true, archivePictureTemplate: '…{uuid}…' });   // in a test
```

`Settings`: `name`, `archivePhotosForSale`, `archivePictures`, `contactEmail`,
`archivePictureTemplate` (with `{uuid}` where the picture's code goes; empty means no archive
picture, even with `archivePictures` on), `archiveLink` (`'none' | 'afbeelding' | 'detail'`).
A half-written file never breaks the page: a field that is missing or wrong takes the
fall-back's value.

`src/data/examples.json` is an empty list for now: the search task fills it with its three
example places, each `{ "label": …, "place": … }` with `place` a `Place` of the store.

## Shared logic

`src/logic/`: plain functions, no React, no fetch, each with tests on hand-made data under
`test/logic/`. Signatures are those of "Shared contracts" in the plan.

| File | What it answers |
| --- | --- |
| `filters.ts` | `passes(flags, kind, f)`, `hasPicture(flags, s)`, `imagePasses(img, f)`, `imageHasPicture(img, s)`: does an image pass the filters, and is there a picture to show for it |
| `period.ts` | `overlaps`, `clampPeriod`, `shiftPeriod`, `countInPeriod` (`{ all, sale, withPicture, noPicture }`), `decadeCounts`, `oldestYear`, `busiestPeriod`, `nearestPeriodWithImages` |
| `places.ts` | `placesOf(t, place, radiusM, ctx)` gives `{ near, street, all }`: the timeline places that belong to the chosen place; `growRadius(t, place, ctx)` gives the first of 150, 300, 450, 600 m with anything near or on the street (rule 7) |
| `map-chooser.ts` | `chooseMap(maps, period)` (rule 15), `layersFor(entry, maps)` (rule 16, bottom first), `shownAt(entry, maps, mapZoom)` (the map really on screen), `tileZoomAt(mapZoom)`, and `TODAY` (today's map when `maps.json` did not load) |
| `format.ts` | `yearsText`, `periodText`, `pictureUrl`, `sourceLink`, `COMMONS_WIDTHS`, `ARCHIVE_FRONT_PAGE`, `isArchiveAddress` |
| `geo.ts` | `distanceM`, `moveM`, `pointToLineM`, `nearestOnLine`, `circlePolygon`, `bboxAround`, `pointInPolygon` |

Four things worth knowing before you use them:

- **From a place to its images.** The store holds a place by its slug or its position;
  `placesOf` and `growRadius` want what the caller has looked up for it, as
  `ctx = { streetId?, areaId?, hood? }`: the `id` of the street whose `slug` matches (in
  `loadStreets()` or `loadStreetsAll()`), the `id` of the area (in `loadAreas()`), the outline
  of the neighbourhood with that `code` (in `loadHoods()`). A street or area that is not found
  gives empty lists, never an error. Slugs are in the index only since the stage `index` writes
  them: an index built before that has none, and a street link then finds nothing until the
  stage has run again.
- **Pictures.** `pictureUrl(img, widthPx, settings)` gives the address of the picture at about
  that width, or `undefined` when there is none to show. Pass the width on screen times the
  pixel ratio. For a Commons picture it picks the smallest of `COMMONS_WIDTHS`
  (500, 960, 1280, 1920, 3840) that is wide enough; for a Rijksmuseum picture exactly the width
  asked; for an archive image of group 2 the settings' template, and only when
  `archivePictures` is on; for group 3 never anything. **It never gives the print file.** Do not
  build a picture address anywhere else.
- **Links to the source.** `sourceLink(img, settings)` gives `{ href, label }` or `undefined`.
  For an archive record it follows `settings.archiveLink` (rule 11). With `'none'` (the
  fall-back) there is no link to the record: show the image number as text and the one link
  `ARCHIVE_FRONT_PAGE`, never a guessed search link.
- **Counting.** `countInPeriod` with `p = null` counts every year. An image that is linked to
  two streets is stored under both. With `primaryOnly` it counts once, at the place it is shown
  first: use that when the places are the whole city (`placesOf(t, null, …)`). Without it the
  image counts at each of its places, which is right for one street or one marker.

## The map

One map for the whole page (`src/map/handle.ts`, `src/map/slots.ts`).

**The map feature** (Task B2) does this, in this order:

```ts
const maplibre = await loadMapLibrary();            // the library, its stylesheet, and its worker
const map = new maplibre.Map({ container, style, fadeDuration: 0, ... });
await map.once('load');
addSlots(map);                                      // the four empty layers, bottom first
registerMap(map);                                   // from now on everyone may draw
// when the component goes away: registerMap(null); map.remove();
```

**Every other feature** gets the map from the handle and draws in its own band:

```ts
const map = useMap();                               // in a component: null until the map is ready
const map = await whenMapReady();                   // anywhere else

map.addSource('pins', { type: 'geojson', data });
map.addLayer({ id: 'pins-dots', type: 'circle', source: 'pins' }, BEFORE.pins);
```

| Band | `beforeId` to give | Who |
| --- | --- | --- |
| the old maps, and the frame of a live city map | `BEFORE.oldMaps` | map |
| the buildings by year | `BEFORE.buildings` | map |
| the lit-up street, circle or outline, and the dimming of the rest | `BEFORE.highlight` | search |
| the pins | `BEFORE.pins` (on top of everything) | pins |

A layer added with its band's `beforeId` lands at the top of its own band whatever order the
features start in. Start your layer and source ids with your feature's name, and remove only
what you added.

**The map library is not in the first script.** It is large, so the page shows first and the
library follows in a file of its own (`main.tsx` asks for it right after the first draw).
That only holds while no file of the first script imports it. So:

- outside `features/map/` and `map/handle.ts`, write `import type { Map } from 'maplibre-gl'`,
  never a plain import;
- if you need the library itself (a `Marker`, a `LngLatBounds`), take it from
  `await loadMapLibrary()`: it is fetched once and every caller gets the same answer;
- `loadMapLibrary()` also loads the library's stylesheet and tells it where its worker script
  is. Without that a built page draws no vector or GeoJSON layer, so always go through it.
  When the script cannot be fetched it rejects with `LoadError('map-library')` and a later
  call tries again.

`node web/e2e/foundation.mjs` fails when the first script grows past its limit or names the
library, so a plain import somewhere is noticed.

**Fitting a place in view.** `mapPadding()` gives `{ top, right, bottom, left }` in pixels: the
room the search field, the sheet or panel and the time bar take from the map right now.
Pass it to `fitBounds` and `flyTo`, so a place lands in the part of the map that is really
visible. No side takes more than half of the map.

MapLibre here is version 6, newer than most examples: it has no default export
(`import * as maplibregl` or named imports), `map.once('load')` without a callback returns a
promise, and the worker is a separate module file. The package brings no change log: read
its type file, `node_modules/maplibre-gl/dist/maplibre-gl.d.ts`, before relying on memory.

## What a visitor downloads

Two limits, checked by `node web/e2e/foundation.mjs` on a fresh build:

| | Limit (zipped) | Now, with the stand-ins |
| --- | --- | --- |
| Everything needed before the search field can be used: the page, the first script, the first stylesheet, the two fonts | 300 kB | 181.6 kB |
| Everything, with the map library, its stylesheet, its worker, the map feature and the image page | 850 kB | 606.6 kB |

The first script holds App, the store, the shared logic, the components, and the features
search, timebar, pins and results (App imports those four directly). That leaves about 118 kB
zipped for those four features together, their texts and their styles. The map feature and
the image page are scripts of their own. A new lazy script with another name counts towards
the first limit in the check, to stay on the safe side.

## Tests

Unit tests are under `web/test/`, in the same folders as `src/`, and run with vitest in a
made-up browser (jsdom). They never use the network. Write the test first and see it fail.

- A test of plain logic or of something that runs in Node can start with
  `// @vitest-environment node`.
- `test/setup.ts` adds the page checks (`toBeInTheDocument`, …) and clears the page after each
  test.
- The made-up browser says its window is 1024 px wide, so a component draws the **desktop**
  layout unless the test says otherwise. `test/app.test.tsx` shows how to stub `matchMedia` for
  a phone (`windowIs('narrow')`).
- Reset what you share between tests: `useApp.setState({ ... })`, `useSheet.setState({ rest: 'low' })`,
  `applySettings(DEFAULT_SETTINGS)`, `resetLoaders()`.
- Hand-made data you can reuse: `test/logic/hand-timeline.ts` (an address on a street with pins
  at 40, 120 and 200 m, one at 90 m on another street, street and area places; written and read
  back with the real file format) and `test/logic/hand-maps.ts` (the ten maps).
- A test that needs a whole data folder can read the fixture: `makeFixtureInTemp()` from
  `e2e/make-fixture.mjs` writes it to a temporary folder and gives `read(path)` and `remove()`.
  `test/e2e/fixture.test.ts` shows how to answer the loaders' `fetch` from it without a server.
- The tests under `test/` are type-checked together with the app, which knows the browser and
  not Node: an import of `node:fs` there fails `npm run typecheck`. A test that needs Node
  itself belongs next to the Node code under `server/` (checked by `tsconfig.node.json`).

## Browser checks

`web/e2e/harness.mjs` builds the app, serves it, opens it in a real browser (headless Chromium)
and watches what the page does. Every browser check goes through `withApp`:

```js
import { withApp } from './harness.mjs';

await withApp(async ({ page, open, shot, report, data }) => {
  await open('/?p=s~lindengracht-11');          // -> /nl/?p=s~lindengracht-11
  await page.locator('[data-slot="results"]').waitFor();
  await shot('street');                         // data/out/screens/b6/street-phone-nl.png
}, { task: 'b6', size: 'phone', lang: 'nl' });
```

The top of `harness.mjs` lists every option. The ones you will use:

| Option | Values (default first) | |
| --- | --- | --- |
| `task` | `'misc'` | names the screenshot folder `data/out/screens/<task>/` |
| `size` | `'desktop'`, `'phone'` | 1440 × 900, or 390 × 844 with touch |
| `lang` | `'nl'`, `'en'` | the language of the address and of the browser |
| `data` | `'auto'`, `'fixture'`, `'real'` | which data to serve: see below |
| `pictures` | `'standin'`, `'real'` | pictures from Wikimedia and the Rijksmuseum are answered with a drawn stand-in unless `'real'` |
| `network` | `'open'`, `'own'` | `'own'` stops every request that is not to the app's own server |
| `strict` | `true`, `false` | `true` fails the run on a console error or a failed own file |
| `settings`, `prices` | an object | served as `/data/settings.json` and `/data/prices.json` |
| `intercept` | a list | your own answers: `[{ match: '/data/maps.json', status: 500 }, { match: /timeline/, delayMs: 3000 }, { match: /tiles/, abort: true }]`. This is how to check a slow or failing file |
| `reducedMotion` | `false`, `true` | the browser says the visitor wants less motion |

What it guarantees:

- **A request to one of the six archive hosts is stopped before it leaves the machine, and
  the run fails**, whatever else happened. No option turns that off. `node web/e2e/harness-selftest.mjs`
  proves it with a test page that asks in many ways (a picture, a script, a stylesheet, a
  frame, a fetch, a page visit, a WebSocket), behind a dead-end proxy that records what really
  went out.
- **One thing it cannot stop: a WebSocket opened inside a worker.** The browser sends that
  one. The harness notices it, lists it in `archiveAttempts` with `stopped: false`, and fails
  the run with "NOT stopped" in the message. Nothing in the app opens a WebSocket; keep it so,
  and never point one at an archive host from a worker.
- To see archive pictures in a check without the archive, pass
  `settings: { archivePictures: true, archivePictureTemplate: ARCHIVE_PICTURE_STANDIN }`
  (exported by the harness): the address it gives is answered by the harness itself.
- Each run builds into a folder of its own (`web/.e2e/<task>-<process id>/`, not committed,
  removed when the process ends; keep it with `E2E_KEEP=1`). Two people checking at the same
  time never share a build, and `web/dist/` is left alone.
- `withApp` resolves to `{ result, report }`. The report has `archiveAttempts`,
  `consoleErrors`, `failedFiles`, `failedElsewhere`, `stopped`, `standIns`, `ownResponses`.

**Which data.** With `data: 'auto'` the harness serves the real `data/out/` where it is
complete and the fixture for what is missing, chosen separately for images (`index/` and
`app/`) and for maps (`maps.json` and `tiles/`). It prints what it took, and `data.images` and
`data.maps` tell your script (`'real'` or `'fixture'`). A check that names a street or counts
cards should say `data: 'fixture'`, so it gives the same answer on every machine; a check of
how the real city looks says `'auto'` or `'real'`.

**The fixture** (`web/e2e/make-fixture.mjs`) is a tiny made-up city, complete enough for every
loader: 8 streets around one address in the Jordaan, one area, 25 images from 1640 to 1985 of
every kind and rights group, the ten maps with one plain tile each, the settings and the
example prices. Everything in it is made up. Handy to know:

- `HOME` is `[4.88417, 52.37912]`, on the Lindengracht: `?p=a~4.88417~52.37912~Lindengracht%2012~lindengracht-11~12`.
- Streets: `lindengracht-11`, `brouwersgracht-12`, `palmgracht-13`, a street without images
  (Goudsbloemstraat), a vanished one (`achter-de-oude-wal-15`, 1614–1934), `kerkstraat-16` in
  Amsterdam and a Kerkstraat in Weesp (`kerkstraat-106`), and Sint Antoniesbreestraat, also
  known as "St. Antoniesbreestraat". The area is `jordaan`.
- The example of rule 6 is in it, measured from `HOME`: address images at 40 m, 120 m and 200 m
  on the same street and one at 90 m on another street.
- Image ids look like `rijksmuseum:fx-001`. One image is sensitive, some have no picture, and
  there is a long gap in the years, so empty decades show.
- `STREETS`, `AREAS`, `IMAGES` and `HOME` are exported, so a check can compute what it expects
  instead of writing numbers by hand.

`web/e2e/foundation.mjs` holds the checks of the foundation itself: the frame at both sizes,
the sheet's rests, drag and keys, the language switch, the map scripts held back and failing,
the design page, the download sizes, and the data server. It looks for the stand-ins by their
`data-feature` marks; keep those marks on the real features and it keeps passing.

The script `npm run e2e` names two files (`journey.mjs`, `review-focus.mjs`) that the
whole-journey task writes; they are not there yet.

Rules that hold for every check: never ask anything of the archive's hosts, never work around
a bot check, and leave `pictures: 'real'` alone while a data fetch from the same hosts is
running.

## The design page

`/_design` (also `/_design?lang=en`) shows the colours, the type, the shapes, every icon and
every component in every state, the sheet at its three rests in phone frames and as a desktop
panel, and a small live map that proves the map library and its worker load in a built page.
It is a tool for builders and reviewers: its headings are plain English and not in the
translation files, and it is a script of its own that a visitor never downloads.

Screenshots of it at both sizes, and of the frame of the app, are written by
`node web/e2e/foundation.mjs` to `data/out/screens/b1/`.

If you add a component to `src/components/`, add it to `src/pages/Design.tsx` in every state.

## Measured

Each number with the command that gave it, run from the top folder. Sizes are of the build
with the stand-in features; run the command again for today's numbers.

| What | Value | Command |
| --- | --- | --- |
| Needed before the search field can be used (page, script, style, two fonts), zipped | 181,607 bytes | `node web/e2e/foundation.mjs` |
| Everything, with the map library, its style and its worker, zipped | 606,607 bytes | same |
| The map library's script, zipped | 269,525 bytes | same |
| The map library's worker, zipped | 144,986 bytes | same |
| The first script, zipped | 75,990 bytes | same |
| The first stylesheet, zipped | 4,940 bytes | same |
| Fraunces, Latin file | 70,104 bytes | same |
| Libre Franklin, Latin file | 30,272 bytes | same |
| Search field and time bar in view while the map scripts are held back 4 s | after 0.1 to 0.25 s | same |
| Browser checks of the foundation | 115 of 115 pass | same |
| Checks that the harness guards the network | 24 of 24 pass | `node web/e2e/harness-selftest.mjs` |
| The fixture | 63 files, 25 images, 11 timeline places | `node web/e2e/make-fixture.mjs data/work/scratch-b1/fixture-try` |
| Contrast of ink, second-line and quiet text on paper | 16.79, 7.61, 5.18 | `node data/work/scratch-b1/contrast.mjs` |
| Contrast of quiet text on a wash, on the pale map, on white | 4.66, 4.83, 5.37 | same |
| Contrast of white on red, white on deep red, red on paper | 6.47, 8.87, 6.24 | same |
| Contrast of a control's edge on paper, on white | 3.49, 3.62 | same |

(`data/` is not committed, so the contrast script lives only on the build machine; it applies
the usual contrast formula to the values in `tokens.css`.)

## Open points

Choices made in the foundation that someone may want to revisit, and things that could not be
checked yet:

- **Commons widths.** `COMMONS_WIDTHS` starts at 500, the width the index itself carries for
  every Commons picture; 960 and up are the steps the Commons data contract names. If 500
  should not be asked for, take it out of the list in `logic/format.ts`.
- **The front page of the archive's image bank.** `ARCHIVE_FRONT_PAGE` holds an address that
  no builder has opened (nothing here may ask the archive's hosts anything). The phone test
  should open it once.
- **`archiveLink: 'none'`** (the fall-back) gives no link to an archive record at all, only
  the image number as text and that front page.
- **Slugs in the real index.** When the foundation was built, the `data/out/index/` on the
  build machine had been written before slugs existed (0 of 4,295 streets and 0 of 58 areas had
  one), so on that data no street or area link can be resolved until the stage `index` has run
  again. The loaders hand on what
  the files hold; they do not make up a slug.
- **The files under `data/out/app/`** were not there when the foundation was built. The
  loaders for them are tested against hand-made data and the fixture, with shapes typed from
  the plan. When the real files exist, run `node web/e2e/foundation.mjs` and a check with
  `data: 'real'` once.
- **`vite.config.ts` and `server/`** are type-checked by `web/tsconfig.node.json`, which
  `npm run typecheck` does not run. The scripts under `e2e/` are plain JavaScript and are not
  type-checked.
- **The sheet from half.** A drag on the list at `half` or `full` scrolls the list and never
  pulls the sheet down; only the handle and the head move it. That keeps scrolling and
  dragging from fighting, at the price of one habit from native apps.
- **Old browsers.** The phone sheet needs container units (`cqh`), in all browsers since 2023.
  A browser from before `overflow: clip` (2022 and earlier) falls back to `overflow: hidden` on
  the map area: everything shows as it should, but there the keyboard can still scroll the map
  area when it walks the list at the half rest.
