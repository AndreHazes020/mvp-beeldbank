// Checks the harness itself, above all its first promise: a page that asks an archive host for
// anything fails the run, and the request never leaves this machine. The one exception is
// checked too: a WebSocket opened inside a worker fails the run, but cannot be stopped.
//
//   node web/e2e/harness-selftest.mjs        (or: npm run e2e:selftest -w web)
//
// How "never leaves this machine" is checked: the browser of this script is given a proxy that
// is a dead end on this computer. Whatever the browser really sends to another host arrives
// there, is written down and refused. So the list of the dead end shows what got past the
// harness, and nothing in this script can reach the outside world, even if the harness were broken.
import { createServer } from 'node:http';
import { ARCHIVE_HOSTS, ARCHIVE_PICTURE_STANDIN, isArchiveHost, withApp } from './harness.mjs';

function deadEnd() {
  const seen = [];
  const server = createServer((request, response) => {
    try {
      seen.push(new URL(request.url).hostname);
    } catch {
      seen.push(String(request.headers.host ?? request.url));
    }
    response.statusCode = 502;
    response.end('dead end');
  });
  server.on('connect', (request, socket) => {
    seen.push(String(request.url).replace(/:\d+$/, ''));
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done({ seen, port: server.address().port, close: () => new Promise((closed) => server.close(closed)) }));
  });
}

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`);
}

// One way of asking per archive host, as a page could: a picture, a script, a stylesheet, a
// fetch, a frame, a picture made in script. Then a host under one of them, and at last a host
// that is not on the list (`control.invalid`), which shows that the dead end sees what is let through.
const [h1, h2, h3, h4, h5, h6] = ARCHIVE_HOSTS;
const STAND_INS = [
  'https://upload.wikimedia.org/wikipedia/commons/f/fx/Selftest.jpg',
  'https://commons.wikimedia.org/wiki/Special:FilePath/Selftest.jpg?width=500',
  'https://iiif.micr.io/SELFTEST/full/400,/0/default.jpg',
  ARCHIVE_PICTURE_STANDIN.replace('{uuid}', '00000000-0000-4000-8000-000000000001'),
];
const pictures = STAND_INS.map((src, i) => `<img id="standin${i}" src="${src}" alt="">`).join('\n');
const waitForAll = `
  const settled = (el) => new Promise((done) => { if (el.complete) done(); else { el.onload = done; el.onerror = done; } });
  window.finished = Promise.all([...document.images].map(settled)).then(() => new Promise((done) => setTimeout(done, 300))).then(() => true);
`;
const archivePage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>self-test</title>
<link rel="stylesheet" href="https://${h3}/selftest.css">
<script src="https://${h2}/selftest.js"></script></head><body>
<img src="https://${h1}/selftest.jpg" alt="">
<iframe src="https://${h5}/selftest" title="frame"></iframe>
<img src="https://sub.${h3}/selftest.jpg" alt="">
<img src="https://control.invalid/selftest.png" alt="">
${pictures}
<script>
  fetch('http://${h4}/afbeelding/selftest').catch(() => {});
  new Image().src = 'https://${h6}/selftest.png';
  // A line that stays open (a WebSocket) is no ordinary request: it has a check of its own below.
  for (const address of ['wss://${h2}/selftest-socket', 'ws://sub.${h6}/selftest-socket-plain']) {
    try { new WebSocket(address); } catch {}
  }
  ${waitForAll}
</script></body></html>`;
// The one thing the harness cannot stop: a WebSocket opened inside a worker. It must still be
// noticed, fail the run, and be reported as not stopped.
const workerSocketPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>self-test</title></head><body>
<script>
  const code = "try { new WebSocket('wss://${h4}/selftest-worker-socket'); } catch {}";
  new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  window.finished = new Promise((done) => setTimeout(() => done(true), 1500));
