// The browser harness: builds the app, serves it, opens it in a real browser, and watches what
// the page does. Every browser check of the app goes through `withApp`.
//
//   import { withApp } from './harness.mjs';
//
//   await withApp(async ({ page, open, shot, report }) => {
//     await open('/');                         // the app in the language asked for: /nl/
//     await page.getByRole('searchbox').fill('Lindengracht');
//     await shot('search');                    // data/out/screens/<task>/search-phone-nl.png
//   }, { task: 'b4', size: 'phone', lang: 'nl' });
//
// What it does, in this order:
//
//  1. Builds the app into a folder of its own (`web/.e2e/<task>-<process id>/dist`), once per
//     Node process, so two people checking at the same time never share a build and `web/dist`
//     is left alone. The folder is removed when the process ends (keep it with E2E_KEEP=1).
//  2. Chooses the data to serve at `/data/`: the real `data/out/` where it is complete, the
//     made-up fixture (make-fixture.mjs) for the parts that are missing. Images (the folders
//     `index/` and `app/`) and maps (`maps.json`, `tiles/`) are chosen separately; the run says
//     which it took, and `data.images` and `data.maps` tell the script.
//  3. Starts the preview server on a free port of this machine.
//  4. Opens a browser page: a phone (390 by 844, touch) or a desktop window (1440 by 900).
//  5. Stands between the page and the network:
//      - A request to one of the six archive hosts is stopped before it leaves this machine,
//        and the run FAILS at the end, whatever else happened. No option turns this off.
//        That holds for everything a page or a worker fetches, and for a WebSocket a page
//        opens. The one exception: a WebSocket opened inside a worker cannot be stopped here.
//        It is noticed, listed as "NOT stopped" and fails the run all the same.
//      - A picture asked from Wikimedia or the Rijksmuseum image server is answered here with a
//        drawn stand-in, unless `pictures: 'real'`. So is anything asked from `pictures.invalid`,
//        a host that does not exist: use `ARCHIVE_PICTURE_STANDIN` as the settings'
//        `archivePictureTemplate` to see archive pictures in a check.
//      - `network: 'own'` also stops every other request that is not to the app's own server.
//  6. Collects errors on the console and own files that failed, and fails the run on them too
//     unless `strict: false`. A missing `/data/settings.json` or `/data/prices.json` is fine:
//     the app has fall-backs for both.
//
// Options (all optional):
//
//   task          names the screenshot folder: data/out/screens/<task>/. Default 'misc'
//   size          'phone' | 'desktop'. Default 'desktop'
//   lang          'nl' | 'en'. Default 'nl'. Also the language the browser says it prefers
//   pictures      'standin' | 'real'. Default 'standin'
//   data          'auto' | 'fixture' | 'real'. Default 'auto' (see 2). 'real' fails when data/out/ is not complete
//   network       'open' | 'own'. Default 'open'
//   strict        false: console errors and failed own files are only collected. Default true
//   allowMissing  own paths that may answer 404. Default: the settings and the price list
//   allowConsole  texts or patterns of console errors that are fine
//   settings      an object served as /data/settings.json (fields left out keep their fall-back)
//   prices        an object served as /data/prices.json
//   intercept     answers of your own, tried first (but after the archive block):
//                 [{ match: '/data/maps.json', status: 500 }, { match: /timeline/, delayMs: 3000 },
//                  { match: '/__test/page.html', body: '<p>hi</p>', contentType: 'text/html' }]
//                 `match` is a path (exact), a full address, or a pattern tested on the address
//   reducedMotion true: the browser says the visitor wants less motion
//   launch        extra options for the browser (the self-test passes a proxy)
//
// What the function gets: `page`, `context`, `origin` (http://127.0.0.1:<port>), `lang`, `size`,
// `data`, `open(path)`, `shot(name, { fullPage, locator })`, `ownFiles()` and the live `report`.
// `withApp` resolves to `{ result, report }`; an error it rejects with carries `error.report`.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { makeFixture } from './make-fixture.mjs';

// The browser driver is installed outside this project; a plain `import` of it fails here.
const require = createRequire(import.meta.url);

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..');
const REPO = resolve(WEB, '..');
const REAL_DATA = join(REPO, 'data/out');

/** The six archive hosts no script, test or driven browser may ask anything of. */
export const ARCHIVE_HOSTS = JSON.parse(readFileSync(join(WEB, 'src/data/archive-hosts.json'), 'utf8'));

