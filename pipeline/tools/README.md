# Tools next to the pipeline

## `kadaster_tiles.py`: the Kadaster maps as web tiles, and frame tiles

The national Kadaster maps of 1815, 1850 and 1965 are served as tiles in the Dutch national grid
(EPSG:28992), which a web map cannot show. This tool reads them for all of Amsterdam, turns them
into ordinary web tiles and writes them where the app reads them. It is written in Python because
the conversion uses `rasterio` (GDAL), which has no equal in Node.

### Once: the Python packages

They go into a folder of this repository that is not committed, not into the system:

    pip install --target data/tools/pylib -r pipeline/tools/requirements.txt

The tool uses `rasterio`, `pyproj`, `Pillow` and `numpy` from that list (Python 3.13).

### Running

From the repository root:

    PYTHONPATH=data/tools/pylib python3 -B pipeline/tools/kadaster_tiles.py convert
    PYTHONPATH=data/tools/pylib python3 -B pipeline/tools/kadaster_tiles.py frames
    PYTHONPATH=data/tools/pylib python3 -B pipeline/tools/kadaster_tiles.py all        # both, in that order

| command | what it writes | needs |
|---|---|---|
| `convert` | `data/out/tiles/kadaster-<year>/{z}/{x}/{y}.webp` for 1815, 1850 and 1965, tile zoom 10 to 15, every tile that touches the box of Amsterdam (4.72539, 52.27018 to 5.09419, 52.44241) | the network on the first run: 1,157 requests, about 20 MB and 12 minutes a year (measured); 1,196 tiles and 11 to 14 MB a year come out |
| `frames` | `data/out/tiles/frame-pw-1943/` and `frame-pw-1985/`, tile zoom 12 to 15 | the outlines `data/out/tiles/outlines/pw-1943.geojson` and `pw-1985.geojson` of stage `maps:outlines`; the source tiles (all on disk after `convert`: the real run of the frames sent no request) |

Both write their half of `data/out/tiles/parts/kadaster.json` and leave the other half as it is.
Stage `maps:config` reads that file. Its shape:

    {
      "maps":   [ the three Kadaster entries of maps.json, oldest first ],
      "frames": { "pw-1943": { "tiles": [...], "minzoom": 12, "maxzoom": 15, "bounds": [w, s, e, n], "under": "kadaster-1850" },
                  "pw-1985": { ..., "under": "kadaster-1965" } },
      "outlines": { "pw-1943": "<sha256 of the outline file the frame was cut with>", "pw-1985": "..." }
    }

A value under `frames` is the `frame` object of that city map in `shared/maps-config.ts`, plus
`under`: the Kadaster map the frame was cut from, so `maps:config` can check it against the city
entry before it copies the four other fields. `outlines` is noted the way stage `maps:buildings`
notes it: when a file under `data/out/tiles/outlines/` no longer has that sha256, the frame was cut
with an older outline and `frames` must run again.

Options: `--box WEST SOUTH EAST NORTH` converts a small box only, for a trial (give `--out` a
scratch folder with it, or the part file and the tile folders shrink to that box);
`--wait-minutes N` is how long `frames` waits for the outlines (default 60);
`--raw`, `--out` and `--gate` move the folders.

Exit code 0: done. 1: a map could not be made; the part file lists it with `ok: false` and the
reason. 2: the outlines never came (the last line says BLOCKED) and no frame tile was written.

### What a frame tile is

The city maps of 1943 and 1985 are not copied (design rule 19): the app loads them from their own
server, and there the sheet is surrounded by black and white fill. A frame tile is the Kadaster
map that lies under such a city map (1850 under 1943, 1965 under 1985) with a hole where the sheet
is: the inside of the sheet's outline, made two pixels smaller so the frame overlaps the edge of
the sheet. Laid over the city map it hides the fill and leaves the sheet. A tile wholly inside the
sheet is one small transparent file (34 bytes); a tile wholly outside has the same bytes as the
Kadaster tile.

