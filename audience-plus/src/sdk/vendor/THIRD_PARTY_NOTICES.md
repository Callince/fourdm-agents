# Vendored third-party code

| File | Package | Version | License |
|---|---|---|---|
| `src/sdk/vendor/rrweb-record.min.js` | [@rrweb/record](https://github.com/rrweb-io/rrweb) | 2.2.2 | MIT |
| `public/vendor/rrweb/rrweb-replay.min.js`, `rrweb-replay.min.css` | [@rrweb/replay](https://github.com/rrweb-io/rrweb) | 2.2.2 | MIT |

Copied unmodified from the npm packages' `dist/*.umd.min.cjs` (only the trailing source-map comment removed),
so the app needs no new npm dependency. Full license text: https://github.com/rrweb-io/rrweb/blob/master/LICENSE

To upgrade: `npm pack @rrweb/record@<v> @rrweb/replay@<v>`, copy the same files, update this table, and run
`scripts/experience-test.mts`.
