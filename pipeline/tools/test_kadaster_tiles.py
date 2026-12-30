"""Tests of kadaster_tiles.py. They never use the network: a stand-in answers every request.

Run from the repository root:

    PYTHONPATH=data/tools/pylib python3 -B -m unittest discover -s pipeline/tools -p 'test_*.py'
"""
import hashlib
import io
import json
import math
import os
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kadaster_tiles as kt  # noqa: E402


# ---------------------------------------------------------------------------------------------
# Numbers from the maps contract (section 1B and recipe 5B)

DAM_LONLAT = (4.893, 52.373)
DAM_RD = (121344.9, 487350.8)
DAM_TILE_INDEX = {9: (18839, 18846), 10: (37678, 37692), 11: (75356, 75385)}  # level: (row, col)
BOX_TILE_RANGES = {  # level: (first row, last row, first col, last col) of the Amsterdam box
    6: (2354, 2355, 2354, 2356),
    7: (4708, 4711, 4709, 4713),
    8: (9417, 9423, 9419, 9427),
    9: (18834, 18846, 18839, 18854),
    10: (37668, 37692, 37678, 37709),
    11: (75337, 75384, 75357, 75419),
}
WEB_TILE_COUNTS = {10: 2, 11: 6, 12: 20, 13: 63, 14: 221, 15: 884}
# zoom: (tile, position of Dam square in that tile in whole pixels). The contract gives the position
# rounded: at zoom 14 the point lies at 175.58, 49.60.
DAM_WEB_TILE = {15: ((16829, 10768), (95, 99)), 14: ((8414, 5384), (176, 50))}


# ---------------------------------------------------------------------------------------------
# Own arithmetic for the checks, written out here so that it does not lean on the code under test
# or on the library that code uses. The two short series are the well-known approximation of the
# Dutch grid (good to about 0.3 m around Amsterdam; compared with pyproj in a scratch script).

def rd_to_lonlat(x, y):
    dx, dy = (x - 155000.0) * 1e-5, (y - 463000.0) * 1e-5
    k = {(0, 1): 3235.65389, (2, 0): -32.58297, (0, 2): -0.24750, (2, 1): -0.84978, (0, 3): -0.06550,
         (2, 2): -0.01709, (1, 0): -0.00738, (4, 0): 0.00530, (2, 3): -0.00039, (4, 1): 0.00033, (1, 1): -0.00012}
    l = {(1, 0): 5260.52916, (1, 1): 105.94684, (1, 2): 2.45656, (3, 0): -0.81885, (1, 3): 0.05594,
         (3, 1): -0.05607, (0, 1): 0.01199, (3, 2): -0.00256, (1, 4): 0.00128, (0, 2): 0.00022,
         (2, 0): -0.00022, (5, 0): 0.00026}
    lat = 52.15517440 + sum(c * dx ** p * dy ** q for (p, q), c in k.items()) / 3600
    lon = 5.38720621 + sum(c * dx ** p * dy ** q for (p, q), c in l.items()) / 3600
    return lon, lat


def lonlat_to_rd(lon, lat):
    dp, dl = 0.36 * (lat - 52.15517440), 0.36 * (lon - 5.38720621)
    r = {(0, 1): 190094.945, (1, 1): -11832.228, (2, 1): -114.221, (0, 3): -32.391, (1, 0): -0.705,
         (3, 1): -2.340, (1, 3): -0.608, (0, 2): -0.008, (2, 3): 0.148}
    s = {(1, 0): 309056.544, (0, 2): 3638.893, (2, 0): 73.077, (1, 2): -157.984, (3, 0): 59.788,
         (0, 1): 0.433, (2, 2): -6.439, (1, 1): -0.032, (0, 4): 0.092, (1, 4): -0.054}
    x = 155000.0 + sum(c * dp ** p * dl ** q for (p, q), c in r.items())
    y = 463000.0 + sum(c * dp ** p * dl ** q for (p, q), c in s.items())
    return x, y


def lonlat_to_pixel(lon, lat, z):
    """Position in the web-mercator pixel grid of zoom z (256 px tiles, y counted from the top)."""
    n = 256 * 2 ** z
    px = (lon + 180.0) / 360.0 * n
    py = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return px, py


def pixel_to_lonlat(px, py, z):
    n = 256 * 2 ** z
    lon = px / n * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * py / n))))
    return lon, lat


# ---------------------------------------------------------------------------------------------
# A hand-made map in the Dutch grid: squares of 200 m, dark and light in turn, and three dots

SQUARE_M = 200.0
DOT_RADIUS_M = 20.0
DOTS = [  # where (Dutch grid), colour
    (DAM_RD, (255, 0, 0)),                              # red: Dam square
    ((DAM_RD[0] + 200.0, DAM_RD[1]), (0, 0, 255)),      # blue: 200 m to the east
    ((DAM_RD[0], DAM_RD[1] + 200.0), (0, 255, 0)),      # green: 200 m to the north
]


def paint(level, row, col):
    """The hand-made map as the source would cut it: tile (level, row, col), 256 x 256 RGB.

    A pixel on the rim of a dot gets the share of the dot's colour that the dot covers of it
    (8 x 8 samples), so the centre of a dot can be measured to a fraction of a pixel.
    """
    res = 3251.206502413005 / 2 ** level
    xmin = -30515500.0 + col * 256 * res
    ymax = 31112399.999999993 - row * 256 * res
    xs = xmin + (np.arange(256) + 0.5) * res
    ys = ymax - (np.arange(256) + 0.5) * res
    light = (np.floor(xs / SQUARE_M)[None, :] + np.floor(ys / SQUARE_M)[:, None]) % 2 == 1
    a = np.where(light[:, :, None], 200.0, 60.0).repeat(3, axis=2)
    fine = (np.arange(256 * 8) + 0.5) * res / 8
    for (x, y), colour in DOTS:
        reach = DOT_RADIUS_M + res
        if x + reach < xmin or x - reach > xmin + 256 * res or y - reach > ymax or y + reach < ymax - 256 * res:
            continue
        near = ((xmin + fine)[None, :] - x) ** 2 + ((ymax - fine)[:, None] - y) ** 2 <= DOT_RADIUS_M ** 2
        share = near.reshape(256, 8, 256, 8).mean(axis=(1, 3))[:, :, None]
        a = a * (1 - share) + np.asarray(colour, float) * share
    return np.round(a).astype(np.uint8)


def good_description(year):
    """A service description with the grid of contract table 1B."""
    return {
        'name': f'Historische_tijdreis_{year}',
        'copyrightText': 'Esri Nederland; Kadaster; a map series',
        'spatialReference': {'wkid': 28992, 'latestWkid': 28992},
        'minLOD': 0,
        'maxLOD': 11,
        'tileInfo': {
            'rows': 256, 'cols': 256, 'format': 'Mixed',
            'origin': {'x': -30515500.0, 'y': 31112399.999999993},
            'spatialReference': {'wkid': 28992, 'latestWkid': 28992},
            'lods': [{'level': n, 'resolution': 3251.206502413005 / 2 ** n, 'scale': 12288000 / 2 ** n} for n in range(12)],
        },
    }


class FakeServer:
    """Stands in for the network. Counts what it is asked."""

    def __init__(self, fmt='PNG', missing=(), description=None, plan=None):
        self.fmt = fmt
        self.missing = set(missing)          # (level, row, col) that answer 404
        self.description = description       # None: the good one
        self.plan = list(plan or [])         # answers given first, in order, whatever is asked
        self.calls = []                      # (url, headers)

    def __call__(self, url, headers):
        self.calls.append((url, dict(headers)))
        if self.plan:
            return self.plan.pop(0)
        if url.endswith('/MapServer?f=json'):
            year = url.split('Historische_tijdreis_')[1].split('/')[0]
            body = self.description if self.description is not None else good_description(year)
            return 200, {'content-type': 'application/json'}, json.dumps(body).encode()
        level, row, col = (int(part) for part in url.split('/MapServer/tile/')[1].split('/'))
        if (level, row, col) in self.missing:
            return 404, {'content-type': 'text/html'}, b'<html>not here</html>'
        buf = io.BytesIO()
        if self.fmt == 'PNG':
            Image.fromarray(paint(level, row, col)).save(buf, 'PNG')
            return 200, {'content-type': 'image/png'}, buf.getvalue()
        Image.fromarray(paint(level, row, col)).save(buf, 'JPEG', quality=90)
        return 200, {'content-type': 'image/jpeg'}, buf.getvalue()

    def tile_calls(self):
        return [u for u, _ in self.calls if '/MapServer/tile/' in u]


class FakeClock:
    """Time that only moves when somebody sleeps."""

    def __init__(self):
        self.t = 1_000_000.0
        self.sleeps = []

    def now(self):
        return self.t

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.t += seconds


