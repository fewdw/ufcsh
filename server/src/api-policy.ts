import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";

const listRoutes = new Set([
  "/api/events", "/api/live", "/api/rankings", "/api/rankings/history", "/api/stats", "/api/search",
  "/api/officials", "/api/venues", "/api/locations", "/api/roster", "/api/news", "/api/awards", "/api/controversial",
]);
export function publicApi(path: string): boolean {
  return path === "/api/events/potential-matchups" || /^\/api\/fights\/potential-[a-z0-9-]{1,180}$/.test(path) || listRoutes.has(path) || /^\/api\/(events|fights|fighters|previews)\/[a-f0-9]{16}$/i.test(path)
    || /^\/api\/events\/[a-f0-9]{16}\/crew$/i.test(path)
    || /^\/api\/fighters\/[a-f0-9]{16}\/(stats|career-stats|opposition)$/i.test(path)
    || /^\/api\/fights\/([a-f0-9]{16}|potential-[a-z0-9-]{1,180})\/tape-history$/i.test(path)
    || /^\/api\/(judges|referees|venues|locations)\/[a-z0-9-]{1,80}$/.test(path);
}

/** Lists that change a few times a day at most: a reader is always answered
 *  from memory, and the first one past expiry triggers the rebuild. */
const slowRoutes = new Set(["/api/rankings", "/api/rankings/history", "/api/stats"]);

/** How long past its lifetime a copy is still served while a fresh one is
 *  built behind it. A reader is answered from memory unless nobody has asked
 *  for the page in this long; the next one gets the fresh copy. */
const DYNAMIC_STALE_MS = 10 * 60_000;
const LIST_STALE_MS = 60 * 60_000;

/** The request the Stats page opens with when the reader has changed nothing
 *  (`statsRequest` in client/src/statsDefaults.ts, checked by its test), warmed
 *  into the response cache with the other lists so no reader builds it cold. */
export const STATS_PAGE_OPENING = `/api/stats?${[
  "keepFullLists=1", "statsSince=all", "statsUntil=all", "minimumFights=3", "minimumSample=3", "limit=20",
  "boutType=all", "cardPosition=all", "scheduledRounds=all", "recordGroup=bouts", "boutsMode=total", "bonusKind=all",
  "bonusMetric=total", "winsMode=total", "winsByMethod=all", "winsByMetric=total", "winsPercentOf=allFights",
  "streakKind=wins", "streakByMethod=all", "streakWhen=longest", "titleWinMethod=all", "titleWinsMetric=total",
  "defenseScope=total", "titleDefenseMethod=all", "titleDefenseMetric=total", "championScope=ever",
  "championWinMethod=all", "championWinsMetric=total", "divisionWinMethod=all", "ageEnd=youngest",
  "lossesMode=total", "lossesByMethod=all", "lossesByMetric=total", "lossesPercentOf=allFights",
  "lossStreakMethod=all", "titleLossMethod=all", "titleLossesMetric=total", "failedDefenseMethod=all",
  "failedDefenseMetric=total", "divisionLossMethod=all", "finishMode=count", "finishDirection=given",
  "speedScope=average", "roundFinishMethod=finish", "roundFinishRound=all", "roundFinishMetric=total",
  "roundFinishPercentOf=allFights", "fightTimeOrder=shortest", "actionType=significantStrikes",
  "actionDirection=given", "actionMode=perFight", "actionBasis=scored", "actionMinimumAttempts=1",
  "contextMode=opposition", "oppositionScope=beaten", "oppositionSource=all", "oppositionWhen=atTime",
  "rematchMetric=rate", "returnWindow=quick", "bettingMode=underdog", "underdogMetric=wins", "favoriteMetric=rate",
  "fightsGroup=fights", "fightsMode=disputed", "controversyMeasure=closest", "fightsAction=total",
  "fastestMethod=finish", "judgesMode=agreement", "judgeLeaning=control", "refereesMode=finishRate",
  "officialsOrder=high", "recordOrder=high", "finishingOrder=high", "outputOrder=high", "contextOrder=high",
  "marketOrder=high",
].join("&")}`;

/** Cloudflare's own copy of a shared answer, sent as `Cloudflare-CDN-Cache-Control`:
 *  Cloudflare reads it and drops it, so browsers keep `Cache-Control` alone.
 *  Only answers that are the same for every reader carry it (the public API,
 *  built from the URL alone; page HTML; live odds; fans' summaries). A burst
 *  of readers is then answered at the edge, and one request in each lifetime
 *  reaches this server. `stale-if-error` keeps the last answer on screen
 *  through an origin hiccup. If Cloudflare ever ignored the header, its cache
 *  would fall back to `Cache-Control`, which never shares more than today. */
