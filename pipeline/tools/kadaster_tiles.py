#!/usr/bin/env python3
"""Kadaster maps of 1815, 1850 and 1965 as web tiles, and frame tiles around two city maps.

  convert   Reads the national Kadaster map of each year from the public tile service (tiles in
            the Dutch national grid), turns it into ordinary web tiles (web-mercator, 256 px,
            WebP) for all of Amsterdam, tile zoom 10 to 15, and writes them to
            data/out/tiles/kadaster-<year>/{z}/{x}/{y}.webp
  frames    The city maps of 1943 and 1985 stay on someone else's server, with black and white
            fill around the sheet. A frame tile is the Kadaster map that lies under such a city
            map (1850 under 1943, 1965 under 1985) with a hole where the sheet is, so the app
            can lay it over the fill. Needs the outlines that stage maps:outlines writes to
            data/out/tiles/outlines/; waits for them. Output:
            data/out/tiles/frame-<city id>/{z}/{x}/{y}.webp, tile zoom 12 to 15
  all       convert, then frames

Both write their part of data/out/tiles/parts/kadaster.json for stage maps:config.

Run from the repository root (see README.md in this folder):

    PYTHONPATH=data/tools/pylib python3 -B pipeline/tools/kadaster_tiles.py all

Requests go to one host only (tiles.arcgis.com), one at a time, at most two a second, with the
pipeline's generic User-Agent. Every answer is kept under data/raw/maps/kadaster/, so a second run
sends nothing. The tool takes turns with the other pipeline stages through the same small files
(data/work/http-gate) that pipeline/src/lib/http.ts uses.
"""
import argparse
import base64
import collections
import datetime
import email.utils
import hashlib
import http.client
import io
import json
import math
import os
import re
import signal
import ssl
import sys
import time
import urllib.parse
import urllib.request

import numpy as np
from affine import Affine
from PIL import Image
from pyproj import Transformer
from rasterio.crs import CRS
from rasterio.warp import Resampling, reproject

# ---------------------------------------------------------------------------------------------
# What is made

YEARS = (1815, 1850, 1965)
#: The city maps that get frame tiles, each with the Kadaster year that lies under it (design rule 16).
FRAMES = (('pw-1943', 1850), ('pw-1985', 1965))
#: Tile zooms of the converted maps. The source has no real detail beyond zoom 15.
ZOOMS = range(10, 16)
#: Tile zooms of the frame tiles (the two city maps start at tile zoom 12).
FRAME_ZOOMS = range(12, 16)
#: A web tile of zoom z is made from source level z - 5 (the source is then 1.09 times coarser).
LEVEL_BELOW_ZOOM = 5
#: All of Amsterdam in the Dutch national grid: x from, y from, x to, y to (metres).
RD_BOX = (110000.0, 476000.0, 135000.0, 495000.0)
#: The hole of a frame tile is the inside of the outline, shrunk by this many pixels.
SHRINK_PX = 2
WEBP_QUALITY = 80
#: 0 (fast) to 6 (smallest file). The same input always gives the same bytes.
WEBP_METHOD = 6
TILE = 256

# ---------------------------------------------------------------------------------------------
# The source: tiles in the Dutch national grid (EPSG:28992) with the origin and the 12 levels of
# the maps contract, table 1B. The description of every service is checked against these numbers.

HOST = 'tiles.arcgis.com'
SERVICES = 'https://' + HOST + '/tiles/nSZVuSZjHpEZZbRo/arcgis/rest/services'
ORIGIN_X = -30515500.0
ORIGIN_Y = 31112399.999999993
RESOLUTION_0 = 3251.206502413005
MAX_LEVEL = 11
RD_EPSG = 28992
#: Pixels of the source kept around a web tile, so the smoothing has neighbours at the edge.
PAD_PX = 4

#: Half the width of the web-mercator world in metres.
WEB_HALF = 20037508.342789244

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_RAW = os.path.join(ROOT, 'data', 'raw', 'maps', 'kadaster')
DEFAULT_OUT = os.path.join(ROOT, 'data', 'out', 'tiles')
DEFAULT_GATE = os.path.join(ROOT, 'data', 'work', 'http-gate')


def resolution(level):
    """Metres per pixel of a source level."""
    return RESOLUTION_0 / 2 ** level


def rd_tile(x, y, level):
    """(row, col) of the source tile that holds a point of the Dutch grid."""
    span = TILE * resolution(level)
    return int(math.floor((ORIGIN_Y - y) / span)), int(math.floor((x - ORIGIN_X) / span))


def rd_tile_bounds(level, row, col):
    """(xmin, ymin, xmax, ymax) of a source tile in the Dutch grid. Rows count down from the north."""
    span = TILE * resolution(level)
    return ORIGIN_X + col * span, ORIGIN_Y - (row + 1) * span, ORIGIN_X + (col + 1) * span, ORIGIN_Y - row * span


def service_url(year):
    return f'{SERVICES}/Historische_tijdreis_{year}/MapServer?f=json'


def tile_url(year, level, row, col):
    return f'{SERVICES}/Historische_tijdreis_{year}/MapServer/tile/{level}/{row}/{col}'


# ---------------------------------------------------------------------------------------------
# Web tiles

_transformers = {}


def _transform(source, target, xs, ys):
    key = (source, target)
    if key not in _transformers:
        _transformers[key] = Transformer.from_crs(source, target, always_xy=True)
    return _transformers[key].transform(xs, ys)


def _edge_points(x0, y0, x1, y1, steps=20):
    """Points along the four sides of a box (a straight side is a curve in another grid)."""
    t = np.linspace(0.0, 1.0, steps + 1)
    xs = np.concatenate([x0 + (x1 - x0) * t, x0 + (x1 - x0) * t, np.full(t.size, x0), np.full(t.size, x1)])
    ys = np.concatenate([np.full(t.size, y0), np.full(t.size, y1), y0 + (y1 - y0) * t, y0 + (y1 - y0) * t])
    return xs, ys


def amsterdam_bounds():
    """RD_BOX in degrees, five decimals: (west, south, east, north)."""
    lon, lat = _transform(RD_EPSG, 4326, *_edge_points(*RD_BOX, steps=100))
    return (round(float(lon.min()), 5), round(float(lat.min()), 5), round(float(lon.max()), 5), round(float(lat.max()), 5))


