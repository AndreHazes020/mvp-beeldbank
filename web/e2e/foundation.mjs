// The browser checks of the foundation: the frame of the app at phone and desktop size, the
// `/_design` page, the split between the first script and the map library, the sizes of what a
// visitor downloads, and the data server.
//
//   node web/e2e/foundation.mjs        (or: npm run e2e:foundation -w web)
//
// Screenshots go to data/out/screens/b1/. Nothing here asks another computer for anything:
// every run uses `network: 'own'`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { withApp } from './harness.mjs';

const TASK = 'b1';
const results = [];
const numbers = [];

function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`);
}

function number(name, value) {
  numbers.push([name, value]);
}

const box = (locator) => locator.boundingBox();
const near = (a, b, slack = 2) => Math.abs(a - b) <= slack;
const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;

/** A finger dragged from one height to another, as a phone sends it. */
async function touchDrag(context, page, x, fromY, toY, ms = 320) {
  const cdp = await context.newCDPSession(page);
  const steps = 14;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: fromY }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: fromY + ((toY - fromY) * i) / steps }] });
    await page.waitForTimeout(ms / steps);
  }
  // A short stand-still before letting go: a drag, not a flick.
  await page.waitForTimeout(160);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

const PLACE = '/?p=s~lindengracht-11';
const BANNER = {
  nl: 'Prototype, alleen testbestellingen, niet verbonden aan het Stadsarchief Amsterdam',
  en: 'Prototype, test orders only, not affiliated with the Stadsarchief Amsterdam',
};

// ---- 1. The frame of the app at both sizes ----

for (const size of ['phone', 'desktop']) {
  await withApp(
    async ({ page, context, open, shot }) => {
      const slot = (name) => page.locator(`[data-slot="${name}"]`);
      const view = page.viewportSize();

      await open('/');
      await page.locator('[data-feature="map"]').waitFor();
      check(`${size}: a first visit lands on /nl/`, new URL(page.url()).pathname === '/nl/', page.url());
      check(`${size}: the banner shows the prototype line`, (await slot('banner').innerText()).trim() === BANNER.nl);
      check(`${size}: the header shows the name from the settings`, (await slot('header').locator('.app-name').innerText()).trim() === 'Working title');
      check(`${size}: the layout is the ${size} one`, (await page.locator('.app').getAttribute('data-size')) === size);
      for (const name of ['map', 'search', 'timebar', 'image']) check(`${size}: the place "${name}" is there`, (await slot(name).count()) === 1);
      check(`${size}: no list of images before a place is chosen`, (await slot('results').count()) === 0);
      check(`${size}: the page does not scroll as a whole`, await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight && document.documentElement.scrollWidth <= window.innerWidth));

      const fonts = await page.evaluate(() => ({
        text: getComputedStyle(document.body).fontFamily,
        name: getComputedStyle(document.querySelector('.app-name')).fontFamily,
        loaded: [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family.replace(/"/g, '')),
      }));
      check(`${size}: text is set in Libre Franklin and the name in Fraunces, both loaded`, fonts.text.includes('Libre Franklin Variable') && fonts.name.includes('Fraunces Variable') && fonts.loaded.includes('Libre Franklin Variable') && fonts.loaded.includes('Fraunces Variable'), `loaded: ${fonts.loaded.join(', ')}`);

      const map = await box(slot('map'));
      const search = await box(slot('search'));
      const timebar = await box(slot('timebar'));
      if (size === 'phone') {
        check('phone: the time bar is at the bottom of the screen, under the map', near(timebar.y + timebar.height, view.height) && near(map.y + map.height, timebar.y), `map ends at ${map.y + map.height}, time bar ${timebar.y} to ${timebar.y + timebar.height}, screen ${view.height}`);
        check('phone: the search field lies on the map, at its top', search.y >= map.y && search.y - map.y <= 16 && near(search.x, 12) && near(search.width, view.width - 24));
        check('phone: the search field is marked as covering the top of the map', (await slot('search').getAttribute('data-map-cover')) === 'top');
      } else {
        check('desktop: the map fills everything under the header', near(map.x, 0) && near(map.width, view.width) && near(map.y + map.height, view.height));
        check('desktop: the search field is at the top of a column of 420 px', near(search.width, 420) && near(search.x, 16) && near(search.y - map.y, 16));
        check('desktop: the time bar floats at the bottom, beside the column', near(timebar.x, 16 + 420 + 16) && near(timebar.x + timebar.width, view.width - 16) && near(timebar.y + timebar.height, view.height - 16), `x ${timebar.x} to ${timebar.x + timebar.width}`);
        check('desktop: the column and the time bar are marked as covering the map', (await page.locator('.app-side').getAttribute('data-map-cover')) === 'left' && (await slot('timebar').getAttribute('data-map-cover')) === 'bottom');
      }
      await shot('shell');

      // A place: the list of images appears.
      await open(PLACE);
      await slot('results').waitFor();
      await page.waitForTimeout(500);
      const stage = await box(page.locator('.app-stage'));
      const sheet = slot('results');
      check(`${size}: with a place the list of images is there, with the place for filters at its top`, (await sheet.locator('[data-slot="filters"]').count()) === 1);
      if (size === 'phone') {
        const handle = sheet.locator('.sheet-handle');
        const grip = await box(sheet.locator('.sheet-grip'));
        const top = async () => (await box(sheet)).y;
        check('phone: the sheet starts low: its grip and 56 px of the list', (await sheet.getAttribute('data-rest')) === 'low' && near(stage.y + stage.height - (await top()), grip.height + 56, 3), `shows ${stage.y + stage.height - (await top())} px, grip ${grip.height} px`);
        await shot('shell-place-low');
        await handle.click();
        await page.waitForTimeout(500);
        check('phone: a press on the bar brings the sheet to half of the room', (await sheet.getAttribute('data-rest')) === 'half' && near(await top(), stage.y + stage.height / 2, 3), `top ${await top()}, half is ${stage.y + stage.height / 2}`);
        await shot('shell-place-half');
        await handle.click();
        await page.waitForTimeout(500);
        check('phone: the next press brings it up to the search field', (await sheet.getAttribute('data-rest')) === 'full' && near(await top(), stage.y + 68, 3), `top ${await top()}, stage starts at ${stage.y}`);
        await shot('shell-place-full');
        // Dragged down by a finger from the top to near the bottom: it settles low.
        const from = (await top()) + 12;
        await touchDrag(context, page, 195, from, stage.y + stage.height - 60);
        await page.waitForTimeout(500);
        check('phone: a finger drags the sheet from full down to low', (await sheet.getAttribute('data-rest')) === 'low', `rest ${await sheet.getAttribute('data-rest')}`);
        // And up again by a little more than half the way: it settles at half.
        const low = await top();
        await touchDrag(context, page, 195, low + 12, stage.y + stage.height / 2 + 30);
        await page.waitForTimeout(500);
        check('phone: a finger drags it up to half', (await sheet.getAttribute('data-rest')) === 'half', `rest ${await sheet.getAttribute('data-rest')}`);
        // The keyboard: arrow down on the bar lowers it one rest.
        await handle.focus();
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(450);
        check('phone: the arrow keys on the bar move the sheet', (await sheet.getAttribute('data-rest')) === 'low');

        // The keyboard through a long list. Half of the sheet hangs below the edge of the map at
        // the half rest: a card that gets the focus must come into the part that shows, and the
        // map area with the search field must stay where it is.
        await page.evaluate(() => {
          const grid = document.createElement('div');
          grid.className = 'card-grid';
          grid.setAttribute('data-key-check', '');
          for (let i = 1; i <= 14; i++) {
            const card = document.createElement('button');
            card.textContent = `card ${i}`;
            card.style.cssText = 'height: 150px; width: 100%; border: 1px solid';
            grid.append(card);
          }
          document.querySelector('.sheet-body').prepend(grid);
          const after = document.createElement('button');
          after.textContent = 'after the list';
          after.setAttribute('data-key-check', 'after');
          document.querySelector('[data-slot="timebar"]').append(after);
        });
        const where = () =>
          page.evaluate(() => {
            const el = document.activeElement;
            const rect = el.getBoundingClientRect();
            const stageRect = document.querySelector('.app-stage').getBoundingClientRect();
            const sheetRect = document.querySelector('.sheet').getBoundingClientRect();
            return {
              focus: el.textContent,
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              showsFrom: Math.round(Math.max(stageRect.top, sheetRect.top)),
              showsTo: Math.round(stageRect.bottom),
              scrolled: [document.querySelector('.app-stage'), document.querySelector('.app-main'), document.querySelector('.app'), document.scrollingElement].map((box) => Math.round(box.scrollTop)),
              search: Math.round(document.querySelector('[data-slot="search"]').getBoundingClientRect().top),
            };
          });
        const inView = (s) => s.top >= s.showsFrom - 1 && s.bottom <= s.showsTo + 1;
        const still = (s) => s.scrolled.every((y) => y === 0) && near(s.search, search.y, 1);
        const tell = (s) => `${s.focus} at ${s.top} to ${s.bottom}, the sheet shows ${s.showsFrom} to ${s.showsTo}, scrolled ${s.scrolled.join('/')}, search field at ${s.search} (was ${Math.round(search.y)})`;
        await handle.focus();
        const walk = [];
        for (let i = 0; i < 14; i++) {
          await page.keyboard.press('Tab');
          await page.waitForTimeout(i === 0 ? 500 : 120);
          walk.push(await where());
        }
        check('phone: the first card the keyboard reaches brings the sheet to half', (await sheet.getAttribute('data-rest')) === 'half' && walk[0].focus === 'card 1', `rest ${await sheet.getAttribute('data-rest')}, focus on ${walk[0].focus}`);
        const lost = walk.filter((s) => !inView(s));
        check('phone: every card the keyboard reaches is in the part of the sheet that shows', lost.length === 0, lost.length === 0 ? tell(walk[walk.length - 1]) : tell(lost[0]));
        const moved = walk.filter((s) => !still(s));
        check('phone: the map area and the search field stay put while the keyboard walks the list', moved.length === 0, moved.length === 0 ? '' : tell(moved[0]));
        // Backwards into the low sheet from what comes after it: the last card must show too.
        await handle.focus();
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(450);
        await page.locator('[data-key-check="after"]').focus();
        await page.keyboard.press('Shift+Tab');
        await page.waitForTimeout(500);
        const back = await where();
        check('phone: walking backwards into the low sheet shows the last card', (await sheet.getAttribute('data-rest')) === 'half' && back.focus === 'card 14' && inView(back) && still(back), `rest ${await sheet.getAttribute('data-rest')}, ${tell(back)}`);
        await page.evaluate(() => document.querySelectorAll('[data-key-check]').forEach((el) => el.remove()));
      } else {
        const panel = await box(sheet);
        check('desktop: the list is a panel in the column, under the search field', (await sheet.getAttribute('data-mode')) === 'desktop' && near(panel.x, 16) && near(panel.width, 420) && panel.y > search.y + search.height);
        await shot('shell-place');
      }

      // An image: its page lies over everything under the header.
      await open(`${PLACE}&i=rijksmuseum:fx-001`);
      await page.locator('[data-feature="image"]').waitFor();
      const image = await box(page.locator('[data-feature="image"]'));
      const main = await box(page.locator('.app-main'));
      check(`${size}: the image page covers everything under the header`, near(image.x, main.x) && near(image.y, main.y) && near(image.width, main.width) && near(image.height, main.height));
      check(`${size}: the address keeps place and image`, page.url().includes('p=s~lindengracht-11') && page.url().includes('i=rijksmuseum:fx-001'), page.url());
      await shot('shell-image');

      // The other language, through the switch.
      await open('/');
      await page.locator('.lang-switch button[lang="en"]').click();
      await page.waitForTimeout(400);
      check(`${size}: the language switch turns the page to English and the address to /en/`, (await slot('banner').innerText()).trim() === BANNER.en && new URL(page.url()).pathname === '/en/' && (await page.evaluate(() => document.documentElement.lang)) === 'en');
      await page.reload();
      await page.locator('[data-feature="map"]').waitFor();
      check(`${size}: English is remembered at the next visit`, (await slot('banner').innerText()).trim() === BANNER.en);
    },
    { task: TASK, size, lang: 'nl', network: 'own', data: 'fixture' },
  );
}

// ---- 2. The page does not wait for the map library ----

await withApp(
  async ({ page, open, shot, report }) => {
    const started = Date.now();
    await open('/');
    await page.locator('[data-slot="search"] [data-feature="search"]').waitFor({ state: 'visible' });
    await page.locator('[data-slot="timebar"] [data-feature="timebar"]').waitFor({ state: 'visible' });
    const shown = Date.now() - started;
    const arrived = () => report.ownResponses.filter((r) => /\/assets\/(maplibre-gl|map)-[^/]*\.js$/.test(r.path)).map((r) => r.path);
    check('the search field and the time bar show while the map scripts are still on their way', arrived().length === 0 && (await page.locator('.app-map-note').count()) === 1, `shown after ${shown} ms; map scripts arrived by then: ${arrived().length}`);
    number('search field and time bar visible, with the map scripts held back 4 s (ms)', shown);
    await shot('shell-map-waiting');
    await page.locator('[data-feature="map"]').waitFor({ timeout: 15_000 });
    check('the map feature arrives later, in a script of its own', arrived().some((path) => /\/map-/.test(path)));
  },
  {
    task: TASK,
    size: 'phone',
    network: 'own',
    data: 'fixture',
    intercept: [{ match: /\/assets\/(maplibre-gl|map)-[^/]*\.js$/, delayMs: 4000 }],
  },
);

// A map script that never arrives: one calm line with a way to try again, and the rest works.
await withApp(
  async ({ page, open, shot }) => {
    await open('/');
    const notice = page.locator('[data-slot="map"] .notice');
    await notice.waitFor();
    check('a map script that fails gives one calm line with "Probeer opnieuw"', (await notice.innerText()).includes('De kaart laadt nu niet.') && (await notice.getByRole('button', { name: 'Probeer opnieuw' }).count()) === 1);
    check('  and the rest of the page is still there', (await page.locator('[data-feature="search"]').isVisible()) && (await page.locator('[data-feature="timebar"]').isVisible()));
    await shot('shell-map-missing');
  },
  { task: TASK, size: 'phone', network: 'own', data: 'fixture', strict: false, intercept: [{ match: /\/assets\/map-[^/]*\.js$/, abort: true }] },
);

// ---- 3. The design page at both sizes ----

const SECTIONS = ['colour', 'type', 'shape', 'icon', 'button', 'icon-button', 'badge', 'chip', 'notice', 'skeleton', 'card', 'sheet', 'banner', 'map-library'];
let sizes;

for (const size of ['phone', 'desktop']) {
  const { result } = await withApp(
    async ({ page, open, shot, report, ownFiles, dist }) => {
      await open('/_design');
      await page.locator('[data-design-section="sheet"]').waitFor();
      // The frames settle once the fonts are in: the sheets glide to their rests.
      await page.waitForTimeout(800);
      for (const id of SECTIONS) check(`design, ${size}: the part "${id}" is on the page`, (await page.locator(`[data-design-section="${id}"]`).count()) === 1);
      check(`design, ${size}: the page fits the width of the screen`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `page ${await page.evaluate(() => document.documentElement.scrollWidth)} px`);

      // The look of the two cards, read from the page itself.
      const look = await page.evaluate(() => {
        const frame = (sale) => getComputedStyle(document.querySelector(`.card[data-for-sale="${sale}"] .card-frame`));
        const sale = frame('true');
        const plain = frame('false');
        return { saleShadow: sale.boxShadow !== 'none', saleBorder: sale.borderTopWidth, saleMat: sale.paddingTop, plainShadow: plain.boxShadow !== 'none', plainBorder: plain.borderTopWidth, plainMat: plain.paddingTop };
      });
      check(`design, ${size}: a card for sale has a mat, a frame and a shadow; a plain card has none`, look.saleShadow && look.saleBorder === '3px' && parseFloat(look.saleMat) >= 10 && !look.plainShadow && look.plainBorder === '0px' && look.plainMat === '0px', JSON.stringify(look));

      // The three rests of the sheet in the phone frames.
      for (const rest of ['low', 'half', 'full']) {
        const frame = page.locator(`[data-sheet-frame="${rest}"]`);
        const stage = await box(frame.locator('.d-stage'));
        const sheet = await box(frame.locator('.sheet'));
        const grip = await box(frame.locator('.sheet-grip'));
        const shows = stage.y + stage.height - sheet.y;
        const expected = rest === 'low' ? grip.height + 56 : rest === 'half' ? stage.height / 2 : stage.height - 68;
        check(`design, ${size}: the sheet at "${rest}" shows ${Math.round(expected)} px of ${Math.round(stage.height)}`, near(shows, expected, 3), `shows ${Math.round(shows)} px`);
      }

      // Touch targets: every button and link on the page can be hit on 44 by 44 px.
      const small = await page.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll('.d-page button, .d-page a')) {
          const rect = el.getBoundingClientRect();
          const after = getComputedStyle(el, '::after');
          // A pill or a small round button gets its 44 px from a part laid over it.
          const grow = after.content !== 'none' && after.position === 'absolute' ? { x: -parseFloat(after.left) - parseFloat(after.right), y: -parseFloat(after.top) - parseFloat(after.bottom) } : { x: 0, y: 0 };
          const w = rect.width + Math.max(0, grow.x);
          const h = rect.height + Math.max(0, grow.y);
          if (rect.width > 0 && (w < 43.5 || h < 43.5)) out.push(`${el.className || el.tagName} ${Math.round(w)}x${Math.round(h)}`);
        }
        return out;
      });
      check(`design, ${size}: every control is at least 44 px to hit`, small.length === 0, small.slice(0, 6).join('; '));

      await shot('design', { fullPage: true });
      for (const id of SECTIONS) {
        if (id !== 'map-library') await shot(`design-${id}`, { locator: page.locator(`[data-design-section="${id}"]`) });
      }

      // The map library: not fetched until asked for, then a script of its own with its worker.
      const mapFiles = () => report.ownResponses.filter((r) => /maplibre/.test(r.path)).map((r) => r.path.replace(/^\/assets\//, ''));
      check(`design, ${size}: the map library is not fetched before it is asked for`, mapFiles().length === 0, mapFiles().join(', '));
      await page.getByRole('button', { name: 'Load the map library' }).click();
      const state = page.locator('[data-map-check]');
      await page.waitForFunction(() => ['ok', 'failed'].includes(document.querySelector('[data-map-check]')?.getAttribute('data-map-check')), null, { timeout: 60_000 });
      check(`design, ${size}: the map library loads, draws through its worker, and takes the four slot layers`, (await state.getAttribute('data-map-check')) === 'ok', (await state.innerText()).trim());
      check(`design, ${size}: it came as its own script, with its stylesheet and its worker`, mapFiles().some((f) => /^maplibre-gl-[^/]*\.js$/.test(f) && !f.includes('worker')) && mapFiles().some((f) => f.endsWith('.css')) && mapFiles().some((f) => /worker.*\.mjs$/.test(f)), mapFiles().join(', '));
      await page.locator('[data-design-section="map-library"]').scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await shot('design-map-library', { locator: page.locator('[data-design-section="map-library"]') });
      return { files: ownFiles(), dist };
    },
    { task: TASK, size, lang: 'nl', network: 'own', data: 'fixture' },
  );
  sizes ??= result;
}

// English once: the texts the components bring themselves follow the language.
await withApp(
  async ({ page, open, shot }) => {
    await open('/_design');
    await page.locator('[data-design-section="sheet"]').waitFor();
    check('design, English: the badge and the banner are in English', (await page.locator('.badge[data-kind="sale"]').first().innerText()).trim() === 'Available as a print' && (await page.locator('.banner').first().innerText()).trim() === BANNER.en);
    await shot('design-card', { locator: page.locator('[data-design-section="card"]') });
  },
  { task: TASK, size: 'desktop', lang: 'en', network: 'own', data: 'fixture' },
);

// ---- 4. What a visitor downloads ----

{
  // The files of the build, by what they are for. Sizes are of the file zipped at the highest
  // level, as a web server would send it; a font file is packed already and counts as it is.
  const assets = join(sizes.dist, 'assets');
  const size = (file) => {
    const bytes = readFileSync(file);
    return /\.woff2?$/.test(file) ? bytes.length : gzipSync(bytes, { level: 9 }).length;
  };
  const all = [['index.html', join(sizes.dist, 'index.html')], ...readdirSync(assets).map((name) => [`assets/${name}`, join(assets, name)])].map(([name, file]) => ({ name, gzip: size(file), raw: readFileSync(file).length }));
  const isDesign = (name) => /assets\/Design-/.test(name);
  const isMap = (name) => /assets\/(maplibre-gl|map-|image-)/.test(name);
  const shell = all.filter((f) => !isDesign(f.name) && !isMap(f.name));
  const later = all.filter((f) => isMap(f.name));
  const sum = (list) => list.reduce((total, f) => total + f.gzip, 0);
  console.log('\nThe files of the build (zipped size):');
  for (const f of [...shell, ...later, ...all.filter((f) => isDesign(f.name))]) console.log(`  ${kb(f.gzip).padStart(9)}  ${f.name}${isDesign(f.name) ? '  (only for /_design)' : isMap(f.name) ? '  (after the page shows)' : ''}`);
  number('needed before the search field can be used: page, script, style, two fonts (bytes, zipped)', sum(shell));
  number('everything, with the map library, its style and its worker (bytes, zipped)', sum(shell) + sum(later));
  for (const f of all.filter((entry) => /maplibre-gl-[^/]*\.js$|worker.*\.mjs$|woff2$|assets\/index-/.test(entry.name))) number(`  ${f.name} (bytes, zipped)`, f.gzip);
  check('before the search field can be used: at most 300 kB zipped', sum(shell) <= 300_000, kb(sum(shell)));
  check('everything with the map library and its worker: at most 850 kB zipped', sum(shell) + sum(later) <= 850_000, kb(sum(shell) + sum(later)));
  check('only the two Latin font files are in the build', all.filter((f) => f.name.endsWith('.woff2')).length === 2 && all.filter((f) => /\.woff2?$|\.ttf$/.test(f.name)).every((f) => f.name.includes('-latin-')), all.filter((f) => /woff|ttf/.test(f.name)).map((f) => f.name).join(', '));
  check('the page itself does not name the map library', !readFileSync(join(sizes.dist, 'index.html'), 'utf8').includes('maplibre'));
}

// ---- 5. The data server, asked directly ----

await withApp(
  async ({ origin }) => {
    const ask = (path, headers = {}) => fetch(origin + path, { headers });
    const type = (response) => response.headers.get('content-type') ?? '';
    const bin = await ask('/data/app/timeline.bin');
    check('data: timeline.bin is served as bytes', bin.status === 200 && type(bin) === 'application/octet-stream');
    const geo = await ask('/data/app/hoods.geojson');
    check('data: a .geojson file has its own type', geo.status === 200 && type(geo).startsWith('application/geo+json'));
    const png = await ask('/data/tiles/pw-1909/tile.png');
    check('data: a tile picture is served as a picture', png.status === 200 && type(png) === 'image/png');
    const zipped = await ask('/data/index/street/11.json', { 'accept-encoding': 'gzip' });
    check('data: a list is zipped on the way', zipped.status === 200 && zipped.headers.get('content-encoding') === 'gzip' && Array.isArray(await zipped.json()));
    const missing = await ask('/data/index/street/999999.json');
    check('data: a file that is not there is a 404 in plain text, never the page of the app', missing.status === 404 && type(missing).startsWith('text/plain') && !(await missing.text()).includes('<html'));
    const app = await ask('/nl/some/other/path');
    check('every other unknown path gives the page of the app', app.status === 200 && type(app).startsWith('text/html') && (await app.text()).includes('<div id="root">'));
    const design = await ask('/_design');
    check('/_design gives the page of the app too', design.status === 200 && type(design).startsWith('text/html'));
  },
  { task: TASK, network: 'own', data: 'fixture' },
);

// The real files, when they are there: the same server, pointed at data/out/.
{
  const real = join(import.meta.dirname, '../../data/out');
  const findFirst = (folder, ending, depth = 0) => {
    if (!existsSync(folder) || depth > 5) return undefined;
    for (const entry of readdirSync(folder, { withFileTypes: true }).slice(0, 40)) {
      if (entry.isFile() && entry.name.endsWith(ending)) return join(folder, entry.name);
      if (entry.isDirectory() && entry.name !== 'screens') {
        const found = findFirst(join(folder, entry.name), ending, depth + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  const samples = [
    ['.webp', 'image/webp'],
    ['.pbf', 'application/x-protobuf'],
  ].map(([ending, type]) => [findFirst(join(real, 'tiles'), ending), type, ending]);
  if (existsSync(join(real, 'maps.json'))) {
    await withApp(
      async ({ origin, data }) => {
        check('real data: maps.json comes from data/out/', data.maps === 'real' && (await (await fetch(`${origin}/data/maps.json`)).json()).maps.length >= 1);
        for (const [file, type, ending] of samples) {
          if (file === undefined) {
            console.log(`note: no ${ending} file under data/out/tiles/ yet; its type is covered by the unit tests of the server`);
            continue;
          }
          const path = `/data/${file.slice(real.length + 1)}`;
          const response = await fetch(origin + path, { headers: { 'accept-encoding': 'gzip' } });
          check(`real data: a ${ending} file is served as ${type}`, response.status === 200 && response.headers.get('content-type') === type, `${path}${response.headers.get('content-encoding') ? `, sent ${response.headers.get('content-encoding')}` : ''}`);
        }
      },
      { task: TASK, network: 'own', data: 'auto' },
    );
  } else {
    console.log('note: data/out/maps.json is not there; the real-data check of the server is skipped');
  }
}

console.log('\nNumbers:');
for (const [name, value] of numbers) console.log(`  ${name}: ${value}`);
const failed = results.filter((ok) => !ok).length;
console.log(failed === 0 ? `\nfoundation: all ${results.length} checks passed` : `\nfoundation: ${failed} of ${results.length} checks FAILED`);
process.exit(failed === 0 ? 0 : 1);