class Case(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = self._tmp.name
        self.raw = os.path.join(self.tmp, 'raw')
        self.out = os.path.join(self.tmp, 'out')
        self.clock = FakeClock()
        self.messages = []
        # a test that forgets its stand-in must fail, not reach the network
        self._real = kt.real_transport
        kt.real_transport = self._no_network
        self.addCleanup(setattr, kt, 'real_transport', self._real)

    @staticmethod
    def _no_network(url, headers):
        raise AssertionError(f'a test tried to use the network: {url}')

    def fetcher(self, server, **more):
        return kt.Fetcher(transport=server, sleep=self.clock.sleep, now=self.clock.now, **more)

    def log(self, text):
        self.messages.append(text)

    def read(self, *parts):
        with open(os.path.join(*parts), 'rb') as fh:
            return fh.read()

    def files_under(self, folder):
        found = {}
        for base, _, names in os.walk(folder):
            for name in names:
                path = os.path.join(base, name)
                found[os.path.relpath(path, folder)] = self.read(path)
        return found


# ---------------------------------------------------------------------------------------------

class DutchGrid(Case):
    def test_resolution_per_level_is_the_one_of_the_contract(self):
        self.assertEqual(kt.resolution(0), 3251.206502413005)
        self.assertAlmostEqual(kt.resolution(9), 6.350012700025401, places=12)
        self.assertAlmostEqual(kt.resolution(11), 1.5875031750063502, places=12)

    def test_tile_index_of_dam_square_matches_table_1b(self):
        for level, (row, col) in DAM_TILE_INDEX.items():
            self.assertEqual(kt.rd_tile(*DAM_RD, level), (row, col), f'level {level}')

    def test_tile_ranges_of_the_amsterdam_box_match_table_3b(self):
        x0, y0, x1, y1 = kt.RD_BOX
        self.assertEqual((x0, y0, x1, y1), (110000.0, 476000.0, 135000.0, 495000.0))
        for level, (row_a, row_b, col_a, col_b) in BOX_TILE_RANGES.items():
            self.assertEqual(kt.rd_tile(x0, y1, level), (row_a, col_a), f'level {level}, north-west corner')
            self.assertEqual(kt.rd_tile(x1, y0, level), (row_b, col_b), f'level {level}, south-east corner')

    def test_tile_bounds_hold_the_point_and_are_one_tile_wide(self):
        row, col = DAM_TILE_INDEX[10]
        xmin, ymin, xmax, ymax = kt.rd_tile_bounds(10, row, col)
        self.assertTrue(xmin <= DAM_RD[0] < xmax and ymin < DAM_RD[1] <= ymax)
        self.assertAlmostEqual(xmax - xmin, 256 * kt.resolution(10), places=6)
        self.assertAlmostEqual(ymax - ymin, 256 * kt.resolution(10), places=6)
        # the next row lies to the south, the next column to the east
        self.assertAlmostEqual(kt.rd_tile_bounds(10, row + 1, col)[3], ymin, places=6)
        self.assertAlmostEqual(kt.rd_tile_bounds(10, row, col + 1)[0], xmax, places=6)

    def test_addresses_are_on_the_one_host(self):
        self.assertEqual(
            kt.tile_url(1850, 9, 18839, 18846),
            'https://tiles.arcgis.com/tiles/nSZVuSZjHpEZZbRo/arcgis/rest/services/Historische_tijdreis_1850/MapServer/tile/9/18839/18846',
        )
        self.assertEqual(
            kt.service_url(1965),
            'https://tiles.arcgis.com/tiles/nSZVuSZjHpEZZbRo/arcgis/rest/services/Historische_tijdreis_1965/MapServer?f=json',
        )


class WebTiles(Case):
    def test_the_amsterdam_box_in_degrees_is_the_one_of_the_contract(self):
        self.assertEqual(kt.amsterdam_bounds(), (4.72539, 52.27018, 5.09419, 52.44241))

    def test_number_of_web_tiles_per_zoom_matches_the_contract(self):
        bounds = kt.amsterdam_bounds()
        for z, count in WEB_TILE_COUNTS.items():
            self.assertEqual(len(kt.tiles_touching(bounds, z)), count, f'zoom {z}')
        z12 = kt.tiles_touching(bounds, 12)
        self.assertEqual((min(x for x, _ in z12), max(x for x, _ in z12)), (2101, 2105))
        self.assertEqual((min(y for _, y in z12), max(y for _, y in z12)), (1344, 1347))
        z15 = kt.tiles_touching(bounds, 15)
        self.assertEqual((min(x for x, _ in z15), max(x for x, _ in z15)), (16814, 16847))
        self.assertEqual((min(y for _, y in z15), max(y for _, y in z15)), (10758, 10783))

    def test_dam_square_falls_in_the_tile_and_pixel_of_the_contract(self):
        for z, ((x, y), (px, py)) in DAM_WEB_TILE.items():
            self.assertEqual(kt.tiles_touching((*DAM_LONLAT, *DAM_LONLAT), z), [(x, y)])
            gx, gy = lonlat_to_pixel(*DAM_LONLAT, z)
            self.assertEqual((round(gx - 256 * x), round(gy - 256 * y)), (px, py))
            # the tool's own arithmetic gives the same position
            kx, ky = kt.lonlat_to_pixels(*DAM_LONLAT, z)
            self.assertAlmostEqual(float(kx), gx, places=6)
            self.assertAlmostEqual(float(ky), gy, places=6)

    def test_source_level_is_five_below_the_tile_zoom(self):
        self.assertEqual([z - kt.LEVEL_BELOW_ZOOM for z in kt.ZOOMS], [5, 6, 7, 8, 9, 10])
        self.assertEqual(list(kt.ZOOMS), [10, 11, 12, 13, 14, 15])


class PoliteFetching(Case):
    URL = kt.tile_url(1850, 9, 18839, 18846)

    def test_sends_the_generic_user_agent(self):
        # without the override; whatever the caller of the tests had set comes back afterwards
        before = os.environ.pop('PIPELINE_USER_AGENT', None)
        if before is not None:
            self.addCleanup(os.environ.__setitem__, 'PIPELINE_USER_AGENT', before)
        server = FakeServer()
        self.fetcher(server).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(server.calls[0][1]['User-Agent'], 'photo-map-prototype/0.1 (data check script)')

    def test_user_agent_can_be_set_from_the_environment(self):
        os.environ['PIPELINE_USER_AGENT'] = 'another-name/2.0'
        self.addCleanup(os.environ.pop, 'PIPELINE_USER_AGENT', None)
        server = FakeServer()
        self.fetcher(server).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(server.calls[0][1]['User-Agent'], 'another-name/2.0')

    def test_any_other_host_is_refused_before_a_request_is_sent(self):
        server = FakeServer()
        fetcher = self.fetcher(server)
        for url in [
            'https://images.huygens.knaw.nl/webmapper/maps/loman/15/16829/10768.jpeg',
            'https://archief.amsterdam/beeldbank/',
            'https://tiles.arcgis.com.example.org/tiles/x',
            'https://example.org/tiles.arcgis.com/',
            'http://tiles.arcgis.com/tiles/plain-http',
        ]:
            with self.assertRaises(kt.Refused, msg=url):
                fetcher.get(url, os.path.join(self.raw, 'x'))
        self.assertEqual(server.calls, [])
        self.assertEqual(fetcher.sent, 0)

    def test_a_good_answer_is_kept_and_not_asked_for_again(self):
        server = FakeServer()
        path = os.path.join(self.raw, 't', '9', '18839', '18846')
        first = self.fetcher(server).get(self.URL, path)
        self.assertEqual(self.read(path), first)
        again = self.fetcher(server)
        self.assertEqual(again.get(self.URL, path), first)
        self.assertEqual(len(server.calls), 1)
        self.assertEqual(again.sent, 0)

    def test_a_missing_tile_is_remembered(self):
        server = FakeServer(missing={(9, 18839, 18846)})
        path = os.path.join(self.raw, 't', '9', '18839', '18846')
        self.assertIsNone(self.fetcher(server).get(self.URL, path, accept_404=True))
        self.assertFalse(os.path.exists(path))
        self.assertIsNone(self.fetcher(server).get(self.URL, path, accept_404=True))
        self.assertEqual(len(server.calls), 1)

    def test_a_missing_file_that_must_exist_is_an_error(self):
        server = FakeServer(missing={(9, 18839, 18846)})
        with self.assertRaises(kt.FetchError):
            self.fetcher(server).get(self.URL, os.path.join(self.raw, 'a'))

    def test_at_most_two_requests_a_second(self):
        server = FakeServer()
        starts = []
        def transport(url, headers):
            starts.append(self.clock.now())
            self.clock.t += 0.12          # the answer takes a moment
            return server(url, headers)
        fetcher = self.fetcher(transport)
        for n in range(5):
            fetcher.get(kt.tile_url(1850, 9, 18839, 18846 + n), os.path.join(self.raw, str(n)))
        gaps = [b - a for a, b in zip(starts, starts[1:])]
        self.assertEqual(len(gaps), 4)
        self.assertTrue(all(gap >= 0.5 for gap in gaps), gaps)

    def test_retry_after_is_honoured(self):
        good = FakeServer()(self.URL, {})
        server = FakeServer(plan=[(429, {'retry-after': '7'}, b'slow down'), good])
        times = []
        def transport(url, headers):
            times.append(self.clock.now())
            return server(url, headers)
        body = self.fetcher(transport).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(body, good[2])
        self.assertEqual(len(times), 2)
        self.assertGreaterEqual(times[1] - times[0], 7.0)

    def test_retry_after_on_a_good_answer_delays_the_next_request(self):
        good = FakeServer()(self.URL, {})
        server = FakeServer(plan=[(200, {'retry-after': '30', 'content-type': 'image/png'}, good[2]), good])
        times = []
        def transport(url, headers):
            times.append(self.clock.now())
            return server(url, headers)
        fetcher = self.fetcher(transport)
        fetcher.get(self.URL, os.path.join(self.raw, 'a'))
        fetcher.get(kt.tile_url(1850, 9, 18839, 18847), os.path.join(self.raw, 'b'))
        self.assertGreaterEqual(times[1] - times[0], 30.0)

    def test_a_host_that_keeps_failing_is_left_alone_after_six_tries(self):
        server = FakeServer(plan=[(503, {}, b'busy')] * 20)
        path = os.path.join(self.raw, 'a')
        with self.assertRaises(kt.FetchError):
            self.fetcher(server).get(self.URL, path)
        self.assertEqual(len(server.calls), 6)
        self.assertFalse(os.path.exists(path))
        # every wait between two tries is longer than the one before
        waits = [s for s in self.clock.sleeps if s >= 2]
        self.assertEqual(waits, sorted(waits))
        self.assertEqual(len(waits), 5)

    def test_a_refusal_is_not_tried_again(self):
        server = FakeServer(plan=[(403, {}, b'no')] * 3)
        with self.assertRaises(kt.FetchError):
            self.fetcher(server).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(len(server.calls), 1)

    def test_a_redirect_is_not_followed(self):
        server = FakeServer(plan=[(302, {'location': 'https://example.org/elsewhere'}, b'')])
        with self.assertRaises(kt.FetchError):
            self.fetcher(server).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(len(server.calls), 1)

    def test_a_tile_that_is_no_picture_is_not_kept(self):
        server = FakeServer(plan=[(200, {'content-type': 'text/html'}, b'<html>maintenance</html>')])
        path = os.path.join(self.raw, 'a')
        with self.assertRaises(kt.FetchError):
            self.fetcher(server).get(self.URL, path, kind='picture')
        self.assertFalse(os.path.exists(path))
        self.assertEqual(len(server.calls), 1)

    def test_a_picture_of_another_size_or_cut_short_is_not_kept(self):
        buf = io.BytesIO()
        Image.new('RGB', (512, 512), (9, 9, 9)).save(buf, 'PNG')
        whole = FakeServer()(self.URL, {})[2]
        for n, body in enumerate([buf.getvalue(), whole[:len(whole) // 2]]):
            server = FakeServer(plan=[(200, {'content-type': 'image/png'}, body)])
            path = os.path.join(self.raw, f'p{n}')
            with self.assertRaises(kt.FetchError):
                self.fetcher(server).get(self.URL, path, kind='picture')
            self.assertFalse(os.path.exists(path))

    def test_a_description_that_is_no_json_object_is_not_kept(self):
        for n, body in enumerate([b'<html>maintenance</html>', b'[1, 2]', b'']):
            server = FakeServer(plan=[(200, {'content-type': 'text/html'}, body)])
            path = os.path.join(self.raw, f'd{n}.json')
            with self.assertRaises(kt.FetchError):
                self.fetcher(server).get(kt.service_url(1850), path, kind='json')
            self.assertFalse(os.path.exists(path))

    def test_a_proxy_that_refuses_the_host_is_not_tried_again(self):
        calls = []
        def transport(url, headers):
            calls.append(url)
            raise OSError('Tunnel connection failed: 403 Forbidden')
        with self.assertRaises(kt.FetchError) as caught:
            self.fetcher(transport).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(len(calls), 1)
        self.assertIn('proxy', str(caught.exception))

    def test_a_connection_that_breaks_is_tried_again(self):
        good = FakeServer()(self.URL, {})
        calls = []
        def transport(url, headers):
            calls.append(self.clock.now())
            if len(calls) < 3:
                raise ConnectionResetError('connection reset by peer')
            return good
        body = self.fetcher(transport).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(body, good[2])
        self.assertEqual(len(calls), 3)
        self.assertGreaterEqual(calls[1] - calls[0], 2.0)
        self.assertGreaterEqual(calls[2] - calls[1], 4.0)

    def test_a_wait_of_more_than_a_quarter_of_an_hour_is_not_slept_through(self):
        server = FakeServer(plan=[(429, {'retry-after': '3600'}, b'come back later')] * 3)
        with self.assertRaises(kt.FetchError):
            self.fetcher(server).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(len(server.calls), 1)
        self.assertEqual([s for s in self.clock.sleeps if s > 900], [])

    def test_every_request_is_written_to_the_log(self):
        server = FakeServer(missing={(9, 18839, 18847)})
        log = os.path.join(self.raw, 'requests.jsonl')
        fetcher = self.fetcher(server, log_path=log)
        fetcher.get(self.URL, os.path.join(self.raw, 'a'))
        fetcher.get(kt.tile_url(1850, 9, 18839, 18847), os.path.join(self.raw, 'b'), accept_404=True)
        fetcher.get(self.URL, os.path.join(self.raw, 'a'))          # from disk: no line
        lines = [json.loads(line) for line in self.read(log).decode().splitlines()]
        self.assertEqual([(line['url'], line['status']) for line in lines],
                         [(self.URL, 200), (kt.tile_url(1850, 9, 18839, 18847), 404)])
        self.assertEqual(lines[0]['bytes'], len(self.read(self.raw, 'a')))


class TakingTurnsWithOtherProcesses(Case):
    URL = kt.tile_url(1850, 9, 18839, 18846)

    def setUp(self):
        super().setUp()
        self.gate = os.path.join(self.tmp, 'gate')
        os.makedirs(self.gate)

    def test_a_hold_file_stops_every_request(self):
        with open(os.path.join(self.gate, 'tiles.arcgis.com.hold'), 'w') as fh:
            fh.write('asked to wait\n')
        server = FakeServer()
        with self.assertRaises(kt.OnHold):
            self.fetcher(server, gate_dir=self.gate).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(server.calls, [])

    def test_the_turn_is_held_during_the_request_and_given_back(self):
        server = FakeServer()
        lock = os.path.join(self.gate, 'tiles.arcgis.com.lock')
        seen = []
        def transport(url, headers):
            with open(lock) as fh:
                seen.append(json.load(fh))
            return server(url, headers)
        self.fetcher(transport, gate_dir=self.gate).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(seen[0]['pid'], os.getpid())
        self.assertFalse(os.path.exists(lock))

    def test_the_time_of_the_next_allowed_request_is_shared(self):
        server = FakeServer()
        self.fetcher(server, gate_dir=self.gate).get(self.URL, os.path.join(self.raw, 'a'))
        with open(os.path.join(self.gate, 'tiles.arcgis.com.json')) as fh:
            not_before = json.load(fh)['notBefore']
        self.assertAlmostEqual(not_before, (self.clock.now() + 0.5) * 1000, delta=1)

    def test_a_wait_left_by_another_process_is_kept(self):
        with open(os.path.join(self.gate, 'tiles.arcgis.com.json'), 'w') as fh:
            json.dump({'notBefore': (self.clock.now() + 12) * 1000}, fh)
        server = FakeServer()
        start = self.clock.now()
        times = []
        def transport(url, headers):
            times.append(self.clock.now())
            return server(url, headers)
        self.fetcher(transport, gate_dir=self.gate).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertGreaterEqual(times[0] - start, 12.0)

    def test_a_turn_left_by_a_process_that_is_gone_is_taken_over(self):
        lock = os.path.join(self.gate, 'tiles.arcgis.com.lock')
        with open(lock, 'w') as fh:
            json.dump({'pid': 2 ** 22 + 12345, 'at': self.clock.now() * 1000}, fh)   # no such process
        server = FakeServer()
        self.fetcher(server, gate_dir=self.gate).get(self.URL, os.path.join(self.raw, 'a'))
        self.assertEqual(len(server.calls), 1)
        self.assertFalse(os.path.exists(lock))


class ServiceDescription(Case):
    def test_the_grid_of_the_contract_passes(self):
        kt.check_service(good_description(1850), 1850)

    def test_a_missing_service_answers_200_with_an_error_object(self):
        missing = {'error': {'code': 404, 'message': 'Requested Service not available.', 'details': None}}
        with self.assertRaises(kt.ServiceError) as caught:
            kt.check_service(missing, 1849)
        self.assertIn('Requested Service not available', str(caught.exception))

    def test_another_origin_or_resolution_is_refused(self):
        moved = good_description(1850)
        moved['tileInfo']['origin'] = {'x': -285401.92, 'y': 903401.92}
        with self.assertRaises(kt.ServiceError):
            kt.check_service(moved, 1850)
        coarser = good_description(1850)
        coarser['tileInfo']['lods'][9]['resolution'] = 6.72
        with self.assertRaises(kt.ServiceError):
            kt.check_service(coarser, 1850)
        other_grid = good_description(1850)
        other_grid['tileInfo']['spatialReference'] = {'wkid': 3857}
        with self.assertRaises(kt.ServiceError):
            kt.check_service(other_grid, 1850)
        big = good_description(1850)
        big['tileInfo']['rows'] = 512
        with self.assertRaises(kt.ServiceError):
            kt.check_service(big, 1850)

    def test_a_year_without_service_writes_no_tiles_and_says_why(self):
        server = FakeServer(description={'error': {'code': 404, 'message': 'Requested Service not available.', 'details': None}})
        result = kt.convert_year(1849, self.out, self.fetcher(server), self.raw, bounds=(4.89, 52.37, 4.90, 52.38), log=self.log)
        self.assertFalse(result['ok'])
        self.assertIn('Requested Service not available', result['reason'])
        self.assertEqual(server.tile_calls(), [])
        self.assertFalse(os.path.exists(os.path.join(self.out, 'kadaster-1849')))
        # the answer is on disk: the next run does not ask again
        again = FakeServer()
        result = kt.convert_year(1849, self.out, self.fetcher(again), self.raw, bounds=(4.89, 52.37, 4.90, 52.38), log=self.log)
        self.assertFalse(result['ok'])
        self.assertEqual(again.calls, [])


class Conversion(Case):
    """The hand-made map goes through the conversion and must come out in the right place."""

    SMALL = (4.8905, 52.3715, 4.8975, 52.3745)   # a few hundred metres around Dam square

    def source(self, server, year=1850):
        return kt.YearSource(year, self.fetcher(server), self.raw)

    def centre_of(self, tile, colour):
        """Centre of the dot of one colour, in tile pixels (pixel centres at .5), weighted by how much of that colour a pixel has."""
        channel = {'red': 0, 'green': 1, 'blue': 2}[colour]
        others = [n for n in range(3) if n != channel]
        weight = np.clip(tile[:, :, channel].astype(float) - tile[:, :, others].astype(float).max(axis=2), 0, None)
        weight[weight < 40] = 0
        self.assertGreater(int((weight > 0).sum()), 8, f'no {colour} dot in the tile')
        ys, xs = np.mgrid[0:tile.shape[0], 0:tile.shape[1]]
        return float((weight * (xs + 0.5)).sum() / weight.sum()), float((weight * (ys + 0.5)).sum() / weight.sum())

    def expected_pixel(self, rd, z, x, y):
        gx, gy = lonlat_to_pixel(*rd_to_lonlat(*rd), z)
        return gx - 256 * x, gy - 256 * y

    def assert_dam_dot(self, tile, z, x, y, within=0.25):
        """The red dot lies where plain arithmetic puts Dam square, and so on the pixel the contract names.

        A quarter of a pixel is the limit for a picture that was not squeezed on the way: a shift
        of half a pixel (a corner taken for a centre) is then found.
        """
        px, py = DAM_WEB_TILE[z][1]
        cx, cy = self.centre_of(tile, 'red')
        ex, ey = self.expected_pixel(DAM_RD, z, x, y)
        self.assertLess(abs(cx - ex), within, f'zoom {z}: x {cx}, expected {ex}')
        self.assertLess(abs(cy - ey), within, f'zoom {z}: y {cy}, expected {ey}')
        self.assertLess(abs(cx - px), 1.0, f'zoom {z}: x {cx}, contract {px}')
        self.assertLess(abs(cy - py), 1.0, f'zoom {z}: y {cy}, contract {py}')

    def test_the_dot_on_dam_square_lands_on_the_pixel_of_the_contract(self):
        source = self.source(FakeServer())
        for z, ((x, y), _) in DAM_WEB_TILE.items():
            tile = kt.render_tile(source, z, x, y)
            self.assertEqual((tile.shape, tile.dtype), ((256, 256, 4), np.uint8))
            self.assert_dam_dot(tile, z, x, y)

    def test_east_is_right_and_north_is_up_by_the_right_number_of_pixels(self):
        (x, y), _ = DAM_WEB_TILE[15]
        tile = kt.render_tile(self.source(FakeServer()), 15, x, y)
        for (rd, _), colour in zip(DOTS, ['red', 'blue', 'green']):
            ex, ey = self.expected_pixel(rd, 15, x, y)
            cx, cy = self.centre_of(tile, colour)
            self.assertLess(abs(cx - ex), 0.25, f'{colour}: x {cx}, expected {ex}')
            self.assertLess(abs(cy - ey), 0.25, f'{colour}: y {cy}, expected {ey}')
        red, blue, green = (self.centre_of(tile, c) for c in ['red', 'blue', 'green'])
        self.assertAlmostEqual(blue[0] - red[0], 68.6, delta=1.5)    # 200 m at 2.917 m a pixel
        self.assertAlmostEqual(red[1] - green[1], 68.6, delta=1.5)

    def check_chessboard(self, tile, z, x, y):
        """Every pixel clear of an edge and of the dots must have the shade of its own square."""
        metres_per_pixel = 40075016.686 / 256 / 2 ** z * math.cos(math.radians(52.373))
        clear = 3 * metres_per_pixel + 3.0
        checked = wrong = 0
        for py in range(2, 256, 4):
            for px in range(2, 256, 4):
                rx, ry = lonlat_to_rd(*pixel_to_lonlat(256 * x + px + 0.5, 256 * y + py + 0.5, z))
                fx, fy = rx % SQUARE_M, ry % SQUARE_M
                if min(fx, SQUARE_M - fx, fy, SQUARE_M - fy) < clear:
                    continue
                if any(math.hypot(rx - dx, ry - dy) < DOT_RADIUS_M + clear for (dx, dy), _ in DOTS):
                    continue
                light = (math.floor(rx / SQUARE_M) + math.floor(ry / SQUARE_M)) % 2 == 1
                r, g, b, a = (int(v) for v in tile[py, px])
                checked += 1
                if a != 255 or abs(r - (200 if light else 60)) > 25 or abs(g - r) > 25 or abs(b - r) > 25:
                    wrong += 1
        return checked, wrong

    def test_the_chessboard_is_not_mirrored_or_shifted(self):
        source = self.source(FakeServer())
        for z, ((x, y), _) in DAM_WEB_TILE.items():
            tile = kt.render_tile(source, z, x, y)
            checked, wrong = self.check_chessboard(tile, z, x, y)
            self.assertGreater(checked, 2000, f'zoom {z}')
            self.assertEqual(wrong, 0, f'zoom {z}: {wrong} of {checked} pixels have the shade of another square')
        # the same check does notice a mirrored or a shifted picture
        (x, y), _ = DAM_WEB_TILE[15]
        tile = kt.render_tile(source, 15, x, y)
        self.assertGreater(self.check_chessboard(tile[:, ::-1], 15, x, y)[1], 100)
        self.assertGreater(self.check_chessboard(tile[::-1], 15, x, y)[1], 100)
        self.assertGreater(self.check_chessboard(np.roll(tile, 12, axis=1), 15, x, y)[1], 100)

    def test_neighbouring_tiles_join_without_a_seam(self):
        source = self.source(FakeServer())
        (x, y), _ = DAM_WEB_TILE[15]
        for nx, ny in [(x + 1, y), (x, y + 1)]:
            checked, wrong = self.check_chessboard(kt.render_tile(source, 15, nx, ny), 15, nx, ny)
            self.assertGreater(checked, 2000)
            self.assertEqual(wrong, 0)

    def test_jpeg_tiles_of_the_source_are_read_as_well(self):
        (x, y), _ = DAM_WEB_TILE[15]
        tile = kt.render_tile(self.source(FakeServer(fmt='JPEG')), 15, x, y)
        self.assert_dam_dot(tile, 15, x, y, within=0.5)
        self.assertEqual(int(tile[:, :, 3].min()), 255)

    def test_a_year_is_written_as_webp_for_every_tile_that_touches_the_box(self):
        server = FakeServer()
        result = kt.convert_year(1850, self.out, self.fetcher(server), self.raw, bounds=self.SMALL, zooms=[14, 15], log=self.log)
        self.assertTrue(result['ok'])
        want = {os.path.join(str(z), str(x), f'{y}.webp') for z in [14, 15] for x, y in kt.tiles_touching(self.SMALL, z)}
        found = self.files_under(os.path.join(self.out, 'kadaster-1850'))
        self.assertEqual(set(found), want)
        self.assertEqual(result['tiles'], len(want))
        self.assertEqual(result['bytes'], sum(len(body) for body in found.values()))
        self.assertEqual(result['zooms'][15]['tiles'], len(kt.tiles_touching(self.SMALL, 15)))
        for name, body in found.items():
            picture = Image.open(io.BytesIO(body))
            self.assertEqual((picture.format, picture.size, picture.mode), ('WEBP', (256, 256), 'RGB'), name)
        # the written picture is the converted one: the red dot is where it belongs
        (x, y), _ = DAM_WEB_TILE[15]
        written = np.asarray(Image.open(io.BytesIO(found[os.path.join('15', str(x), f'{y}.webp')])).convert('RGBA'))
        self.assert_dam_dot(written, 15, x, y, within=0.5)
        # what was asked for: the description once, and tiles of level 9 and 10 only
        self.assertEqual(result['requests'], len(server.calls))
        self.assertEqual(len([u for u, _ in server.calls if u.endswith('?f=json')]), 1)
        self.assertEqual({int(u.split('/tile/')[1].split('/')[0]) for u in server.tile_calls()}, {9, 10})
        self.assertEqual(len(set(server.tile_calls())), len(server.tile_calls()))

    def test_a_second_run_sends_no_request_and_writes_the_same_bytes(self):
        first = FakeServer()
        kt.convert_year(1850, self.out, self.fetcher(first), self.raw, bounds=self.SMALL, zooms=[13, 14, 15], log=self.log)
        self.assertGreater(len(first.calls), 5)
        before = self.files_under(os.path.join(self.out, 'kadaster-1850'))
        second = FakeServer()
        fetcher = self.fetcher(second)
        waits_before = len(self.clock.sleeps)
        result = kt.convert_year(1850, self.out, fetcher, self.raw, bounds=self.SMALL, zooms=[13, 14, 15], log=self.log)
        self.assertEqual(second.calls, [])
        self.assertEqual(fetcher.sent, 0)
        self.assertEqual(result['requests'], 0)
        self.assertEqual(self.files_under(os.path.join(self.out, 'kadaster-1850')), before)
        self.assertEqual(self.clock.sleeps[waits_before:], [])       # nothing to wait for either

    def test_the_answers_are_kept_under_the_folder_of_the_year(self):
        kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=self.SMALL, zooms=[15], log=self.log)
        kept = self.files_under(self.raw)
        self.assertIn(os.path.join('1850', 'service.json'), kept)
        row, col = DAM_TILE_INDEX[10]
        self.assertIn(os.path.join('1850', 'tile', '10', str(row), str(col)), kept)

    def test_where_the_source_has_no_tile_the_result_is_transparent(self):
        (x, y), _ = DAM_WEB_TILE[15]
        row, col = DAM_TILE_INDEX[10]
        tile = kt.render_tile(self.source(FakeServer(missing={(10, row, col)})), 15, x, y)
        alpha = tile[:, :, 3]
        self.assertEqual(int(alpha[99, 95]), 0)              # Dam square lies in the missing tile
        self.assertGreater(int((alpha == 255).sum()), 500)    # the neighbours still show
        body = kt.encode_tile(tile)
        self.assertEqual(Image.open(io.BytesIO(body)).mode, 'RGBA')

    def test_a_tile_with_nothing_in_it_is_the_one_small_transparent_tile(self):
        empty = np.zeros((256, 256, 4), np.uint8)
        self.assertEqual(kt.encode_tile(empty), kt.TRANSPARENT_TILE)
        picture = Image.open(io.BytesIO(kt.TRANSPARENT_TILE))
        self.assertEqual((picture.format, picture.size), ('WEBP', (256, 256)))
        self.assertEqual(int(np.asarray(picture.convert('RGBA'))[:, :, 3].max()), 0)
        self.assertLess(len(kt.TRANSPARENT_TILE), 400)

    def test_a_tile_is_written_as_webp_of_quality_80(self):
        def plain(picture, quality):
            buf = io.BytesIO()
            picture.save(buf, 'WEBP', quality=quality, method=6)
            return buf.getvalue()

        (x, y), _ = DAM_WEB_TILE[15]
        whole = kt.render_tile(self.source(FakeServer()), 15, x, y)
        self.assertEqual(int(whole[:, :, 3].min()), 255)
        with_hole = whole.copy()
        with_hole[:100, :, :] = 0
        for tile, picture in ((whole, Image.fromarray(np.ascontiguousarray(whole[:, :, :3]))),
                              (with_hole, Image.fromarray(with_hole))):
            body = kt.encode_tile(tile)
            self.assertEqual(body, plain(picture, 80))
            # the check means something: one step of quality gives another file
            self.assertNotEqual(body, plain(picture, 79))
            self.assertNotEqual(body, plain(picture, 81))


# ---------------------------------------------------------------------------------------------

def outline_of_pixels(z, corners):
    """A GeoJSON polygon whose corners are given in the pixel grid of zoom z."""
    ring = [list(pixel_to_lonlat(px, py, z)) for px, py in corners]
    return {'type': 'Polygon', 'coordinates': [ring + [ring[0]]]}


class Outlines(Case):
    def test_inside_means_the_centre_of_the_pixel_lies_inside(self):
        ring = np.array([(2.0, 1.0), (7.0, 1.0), (7.0, 5.0), (2.0, 5.0)])
        mask = kt.inside_mask([ring], 0, 0, 10, 8)
        want = np.zeros((8, 10), bool)
        want[1:5, 2:7] = True
        np.testing.assert_array_equal(mask, want)
        # the same shape seen through a window that starts elsewhere
        np.testing.assert_array_equal(kt.inside_mask([ring], 3, 2, 5, 4), want[2:6, 3:8])
        # a corner cut off: the pixel centres decide
        triangle = np.array([(0.0, 0.0), (4.0, 0.0), (0.0, 4.0)])
        np.testing.assert_array_equal(
            kt.inside_mask([triangle], 0, 0, 4, 4),
            np.array([[1, 1, 1, 0], [1, 1, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0]], bool),
        )

    def test_a_hole_in_the_outline_stays_outside(self):
        outer = np.array([(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)])
        hole = np.array([(4.0, 4.0), (4.0, 7.0), (7.0, 7.0), (7.0, 4.0)])
        mask = kt.inside_mask([outer, hole], 0, 0, 10, 10)
        want = np.ones((10, 10), bool)
        want[4:7, 4:7] = False
        np.testing.assert_array_equal(mask, want)

    def test_shrinking_takes_two_pixels_off_every_side(self):
        mask = np.zeros((20, 24), bool)
        mask[3:17, 4:20] = True
        want = np.zeros((20, 24), bool)
        want[5:15, 6:18] = True
        np.testing.assert_array_equal(kt.shrink(mask, 2), want)
        np.testing.assert_array_equal(kt.shrink(mask, 0), mask)
        # a shape that reaches the edge of the window is not eaten from that edge
        full = np.ones((6, 6), bool)
        np.testing.assert_array_equal(kt.shrink(full, 2), full)

    def test_an_outline_is_read_from_every_usual_geojson_wrapping(self):
        polygon = outline_of_pixels(15, [(100, 100), (200, 100), (200, 200), (100, 200)])
        shapes = {
            'polygon.geojson': polygon,
            'feature.geojson': {'type': 'Feature', 'properties': {}, 'geometry': polygon},
            'collection.geojson': {'type': 'FeatureCollection', 'features': [{'type': 'Feature', 'properties': {}, 'geometry': polygon}]},
            'multi.geojson': {'type': 'MultiPolygon', 'coordinates': [polygon['coordinates']]},
        }
        for name, shape in shapes.items():
            path = os.path.join(self.tmp, name)
            with open(path, 'w') as fh:
                json.dump(shape, fh)
            rings = kt.read_outline(path)
            self.assertEqual(len(rings), 1, name)
            self.assertEqual(np.asarray(rings[0]).shape, (5, 2), name)
        bounds = kt.outline_bounds(kt.read_outline(os.path.join(self.tmp, 'polygon.geojson')))
        west, north = pixel_to_lonlat(100, 100, 15)
        east, south = pixel_to_lonlat(200, 200, 15)
        np.testing.assert_allclose(bounds, (west, south, east, north), atol=1e-9)

    def test_a_file_without_a_polygon_is_refused(self):
        path = os.path.join(self.tmp, 'empty.geojson')
        with open(path, 'w') as fh:
            json.dump({'type': 'FeatureCollection', 'features': []}, fh)
        with self.assertRaises(ValueError):
            kt.read_outline(path)


class FrameTiles(Case):
    """A frame tile: the Kadaster map with a hole where the city map shows."""

    Z, X, Y = 15, 16829, 10768

    def outline_file(self, shape, name='pw-1943.geojson'):
        path = os.path.join(self.tmp, name)
        with open(path, 'w') as fh:
            json.dump(shape, fh)
        return path

    def rectangle(self, left, top, right, bottom):
        """An outline given in pixels of zoom 15, counted from the corner of the test tile."""
        ox, oy = 256 * self.X, 256 * self.Y
        return outline_of_pixels(self.Z, [(ox + left, oy + top), (ox + right, oy + top), (ox + right, oy + bottom), (ox + left, oy + bottom)])

    def test_the_hole_is_the_outline_shrunk_by_two_pixels(self):
        rings = kt.read_outline(self.outline_file(self.rectangle(64, 80, 200, 180)))
        hole = kt.hole_mask(rings, self.Z, self.X, self.Y)
        want = np.zeros((256, 256), bool)
        want[82:178, 66:198] = True
        np.testing.assert_array_equal(hole, want)
        # the neighbour to the east has none of it
        self.assertFalse(kt.hole_mask(rings, self.Z, self.X + 1, self.Y).any())

    def test_a_hole_that_runs_into_the_next_tile_is_not_shrunk_at_the_tile_edge(self):
        rings = kt.read_outline(self.outline_file(self.rectangle(64, 80, 300, 180)))
        hole = kt.hole_mask(rings, self.Z, self.X, self.Y)
        want = np.zeros((256, 256), bool)
        want[82:178, 66:256] = True
        np.testing.assert_array_equal(hole, want)
        east = kt.hole_mask(rings, self.Z, self.X + 1, self.Y)
        want = np.zeros((256, 256), bool)
        want[82:178, 0:42] = True          # 300 - 256 = 44, less two pixels
        np.testing.assert_array_equal(east, want)

    def test_at_a_lower_zoom_the_two_pixels_are_pixels_of_that_zoom(self):
        # 512 x 512 pixels of zoom 15 around the test tile are 256 x 256 pixels at zoom 14
        rings = kt.read_outline(self.outline_file(self.rectangle(-64, -32, 192, 224)))
        x14, y14 = self.X // 2, self.Y // 2
        left = (256 * self.X - 64 - 512 * x14) // 2
        top = (256 * self.Y - 32 - 512 * y14) // 2
        hole = kt.hole_mask(rings, 14, x14, y14)
        want = np.zeros((256, 256), bool)
        want[max(0, top + 2):top + 128 - 2, max(0, left + 2):left + 128 - 2] = True
        np.testing.assert_array_equal(hole, want)

    def test_a_gap_in_the_sheet_keeps_the_kadaster_map_and_is_two_pixels_wider(self):
        outer = self.rectangle(20, 20, 240, 240)['coordinates'][0]
        gap = self.rectangle(100, 110, 160, 150)['coordinates'][0]
        rings = kt.read_outline(self.outline_file({'type': 'Polygon', 'coordinates': [outer, gap]}))
        hole = kt.hole_mask(rings, self.Z, self.X, self.Y)
        want = np.zeros((256, 256), bool)
        want[22:238, 22:238] = True
        want[108:152, 98:162] = False
        np.testing.assert_array_equal(hole, want)

    def test_two_sheets_side_by_side_make_two_holes(self):
        left = self.rectangle(10, 10, 100, 100)['coordinates']
        right = self.rectangle(150, 10, 240, 100)['coordinates']
        rings = kt.read_outline(self.outline_file({'type': 'MultiPolygon', 'coordinates': [left, right]}))
        self.assertEqual(len(rings), 2)
        hole = kt.hole_mask(rings, self.Z, self.X, self.Y)
        want = np.zeros((256, 256), bool)
        want[12:98, 12:98] = True
        want[12:98, 152:238] = True
        np.testing.assert_array_equal(hole, want)

    def test_a_slanted_edge_is_cut_along_the_pixel_centres(self):
        # a sheet turned a little, as the scanned sheets are: compare with plain arithmetic per pixel
        ox, oy = 256 * self.X, 256 * self.Y
        corners = [(30.3, 40.7), (220.6, 20.2), (240.1, 200.9), (50.8, 230.4)]
        rings = kt.read_outline(self.outline_file(outline_of_pixels(self.Z, [(ox + a, oy + b) for a, b in corners])))
        hole = kt.hole_mask(rings, self.Z, self.X, self.Y)
        def inside(px, py):
            sign = 0
            for (ax, ay), (bx, by) in zip(corners, corners[1:] + corners[:1]):
                cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
                if cross == 0:
                    return False
                if sign == 0:
                    sign = 1 if cross > 0 else -1
                elif (cross > 0) != (sign > 0):
                    return False
            return True
        wrong = 0
        for py in range(256):
            for px in range(256):
                # in the hole exactly when all 25 pixel centres of the 5 x 5 block around it are inside
                want = all(inside(px + dx + 0.5, py + dy + 0.5) for dx in range(-2, 3) for dy in range(-2, 3))
                wrong += want != bool(hole[py, px])
        self.assertEqual(wrong, 0)
        self.assertGreater(int(hole.sum()), 25000)

    def build(self, shape, bounds, server=None, zooms=(15,)):
        server = server or FakeServer()
        rings = kt.read_outline(self.outline_file(shape))
        result = kt.build_frame('pw-1943', 1850, rings, bounds, self.out, self.fetcher(server), self.raw, zooms=zooms, log=self.log)
        return result, server

    def tile_bounds(self, x, y, z=15, inset=20):
        """A box in degrees that lies inside one tile."""
        west, north = pixel_to_lonlat(256 * x + inset, 256 * y + inset, z)
        east, south = pixel_to_lonlat(256 * (x + 1) - inset, 256 * (y + 1) - inset, z)
        return (west, south, east, north)

    def test_a_frame_tile_is_transparent_inside_the_shrunk_outline_and_opaque_outside(self):
        result, _ = self.build(self.rectangle(64, 80, 200, 180), self.tile_bounds(self.X, self.Y))
        self.assertEqual(result['tiles'], 1)
        body = self.read(self.out, 'frame-pw-1943', '15', str(self.X), f'{self.Y}.webp')
        picture = Image.open(io.BytesIO(body))
        self.assertEqual((picture.format, picture.size, picture.mode), ('WEBP', (256, 256), 'RGBA'))
        frame = np.asarray(picture)
        inside = np.zeros((256, 256), bool)
        inside[82:178, 66:198] = True
        self.assertTrue((frame[:, :, 3][inside] == 0).all())
        self.assertTrue((frame[:, :, 3][~inside] == 255).all())
        # outside the hole it is the Kadaster map of the same tile
        kadaster = kt.render_tile(kt.YearSource(1850, self.fetcher(FakeServer()), self.raw), 15, self.X, self.Y)
        difference = np.abs(frame[:, :, :3].astype(int) - kadaster[:, :, :3].astype(int))[~inside]
        self.assertLess(float(difference.mean()), 6.0)
        # the red dot on Dam square (pixel 95, 99) is inside the hole and so not in the frame
        red = (frame[:, :, 0] > 180) & (frame[:, :, 1] < 90) & (frame[:, :, 3] == 255)
        self.assertEqual(int(red.sum()), 0)

    def test_a_tile_wholly_inside_is_the_small_transparent_tile(self):
        server = FakeServer()
        result, _ = self.build(self.rectangle(-300, -300, 600, 600), self.tile_bounds(self.X, self.Y), server)
        body = self.read(self.out, 'frame-pw-1943', '15', str(self.X), f'{self.Y}.webp')
        self.assertEqual(body, kt.TRANSPARENT_TILE)
        self.assertEqual(result['zooms'][15]['inside'], 1)
        # no map is needed for it, so nothing is asked for but the description
        self.assertEqual(server.tile_calls(), [])

    def test_a_tile_wholly_outside_is_the_same_file_as_the_kadaster_tile(self):
        result, _ = self.build(self.rectangle(64, 80, 200, 180), self.tile_bounds(self.X + 2, self.Y))
        kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=self.tile_bounds(self.X + 2, self.Y), zooms=[15], log=self.log)
        frame = self.read(self.out, 'frame-pw-1943', '15', str(self.X + 2), f'{self.Y}.webp')
        kadaster = self.read(self.out, 'kadaster-1850', '15', str(self.X + 2), f'{self.Y}.webp')
        self.assertEqual(frame, kadaster)
        self.assertEqual(result['zooms'][15]['outside'], 1)

    def test_every_tile_that_touches_the_bounds_gets_a_file(self):
        bounds = (4.8905, 52.3715, 4.8975, 52.3745)
        result, _ = self.build(self.rectangle(64, 80, 200, 180), bounds, zooms=(12, 13, 14, 15))
        want = {os.path.join(str(z), str(x), f'{y}.webp') for z in (12, 13, 14, 15) for x, y in kt.tiles_touching(bounds, z)}
        found = self.files_under(os.path.join(self.out, 'frame-pw-1943'))
        self.assertEqual(set(found), want)
        self.assertEqual(result['tiles'], len(want))
        self.assertEqual(result['bytes'], sum(len(body) for body in found.values()))
        self.assertEqual(result['frame'], {
            'tiles': ['/data/tiles/frame-pw-1943/{z}/{x}/{y}.webp'],
            'minzoom': 12,
            'maxzoom': 15,
            'bounds': [4.8905, 52.3715, 4.8975, 52.3745],
        })

    # -- the box a frame is asked for comes from another stage's file: it is checked before it is used

    def test_bounds_whose_tiles_are_all_tiles_of_the_converted_map_are_kept_as_they_are(self):
        # the sheet of 1985 reaches a little south of the box of Amsterdam, inside the same tiles
        sheet_1985 = (4.746094, 52.269061, 5.020748, 52.437351)
        sheet_1943 = (4.782314, 52.315405, 4.992624, 52.417393)
        self.assertLess(sheet_1985[1], kt.amsterdam_bounds()[1])
        self.assertEqual(kt.frame_box(sheet_1985, [12, 13, 14, 15]), sheet_1985)
        self.assertEqual(kt.frame_box(sheet_1943, [12, 13, 14, 15]), sheet_1943)
        self.assertEqual(kt.frame_box(list(sheet_1943), [12, 13, 14, 15]), sheet_1943)

    def test_bounds_far_beyond_amsterdam_are_cut_back_to_the_converted_area(self):
        amsterdam = kt.amsterdam_bounds()
        country = (3.3, 50.7, 7.2, 53.6)
        world = (-180.0, -85.0, 180.0, 85.0)
        self.assertEqual(kt.frame_box(country, [12, 13, 14, 15]), amsterdam)
        self.assertEqual(kt.frame_box(world, [12, 13, 14, 15]), amsterdam)
        # one side too far: only that side is cut back
        self.assertEqual(kt.frame_box((4.78, 52.31, 6.0, 52.41), [12, 13, 14, 15]), (4.78, 52.31, amsterdam[2], 52.41))
        # the frame is then made for the tiles of the converted map only, and nothing is asked for outside them
        server = FakeServer()
        result, _ = self.build(self.rectangle(64, 80, 200, 180), world, server, zooms=(12,))
        self.assertTrue(result['ok'])
        self.assertEqual(result['tiles'], WEB_TILE_COUNTS[12])
        self.assertEqual(result['frame']['bounds'], list(amsterdam))
        self.assertEqual(set(self.files_under(os.path.join(self.out, 'frame-pw-1943'))),
                         {os.path.join('12', str(x), f'{y}.webp') for x, y in kt.tiles_touching(amsterdam, 12)})
        row_a, row_b, col_a, col_b = BOX_TILE_RANGES[7]
        for url in server.tile_calls():
            level, row, col = (int(part) for part in url.split('/MapServer/tile/')[1].split('/'))
            self.assertEqual(level, 7)
            self.assertTrue(row_a - 1 <= row <= row_b + 1 and col_a - 1 <= col <= col_b + 1, url)
        self.assertTrue(any('pw-1943' in text and 'beyond' in text for text in self.messages), self.messages)

    def test_bounds_that_are_no_box_give_no_frame_and_say_why(self):
        nan, inf = float('nan'), float('inf')
        for bounds in [(4.99, 52.31, 4.78, 52.41), (4.78, 52.41, 4.99, 52.31), (4.78, 52.31, 4.78, 52.41),
                       (4.78, 52.31, nan, 52.41), (4.78, 52.31, inf, 52.41), (4.78, 52.31, 4.99), (4.78, 52.31, 4.99, 'north')]:
            server = FakeServer()
            result, _ = self.build(self.rectangle(64, 80, 200, 180), bounds, server)
            self.assertFalse(result['ok'], bounds)
            self.assertIn('bounds', result['reason'])
            self.assertNotIn('Error', result['reason'])
            self.assertEqual(server.calls, [])
        self.assertFalse(os.path.exists(os.path.join(self.out, 'frame-pw-1943')))

    def test_bounds_outside_amsterdam_give_no_frame(self):
        result, server = self.build(self.rectangle(64, 80, 200, 180), (4.40, 51.88, 4.55, 51.95))
        self.assertFalse(result['ok'])
        self.assertIn('outside', result['reason'])
        self.assertEqual(server.calls, [])
        self.assertFalse(os.path.exists(os.path.join(self.out, 'frame-pw-1943')))

    def test_a_second_run_of_the_frames_sends_no_request(self):
        bounds = (4.8905, 52.3715, 4.8975, 52.3745)
        shape = self.rectangle(64, 80, 200, 180)
        _, first = self.build(shape, bounds, zooms=(14, 15))
        self.assertGreater(len(first.calls), 3)
        before = self.files_under(os.path.join(self.out, 'frame-pw-1943'))
        result, second = self.build(shape, bounds, zooms=(14, 15))
        self.assertEqual(second.calls, [])
        self.assertEqual(result['requests'], 0)
        self.assertEqual(self.files_under(os.path.join(self.out, 'frame-pw-1943')), before)

    def test_frames_after_the_conversion_use_the_tiles_already_on_disk(self):
        bounds = (4.8905, 52.3715, 4.8975, 52.3745)
        kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=bounds, zooms=[14, 15], log=self.log)
        _, server = self.build(self.rectangle(64, 80, 200, 180), bounds, zooms=(14, 15))
        self.assertEqual(server.calls, [])


class WaitingForTheOutlines(Case):
    def test_it_looks_once_a_minute_and_stops_when_they_are_there(self):
        paths = [os.path.join(self.tmp, 'pw-1943.geojson'), os.path.join(self.tmp, 'pw-1985.geojson')]
        polygon = outline_of_pixels(15, [(100, 100), (200, 100), (200, 200), (100, 200)])
        waits = []
        def sleep(seconds):
            waits.append(seconds)
            if len(waits) == 2:
                with open(paths[0], 'w') as fh:
                    json.dump(polygon, fh)
                with open(paths[1], 'w') as fh:
                    fh.write('{"type": "Poly')            # still being written
            if len(waits) == 3:
                with open(paths[1], 'w') as fh:
                    json.dump(polygon, fh)
        self.assertTrue(kt.wait_for_outlines(paths, 60, sleep=sleep, log=self.log))
        self.assertEqual(waits, [60, 60, 60])

    def test_it_gives_up_after_the_time_allowed(self):
        waits = []
        found = kt.wait_for_outlines([os.path.join(self.tmp, 'never.geojson')], 60, sleep=waits.append, log=self.log)
        self.assertFalse(found)
        self.assertEqual(waits, [60] * 60)

    def test_no_waiting_when_they_are_there_already(self):
        path = os.path.join(self.tmp, 'pw-1943.geojson')
        with open(path, 'w') as fh:
            json.dump(outline_of_pixels(15, [(100, 100), (200, 100), (200, 200), (100, 200)]), fh)
        waits = []
        self.assertTrue(kt.wait_for_outlines([path], 0, sleep=waits.append, log=self.log))
        self.assertEqual(waits, [])


class PartFile(Case):
    SMALL = (4.8905, 52.3715, 4.8975, 52.3745)

    def shape(self):
        ox, oy = 256 * 16829, 256 * 10768
        return outline_of_pixels(15, [(ox + 64, oy + 80), (ox + 200, oy + 80), (ox + 200, oy + 180), (ox + 64, oy + 180)])

    def test_entries_of_the_three_years_and_the_two_frames(self):
        years = []
        for year in (1815, 1850, 1965):
            years.append(kt.convert_year(year, self.out, self.fetcher(FakeServer()), self.raw, bounds=self.SMALL, zooms=[14, 15], log=self.log))
        frames = {}
        for city, year in (('pw-1943', 1850), ('pw-1985', 1965)):
            path = os.path.join(self.tmp, f'{city}.geojson')
            with open(path, 'w') as fh:
                json.dump(self.shape(), fh)
            frames[city] = kt.build_frame(city, year, kt.read_outline(path), self.SMALL, self.out, self.fetcher(FakeServer()), self.raw, zooms=(14, 15), log=self.log)
        path = os.path.join(self.out, 'parts', 'kadaster.json')
        kt.write_part(path, [kt.year_entry(result) for result in years], {city: kt.frame_entry(result) for city, result in frames.items()})
        part = json.loads(self.read(path))
        self.assertEqual(sorted(part), ['frames', 'maps', 'outlines'])
        self.assertEqual(part['outlines'], {})
        self.assertEqual([entry['id'] for entry in part['maps']], ['kadaster-1815', 'kadaster-1850', 'kadaster-1965'])
        self.assertEqual(part['maps'][1], {
            'id': 'kadaster-1850',
            'year': 1850,
            'kind': 'kadaster',
            'name': {'nl': 'kaart van 1850', 'en': 'map of 1850'},
            'credit': 'Kadaster',
            'tiles': ['/data/tiles/kadaster-1850/{z}/{x}/{y}.webp'],
            'minzoom': 14,
            'maxzoom': 15,
            'bounds': [4.8905, 52.3715, 4.8975, 52.3745],
            'live': False,
            'ok': True,
        })
        # per city map: the fields of `frame` in shared/maps-config.ts, and the map the frame was cut from
        self.assertEqual(sorted(part['frames']), ['pw-1943', 'pw-1985'])
        self.assertEqual(part['frames']['pw-1985'], {
            'tiles': ['/data/tiles/frame-pw-1985/{z}/{x}/{y}.webp'],
            'minzoom': 14,
            'maxzoom': 15,
            'bounds': [4.8905, 52.3715, 4.8975, 52.3745],
            'under': 'kadaster-1965',
        })
        self.assertEqual(part['frames']['pw-1943']['under'], 'kadaster-1850')
        # every tile the part file promises is on disk
        for entry in part['maps']:
            for z in range(entry['minzoom'], entry['maxzoom'] + 1):
                for x, y in kt.tiles_touching(entry['bounds'], z):
                    self.assertTrue(os.path.exists(os.path.join(self.out, entry['id'], str(z), str(x), f'{y}.webp')))
        for city, frame in part['frames'].items():
            for z in range(frame['minzoom'], frame['maxzoom'] + 1):
                for x, y in kt.tiles_touching(frame['bounds'], z):
                    self.assertTrue(os.path.exists(os.path.join(self.out, f'frame-{city}', str(z), str(x), f'{y}.webp')))

    def test_the_ids_are_the_ones_of_the_shared_type(self):
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'shared', 'maps-config.ts')) as fh:
            shared = fh.read()
        for year in kt.YEARS:
            self.assertIn(f"'kadaster-{year}'", shared)
        for city, year in kt.FRAMES:
            self.assertIn(f"'{city}'", shared)
            self.assertIn(year, kt.YEARS)
        self.assertEqual(dict(kt.FRAMES), {'pw-1943': 1850, 'pw-1985': 1965})     # design rule 16

    def test_a_year_that_failed_is_listed_as_not_ok_with_the_reason(self):
        missing = FakeServer(description={'error': {'code': 404, 'message': 'Requested Service not available.', 'details': None}})
        years = [
            kt.convert_year(1815, self.out, self.fetcher(missing), self.raw, bounds=self.SMALL, zooms=[15], log=self.log),
            kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=self.SMALL, zooms=[15], log=self.log),
        ]
        path = os.path.join(self.out, 'parts', 'kadaster.json')
        kt.write_part(path, [kt.year_entry(result) for result in years], {})
        part = json.loads(self.read(path))
        self.assertEqual(part['maps'][0]['id'], 'kadaster-1815')
        self.assertFalse(part['maps'][0]['ok'])
        self.assertIn('Requested Service not available', part['maps'][0]['reason'])
        self.assertNotIn('tiles', part['maps'][0])
        self.assertTrue(part['maps'][1]['ok'])
        self.assertNotIn('reason', part['maps'][1])
        self.assertEqual(part['frames'], {})

    def test_the_same_run_twice_gives_the_same_file(self):
        path = os.path.join(self.out, 'parts', 'kadaster.json')
        result = kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=self.SMALL, zooms=[15], log=self.log)
        kt.write_part(path, [kt.year_entry(result)], {})
        first = self.read(path)
        result = kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=self.SMALL, zooms=[15], log=self.log)
        kt.write_part(path, [kt.year_entry(result)], {})
        self.assertEqual(self.read(path), first)
        self.assertTrue(first.endswith(b'\n'))