def lonlat_to_pixels(lon, lat, z):
    """Position in the pixel grid of tile zoom z (256 px tiles, y counted from the north). Takes arrays."""
    n = TILE * 2 ** z
    lon = np.asarray(lon, dtype=float)
    lat = np.asarray(lat, dtype=float)
    px = (lon + 180.0) / 360.0 * n
    py = (1.0 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2.0 * n
    return px, py


def tile_range(bounds, z):
    """(first x, last x, first y, last y) of the web tiles of zoom z that touch the box (west, south, east, north) in degrees."""
    west, south, east, north = bounds
    px, py = lonlat_to_pixels([west, east], [north, south], z)
    last = 2 ** z - 1
    x0, x1 = (min(last, max(0, int(math.floor(v / TILE)))) for v in px)
    y0, y1 = (min(last, max(0, int(math.floor(v / TILE)))) for v in py)
    return x0, x1, y0, y1


def tiles_touching(bounds, z):
    """Every web tile (x, y) of zoom z that touches the box (west, south, east, north) in degrees."""
    x0, x1, y0, y1 = tile_range(bounds, z)
    return [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]


def is_box(bounds):
    """True for four finite numbers west, south, east, north with west < east and south < north."""
    try:
        west, south, east, north = bounds
        numbers = all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in bounds)
    except (TypeError, ValueError):
        return False
    return numbers and west < east and south < north


def web_tile_bounds(z, x, y):
    """(west, south, east, north) of a web tile in web-mercator metres."""
    size = 2 * WEB_HALF / 2 ** z
    return -WEB_HALF + x * size, WEB_HALF - (y + 1) * size, -WEB_HALF + (x + 1) * size, WEB_HALF - y * size


# ---------------------------------------------------------------------------------------------
# Requests: one host, one at a time, a pause after each, answers kept on disk

DEFAULT_USER_AGENT = 'photo-map-prototype/0.1 (data check script)'
#: Seconds between the end of one request and the start of the next: at most two a second.
PAUSE_S = 0.5
TIMEOUT_S = 60
MAX_TRIES = 6
BACKOFF_FIRST_S = 2.0
BACKOFF_MAX_S = 60.0
#: A wait longer than this is not slept through: the call fails and the host is left alone until then.
MAX_WAIT_S = 15 * 60
RETRY_STATUS = {408, 425, 429}
LOCK_POLL_S = 0.25
LOCK_MAX_AGE_MS = 6 * 3_600_000
#: A tile the source does not have is remembered in an empty file with this ending.
MISSING_MARK = '.404'


class Refused(Exception):
    """The address is not on the one host this tool may call. Nothing was sent."""


class OnHold(Exception):
    """A `<host>.hold` file in the gate folder stops every request to the host."""


class FetchError(Exception):
    """The host did not give a usable answer (after the retries, where retrying makes sense)."""


class ServiceError(Exception):
    """The map service of a year is missing, locked, or cut in another grid than expected."""


class BadBounds(Exception):
    """The box a frame is asked for is no box, or lies outside Amsterdam."""


def user_agent():
    return os.environ.get('PIPELINE_USER_AGENT', '').strip() or DEFAULT_USER_AGENT


def check_url(url):
    """Raises Refused unless the address is an https address on the one host."""
    try:
        parts = urllib.parse.urlsplit(url)
        host, port = (parts.hostname or '').rstrip('.').lower(), parts.port
    except ValueError:
        raise Refused(f'not an address: {url}') from None
    if parts.scheme != 'https' or host != HOST or port not in (None, 443) or parts.username is not None:
        raise Refused(f'only https://{HOST}/ is requested by this tool, not {url}')


_connection = None


def _connect():
    """A connection to the host that stays open between requests, through the proxy when one is set."""
    context = ssl.create_default_context()
    proxy = urllib.request.getproxies().get('https')
    if proxy and not urllib.request.proxy_bypass(HOST):
        parts = urllib.parse.urlsplit(proxy if '://' in proxy else 'http://' + proxy)
        connection = http.client.HTTPSConnection(parts.hostname, parts.port or 80, timeout=TIMEOUT_S, context=context)
        headers = {}
        if parts.username:
            login = f'{urllib.parse.unquote(parts.username)}:{urllib.parse.unquote(parts.password or "")}'
            headers['Proxy-Authorization'] = 'Basic ' + base64.b64encode(login.encode()).decode()
        connection.set_tunnel(HOST, 443, headers=headers)
        return connection
    return http.client.HTTPSConnection(HOST, 443, timeout=TIMEOUT_S, context=context)


def real_transport(url, headers):
    """One GET over the network: (status, headers, body). Redirects are not followed."""
    global _connection
    check_url(url)
    parts = urllib.parse.urlsplit(url)
    target = parts.path + ('?' + parts.query if parts.query else '')
    if _connection is None:
        _connection = _connect()
    try:
        _connection.request('GET', target, headers=headers)
        answer = _connection.getresponse()
        body = answer.read()
        return answer.status, dict(answer.getheaders()), body
    except BaseException:
        _connection.close()
        _connection = None
        raise


def _retry_after_seconds(value, now):
    if value is None:
        return None
    text = str(value).strip()
    if re.fullmatch(r'\d+(\.\d+)?', text):
        return float(text)
    try:
        return max(0.0, email.utils.parsedate_to_datetime(text).timestamp() - now)
    except (TypeError, ValueError):
        return None


def _backoff(failures):
    return min(BACKOFF_MAX_S, BACKOFF_FIRST_S * 2 ** (failures - 1))


def _pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except (OverflowError, OSError):
        return False
    return True


def _is_picture(body):
    """True for a whole JPEG or PNG picture of one tile."""
    if not (body.startswith(b'\xff\xd8\xff') or body.startswith(b'\x89PNG\r\n\x1a\n')):
        return False
    try:
        picture = Image.open(io.BytesIO(body))
        picture.load()
    except Exception:  # noqa: BLE001 - whatever the decoder says, the answer is not a usable picture
        return False
    return picture.size == (TILE, TILE)


def _is_json_object(body):
    try:
        return isinstance(json.loads(body.decode('utf-8')), dict)
    except (UnicodeDecodeError, ValueError):
        return False


