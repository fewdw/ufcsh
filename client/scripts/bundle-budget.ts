// Count the shared shell and the extra modules preloaded on each opening
// route. Change a budget only with measurements in docs/performance.md.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const dist = new URL("../dist/", import.meta.url);
const html = readFileSync(new URL("index.html", dist), "utf8");
const files = [...new Set([...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1]))];
// A classic inline script runs only once every stylesheet above it has
// downloaded. The ones that start the page's requests (its data, its chunks)
// must therefore come first, or each first load waits on the CSS to begin them.
const stylesheet = html.search(/<link[^>]+rel="stylesheet"/);
const late = stylesheet === -1 ? [] : [...html.slice(stylesheet).matchAll(/<script(?![^>]*\btype=)[^>]*>/g)];
if (late.length) {
  console.error(`${late.length} inline script(s) follow the stylesheet in dist/index.html and wait for it: move them above everything the build adds to <head>.`);
  process.exit(1);
}

const match = /var chunks = (\{.*?\}), path = location\.pathname/.exec(html);
if (!match) throw new Error("Missing opening page chunk map");
const pages = JSON.parse(match[1]) as Record<string, string[]>;
const sizes = new Map<string, number>();
function check(name: string, limit: number, chunks: string[] = []) {
  const assets = new Set([...files, ...chunks.map(chunk => `assets/${chunk}.js`)]);
  let bytes = 0;
  for (const file of assets) {
    if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(new URL(file, dist)), { level: 9 }).length);
    bytes += sizes.get(file)!;
  }
  const kb = bytes / 1024;
  console.log(`${name}: ${assets.size} files, ${kb.toFixed(1)} KiB gzip (budget ${limit} KiB).`);
  if (kb > limit) process.exitCode = 1;
}

check("Shared shell", 185);
for (const required of ["EventsPage", "FightPage", "FighterPage"]) {
  if (!pages[required]?.length) throw new Error("Missing preload for " + required);
}
for (const [page, chunks] of Object.entries(pages)) {
  check(page, page === "FightPage" ? 255 : page === "FighterPage" ? 210 : page === "EventsPage" ? 200 : 185, chunks);
}