</script></body></html>`;
const cleanPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>self-test</title></head><body>
${pictures}
<script>${waitForAll}</script></body></html>`;
const noisyPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>self-test</title></head><body>
<script>
  console.error('self-test: an error on the console');
  window.finished = fetch('/data/selftest-not-there.json').then(() => fetch('/data/settings.json')).then(() => true);
</script></body></html>`;

const trap = await deadEnd();
// The app's own server on this machine is reached directly; every other host goes to the dead end.
const launch = { proxy: { server: `http://127.0.0.1:${trap.port}`, bypass: '127.0.0.1' } };
const base = { task: 'selftest', launch, data: 'fixture' };
const page = (path, body) => ({ match: path, contentType: 'text/html; charset=utf-8', body });

try {
  check('the list of archive hosts has the six', ARCHIVE_HOSTS.length === 6 && ARCHIVE_HOSTS.every(isArchiveHost) && isArchiveHost(`sub.${h3}`) && !isArchiveHost('control.invalid') && !isArchiveHost('upload.wikimedia.org'));

  // 1. A page that asks every archive host for something.
  let error;
  try {
    await withApp(
      async ({ page: tab, open }) => {
        await open('/__selftest/archive.html');
        await tab.evaluate(() => window.finished);
        // And a visitor's browser being sent there as a whole.
        await tab.goto(`https://${h1}/beeldbank/`).catch(() => {});
      },
      { ...base, strict: false, intercept: [page('/__selftest/archive.html', archivePage)] },
    );
  } catch (caught) {
    error = caught;
  }
  check('a page that asks the archive hosts fails the run', error !== undefined && /asked for an archive host/.test(error.message), error === undefined ? 'withApp did not reject' : error.message.split('\n')[0]);
  const attempted = new Set((error?.report?.archiveAttempts ?? []).map((attempt) => new URL(attempt.url).hostname));
  for (const host of ARCHIVE_HOSTS) check(`  the attempt at ${host} was noticed`, attempted.has(host));
  check('  the attempt at a host under an archive host was noticed', attempted.has(`sub.${h3}`));
  check('  every kind of request was caught', new Set((error?.report?.archiveAttempts ?? []).map((attempt) => attempt.type)).size >= 5, [...new Set((error?.report?.archiveAttempts ?? []).map((attempt) => attempt.type))].join(', '));
  const sockets = (error?.report?.archiveAttempts ?? []).filter((attempt) => attempt.type === 'websocket');
  check(
    '  the two WebSockets a page opened were noticed and stopped',
    sockets.length === 2 && sockets.every((attempt) => attempt.stopped !== false) && sockets.some((attempt) => attempt.url.startsWith(`wss://${h2}/`)) && sockets.some((attempt) => attempt.url.startsWith(`ws://sub.${h6}/`)),
    sockets.map((attempt) => attempt.url).join(', ') || 'none noticed',
  );
  const leaked = trap.seen.filter(isArchiveHost);
  check('no request to an archive host left the browser', leaked.length === 0, leaked.length === 0 ? `the dead end saw only: ${[...new Set(trap.seen)].join(', ') || 'nothing'}` : `LEAKED: ${leaked.join(', ')}`);
  check('the dead end does see a request that is let through', trap.seen.includes('control.invalid'));
  check('no stand-in picture was asked from its real host', !trap.seen.some((host) => /wikimedia|micr\.io|rijksmuseum|pictures\.invalid/.test(host)));
  check('  and all four got a stand-in', error?.report?.standIns === STAND_INS.length, `stand-ins: ${error?.report?.standIns}`);

  // 1b. A WebSocket opened inside a worker. The harness has no way to stop that one before the
  // browser sends it (here it ends at the dead end); it does notice it and fails the run, and
  // says in so many words that this one was not stopped.
  trap.seen.length = 0;
  let workerError;
  try {
    await withApp(
      async ({ page: tab, open }) => {
        await open('/__selftest/worker-socket.html');
        await tab.evaluate(() => window.finished);
      },
      { ...base, strict: false, intercept: [page('/__selftest/worker-socket.html', workerSocketPage)] },
    );
  } catch (caught) {
    workerError = caught;
  }
  const workerSockets = (workerError?.report?.archiveAttempts ?? []).filter((attempt) => attempt.type === 'websocket' && attempt.url.startsWith(`wss://${h4}/`));
  check('a WebSocket to an archive host opened inside a worker fails the run', workerError !== undefined && /asked for an archive host/.test(workerError.message) && workerSockets.length === 1, workerError === undefined ? 'withApp did not reject' : workerError.message.split('\n')[0]);
  check('  and the run says that this one was NOT stopped', workerSockets.length === 1 && workerSockets[0].stopped === false && /NOT stopped/.test(workerError?.message ?? ''), workerError?.message.split('\n').slice(1).join(' | ') ?? '');
  console.log(`note: the known limit, measured: with that worker the dead end saw ${trap.seen.length === 0 ? 'nothing' : [...new Set(trap.seen)].join(', ')}`);

  // 2. The same page without those requests passes, with every other host closed.
  trap.seen.length = 0;
  let clean;
  try {
    clean = await withApp(
      async ({ page: tab, open }) => {
        await open('/__selftest/clean.html');
        await tab.evaluate(() => window.finished);
        return tab.evaluate(() => [...document.images].map((img) => img.naturalWidth));
      },
      { ...base, network: 'own', intercept: [page('/__selftest/clean.html', cleanPage)] },
    );
  } catch (caught) {
    check('a page that asks no archive host passes', false, caught.message.split('\n')[0]);
  }
  if (clean !== undefined) {
    check('a page that asks no archive host passes', clean.report.archiveAttempts.length === 0);
    check('  its pictures are stand-ins that really draw', clean.result.length === STAND_INS.length && clean.result.every((width) => width > 0), `widths: ${clean.result.join(', ')}`);
    check('  nothing at all left the browser', trap.seen.length === 0, trap.seen.join(', '));
  }

  // 3. Console errors and failed own files fail a run too, unless the script says they may.
  let strictError;
  try {
    await withApp(
      async ({ page: tab, open }) => {
        await open('/__selftest/noisy.html');
        await tab.evaluate(() => window.finished);
      },
      { ...base, network: 'own', intercept: [page('/__selftest/noisy.html', noisyPage), { match: '/data/settings.json', status: 404, body: 'Not found' }] },
    );
  } catch (caught) {
    strictError = caught;
  }
  check('a console error and a missing own file fail the run', strictError !== undefined && /1 console error\(s\) and 1 failed own file\(s\)/.test(strictError.message), strictError?.message.split('\n')[0] ?? 'withApp did not reject');
  check('  a missing settings file does not count', strictError !== undefined && !/settings\.json/.test(strictError.message));
  const loose = await withApp(
    async ({ page: tab, open }) => {
      await open('/__selftest/noisy.html');
      await tab.evaluate(() => window.finished);
    },
    { ...base, network: 'own', strict: false, intercept: [page('/__selftest/noisy.html', noisyPage)] },
  );
  check(
    'with strict off they are only written down',
    loose.report.consoleErrors.length === 1 && loose.report.failedFiles.some((file) => file.path === '/data/selftest-not-there.json' && file.status === 404),
    `console: ${JSON.stringify(loose.report.consoleErrors)}; files: ${JSON.stringify(loose.report.failedFiles)}`,
  );

  // 4. A wrong option is refused before anything starts.
  let optionError;
  try {
    await withApp(async () => {}, { ...base, size: 'tablet' });
  } catch (caught) {
    optionError = caught;
  }
  check('an unknown size is refused', optionError !== undefined && /option size/.test(optionError.message));
} finally {
  await trap.close();
}

const failed = results.filter((ok) => !ok).length;
console.log(failed === 0 ? `\nharness self-test: all ${results.length} checks passed` : `\nharness self-test: ${failed} of ${results.length} checks FAILED`);
process.exit(failed === 0 ? 0 : 1);
