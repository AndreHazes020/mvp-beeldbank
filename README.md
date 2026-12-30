# Photo map prototype: data pipeline

Work in progress. A command-line pipeline (TypeScript, Node 22) that gathers open historical images of
Amsterdam from public sources, gives each a place and a date, and writes the index a map application reads.

- `fetch` stages save raw answers in `data/raw/`, `normalize` stages turn each source into one record
  shape in `data/work/records/`, `geo` stages build street, address and building lookups, and `merge`,
  `index` and `measure` write `data/work/` and `data/out/`. Nothing under `data/` is committed.
- Every stage can be run on its own and run again: answers are kept on disk, a stopped run goes on where it was.
- Every request goes through `pipeline/src/lib/http.ts`: one request at a time per host, a pause per
  host, `Retry-After` honoured, and a short list of hosts that is never called. A file
  `data/work/http-gate/<host>.hold` keeps one more host untouched until the file is removed.

```
npm install
npm run pipeline -- list             # the stages there are
npm run pipeline -- <stage> [args]   # run one stage (stop it with Ctrl-C)
npm test                             # unit tests; they never use the network
npm run typecheck
```

The working name and the switches are in `settings.json`.