The frame covers every tile that touches the `bounds` of the city map in
`data/out/tiles/parts/city.json`; without that file, or when the bounds there are not a box (four
finite numbers, west < east, south < north), the box around the outline, with a line that says so.
Run `frames` again when the outlines or those bounds have changed: it sends no request for tiles
it has.

A frame never reaches beyond the converted map. Bounds whose tiles are all tiles of the converted
map are used as they are (the sheet of 1985 reaches 0.001 degree south of the box of Amsterdam,
inside the same tiles). Bounds that reach further are cut back to the box of Amsterdam, with a
line that says so, and the part file then gives the cut box: a wrong number in another stage's
file cannot make this tool ask the source for another part of the country. Bounds wholly outside
Amsterdam give no frame (exit code 1).

### How it treats the source

- One host only, `tiles.arcgis.com`; every other address is refused before anything is sent.
- One request at a time, half a second of rest after each, `Retry-After` honoured on every answer,
  at most six tries with growing waits for a failed request, no redirect followed.
- The User-Agent is the pipeline's generic one (`PIPELINE_USER_AGENT` overrides it).
- Every answer is kept under `data/raw/maps/kadaster/<year>/` (`service.json`, and
  `tile/<level>/<row>/<col>` as the source sent it, JPEG or PNG). A second run sends nothing.
  `data/raw/maps/kadaster/requests.jsonl` has one line per request that went out.
- A kept file that can no longer be read (cut short, empty, not a picture) stops that year with a
  line that names the file; the tool does not ask for it again by itself. Delete the file and run
  again: only that file is then asked for.
- It takes turns with the pipeline stages through the same files in `data/work/http-gate/` that
  `pipeline/src/lib/http.ts` uses; a file `tiles.arcgis.com.hold` there stops every request.
- Before the first tile of a year it reads the service description and checks the grid (origin,
  tile size, the twelve levels). A year without a map answers 200 with an error object; that year
  is then listed with `ok: false`. To ask again, delete its `service.json`.

### How the conversion works

For web tile zoom z the source level is z − 5 (zoom 10 to 15 use levels 5 to 10; the source is
then 1.09 times coarser than the web tile). For each web tile the tool takes the source tiles
under it plus four pixels around, and warps that block from the Dutch grid to web-mercator with
cubic smoothing (`rasterio.warp.reproject`). The result is saved as WebP, quality 80. Where the
source has no tile the web tile is transparent there.

### Where the old sheets lie

The tool puts every map where the source puts it; it does not move a sheet. Measured on the tiles
of the real run, against the water of today's map of the same source brought through the same
conversion (that one fits today's street lines within 0.1 m):

- 1965: within about 10 m at Dam square. Streets and canals line up with the city map of 1876.
- 1850: the sheet lies about 90 to 100 m too far east, at Dam square and about 2 km west of it.
  Streets do not line up with the city map of 1876. The offset is in the source: the three years
  have the same grid in their service descriptions and go through the same code. A second check
  on the source tiles as they came, without any conversion (the 1850 sheet against the water of
  the 1965 sheet in the same Dutch grid, at source levels 9 and 10): in four windows in the old
  centre the best fit lies 83 to 105 m east and at most 6 m north or south. By number the fit is
  weak (clear in one window only); drawn over the 1850 sheet, the canals of 1965 fall on the
  canals of 1850 only after that move. Source levels 7 to 10 of 1850 are the same picture at the
  same place, so the offset is the same at tile zoom 12 to 15. Outside the old centre it is not
  measured: too little of the 1850 water is still there in 1965 for an automatic fit.
- 1815: a map of a much smaller scale; the old city is a few hatched bands at zoom 15, too coarse
  to measure.

### Tests

    PYTHONPATH=data/tools/pylib python3 -B -m unittest discover -s pipeline/tools -p 'test_*.py'

They never use the network: a stand-in serves a hand-made map (squares of 200 m and three dots
near Dam square), and the tests check with their own arithmetic that the dots and the squares
come out on the right pixels.