export const EDGE_CACHE_HEADER = "Cloudflare-CDN-Cache-Control";
export const EDGE = {
  /** Live and detail data, polled every few seconds on fight night. */
  live: "public, max-age=2, stale-while-revalidate=8, stale-if-error=600",
  /** Lists that change with a sync (events, search, officials, news). */
  list: "public, max-age=15, stale-while-revalidate=45, stale-if-error=86400",
  /** Lists that change a few times a day (rankings, stats). */
  slow: "public, max-age=30, stale-while-revalidate=300, stale-if-error=86400",
  /** Live odds: re-read every 2 s, polled every 3 s. */
  odds: "public, max-age=2, stale-while-revalidate=2, stale-if-error=30",
  /** Page HTML: its SEO lines and asset names. Old assets outlive a release.
   *  A fighter's, bout's or card's document states facts in those lines (a
   *  record, a result) that a link preview shows as they are, so a copy is
   *  served past its minute for ten more only. */
  page: "public, max-age=60, stale-while-revalidate=600, stale-if-error=86400",
  /** Page HTML that states nothing that changes (`fixedDocument` in seo.ts:
   *  the home page and the section pages). Cloudflare answers with a copy up
   *  to a day old at once and fetches the next behind it (measured: 0.14 s to
   *  the first byte against 0.5 s when it asks this server first), so only an
   *  address nobody near that reader opened all day waits on the origin. An
   *  old copy is safe to run: its scripts outlive a release by two weeks
   *  (`archiveAssets`), and "/" checks the card it names against the list. */
  shell: "public, max-age=60, stale-while-revalidate=86400, stale-if-error=86400",
};

export function cachePolicy(url: URL): { ttl: number; stale: number; control: string; edge: string } {
  // Personalized filter URLs remain browser-revalidated; the bounded origin cache
  // still shares identical studies. Keep CDN freshness inside the origin lifetime.
  const dynamic = url.pathname === "/api/live" || /^\/api\/(events|fights|fighters)(\/|$)/.test(url.pathname);
  const ttl = dynamic ? 5_000 : 60_000;
  const slow = slowRoutes.has(url.pathname);
  // The first list chooses the home card for the visit. Don't serve an
  // expired choice or live banner while a background refresh catches up.
  const current = url.pathname === "/api/events" || url.pathname === "/api/live";
  const stale = current ? 0 : slow ? 6 * 60 * 60_000 : dynamic ? DYNAMIC_STALE_MS : LIST_STALE_MS;
  if (url.pathname === "/api/rankings" || url.pathname === "/api/rankings/history") {
    // The browser keeps its copy for a minute and may show it for a day while
    // it revalidates, so a return visit paints the lists immediately.
    return { ttl, stale, edge: EDGE.slow, control: "public, max-age=60, s-maxage=30, stale-while-revalidate=86400" };
  }
  const shared = dynamic ? 2 : 0;
  return { ttl, stale, edge: dynamic ? EDGE.live : slow ? EDGE.slow : EDGE.list, control: shared
    ? `public, max-age=0, s-maxage=${shared}, must-revalidate`
    : "public, no-cache" };
}

export function canonicalApiKey(url: URL): string {
  const params = new URLSearchParams(url.searchParams);
  params.sort();
  return `${url.pathname}?${params}`;
}

let trustedList: string | undefined;
let trusted = new Set<string>();
/** Asked several times per request (limits, metrics, traffic): worked out once. */
const addresses = new WeakMap<IncomingMessage, string>();
/** Only trust an explicitly configured proxy, which must overwrite X-Real-IP. */
export function clientAddress(req: IncomingMessage): string {
  const known = addresses.get(req);
  if (known) return known;
  const list = process.env.TRUSTED_PROXY_IPS ?? "";
  if (list !== trustedList) {
    trustedList = list;
    trusted = new Set(list.split(",").map(value => value.trim()).filter(Boolean));
  }
  const peer = req.socket.remoteAddress ?? "unknown";
  const forwarded = req.headers["x-real-ip"];
  const address = trusted.has(peer) && typeof forwarded === "string" && isIP(forwarded) ? forwarded : peer;
  addresses.set(req, address);
  return address;
}

export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  private maxKeys: number;
  private now: () => number;
  private sweptAt = -Infinity;
  // Each visitor holds up to four keys (pages, images, app files, expensive queries).
  constructor(maxKeys = 250_000, now = Date.now) { this.maxKeys = maxKeys; this.now = now; }
  allow(key: string, capacity: number, perSecond: number): boolean {
    const now = this.now();
    const previous = this.buckets.get(key);
    if (!previous && this.buckets.size >= this.maxKeys) {
      // Idle entries age out, at most one full scan every few seconds so a full
      // table can't turn every new visitor into an O(n) sweep. Fail closed if
      // every tracked client is still active.
      if (now - this.sweptAt >= 5_000) {
        this.sweptAt = now;
        for (const [id, bucket] of this.buckets) if (now - bucket.at > 60_000) this.buckets.delete(id);
      }
      if (this.buckets.size >= this.maxKeys) return false;
    }
    const tokens = Math.min(capacity, (previous?.tokens ?? capacity) + (now - (previous?.at ?? now)) * perSecond / 1000);
    this.buckets.set(key, { tokens: tokens >= 1 ? tokens - 1 : tokens, at: now });
    return tokens >= 1;
  }
}