/** A picture template for the settings that the harness answers itself: archive pictures in a check, without the archive. */
export const ARCHIVE_PICTURE_STANDIN = 'https://pictures.invalid/archive/{uuid}/300.jpg';

export const SIZES = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1440, height: 900 },
};

const DEFAULT_ALLOW_MISSING = ['/data/settings.json', '/data/prices.json'];

export function isArchiveHost(host) {
  const name = String(host).toLowerCase().replace(/\.$/, '');
  return ARCHIVE_HOSTS.some((archive) => name === archive || name.endsWith(`.${archive}`));
}

function isPictureHost(host) {
  return host === 'pictures.invalid' || host === 'iiif.micr.io' || host === 'wikimedia.org' || host.endsWith('.wikimedia.org') || host === 'rijksmuseum.nl' || host.endsWith('.rijksmuseum.nl');
}

function looksLikePicture(url) {
  return /\.(jpe?g|png|webp|gif|tiff?)$/i.test(url.pathname) || url.pathname.includes('Special:FilePath') || url.pathname.includes('/full/');
}

// ---- A drawn stand-in for a picture: a row of canal houses in greys, different per address ----

function hashOf(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

/** The SVG that answers a picture request: as wide as the address asks for, its shape fixed by the address without its size. */
export function standInPicture(address) {
  const url = new URL(address);
  const asked = Number(url.searchParams.get('width') ?? /\/full\/(\d+),/.exec(url.pathname)?.[1] ?? /\/(\d+)\.jpe?g$/.exec(url.pathname)?.[1] ?? 800);
  const w = Math.max(100, Math.min(2000, Number.isFinite(asked) ? asked : 800));
  // The same picture at another size must keep its shape: leave the size out of the seed.
  const seed = hashOf(url.host + url.pathname.replace(/\/full\/[^/]+\//, '/full/'));
  const h = Math.round(w / [4 / 3, 3 / 2, 3 / 4, 1, 16 / 10][seed % 5]);
  let state = (seed % 2147483646) + 1;
  const next = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  const grey = (light) => `hsl(40 5% ${Math.round(light)}%)`;
  const n = (value) => value.toFixed(1);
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
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">` +
    `<rect width="${w}" height="${h}" fill="${grey(84)}"/>${houses}` +
    `<rect y="${n(quay)}" width="${w}" height="${n(h * 0.035)}" fill="${grey(30)}"/>` +
    `<rect y="${n(quay + h * 0.035)}" width="${w}" height="${n(h - quay)}" fill="${grey(62)}"/>` +
    `<rect y="${n(quay + h * 0.09)}" width="${w}" height="${n(h * 0.012)}" fill="${grey(70)}"/></svg>`
  );
}

// ---- Building and serving ----

const safeName = (text) => String(text).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'misc';

let building;

/** Builds the app once per process, into a folder no one else uses. */
function buildOnce(task) {
  building ??= (async () => {
    const work = join(WEB, '.e2e', `${safeName(task)}-${process.pid}`);
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    process.once('exit', () => {
      if (process.env.E2E_KEEP === undefined || process.env.E2E_KEEP === '') rmSync(work, { recursive: true, force: true });
    });
    const { build } = await import('vite');
    await build({ root: WEB, logLevel: 'warn', build: { outDir: join(work, 'dist'), emptyOutDir: true } });
    return { work, dist: join(work, 'dist') };
  })();
  return building;
}

const fixtures = new Map();

function fixtureIn(work) {
  if (!fixtures.has(work)) fixtures.set(work, makeFixture(join(work, 'fixture')).dir);
  return fixtures.get(work);
}

/** The folder to serve at /data/, and where each part of it comes from. */
function chooseData(option, work) {
  const real = (path) => existsSync(join(REAL_DATA, path));
  const realImages = real('index/manifest.json') && real('app/manifest.json') && real('app/timeline.bin');
  const realMaps = real('maps.json');
  if (option === 'real') {
    if (!realImages || !realMaps) {
      throw new Error(`e2e: data 'real' was asked for, but data/out/ is not complete (index and app files: ${realImages ? 'there' : 'missing'}; maps.json: ${realMaps ? 'there' : 'missing'})`);
    }
    return { root: REAL_DATA, images: 'real', maps: 'real' };
  }
  if (option === 'fixture' || (!realImages && !realMaps)) return { root: fixtureIn(work), images: 'fixture', maps: 'fixture' };
  if (realImages && realMaps) return { root: REAL_DATA, images: 'real', maps: 'real' };
  // Some of each: a folder of links, part by part. Images and maps never mix within a part.
  const fixture = fixtureIn(work);
  const root = join(work, 'data');
  if (!existsSync(root)) {
    mkdirSync(root, { recursive: true });
    const link = (name, fromReal) => symlinkSync(join(fromReal ? REAL_DATA : fixture, name), join(root, name));
    link('index', realImages);
    link('app', realImages);
    link('maps.json', realMaps);
    link('tiles', realMaps);
    link('settings.json', real('settings.json'));
    link('prices.json', real('prices.json'));
  }
  return { root, images: realImages ? 'real' : 'fixture', maps: realMaps ? 'real' : 'fixture' };
}

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.unref();
    probe.on('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

async function startPreview(dist, dataRoot) {
  const { preview } = await import('vite');
  // vite.config.ts reads this when the server starts: the folder served at /data/.
  const before = process.env.PHOTO_MAP_DATA;
  process.env.PHOTO_MAP_DATA = dataRoot;
  try {
    for (let attempt = 0; ; attempt++) {
      const port = await freePort();
      try {
        const server = await preview({ root: WEB, logLevel: 'warn', build: { outDir: dist }, preview: { port, strictPort: true, host: '127.0.0.1', open: false } });
        return { server, origin: `http://127.0.0.1:${port}` };
      } catch (error) {
        // Someone took the port between the probe and the start: try another.
        if (attempt >= 4) throw error;
      }
    }
  } finally {
    if (before === undefined) delete process.env.PHOTO_MAP_DATA;
    else process.env.PHOTO_MAP_DATA = before;
  }
}

function matches(rule, url) {
  if (rule.match instanceof RegExp) return rule.match.test(url.href);
  return rule.match === url.pathname || rule.match === url.pathname + url.search || rule.match === url.href;
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Runs `fn` against the built app in a browser. See the top of this file.
 * Rejects when the page asked for an archive host, when `fn` throws, or (unless `strict: false`)
 * when the console showed an error or an own file failed.
 */
export async function withApp(fn, options = {}) {
  const {
    task = 'misc',
    size = 'desktop',
    lang = 'nl',
    pictures = 'standin',
    data: dataOption = 'auto',
    network = 'open',
    strict = true,
    allowMissing = DEFAULT_ALLOW_MISSING,
    allowConsole = [],
    settings,
    prices,
    intercept = [],
    reducedMotion = false,
    launch = {},
  } = options;
  const oneOf = (name, value, allowed) => {
    if (!allowed.includes(value)) throw new Error(`e2e: option ${name} is ${JSON.stringify(value)}; it must be one of ${allowed.join(', ')}`);
  };
  oneOf('size', size, ['phone', 'desktop']);
  oneOf('lang', lang, ['nl', 'en']);
  oneOf('pictures', pictures, ['standin', 'real']);
  oneOf('data', dataOption, ['auto', 'fixture', 'real']);
  oneOf('network', network, ['open', 'own']);

  const { work, dist } = await buildOnce(task);
  const data = chooseData(dataOption, work);
  const { server, origin } = await startPreview(dist, data.root);
  console.log(`e2e [${task}] ${size} ${lang}: ${origin}, images from ${data.images === 'real' ? 'data/out' : 'the fixture'}, maps from ${data.maps === 'real' ? 'data/out' : 'the fixture'}, pictures ${pictures}`);

  const report = {
    /** Requests to an archive host: `{ url, type }`, each stopped here unless it says `stopped: false` (a WebSocket from a worker). Any entry fails the run. */
    archiveAttempts: [],
    /** Errors the page wrote on its console, and errors nobody caught: `{ text, url }`. */
    consoleErrors: [],
    /** Own files that answered 400 or higher, or did not answer: `{ path, status, error? }`. */
    failedFiles: [],
    /** Requests to other servers that failed: `{ url, status, error? }`. Never fails a run. */
    failedElsewhere: [],
    /** Requests this harness stopped because of `network: 'own'` or because a picture host was asked for something that is no picture. */
    stopped: [],
    /** How many picture requests got a stand-in. */
    standIns: 0,
    /** Every answer of the app's own server, in order: `{ path, status, type, atMs }`. */
    ownResponses: [],
  };

  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, ...launch });
  const started = Date.now();
  let result;
  let failure;
  try {
    const context = await browser.newContext({
      viewport: SIZES[size],
      deviceScaleFactor: size === 'phone' ? 2 : 1,
      isMobile: size === 'phone',
      hasTouch: size === 'phone',
      locale: lang === 'en' ? 'en-GB' : 'nl-NL',
      timezoneId: 'Europe/Amsterdam',
      reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
      serviceWorkers: 'block',
    });

    await context.route('**/*', async (route) => {
      const request = route.request();
      let url;
      try {
        url = new URL(request.url());
      } catch {
        return route.abort('blockedbyclient');
      }
      const host = url.hostname.toLowerCase();
      // First of all, and for every kind of request: the archive is never asked anything.
      if (isArchiveHost(host)) {
        report.archiveAttempts.push({ url: url.href, type: request.resourceType() });
        return route.abort('blockedbyclient');
      }
      for (const rule of intercept) {
        if (!matches(rule, url)) continue;
        if (rule.delayMs !== undefined) await wait(rule.delayMs);
        if (rule.abort === true) return route.abort('failed');
        if (rule.status === undefined && rule.body === undefined && rule.json === undefined) break; // only a delay: go on as usual
        if (rule.json !== undefined) return route.fulfill({ status: rule.status ?? 200, json: rule.json });
        return route.fulfill({ status: rule.status ?? 200, contentType: rule.contentType ?? 'text/plain; charset=utf-8', body: rule.body ?? '' });
      }
      if (url.origin === origin) {
        if (settings !== undefined && url.pathname === '/data/settings.json') return route.fulfill({ status: 200, json: settings });
        if (prices !== undefined && url.pathname === '/data/prices.json') return route.fulfill({ status: 200, json: prices });
        return route.continue();
      }
      if (pictures === 'standin' && isPictureHost(host)) {
        if (request.resourceType() === 'image' || looksLikePicture(url)) {
          report.standIns++;
          return route.fulfill({ status: 200, contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: standInPicture(url.href) });
        }
        report.stopped.push(url.href);
        return route.abort('blockedbyclient');
      }
      if (network === 'own') {
        report.stopped.push(url.href);
        return route.abort('blockedbyclient');
      }
      return route.continue();
    });

    // A WebSocket (a line that stays open) does not pass the route above. One that a page opens
    // to an archive host is closed here before the browser sends anything.
    const hostOf = (address) => {
      try {
        return new URL(address).hostname;
      } catch {
        return '';
      }
    };
    await context.routeWebSocket(
      (url) => isArchiveHost(url.hostname),
      (socket) => {
        report.archiveAttempts.push({ url: socket.url(), type: 'websocket' });
        socket.close({ code: 1008, reason: 'stopped by the e2e harness' });
      },
    );
    // One opened inside a worker cannot be closed from here: the browser does send it. It is
    // written down as not stopped, and fails the run like every other attempt.
    context.on('page', (opened) => {
      opened.on('websocket', (socket) => {
        if (isArchiveHost(hostOf(socket.url()))) report.archiveAttempts.push({ url: socket.url(), type: 'websocket', stopped: false });
      });
    });

    const isOwn = (address) => address.startsWith(`${origin}/`);
    const pathOf = (address) => address.slice(origin.length);
    context.on('console', (message) => {
      if (message.type() !== 'error') return;
      // "Failed to load resource" is counted from the network itself, below, with its status.
      if (message.text().startsWith('Failed to load resource')) return;
      report.consoleErrors.push({ text: message.text(), url: message.location().url ?? '' });
    });
    context.on('weberror', (webError) => {
      report.consoleErrors.push({ text: `not caught: ${webError.error().message}`, url: '' });
    });
    context.on('response', (response) => {
      const address = response.url();
      if (isOwn(address)) {
        report.ownResponses.push({ path: pathOf(address), status: response.status(), type: response.request().resourceType(), atMs: Date.now() - started });
        if (response.status() >= 400) report.failedFiles.push({ path: pathOf(address), status: response.status() });
      } else if (response.status() >= 400 && !address.startsWith('data:')) {
        report.failedElsewhere.push({ url: address, status: response.status() });
      }
    });
    context.on('requestfailed', (request) => {
      const address = request.url();
      const error = request.failure()?.errorText ?? 'failed';
      // A page that moves on drops what it was still fetching, and what this harness stopped is listed elsewhere.
      if (error.includes('ERR_ABORTED') || error.includes('ERR_BLOCKED_BY_CLIENT')) return;
      if (isOwn(address)) report.failedFiles.push({ path: pathOf(address), status: 0, error });
      else report.failedElsewhere.push({ url: address, status: 0, error });
    });

    const page = await context.newPage();

    const open = async (path = '/') => {
      let target = path.startsWith('/') ? path : `/${path}`;
      const first = target.split(/[?#]/)[0];
      const asIs = /^\/(nl|en)(\/|$)/.test(first) || /^\/(_|data\/|assets\/)/.test(first) || /\.[a-z0-9]+$/i.test(first);
      if (!asIs) target = `/${lang}${target}`;
      if (/^\/_design\/?$/.test(first) && !/[?&]lang=/.test(target)) target += `${target.includes('?') ? '&' : '?'}lang=${lang}`;
      await page.goto(origin + target, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      return origin + target;
    };

    const shot = async (name, { fullPage = false, locator } = {}) => {
      const folder = join(REAL_DATA, 'screens', safeName(task));
      mkdirSync(folder, { recursive: true });
      const file = join(folder, `${safeName(name)}-${size}-${lang}.png`);
      if (locator !== undefined) await locator.screenshot({ path: file });
      else await page.screenshot({ path: file, fullPage });
      return file;
    };

    /** The own files the page has fetched so far that are not data, each with its size on disk, plain and zipped. */
    const ownFiles = () => {
      const seen = new Map();
      for (const response of report.ownResponses) {
        const path = response.path.split(/[?#]/)[0];
        if (path.startsWith('/data/') || response.status >= 400 || seen.has(path)) continue;
        const file = join(dist, path.startsWith('/assets/') ? path : 'index.html');
        if (!existsSync(file) || !statSync(file).isFile()) continue;
        const bytes = readFileSync(file);
        // A font file is packed already; zipping it again gains nothing, and a server sends it as it is.
        const gzipBytes = /\.woff2?$/.test(file) ? bytes.length : gzipSync(bytes, { level: 9 }).length;
        seen.set(path, { path, type: response.type, bytes: bytes.length, gzipBytes, atMs: response.atMs });
      }
      return [...seen.values()];
    };

    try {
      result = await fn({ page, context, browser, origin, lang, size, data, open, shot, ownFiles, report, dist });
    } catch (error) {
      failure = error;
    }
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }

  if (report.archiveAttempts.length > 0) {
    const lines = report.archiveAttempts.map((attempt) => `  ${attempt.type}: ${attempt.url}${attempt.stopped === false ? '  (NOT stopped: opened inside a worker)' : ''}`).join('\n');
    const also = failure === undefined ? '' : `\nThe check itself also failed: ${failure.message}`;
    const sent = report.archiveAttempts.filter((attempt) => attempt.stopped === false).length;
    const what = sent === 0 ? 'Each request was stopped before it left this machine' : `${sent} could NOT be stopped (a WebSocket opened inside a worker: the browser sent it); every other one was stopped before it left this machine. Take that code out before anything runs again`;
    const error = new Error(`e2e [${task}]: the page asked for an archive host ${report.archiveAttempts.length} time(s). ${what}, and the run fails:\n${lines}${also}`, { cause: failure });
    error.report = report;
    throw error;
  }
  if (failure !== undefined) {
    if (typeof failure === 'object' && failure !== null) failure.report = report;
    throw failure;
  }

  const fine = (text) => allowConsole.some((allowed) => (allowed instanceof RegExp ? allowed.test(text) : text.includes(allowed)));
  const badConsole = report.consoleErrors.filter((error) => !fine(error.text));
  const badFiles = report.failedFiles.filter((file) => !(file.status === 404 && allowMissing.includes(file.path.split(/[?#]/)[0])));
  if (strict && (badConsole.length > 0 || badFiles.length > 0)) {
    const lines = [...badConsole.map((error) => `  console: ${error.text}${error.url === '' ? '' : ` (${error.url})`}`), ...badFiles.map((file) => `  own file: ${file.path} answered ${file.status === 0 ? file.error : file.status}`)];
    const error = new Error(`e2e [${task}]: the page had ${badConsole.length} console error(s) and ${badFiles.length} failed own file(s):\n${lines.join('\n')}`);
    error.report = report;
    throw error;
  }
  return { result, report };
}