class WhenARequestFails(Case):
    SMALL = (4.8905, 52.3715, 4.8975, 52.3745)

    def test_a_year_that_cannot_be_finished_is_not_ok_and_goes_on_from_disk_next_time(self):
        row, col = DAM_TILE_INDEX[10]
        broken = FakeServer()
        def transport(url, headers):
            if url == kt.tile_url(1850, 10, row, col):
                broken.calls.append((url, dict(headers)))
                return 403, {}, b'no'
            return broken(url, headers)
        result = kt.convert_year(1850, self.out, self.fetcher(transport), self.raw, bounds=self.SMALL, zooms=[14, 15], log=self.log)
        self.assertFalse(result['ok'])
        self.assertIn('403', result['reason'])
        entry = kt.year_entry(result)
        self.assertEqual((entry['ok'], 'tiles' in entry), (False, False))
        # the next run asks only for what is still missing
        mended = FakeServer()
        result = kt.convert_year(1850, self.out, self.fetcher(mended), self.raw, bounds=self.SMALL, zooms=[14, 15], log=self.log)
        self.assertTrue(result['ok'])
        # one request for the tile that was refused, the rest for tiles never asked for before
        self.assertIn(kt.tile_url(1850, 10, row, col), mended.tile_calls())
        self.assertEqual(len(mended.calls), len({u for u, _ in mended.calls} - {u for u, _ in broken.calls}) + 1)

    def test_a_host_on_hold_stops_the_year_with_that_reason(self):
        gate = os.path.join(self.tmp, 'gate')
        os.makedirs(gate)
        with open(os.path.join(gate, 'tiles.arcgis.com.hold'), 'w') as fh:
            fh.write('asked to wait\n')
        server = FakeServer()
        result = kt.convert_year(1850, self.out, self.fetcher(server, gate_dir=gate), self.raw, bounds=self.SMALL, zooms=[15], log=self.log)
        self.assertFalse(result['ok'])
        self.assertIn('on hold', result['reason'])
        self.assertEqual(server.calls, [])