def write_file(path, body):
    """Writes a file so that a reader never sees half of it."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + '.tmp', 'wb') as fh:
        fh.write(body)
    os.replace(path + '.tmp', path)


class Fetcher:
    """Gets addresses on the one host, politely, and keeps every good answer on disk.

    `transport(url, headers)` returns (status, headers, body) and stands in for the network in
    tests; `sleep` and `now` stand in for the clock. `gate_dir` is the folder of small files
    through which separate processes take turns per host (the same files as lib/http.ts):
    `<host>.lock` is held during a request, `<host>.json` holds the time before which nobody
    asks again, `<host>.hold` stops every request.
    """

    def __init__(self, transport=None, sleep=time.sleep, now=time.time, log_path=None, gate_dir=None, log=None):
        self.transport = transport
        self.sleep = sleep
        self.now = now
        self.log_path = log_path
        self.gate_dir = gate_dir
        self.log = log or (lambda text: None)
        self.sent = 0           # requests that went out
        self.bytes = 0          # bytes of the answers
        self._not_before = 0.0
        self._held = None

    # -- the public part

    def get(self, url, path, accept_404=False, kind=None):
        """The body of `url`, from `path` when it is there, else from the host (and then kept in `path`).

        With `accept_404` a tile the host does not have gives None and is remembered next to
        `path`. `kind` 'picture' or 'json' says what a good answer must be; anything else is an
        error and is not kept.
        """
        check_url(url)
        if os.path.exists(path):
            with open(path, 'rb') as fh:
                return fh.read()
        if accept_404 and os.path.exists(path + MISSING_MARK):
            return None
        failures = 0
        while True:
            outcome, value = self._turn(url, accept_404, failures)
            if outcome == 'retry':
                failures += 1
                continue
            if outcome == 'fail':
                raise value
            status, body = value
            if status == 404:
                write_file(path + MISSING_MARK, b'')
                return None
            if kind == 'picture' and not _is_picture(body):
                raise FetchError(f'GET {url} → HTTP {status}, but the answer is not a picture of {TILE} x {TILE} pixels; not kept')
            if kind == 'json' and not _is_json_object(body):
                raise FetchError(f'GET {url} → HTTP {status}, but the answer is not a JSON object; not kept')
            write_file(path, body)
            if os.path.exists(path + MISSING_MARK):
                os.remove(path + MISSING_MARK)
            return body

    # -- one request, when it is this process's turn

    def _turn(self, url, accept_404, failures):
        took_over = self._enter()
        try:
            wait = self._not_before - self.now()
            if self.gate_dir:
                wait = max(wait, self._shared_not_before() - self.now())
                if took_over:
                    # the process that left the turn open may have asked just before it stopped
                    wait = max(wait, PAUSE_S)
            if wait > MAX_WAIT_S:
                until = datetime.datetime.fromtimestamp(self.now() + wait, datetime.timezone.utc).isoformat(timespec='seconds')
                raise FetchError(f'{HOST} asked for a long wait: no request is sent to it before {until}')
            if wait > 0:
                if wait >= 10:
                    self.log(f'{HOST}: waiting {wait:.0f} s')
                self.sleep(wait)
            delay = PAUSE_S
            try:
                outcome, value, delay = self._ask(url, accept_404, failures)
                return outcome, value
            finally:
                self._not_before = self.now() + delay
                if self.gate_dir:
                    self._write_shared_not_before()
        finally:
            self._leave()

    def _ask(self, url, accept_404, failures):
        """Sends one request. Returns what to do next and how long the host must be left alone."""
        started = self.now()
        self.sent += 1
        try:
            status, headers, body = (self.transport or real_transport)(url, {'User-Agent': user_agent(), 'Accept': '*/*'})
        except (OSError, http.client.HTTPException) as error:
            self._note(url, 0, b'', '', started, str(error))
            refused = re.search(r'Tunnel connection failed: (403|407)', str(error))
            if refused:
                return 'fail', FetchError(f'GET {url}: the proxy refused this host (HTTP {refused.group(1)}); not retried'), PAUSE_S
            failures += 1
            if failures >= MAX_TRIES:
                return 'fail', FetchError(f'GET {url} failed after {failures} tries: {error}'), _backoff(failures)
            return 'retry', None, _backoff(failures)

        headers = {str(name).lower(): value for name, value in dict(headers).items()}
        self.bytes += len(body)
        self._note(url, status, body, headers.get('content-type', ''), started, None)
        # Retry-After counts on every answer that carries it, whatever the status.
        asked = _retry_after_seconds(headers.get('retry-after'), self.now()) or 0.0
        rest = max(PAUSE_S, asked)
        if 200 <= status < 300 or (status == 404 and accept_404):
            return 'done', (status, body), rest
        text = body[:200].decode('utf-8', 'replace')
        text = (': ' + ' '.join(text.split())) if text.strip() else ''
        if status in RETRY_STATUS or status >= 500:
            failures += 1
            delay = max(_backoff(failures), asked)
            if delay > MAX_WAIT_S:
                return 'fail', FetchError(f'GET {url} → HTTP {status} (asked to wait {delay:.0f} s; given up){text}'), delay
            if failures >= MAX_TRIES:
                return 'fail', FetchError(f'GET {url} → HTTP {status} after {failures} tries{text}'), delay
            return 'retry', None, delay
        return 'fail', FetchError(f'GET {url} → HTTP {status}{text}'), rest

    def _note(self, url, status, body, content_type, started, error):
        if not self.log_path:
            return
        line = {
            'at': datetime.datetime.fromtimestamp(started, datetime.timezone.utc).isoformat(timespec='milliseconds'),
            'url': url, 'status': status, 'bytes': len(body), 'type': content_type,
            'seconds': round(self.now() - started, 3),
        }
        if error:
            line['error'] = error
        os.makedirs(os.path.dirname(self.log_path), exist_ok=True)
        with open(self.log_path, 'a', encoding='utf-8') as fh:
            fh.write(json.dumps(line) + '\n')

    # -- taking turns with other processes

    def _gate_file(self, ending):
        return os.path.join(self.gate_dir, re.sub(r'[^a-z0-9.-]', '_', HOST) + ending)

    def _enter(self):
        """Takes the turn for the host. Returns True when it was left open by a process that is gone."""
        if not self.gate_dir:
            return False
        os.makedirs(self.gate_dir, exist_ok=True)
        hold = self._gate_file('.hold')
        if os.path.exists(hold):
            try:
                with open(hold, encoding='utf-8') as fh:
                    why = fh.readline().strip()[:200]
            except OSError:
                why = ''
            raise OnHold(f'{HOST} is on hold{f" ({why})" if why else ""}: no request is sent while {hold} exists')
        path = self._gate_file('.lock')
        took_over = told = False
        while True:
            try:
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
            except FileExistsError:
                holder = self._lock_holder(path)
                if holder is None:
                    continue                      # released just now
                if holder == 'stale':
                    took_over = True
                    try:
                        os.remove(path)
                    except FileNotFoundError:
                        pass
                    continue
                if not told:
                    self.log(f'{HOST}: another process (pid {holder}) is using this host, waiting for my turn ({path})')
                    told = True
                self.sleep(LOCK_POLL_S)
                continue
            with os.fdopen(fd, 'w') as fh:
                json.dump({'pid': os.getpid(), 'at': int(self.now() * 1000)}, fh)
            self._held = path
            return took_over

    def _lock_holder(self, path):
        """The pid that holds the lock file, None when the file is gone, 'stale' when its owner is."""
        try:
            with open(path, encoding='utf-8') as fh:
                text = fh.read()
            age = time.time() - os.stat(path).st_mtime
        except OSError:
            return None
        try:
            data = json.loads(text)
            pid, at = data.get('pid'), data.get('at')
        except (ValueError, AttributeError):
            pid = at = None
        if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
            return 'stale' if age > 10 else 0     # being written this instant, or damaged
        if pid == os.getpid() and self._held != path:
            return 'stale'                        # left by an earlier process with our number
        if not _pid_alive(pid):
            return 'stale'
        if isinstance(at, (int, float)) and self.now() * 1000 - at > LOCK_MAX_AGE_MS:
            return 'stale'
        return pid

    def _leave(self):
        path, self._held = self._held, None
        if not path:
            return
        try:
            with open(path, encoding='utf-8') as fh:
                if json.load(fh).get('pid') == os.getpid():
                    os.remove(path)
        except (OSError, ValueError, AttributeError):
            pass                                  # already gone

    def _shared_not_before(self):
        try:
            with open(self._gate_file('.json'), encoding='utf-8') as fh:
                value = json.load(fh).get('notBefore')
        except (OSError, ValueError, AttributeError):
            return 0.0
        return value / 1000 if isinstance(value, (int, float)) and math.isfinite(value) else 0.0

    def _write_shared_not_before(self):
        path = self._gate_file('.json')
        try:
            with open(path + '.tmp', 'w', encoding='utf-8') as fh:
                json.dump({'notBefore': int(round(self._not_before * 1000))}, fh)
            os.replace(path + '.tmp', path)
        except OSError as error:
            self.log(f'{HOST}: could not write {path} ({error})')


# ---------------------------------------------------------------------------------------------
# One year of the source

def check_service(description, year):
    """Raises ServiceError unless the description is that of a map cut in the grid this tool knows.

    A year without a map answers 200 with an error object instead of a description.
    """
    name = f'Historische_tijdreis_{year}'
    if not isinstance(description, dict):
        raise ServiceError(f'{name}: the description is not an object')
    if 'error' in description:
        error = description['error'] if isinstance(description['error'], dict) else {}
        raise ServiceError(f'{name}: the source says {error.get("code", "?")} {error.get("message", description["error"])}')
    info = description.get('tileInfo')
    if not isinstance(info, dict):
        raise ServiceError(f'{name}: the description has no tile grid')
    grid = info.get('spatialReference') or {}
    if RD_EPSG not in (grid.get('wkid'), grid.get('latestWkid')):
        raise ServiceError(f'{name}: the tiles are not in the Dutch national grid (EPSG:{RD_EPSG}): {grid}')
    if (info.get('rows'), info.get('cols')) != (TILE, TILE):
        raise ServiceError(f'{name}: tiles of {info.get("rows")} x {info.get("cols")} pixels, expected {TILE} x {TILE}')
    origin = info.get('origin') or {}
    try:
        moved = abs(origin['x'] - ORIGIN_X) > 1e-6 or abs(origin['y'] - ORIGIN_Y) > 1e-6
    except (KeyError, TypeError):
        moved = True
    if moved:
        raise ServiceError(f'{name}: the tile grid starts at {origin}, expected x {ORIGIN_X}, y {ORIGIN_Y}')
    found = {}
    for lod in info.get('lods') or []:
        if isinstance(lod, dict) and isinstance(lod.get('resolution'), (int, float)):
            found[lod.get('level')] = lod['resolution']
    for level in range(MAX_LEVEL + 1):
        if level not in found:
            raise ServiceError(f'{name}: level {level} is missing from the tile grid')
        if abs(found[level] - resolution(level)) > 1e-9 * resolution(level):
            raise ServiceError(f'{name}: level {level} has {found[level]} m per pixel, expected {resolution(level)}')


class YearSource:
    """The source tiles of one year: asked for when needed, kept on disk, a few kept decoded."""

    KEEP_DECODED = 96

    def __init__(self, year, fetcher, raw):
        self.year = year
        self.fetcher = fetcher
        self.folder = os.path.join(raw, str(year))
        self.used = set()        # (level, row, col) of every source tile looked at
        self.missing = set()     # those the source does not have
        self._decoded = collections.OrderedDict()

    def check(self):
        """Reads the service description (once; then from disk) and checks it. Returns it."""
        path = os.path.join(self.folder, 'service.json')
        body = self.fetcher.get(service_url(self.year), path, kind='json')
        if not _is_json_object(body):
            # only a file kept from an earlier run can be like this: a fresh answer is checked before it is kept
            raise FetchError(f'{path} is not a whole service description: delete the file and run again')
        description = json.loads(body.decode('utf-8'))
        check_service(description, self.year)
        return description

    def tile_path(self, level, row, col):
        return os.path.join(self.folder, 'tile', str(level), str(row), str(col))

    def tile(self, level, row, col):
        """One source tile as an array (256, 256, 4), or None when the source does not have it."""
        key = (level, row, col)
        self.used.add(key)
        if key in self._decoded:
            self._decoded.move_to_end(key)
            return self._decoded[key]
        body = self.fetcher.get(tile_url(self.year, level, row, col), self.tile_path(level, row, col), accept_404=True, kind='picture')
        if body is None:
            picture = None
            self.missing.add(key)
        else:
            try:
                picture = np.asarray(Image.open(io.BytesIO(body)).convert('RGBA'))
            except Exception:  # noqa: BLE001 - a file kept from an earlier run that is cut short, empty or no picture
                picture = None
            if picture is None or picture.shape != (TILE, TILE, 4):
                raise FetchError(f'{self.tile_path(level, row, col)} is not a whole tile of {TILE} x {TILE} pixels: delete the file and run again')
        self._decoded[key] = picture
        if len(self._decoded) > self.KEEP_DECODED:
            self._decoded.popitem(last=False)
        return picture

    def mosaic(self, level, row0, row1, col0, col1):
        """The source tiles of a block of rows and columns as one array (4, height, width)."""
        block = np.zeros((4, (row1 - row0 + 1) * TILE, (col1 - col0 + 1) * TILE), np.uint8)
        for row in range(row0, row1 + 1):
            for col in range(col0, col1 + 1):
                picture = self.tile(level, row, col)
                if picture is not None:
                    top, left = (row - row0) * TILE, (col - col0) * TILE
                    block[:, top:top + TILE, left:left + TILE] = picture.transpose(2, 0, 1)
        return block


_RD_CRS = CRS.from_epsg(RD_EPSG)
_WEB_CRS = CRS.from_epsg(3857)


def render_tile(source, z, x, y):
    """Web tile (z, x, y) of a year as an array (256, 256, 4): red, green, blue, alpha.

    Alpha is 255 where the source has map and 0 where it has none.
    """
    level = z - LEVEL_BELOW_ZOOM
    if not 0 <= level <= MAX_LEVEL:
        raise ValueError(f'tile zoom {z} needs source level {level}, and the source has levels 0 to {MAX_LEVEL}')
    west, south, east, north = web_tile_bounds(z, x, y)
    # the piece of the Dutch grid this tile needs, with a few pixels around it
    rx, ry = _transform(3857, RD_EPSG, *_edge_points(west, south, east, north))
    pad = PAD_PX * resolution(level)
    row0, col0 = rd_tile(float(rx.min()) - pad, float(ry.max()) + pad, level)
    row1, col1 = rd_tile(float(rx.max()) + pad, float(ry.min()) - pad, level)
    block = source.mosaic(level, row0, row1, col0, col1)
    xmin, _, _, ymax = rd_tile_bounds(level, row0, col0)
    pixel = (east - west) / TILE
    warped = np.zeros((4, TILE, TILE), np.uint8)
    reproject(
        block, warped,
        src_transform=Affine(resolution(level), 0.0, xmin, 0.0, -resolution(level), ymax), src_crs=_RD_CRS,
        dst_transform=Affine(pixel, 0.0, west, 0.0, -pixel, north), dst_crs=_WEB_CRS,
        resampling=Resampling.cubic,
    )
    tile = np.ascontiguousarray(warped.transpose(1, 2, 0))
    # A pixel counts as map only when everything the smoothing looked at was map: no dark rim
    # next to a missing source tile, and alpha is 0 or 255, nothing in between.
    solid = tile[:, :, 3] >= 250
    tile[:, :, 3] = np.where(solid, 255, 0)
    tile[~solid] = 0
    return tile


def _transparent_tile():
    buf = io.BytesIO()
    Image.new('RGBA', (TILE, TILE), (0, 0, 0, 0)).save(buf, 'WEBP', lossless=True, quality=100, method=6)
    return buf.getvalue()


#: The one small file written for every tile that shows nothing.
TRANSPARENT_TILE = _transparent_tile()


def encode_tile(tile):
    """An array (256, 256, 4) as a WebP file. Without transparency the file has no alpha channel."""
    alpha = tile[:, :, 3]
    if not alpha.any():
        return TRANSPARENT_TILE
    buf = io.BytesIO()
    if int(alpha.min()) == 255:
        Image.fromarray(np.ascontiguousarray(tile[:, :, :3])).save(buf, 'WEBP', quality=WEBP_QUALITY, method=WEBP_METHOD)
    else:
        # alpha is kept exactly (alpha_quality 100): a pixel is either map or hole
        Image.fromarray(np.ascontiguousarray(tile)).save(buf, 'WEBP', quality=WEBP_QUALITY, method=WEBP_METHOD, alpha_quality=100)
    return buf.getvalue()


# ---------------------------------------------------------------------------------------------
# Writing a folder of tiles

_TILE_NAME = re.compile(r'\d+/\d+/\d+\.webp(\.tmp)?')


def _tile_name(z, x, y):
    return f'{z}/{x}/{y}.webp'


def _write_if_changed(path, body):
    try:
        with open(path, 'rb') as fh:
            if fh.read() == body:
                return False
    except FileNotFoundError:
        pass
    write_file(path, body)
    return True


def _tidy(folder, wanted):
    """Removes tile files that are not in `wanted` (names like 15/16829/10768.webp), and empty folders."""
    removed = 0
    for base, folders, names in os.walk(folder, topdown=False):
        for name in names:
            relative = os.path.relpath(os.path.join(base, name), folder).replace(os.sep, '/')
            if _TILE_NAME.fullmatch(relative) and relative not in wanted:
                os.remove(os.path.join(base, name))
                removed += 0 if relative.endswith('.tmp') else 1
        if base != folder and not os.listdir(base):
            os.rmdir(base)
    return removed


def _failed(base, fetcher, sent_before, bytes_before, error):
    reason = f'{type(error).__name__}: {error}' if not isinstance(error, (ServiceError, FetchError, OnHold, BadBounds)) else str(error)
    return {**base, 'ok': False, 'reason': reason, 'requests': fetcher.sent - sent_before, 'bytes_fetched': fetcher.bytes - bytes_before}


def convert_year(year, out, fetcher, raw, bounds=None, zooms=None, log=print):
    """Writes the web tiles of one year for every tile that touches `bounds`. Returns what was done."""
    bounds = tuple(bounds) if bounds is not None else amsterdam_bounds()
    zooms = list(zooms) if zooms is not None else list(ZOOMS)
    name = f'kadaster-{year}'
    base = {'id': name, 'year': year}
    sent_before, bytes_before = fetcher.sent, fetcher.bytes
    source = YearSource(year, fetcher, raw)
    try:
        description = source.check()
        folder = os.path.join(out, name)
        per_zoom, wanted, written, with_holes = {}, set(), 0, 0
        for z in zooms:
            source.used, source.missing = set(), set()
            tiles = tiles_touching(bounds, z)
            size = 0
            for x, y in tiles:
                tile = render_tile(source, z, x, y)
                with_holes += int(tile[:, :, 3].min()) == 0
                body = encode_tile(tile)
                wanted.add(_tile_name(z, x, y))
                written += _write_if_changed(os.path.join(folder, str(z), str(x), f'{y}.webp'), body)
                size += len(body)
            per_zoom[z] = {'level': z - LEVEL_BELOW_ZOOM, 'tiles': len(tiles), 'bytes': size,
                           'source_tiles': len(source.used), 'source_missing': len(source.missing)}
            log(f'{name} zoom {z}: {len(tiles)} tiles, {size} bytes, from {len(source.used)} source tiles of level {z - LEVEL_BELOW_ZOOM}'
                f' ({len(source.missing)} not at the source); {fetcher.sent - sent_before} requests so far')
    except (ServiceError, FetchError, OnHold) as error:
        log(f'{name}: NOT DONE: {error}')
        return _failed(base, fetcher, sent_before, bytes_before, error)
    removed = _tidy(folder, wanted)
    return {
        **base, 'ok': True, 'bounds': [float(v) for v in bounds], 'minzoom': min(zooms), 'maxzoom': max(zooms),
        'tiles': len(wanted), 'bytes': sum(v['bytes'] for v in per_zoom.values()), 'written': written, 'removed': removed,
        'tiles_with_holes': with_holes, 'requests': fetcher.sent - sent_before, 'bytes_fetched': fetcher.bytes - bytes_before,
        'credit_at_source': description.get('copyrightText', ''), 'zooms': per_zoom,
    }


# ---------------------------------------------------------------------------------------------
# Outlines of the city sheets, and the hole they make in a frame tile

def read_outline(path):
    """The rings of the polygon in a GeoJSON file: a list of arrays (n, 2) of lon, lat.

    Takes a Polygon, a MultiPolygon, a Feature or a FeatureCollection. The first ring of a
    polygon is its outside, the others are holes. Raises ValueError when there is no polygon.
    """
    return load_outline(path)[0]


def load_outline(path):
    """read_outline, and with it the sha256 of the file as it was read: (rings, hex digest)."""
    with open(path, 'rb') as fh:
        body = fh.read()
    try:
        shape = json.loads(body.decode('utf-8'))
    except UnicodeDecodeError as error:
        raise ValueError(f'{path}: {error}') from None
    rings = []

    def collect(node):
        if not isinstance(node, dict):
            return
        kind = node.get('type')
        if kind == 'FeatureCollection':
            for feature in node.get('features') or []:
                collect(feature)
        elif kind == 'Feature':
            collect(node.get('geometry'))
        elif kind == 'GeometryCollection':
            for geometry in node.get('geometries') or []:
                collect(geometry)
        elif kind == 'Polygon':
            rings.extend(node.get('coordinates') or [])
        elif kind == 'MultiPolygon':
            for polygon in node.get('coordinates') or []:
                rings.extend(polygon)

    collect(shape)
    arrays = []
    for ring in rings:
        points = np.asarray(ring, dtype=float)
        if points.ndim != 2 or points.shape[0] < 4 or points.shape[1] < 2 or not np.isfinite(points[:, :2]).all():
            raise ValueError(f'{path}: a ring of the polygon is not a list of at least four positions')
        arrays.append(points[:, :2])
    if not arrays:
        raise ValueError(f'{path}: no polygon in this file')
    return arrays, hashlib.sha256(body).hexdigest()


def outline_bounds(rings):
    """(west, south, east, north) of the rings, in degrees."""
    points = np.concatenate(rings)
    return (float(points[:, 0].min()), float(points[:, 1].min()), float(points[:, 0].max()), float(points[:, 1].max()))


def inside_mask(rings, x0, y0, width, height):
    """Which pixels of a window lie inside the rings: an array (height, width) of True and False.

    The rings are in pixel positions; pixel (column i, row j) of the window is the square from
    (x0 + i, y0 + j) to (x0 + i + 1, y0 + j + 1) and counts as inside when its centre is. A point
    inside an odd number of rings is inside, so a second ring within the first is a hole.
    """
    centres = y0 + np.arange(height) + 0.5
    flips = np.zeros((height, width + 1), np.int32)
    for ring in rings:
        ring = np.asarray(ring, dtype=float)
        ax, ay = ring[:, 0], ring[:, 1]
        bx, by = np.roll(ax, -1), np.roll(ay, -1)
        for x1, y1, x2, y2 in zip(ax, ay, bx, by):
            if y1 == y2:
                continue
            low, high = (y1, y2) if y1 < y2 else (y2, y1)
            rows = np.nonzero((centres >= low) & (centres < high))[0]
            if rows.size == 0:
                continue
            crossing = x1 + (centres[rows] - y1) * (x2 - x1) / (y2 - y1)
            # the first pixel of the row whose centre lies to the right of the crossing
            first = np.clip(np.ceil(crossing - x0 - 0.5), 0, width).astype(np.int64)
            np.add.at(flips, (rows, first), 1)
    return (np.cumsum(flips, axis=1)[:, :width] % 2) == 1


def shrink(mask, pixels):
    """Takes `pixels` off every side of the True area (also across corners).

    Beyond the edge of the array the area is taken to go on, so only edges that are seen count.
    """
    if pixels <= 0:
        return mask.copy()
    padded = np.pad(mask, pixels, mode='edge')
    height, width = mask.shape
    result = np.ones_like(mask)
    for dy in range(2 * pixels + 1):
        for dx in range(2 * pixels + 1):
            result &= padded[dy:dy + height, dx:dx + width]
    return result


def hole_mask(rings, z, x, y):
    """The hole of frame tile (z, x, y): True where the pixel lies inside the outline shrunk by two pixels."""
    pad = SHRINK_PX
    in_pixels = [np.column_stack(lonlat_to_pixels(ring[:, 0], ring[:, 1], z)) for ring in rings]
    wide = inside_mask(in_pixels, TILE * x - pad, TILE * y - pad, TILE + 2 * pad, TILE + 2 * pad)
    return shrink(wide, SHRINK_PX)[pad:pad + TILE, pad:pad + TILE]


def frame_box(bounds, zooms):
    """The box (west, south, east, north) a frame is made for. Raises BadBounds when there is none.

    A frame is the Kadaster map around a city sheet, so it never reaches beyond the converted
    map (the tiles that touch the box of Amsterdam, RD_BOX). `bounds` whose tiles are all among
    those are kept as they are. Bounds that reach further are cut back to the box of Amsterdam:
    the bounds come from another stage's file, and a wrong number there must not make this tool
    ask the source for another part of the country.
    """
    try:
        given = tuple(bounds)
    except TypeError:
        given = (bounds,)
    if not is_box(given):
        raise BadBounds(f'the bounds {list(given)} are not a box (west, south, east, north in degrees, west < east, south < north)')
    given = tuple(float(v) for v in given)
    limit = amsterdam_bounds()

    def within(inner, outer):
        return inner[0] >= outer[0] and inner[1] <= outer[1] and inner[2] >= outer[2] and inner[3] <= outer[3]

    if all(within(tile_range(given, z), tile_range(limit, z)) for z in zooms):
        return given
    cut = (max(given[0], limit[0]), max(given[1], limit[1]), min(given[2], limit[2]), min(given[3], limit[3]))
    if not is_box(cut):
        raise BadBounds(f'the bounds {list(given)} lie outside Amsterdam ({list(limit)}), where there is no Kadaster map to make a frame of')
    return cut


def build_frame(city, year, rings, bounds, out, fetcher, raw, zooms=None, log=print):
    """Writes the frame tiles of one city map: every tile that touches `bounds`. Returns what was done.

    `rings` is the outline of the city sheet (read_outline), `year` the Kadaster map under it.
    Bounds that reach beyond the converted map are cut back to it first (frame_box).
    """
    zooms = list(zooms) if zooms is not None else list(FRAME_ZOOMS)
    name = f'frame-{city}'
    base = {'id': name, 'city': city, 'year': year}
    sent_before, bytes_before = fetcher.sent, fetcher.bytes
    try:
        asked, bounds = bounds, frame_box(bounds, zooms)
    except BadBounds as error:
        log(f'{name}: NOT DONE: {error}')
        return _failed(base, fetcher, sent_before, bytes_before, error)
    if list(bounds) != [float(v) for v in asked]:
        log(f'{name}: the bounds {list(asked)} reach beyond the converted map; the frame is made for {list(bounds)}')
    source = YearSource(year, fetcher, raw)
    try:
        source.check()
        folder = os.path.join(out, name)
        per_zoom, wanted, written = {}, set(), 0
        for z in zooms:
            tiles = tiles_touching(bounds, z)
            count = {'tiles': len(tiles), 'bytes': 0, 'inside': 0, 'cut': 0, 'outside': 0}
            for x, y in tiles:
                hole = hole_mask(rings, z, x, y)
                if hole.all():
                    body = TRANSPARENT_TILE          # wholly inside the sheet: nothing to cover
                    count['inside'] += 1
                else:
                    tile = render_tile(source, z, x, y)
                    if hole.any():
                        tile[hole] = 0
                        count['cut'] += 1
                    else:
                        count['outside'] += 1        # the same bytes as the Kadaster tile itself
                    body = encode_tile(tile)
                wanted.add(_tile_name(z, x, y))
                written += _write_if_changed(os.path.join(folder, str(z), str(x), f'{y}.webp'), body)
                count['bytes'] += len(body)
            per_zoom[z] = count
            log(f'{name} zoom {z}: {count["tiles"]} tiles, {count["bytes"]} bytes: {count["inside"]} wholly inside the sheet,'
                f' {count["cut"]} cut by its edge, {count["outside"]} wholly outside; {fetcher.sent - sent_before} requests so far')
    except (ServiceError, FetchError, OnHold) as error:
        log(f'{name}: NOT DONE: {error}')
        return _failed(base, fetcher, sent_before, bytes_before, error)
    removed = _tidy(folder, wanted)
    return {
        **base, 'ok': True, 'tiles': len(wanted), 'bytes': sum(v['bytes'] for v in per_zoom.values()),
        'written': written, 'removed': removed, 'requests': fetcher.sent - sent_before,
        'bytes_fetched': fetcher.bytes - bytes_before, 'zooms': per_zoom,
        'frame': {'tiles': [f'/data/tiles/{name}/{{z}}/{{x}}/{{y}}.webp'], 'minzoom': min(zooms), 'maxzoom': max(zooms),
                  'bounds': [float(v) for v in bounds]},
    }


def _outline_ready(path):
    try:
        read_outline(path)
    except (OSError, ValueError):
        return False                                  # not there yet, or still being written
    return True


def wait_for_outlines(paths, minutes, sleep=time.sleep, log=print):
    """Looks once a minute, for at most `minutes` minutes, until every outline file can be read."""
    for minute in range(minutes + 1):
        missing = [path for path in paths if not _outline_ready(path)]
        if not missing:
            return True
        if minute == minutes:
            break
        if minute % 5 == 0:
            log(f'waiting for {", ".join(os.path.basename(path) for path in missing)} (minute {minute} of {minutes})')
        sleep(60)
    return False


def city_bounds(part_path, city):
    """The `bounds` of a city map in the part file of stage maps:outlines, or None when it has no box for it."""
    try:
        with open(part_path, encoding='utf-8') as fh:
            part = json.load(fh)
        entries = part.get('maps') or []
    except (OSError, ValueError, AttributeError):
        return None
    for entry in entries:
        if isinstance(entry, dict) and entry.get('id') == city:
            box = entry.get('bounds')
            if isinstance(box, list) and is_box(box):
                return tuple(float(v) for v in box)
    return None


# ---------------------------------------------------------------------------------------------
# The part file for stage maps:config

def year_entry(result):
    """A result of convert_year as an entry of maps.json (shared/maps-config.ts, MapEntry)."""
    year = result['year']
    entry = {
        'id': f'kadaster-{year}',
        'year': year,
        'kind': 'kadaster',
        'name': {'nl': f'kaart van {year}', 'en': f'map of {year}'},
        'credit': 'Kadaster',
    }
    if result['ok']:
        entry.update({
            'tiles': [f'/data/tiles/kadaster-{year}/{{z}}/{{x}}/{{y}}.webp'],
            'minzoom': result['minzoom'],
            'maxzoom': result['maxzoom'],
            'bounds': result['bounds'],
            'live': False,
            'ok': True,
        })
    else:
        entry.update({'live': False, 'ok': False, 'reason': result['reason']})
    return entry


def frame_entry(result):
    """A result of build_frame for the part file: the `frame` object of a city map (MapEntry.frame),
    and with it the id of the Kadaster map it was cut from, so stage maps:config can check the pair."""
    return {**result['frame'], 'under': f'kadaster-{result["year"]}'}


def read_part(path):
    """The part file as it is on disk: (maps, frames, outlines). Empty when there is none."""
    try:
        with open(path, encoding='utf-8') as fh:
            part = json.load(fh)
        maps, frames, outlines = part.get('maps'), part.get('frames'), part.get('outlines')
    except (OSError, ValueError, AttributeError):
        return [], {}, {}
    return (maps if isinstance(maps, list) else []), (frames if isinstance(frames, dict) else {}), (outlines if isinstance(outlines, dict) else {})


def write_part(path, maps, frames, outlines=None):
    """Writes the part file.

    `maps` are the Kadaster entries, `frames` the frame_entry per city map id, `outlines` the
    sha256 of the outline file each frame was cut with (as stage maps:buildings notes them), so
    it can be seen later whether the frames still fit the outlines on disk.
    """
    outlines = outlines or {}
    part = {
        'maps': list(maps),
        'frames': {city: frames[city] for city in sorted(frames)},
        'outlines': {city: outlines[city] for city in sorted(outlines)},
    }
    write_file(path, (json.dumps(part, indent=2, ensure_ascii=False) + '\n').encode('utf-8'))


# ---------------------------------------------------------------------------------------------
# The command line

def _say(text):
    print(text, flush=True)


def main(argv=None, transport=None, sleep=time.sleep, now=time.time, log=None):
    """Returns 0 when all went well, 1 when a map could not be made, 2 when the outlines never came (BLOCKED)."""
    parser = argparse.ArgumentParser(description='Kadaster maps of 1815, 1850 and 1965 as web tiles, and frame tiles around the city maps of 1943 and 1985.')
    parser.add_argument('command', choices=['convert', 'frames', 'all'])
    parser.add_argument('--raw', default=DEFAULT_RAW, help='where the answers of the source are kept (default: data/raw/maps/kadaster)')
    parser.add_argument('--out', default=DEFAULT_OUT, help='where the tiles are written (default: data/out/tiles)')
    parser.add_argument('--box', nargs=4, type=float, metavar=('WEST', 'SOUTH', 'EAST', 'NORTH'),
                        help='convert only this box in degrees, for a trial (default: all of Amsterdam)')
    parser.add_argument('--wait-minutes', type=int, default=60, help='how long to wait for the outlines (default: 60)')
    parser.add_argument('--gate', default=None, help='folder through which processes take turns per host (default: data/work/http-gate)')
    args = parser.parse_args(argv)
    log = log or _say

    # with a stand-in for the network there is nobody to take turns with, unless a folder is named
    gate = args.gate if args.gate else (None if transport is not None else DEFAULT_GATE)
    fetcher = Fetcher(transport=transport, sleep=sleep, now=now, log_path=os.path.join(args.raw, 'requests.jsonl'), gate_dir=gate, log=log)
    part_path = os.path.join(args.out, 'parts', 'kadaster.json')
    maps, frames, cut_with = read_part(part_path)
    failed = False
    summary = {}

    if args.command in ('convert', 'all'):
        bounds = tuple(args.box) if args.box else amsterdam_bounds()
        results = [convert_year(year, args.out, fetcher, args.raw, bounds=bounds, log=log) for year in YEARS]
        failed = failed or any(not result['ok'] for result in results)
        maps = [year_entry(result) for result in results]
        write_part(part_path, maps, frames, cut_with)
        summary['years'] = results

    if args.command in ('frames', 'all'):
        outlines = {city: os.path.join(args.out, 'outlines', f'{city}.geojson') for city, _ in FRAMES}
        if not wait_for_outlines(list(outlines.values()), args.wait_minutes, sleep=sleep, log=log):
            log(f'BLOCKED: the outlines of {" and ".join(city for city, _ in FRAMES)} are not in {os.path.join(args.out, "outlines")}'
                f' after {args.wait_minutes} minutes; no frame tiles were written (stage maps:outlines makes them)')
            return 2
        results, frames, cut_with = [], {}, {}
        for city, year in FRAMES:
            rings, digest = load_outline(outlines[city])
            bounds = city_bounds(os.path.join(args.out, 'parts', 'city.json'), city)
            if bounds is None:
                bounds = outline_bounds(rings)
                log(f'frame-{city}: no bounds for this map in parts/city.json, using the box around its outline: {list(bounds)}')
            result = build_frame(city, year, rings, bounds, args.out, fetcher, args.raw, log=log)
            results.append(result)
            if result['ok']:
                frames[city] = frame_entry(result)
                cut_with[city] = digest
            else:
                failed = True
        write_part(part_path, maps, frames, cut_with)
        summary['frames'] = results

    summary['requests'] = fetcher.sent
    summary['bytes_fetched'] = fetcher.bytes
    log('summary ' + json.dumps(summary, sort_keys=True))
    log(f'wrote {part_path}')
    return 1 if failed else 0


if __name__ == '__main__':
    # so that a stopped run still gives its turn for the host back
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    sys.exit(main())
