import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from '../src/core/config.mjs';
import { extractLiveWebCatalog } from '../src/core/web-extractor.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(here, '../src/core/web-catalog.generated.json');

const catalog = await extractLiveWebCatalog();
writeJsonAtomic(outPath, catalog);

const paths = new Set(catalog.endpoints.map((e) => e.path));
const checks = [
  '/web/book/bookmarklist',
  '/web/review/delete',
  '/web/book/addBookmark',
  '/web/cos/receive',
  '/web/shelf/removeFromShelf',
  '/mp/shelf/addToShelf',
];

console.log(
  JSON.stringify(
    {
      outPath,
      bundleEntry: catalog.bundleEntry,
      chunksScanned: catalog.chunksScanned,
      appDecodedCalls: catalog.appDecodedCalls,
      appStringArraySize: catalog.appStringArraySize,
      count: catalog.count,
      checks: Object.fromEntries(checks.map((p) => [p, paths.has(p)])),
    },
    null,
    2,
  ),
);