class DamagedAnswersOnDisk(Case):
    """A kept answer that cannot be read stops the year with a line that names the file.

    The tool does not ask for it again by itself: whoever runs it deletes the file first.
    """

    SMALL = (4.8905, 52.3715, 4.8975, 52.3745)

    def convert(self, server):
        return kt.convert_year(1850, self.out, self.fetcher(server), self.raw, bounds=self.SMALL, zooms=[15], log=self.log)

    def test_a_kept_tile_that_is_no_whole_picture_stops_the_year_and_names_the_file(self):
        self.assertTrue(self.convert(FakeServer())['ok'])
        row, col = DAM_TILE_INDEX[10]
        path = os.path.join(self.raw, '1850', 'tile', '10', str(row), str(col))
        whole = self.read(path)
        for body in (whole[:len(whole) // 2], b'', b'<html>maintenance</html>'):
            with open(path, 'wb') as fh:
                fh.write(body)
            server = FakeServer()
            result = self.convert(server)
            self.assertFalse(result['ok'])
            self.assertIn(path, result['reason'])
            self.assertIn('delete', result['reason'])
            self.assertEqual(server.calls, [])
            self.assertEqual(kt.year_entry(result)['ok'], False)
        # mended by hand: with the file gone the next run asks for that one tile and finishes
        os.remove(path)
        server = FakeServer()
        self.assertTrue(self.convert(server)['ok'])
        self.assertEqual(server.tile_calls(), [kt.tile_url(1850, 10, row, col)])

    def test_a_kept_description_that_is_cut_short_stops_the_year_and_names_the_file(self):
        self.assertTrue(self.convert(FakeServer())['ok'])
        path = os.path.join(self.raw, '1850', 'service.json')
        whole = self.read(path)
        for body in (whole[:40], b'', b'[1, 2]'):
            with open(path, 'wb') as fh:
                fh.write(body)
            server = FakeServer()
            result = self.convert(server)
            self.assertFalse(result['ok'])
            self.assertIn(path, result['reason'])
            self.assertIn('delete', result['reason'])
            self.assertEqual(server.calls, [])

    def test_the_command_line_ends_with_code_1_and_no_traceback(self):
        args = ['--raw', self.raw, '--out', self.out, '--box', '4.8905', '52.3715', '4.8975', '52.3745', 'convert']
        run = lambda: kt.main(args, transport=FakeServer(), sleep=self.clock.sleep, now=self.clock.now, log=self.log)
        self.assertEqual(run(), 0)
        row, col = DAM_TILE_INDEX[10]
        with open(os.path.join(self.raw, '1965', 'tile', '10', str(row), str(col)), 'wb') as fh:
            fh.write(b'')
        self.assertEqual(run(), 1)
        part = json.loads(self.read(self.out, 'parts', 'kadaster.json'))
        self.assertEqual([entry['ok'] for entry in part['maps']], [True, True, False])
        self.assertIn('delete', part['maps'][2]['reason'])


class TidyFolders(Case):
    def test_a_tile_outside_the_new_box_is_taken_away(self):
        wide = (4.8850, 52.3690, 4.9010, 52.3770)
        small = (4.8905, 52.3715, 4.8975, 52.3745)
        kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=wide, zooms=[15], log=self.log)
        folder = os.path.join(self.out, 'kadaster-1850')
        self.assertGreater(len(self.files_under(folder)), len(kt.tiles_touching(small, 15)))
        stranger = os.path.join(folder, 'notes.txt')
        with open(stranger, 'w') as fh:
            fh.write('not a tile')
        result = kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=small, zooms=[15], log=self.log)
        want = {os.path.join('15', str(x), f'{y}.webp') for x, y in kt.tiles_touching(small, 15)} | {'notes.txt'}
        self.assertEqual(set(self.files_under(folder)), want)
        self.assertEqual(result['removed'], len(kt.tiles_touching(wide, 15)) - len(kt.tiles_touching(small, 15)))
        # no empty folder is left behind
        for base, folders, names in os.walk(folder):
            self.assertTrue(folders or names, base)

    def test_a_file_that_did_not_change_is_not_written_again(self):
        small = (4.8905, 52.3715, 4.8975, 52.3745)
        kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=small, zooms=[15], log=self.log)
        folder = os.path.join(self.out, 'kadaster-1850')
        stamps = {}
        for name in self.files_under(folder):
            os.utime(os.path.join(folder, name), (1_000_000, 1_000_000))
            stamps[name] = os.stat(os.path.join(folder, name)).st_mtime_ns
        result = kt.convert_year(1850, self.out, self.fetcher(FakeServer()), self.raw, bounds=small, zooms=[15], log=self.log)
        self.assertEqual({name: os.stat(os.path.join(folder, name)).st_mtime_ns for name in stamps}, stamps)
        self.assertEqual(result['written'], 0)
        self.assertEqual(result['tiles'], len(stamps))


class CommandLine(Case):
    """The whole tool from its command line, on a small box, with the stand-in for the network."""

    BOX = ['4.8905', '52.3715', '4.8975', '52.3745']

    def run_tool(self, *args, server=None):
        self.server = server or FakeServer()
        return kt.main(
            ['--raw', self.raw, '--out', self.out, '--box', *self.BOX, *args],
            transport=self.server, sleep=self.clock.sleep, now=self.clock.now, log=self.log,
        )

    def write_outlines(self, cities=('pw-1943', 'pw-1985')):
        folder = os.path.join(self.out, 'outlines')
        os.makedirs(folder, exist_ok=True)
        ox, oy = 256 * 16829, 256 * 10768
        shape = outline_of_pixels(15, [(ox + 64, oy + 80), (ox + 200, oy + 80), (ox + 200, oy + 180), (ox + 64, oy + 180)])
        for city in cities:
            with open(os.path.join(folder, f'{city}.geojson'), 'w') as fh:
                json.dump({'type': 'Feature', 'properties': {'id': city}, 'geometry': shape}, fh)

    def part(self):
        return json.loads(self.read(self.out, 'parts', 'kadaster.json'))

    def test_convert_then_frames_then_a_second_run_without_requests(self):
        self.assertEqual(self.run_tool('convert'), 0)
        for year in (1815, 1850, 1965):
            self.assertTrue(os.path.isdir(os.path.join(self.out, f'kadaster-{year}', '15')))
            self.assertTrue(os.path.isdir(os.path.join(self.out, f'kadaster-{year}', '10')))
        part = self.part()
        self.assertEqual([entry['id'] for entry in part['maps']], ['kadaster-1815', 'kadaster-1850', 'kadaster-1965'])
        self.assertEqual(part['frames'], {})
        self.assertEqual({(entry['minzoom'], entry['maxzoom']) for entry in part['maps']}, {(10, 15)})
        self.assertEqual({tuple(entry['bounds']) for entry in part['maps']}, {(4.8905, 52.3715, 4.8975, 52.3745)})
        # the answers and the list of requests are under the raw folder
        self.assertTrue(os.path.isfile(os.path.join(self.raw, '1815', 'service.json')))
        lines = self.read(self.raw, 'requests.jsonl').decode().splitlines()
        self.assertEqual(len(lines), len(self.server.calls))

        self.write_outlines()
        self.assertEqual(self.run_tool('frames'), 0)
        self.assertEqual(self.server.calls, [])               # the frames need nothing new here
        part = self.part()
        self.assertEqual(len(part['maps']), 3)                # the years stay in the file
        self.assertEqual(sorted(part['frames']), ['pw-1943', 'pw-1985'])
        self.assertEqual((part['frames']['pw-1943']['minzoom'], part['frames']['pw-1943']['maxzoom']), (12, 15))
        # which outline each frame was cut with: the sha256 of the file, as stage maps:buildings notes it
        for city in ('pw-1943', 'pw-1985'):
            self.assertEqual(part['outlines'][city], hashlib.sha256(self.read(self.out, 'outlines', f'{city}.geojson')).hexdigest())
        for city in ('pw-1943', 'pw-1985'):
            self.assertTrue(os.path.isfile(os.path.join(self.out, f'frame-{city}', '15', '16829', '10768.webp')))
            self.assertTrue(os.path.isfile(os.path.join(self.out, f'frame-{city}', '12', '2103', '1346.webp')))

        before = self.files_under(self.out)
        self.assertEqual(self.run_tool('all'), 0)
        self.assertEqual(self.server.calls, [])
        self.assertEqual(self.files_under(self.out), before)

        # converting once more alone keeps the frames in the part file
        self.assertEqual(self.run_tool('convert'), 0)
        self.assertEqual(self.files_under(self.out), before)

    def test_the_frames_are_cut_from_the_map_that_lies_under_the_city_map(self):
        # every year gets its own picture: a different shade of the squares
        class Shaded(FakeServer):
            def __call__(self, url, headers):
                status, head, body = super().__call__(url, headers)
                if '/MapServer/tile/' in url and 'tijdreis_1965' in url:
                    picture = np.asarray(Image.open(io.BytesIO(body)).convert('RGB')) // 2
                    buf = io.BytesIO()
                    Image.fromarray(picture).save(buf, 'PNG')
                    body = buf.getvalue()
                return status, head, body
        self.write_outlines()
        self.assertEqual(self.run_tool('all', server=Shaded()), 0)
        def compare(city, year):
            """Mean difference between the frame and the year's own tile where the frame shows, and the year's mean shade."""
            frame = np.asarray(Image.open(io.BytesIO(self.read(self.out, f'frame-{city}', '15', '16829', '10768.webp'))).convert('RGBA')).astype(int)
            under = np.asarray(Image.open(io.BytesIO(self.read(self.out, f'kadaster-{year}', '15', '16829', '10768.webp'))).convert('RGB')).astype(int)
            shown = frame[:, :, 3] == 255
            self.assertGreater(int(shown.sum()), 20000)
            return float(np.abs(frame[:, :, :3] - under)[shown].mean()), float(under.mean())
        difference_43, shade_1850 = compare('pw-1943', 1850)
        difference_85, shade_1965 = compare('pw-1985', 1965)
        self.assertLess(difference_43, 6.0)
        self.assertLess(difference_85, 6.0)
        self.assertLess(shade_1965, 0.6 * shade_1850)

    def test_frames_without_outlines_end_as_blocked(self):
        self.assertEqual(self.run_tool('frames', '--wait-minutes', '3'), 2)
        self.assertEqual(self.clock.sleeps.count(60), 3)
        self.assertTrue(any('BLOCKED' in text for text in self.messages))
        self.assertFalse(os.path.exists(os.path.join(self.out, 'frame-pw-1943')))
        self.assertEqual(self.server.calls, [])

    def test_one_outline_alone_is_not_enough(self):
        self.write_outlines(cities=('pw-1943',))
        self.assertEqual(self.run_tool('frames', '--wait-minutes', '2'), 2)
        self.assertFalse(os.path.exists(os.path.join(self.out, 'frame-pw-1943')))

    def test_the_frame_covers_the_bounds_the_city_part_file_gives(self):
        self.write_outlines()
        os.makedirs(os.path.join(self.out, 'parts'), exist_ok=True)
        wide = [4.8850, 52.3690, 4.9010, 52.3770]
        with open(os.path.join(self.out, 'parts', 'city.json'), 'w') as fh:
            json.dump({'maps': [{'id': 'pw-1909', 'bounds': [4.0, 52.0, 5.0, 53.0]}, {'id': 'pw-1943', 'bounds': wide}]}, fh)
        self.assertEqual(self.run_tool('frames'), 0)
        part = self.part()
        self.assertEqual(part['frames']['pw-1943']['bounds'], wide)
        for z in (12, 13, 14, 15):
            for x, y in kt.tiles_touching(wide, z):
                self.assertTrue(os.path.isfile(os.path.join(self.out, 'frame-pw-1943', str(z), str(x), f'{y}.webp')))
        # the other map has no entry in that file: the box around its outline is used
        west, north = pixel_to_lonlat(256 * 16829 + 64, 256 * 10768 + 80, 15)
        east, south = pixel_to_lonlat(256 * 16829 + 200, 256 * 10768 + 180, 15)
        np.testing.assert_allclose(part['frames']['pw-1985']['bounds'], [west, south, east, north], atol=1e-6)
        self.assertTrue(any('pw-1985' in text and 'outline' in text for text in self.messages))

    def test_bounds_in_the_city_part_file_that_are_no_box_are_not_used(self):
        self.write_outlines()
        os.makedirs(os.path.join(self.out, 'parts'), exist_ok=True)
        with open(os.path.join(self.out, 'parts', 'city.json'), 'w') as fh:
            json.dump({'maps': [{'id': 'pw-1943', 'bounds': [4.99, 52.31, 4.78, 52.41]},       # west and east the wrong way round
                                {'id': 'pw-1985', 'bounds': [4.78, 52.31, float('nan'), 52.41]}]}, fh)
        self.assertIsNone(kt.city_bounds(os.path.join(self.out, 'parts', 'city.json'), 'pw-1943'))
        self.assertIsNone(kt.city_bounds(os.path.join(self.out, 'parts', 'city.json'), 'pw-1985'))
        self.assertEqual(self.run_tool('frames'), 0)
        # as when the file has no bounds for the map: the box around its outline, and a line that says so
        west, north = pixel_to_lonlat(256 * 16829 + 64, 256 * 10768 + 80, 15)
        east, south = pixel_to_lonlat(256 * 16829 + 200, 256 * 10768 + 180, 15)
        part = self.part()
        for city in ('pw-1943', 'pw-1985'):
            np.testing.assert_allclose(part['frames'][city]['bounds'], [west, south, east, north], atol=1e-6)
            self.assertTrue(any(city in text and 'outline' in text for text in self.messages))

    def test_a_year_that_fails_gives_exit_code_1_and_the_part_file_says_so(self):
        class NoSixtyFive(FakeServer):
            def __call__(self, url, headers):
                if 'tijdreis_1965' in url:
                    self.calls.append((url, dict(headers)))
                    return 200, {'content-type': 'application/json'}, json.dumps({'error': {'code': 404, 'message': 'Requested Service not available.', 'details': None}}).encode()
                return super().__call__(url, headers)
        self.write_outlines()
        self.assertEqual(self.run_tool('all', server=NoSixtyFive()), 1)
        part = self.part()
        self.assertEqual([entry['ok'] for entry in part['maps']], [True, True, False])
        # the frame that needs the missing year is not there, the other one is
        self.assertEqual(sorted(part['frames']), ['pw-1943'])
        self.assertEqual(sorted(part['outlines']), ['pw-1943'])
        self.assertFalse(os.path.exists(os.path.join(self.out, 'frame-pw-1985')))

    def test_without_a_stand_in_the_real_network_would_be_used(self):
        # setUp replaced the real transport by one that fails the test: main must go through it
        with self.assertRaises(AssertionError):
            kt.main(['--raw', self.raw, '--out', self.out, '--gate', os.path.join(self.tmp, 'gate'), '--box', *self.BOX, 'convert'],
                    sleep=self.clock.sleep, now=self.clock.now, log=self.log)


if __name__ == '__main__':
    unittest.main()
