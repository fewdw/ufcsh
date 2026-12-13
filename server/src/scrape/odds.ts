import * as cheerio from "cheerio";
import { fetchHtml } from "../http.ts";
import { cleanText, normName } from "../util.ts";
import { closingMeanPrice, consistentMoneyline, decodePriceHistory, meanPrices } from "../method-odds.ts";

const BASE = "https://www.bestfightodds.com";
const FIGHTER_SITEMAP = `${BASE}/sitemap-teams.xml`;
const EVENT_SITEMAP = `${BASE}/sitemap-events.xml`;

/** move is the source's latest line change for that book: "up" when the
 * number rose (e.g. +150 to +175), "down" when it fell. */
export type MethodOddsPrice = { bookmaker: string; line: string; move?: "up" | "down" };
/** meanKey addresses the source's closing mean-odds chart. It is only kept
 * while a quote has no priced book cell (sportsbooks that no longer exist are
 * not shown as columns on older boards) and is resolved before storage. */
export type MethodOddsQuote = { label: string; prices: MethodOddsPrice[]; meanKey?: number[] };
export type MethodOddsSide = {
  ko?: MethodOddsQuote;
  submission?: MethodOddsQuote;
  decision?: MethodOddsQuote;
};
export type ScrapedMethodOdds = {
  f1: MethodOddsSide;
  f2: MethodOddsSide;
  additional: MethodOddsQuote[];
  sourceUrl: string;
};

/** moneylineKeys address the source's mean moneyline chart per corner, used to
 * fill fights whose fighter pages never yielded a price. moneyline is each
 * book's current price per corner, as the board shows it. */
export type BoardMatchup = ScrapedMethodOdds & {
  moneylineKeys?: { f1: number[]; f2: number[] };
  moneyline?: { f1: MethodOddsPrice[]; f2: MethodOddsPrice[] };
  /** A prediction market's own read of the bout: each side's chance, the
   *  middle of its bid and ask, and contracts traded on both. */
  market?: { f1: number | null; f2: number | null; volume: number; tickers?: [string, string] };
};
export type EventMethodMatchup = BoardMatchup & { f1Name: string; f2Name: string };

export type ScrapedOdds = {
  f1: { open: string | null; close: string | null; history: string[] };
  f2: { open: string | null; close: string | null; history: string[] };
  sourceUrl: string;
};

type OddsMatchup = { f1_name: string; f2_name: string };

/** A fighter-page row is [open, range low, range high]. The close is the
 * middle of the range in win probability; the top is one book's best price. */
export function closingLine(values: string[]): string | null {
  return rangeMiddle(values.slice(values.length > 1 ? 1 : 0)) ?? (values.length ? values[values.length - 1] : null);
}

/** The middle, in win probability, of the lowest and highest of these prices:
 *  a fighter page's closing range, or every book's price on a board. */
export function rangeMiddle(values: string[]): string | null {
  const prices = values
    .map((value) => Number(value.replace(/[−–]/g, "-").replace(/[^0-9+\-]/g, "")))
    .filter((line) => Number.isFinite(line) && Math.abs(line) >= 100);
  if (!prices.length) return null;
  const probability = (line: number) => (line < 0 ? -line / (-line + 100) : 100 / (line + 100));
  const probabilities = prices.map(probability);
  const middle = (Math.min(...probabilities) + Math.max(...probabilities)) / 2;
  if (middle >= 0.5) {
    const line = Math.round((middle / (1 - middle)) * 100);
    return line === 100 ? "+100" : `-${line}`;
  }
  return `+${Math.round(((1 - middle) / middle) * 100)}`;
}

/**
 * Keep scraped prices attached to fighter identity when UFCStats changes which
 * corner a fighter occupies. That reorder commonly happens when a live result
 * puts the winner first, and it can finish while the odds request is in flight.
 */
export function alignScrapedOdds(
  odds: ScrapedOdds,
  requested: OddsMatchup,
  current: OddsMatchup,
): ScrapedOdds {
  const requestedF1 = normName(requested.f1_name);
  const requestedF2 = normName(requested.f2_name);
  const currentF1 = normName(current.f1_name);
  const currentF2 = normName(current.f2_name);
  if (requestedF1 === currentF1 && requestedF2 === currentF2) return odds;
  if (requestedF1 === currentF2 && requestedF2 === currentF1) {
    return { ...odds, f1: odds.f2, f2: odds.f1 };
  }
  throw new Error(`fight changed while odds were loading: ${requested.f1_name} vs ${requested.f2_name}`);
}

/**
 * Every name one fighter is known by, primary first. UFCStats files some
 * fighters by ring name ("Patricio Pitbull") where the odds source keeps the
 * legal one ("Patricio Freire"), so callers pass the verified career-record
 * name alongside. Every alias identifies the same person; none is fuzzy.
 */
export type FighterNames = string | string[];

function namesOf(names: FighterNames): string[] {
  const list = Array.isArray(names) ? names : [names];
  return list.filter((name, i) => name && list.findIndex((other) => normName(other) === normName(name)) === i);
}

type NameParts = { norm: string; compact: string; tokens: string[]; first: string; last: string };

function nameParts(name: string): NameParts {
  const norm = normName(name);
  const tokens = norm.split(" ").filter(Boolean);
  return {
    norm,
    compact: tokens.join(""),
    tokens,
    first: tokens[0] ?? "",
    last: tokens[tokens.length - 1] ?? "",
  };
}

function sameishToken(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

function matchesName(candidateName: string, target: NameParts): boolean {
  const c = nameParts(candidateName);
  for (const t of [target.norm, target.compact]) {
    for (const k of [c.norm, c.compact]) {
      if (t && k && (t.includes(k) || k.includes(t))) return true;
    }
  }
  if (c.tokens.length && target.tokens.length) {
    if (new Set(c.tokens).size === new Set([...c.tokens, ...target.tokens]).size) return true;
  }
  return !!(c.last && c.last === target.last && sameishToken(c.first, target.first));
}

function matchesLastName(candidateName: string, target: NameParts): boolean {
  const c = nameParts(candidateName);
  return !!(c.last && target.last && c.last === target.last);
}

let fighterIndexPromise: Promise<Map<string, string[]>> | null = null;
let eventIndexPromise: Promise<Map<string, string[]>> | null = null;
let eventIndexLoadedAt = 0;

async function loadFighterIndex(): Promise<Map<string, string[]>> {
  const xml = await fetchHtml(FIGHTER_SITEMAP, { timeoutMs: 90_000, retries: 1 });
  const index = new Map<string, string[]>();
  const urlPattern = /<loc>(https:\/\/www\.bestfightodds\.com\/fighters\/([^<]+))<\/loc>/gi;

  for (const match of xml.matchAll(urlPattern)) {
    const url = match[1];
    const slug = decodeURIComponent(match[2]);
    const profileName = slug.replace(/-\d+$/, "").replaceAll("-", " ");
    const key = normName(profileName);
    const urls = index.get(key) ?? [];
    if (!urls.includes(url)) urls.push(url);
    index.set(key, urls);
  }
  return index;
}

async function fighterIndex(): Promise<Map<string, string[]>> {
  if (!fighterIndexPromise) {
    fighterIndexPromise = loadFighterIndex().catch((err) => {
      fighterIndexPromise = null;
      throw err;
    });
  }
  return fighterIndexPromise;
}

/** The front page's upcoming boards by date ("October 3rd"), which reach it
 *  before the sitemap: a card split across two boards gets its second one late.
 *  The year is the one that puts the date nearest `today`. */
export function upcomingEventBoards(html: string, today = new Date()): [date: string, url: string][] {
  const boards: [string, string][] = [];
  for (const match of html.matchAll(/<a href="(\/events\/[^"]+)"><h1>[^<]*<\/h1><\/a><span class="table-header-date">([A-Za-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)</gi)) {
    const month = MONTHS3[match[2].toLowerCase()];
    if (!month) continue;
    const dates = [-1, 0, 1].map((shift) => `${today.getUTCFullYear() + shift}-${String(month).padStart(2, "0")}-${match[3].padStart(2, "0")}`);
    const nearest = dates.sort((a, b) => Math.abs(Date.parse(a) - today.getTime()) - Math.abs(Date.parse(b) - today.getTime()))[0];
    boards.push([nearest, `${BASE}${match[1]}`]);
  }
  return boards;
}

async function eventIndex(): Promise<Map<string, string[]>> {
  if (Date.now() - eventIndexLoadedAt > 60 * 60 * 1000) eventIndexPromise = null;
  if (!eventIndexPromise) {
    eventIndexLoadedAt = Date.now();
    const front = fetchHtml(`${BASE}/`, { timeoutMs: 60_000, retries: 1 }).catch(() => "");
    eventIndexPromise = fetchHtml(EVENT_SITEMAP, { timeoutMs: 90_000, retries: 1 })
      .then(async (xml) => {
        const index = new Map<string, string[]>();
        const add = (date: string, url: string) => {
          const urls = index.get(date) ?? [];
          if (!urls.includes(url)) urls.push(url);
          index.set(date, urls);
        };
        for (const match of xml.matchAll(/<url>\s*<loc>(https:\/\/www\.bestfightodds\.com\/events\/[^<]+)<\/loc>\s*<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>\s*<\/url>/gi)) {
          add(match[2], match[1]);
        }
        for (const [date, url] of upcomingEventBoards(await front)) add(date, url);
        return index;
      })
      .catch((err) => {
        eventIndexPromise = null;
        throw err;
      });
  }
  return eventIndexPromise;
}

/** Event candidates are date-indexed, then verified against both exact fighter
 * identities after download. A wrong same-day candidate can therefore only
 * produce no data, never attach another matchup's price. */
export async function findOddsEventPages(dateIso: string): Promise<string[]> {
  const events = await eventIndex();
  // BestFightOdds sometimes records the UTC finish date while UFCStats uses
  // the local card date. Exact fighter-pair verification remains the gate.
  const indexed = [dateIso, shiftDate(dateIso, -1), shiftDate(dateIso, 1)]
    .flatMap((date) => events.get(date) ?? []);
  // Other promotions share the date; UFC-named boards are tried first so the
  // caller can usually stop before downloading them.
  const isUfc = (url: string) => /\/events\/[^/]*ufc/i.test(url);
  indexed.sort((a, b) => Number(isUfc(b)) - Number(isUfc(a)));
  return [...new Set(indexed)];
}

async function findFighterPage(names: FighterNames): Promise<string | null> {
  return (await findFighterPages(names))[0] ?? null;
}

/** Profile pages for a fighter, best first. The source sometimes keeps one
 * person under several profiles ("Dooho Choi", "Doo Ho Choi"), and a bout is
 * listed on only one of them, so every alias contributes its own page. */
async function findFighterPages(names: FighterNames, { similar = false } = {}): Promise<string[]> {
  const aliases = namesOf(names);
  const pages: string[] = [];
  const add = (url: string | null | undefined) => { if (url && !pages.includes(url)) pages.push(url); };

  // The official sitemap gives us nearly every profile in one request. This
  // avoids a separate archive-search request for each fighter during backfill.
  try {
    const index = await fighterIndex();
    for (const name of aliases) {
      const indexed = index.get(normName(name));
      // Several profiles under one exact name are only safe to try where rows
      // are verified afterwards, like the duplicates below.
      if (indexed?.length === 1 || (similar && indexed)) indexed.forEach(add);
    }
    // The source keeps duplicate profiles for one person under near-identical
    // names ("c-j-vergara", "michar-oleksiejczuk", "elizeu-zaleski"). They are
    // only worth trying where a page row is then verified against both
    // fighters and the date, so callers opt in.
    if (similar) {
      const targets = aliases.map(nameParts);
      for (const [key, urls] of index) {
        if (pages.length >= 6) break;
        if (targets.some((target) => similarProfileName(nameParts(key), target))) urls.forEach(add);
      }
    }
  } catch {
    // Sitemap unavailable: the archive search remains a reliable fallback.
  }
  if (pages.length) return pages;

  for (const name of aliases) {
    const html = await fetchHtml(`${BASE}/search?query=${encodeURIComponent(name)}`, {
      retries: 0,
    });
    const $ = cheerio.load(html);
    const links = $("a[href^='/fighters/']").toArray();
    const target = nameParts(name);
    const exact = links.find((a) => normName(cleanText($(a).text())) === target.norm);
    const close = links.find((a) => matchesName(cleanText($(a).text()), target));
    // An unrelated first result ("Maicon Patricio" for "Patricio Pitbull") is
    // only trusted when it is the search's sole answer.
    const href = $(exact ?? close ?? (links.length === 1 ? links[0] : undefined)).attr("href");
    if (href) add(`${BASE}${href}`);
    if (exact || close) break;
  }
  return pages;
}

function similarProfileName(page: NameParts, target: NameParts): boolean {
  if (page.norm === target.norm || page.tokens.length < 2 || target.tokens.length < 2) return page.norm !== target.norm && page.compact === target.compact;
  if (page.compact === target.compact) return true;
  const [short, long] = page.tokens.length <= target.tokens.length ? [page.tokens, target.tokens] : [target.tokens, page.tokens];
  if (short[0] === long[0] && short.every((token) => long.includes(token))) return true;
  return page.tokens.length === target.tokens.length && page.last === target.last && page.last.length >= 4
    && page.first !== target.first && oneEditApart(page.first, target.first);
}

/** A cached profile URL is reused only while its slug still names the fighter. */
export function pageNamesFighter(url: string, names: FighterNames): boolean {
  const slug = decodeURIComponent(url.split("/").at(-1) ?? "").replace(/-\d+$/, "").replaceAll("-", " ");
  return namesOf(names).some((name) => {
    const target = nameParts(name);
    if (matchesName(slug, target)) return true;
    // Transliterations one letter apart ("luis-cane" for Luiz Cane).
    const page = nameParts(slug);
    return page.tokens.length === target.tokens.length && page.last === target.last
      && page.tokens.every((token, i) => token === target.tokens[i] || oneEditApart(token, target.tokens[i]));
  });
}

function oneEditApart(a: string, b: string): boolean {
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
}

function rowDateMatches(haystack: string, dateIso: string): boolean {
  const d = new Date(`${dateIso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return false;
  const short = d.toLocaleString("en-US", { month: "short" }).toLowerCase();
  const long = d.toLocaleString("en-US", { month: "long" }).toLowerCase();
  const day = d.getDate();
  const lower = haystack.toLowerCase();
  return lower.includes(`${short} ${day}`) || lower.includes(`${long} ${day}`);
}

function shiftDate(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const MONTHS3: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/** "Nov 22nd 2025" -> "2025-11-22" */
function parseRowDate(text: string): string {
  const m = text.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\s+(\d{4})/);
  if (!m) return "";
  const month = MONTHS3[m[1].toLowerCase()];
  if (!month) return "";
  return `${m[3]}-${String(month).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`;
}

export type OddsHistoryRow = {
  opponent: string;
  date: string;
  eventUrl: string | null;
  self: { open: string | null; close: string | null; history: string[] };
  opp: { open: string | null; close: string | null; history: string[] };
};

/**
 * Every bout on one fighter's BestFightOdds page. A single request covers a
 * fighter's whole career, which is far cheaper than one lookup per fight.
 */
export async function scrapeFighterOddsHistory(
  names: FighterNames,
  cachedUrl?: string | null,
): Promise<{ url: string; rows: OddsHistoryRow[] } | null> {
  // With no names the caller already knows the page (a stored source URL).
  const trusted = cachedUrl && (!namesOf(names).length || pageNamesFighter(cachedUrl, names));
  const url = (trusted ? cachedUrl : null) || (namesOf(names).length ? await findFighterPage(names) : null);
  if (!url) return null;

  const $ = cheerio.load(await fetchHtml(url, { retries: 0 }));
  const rows: OddsHistoryRow[] = [];

  const lines = (row: cheerio.Cheerio<any>) => {
    const values = row
      .find("td.moneyline span")
      .map((_: number, s: any) => cleanText($(s).text()))
      .get()
      .filter(Boolean);
    return { open: values[0] ?? null, close: closingLine(values), history: values };
  };

  for (const tr of $("tr.main-row").toArray()) {
    const selfRow = $(tr);
    const oppRow = selfRow.next("tr");
    if (!oppRow.length || !oppRow.find("th.oppcell").length) continue;

    const opponent = cleanText(oppRow.find("th.oppcell").first().text());
    const date = parseRowDate(`${selfRow.text()} ${oppRow.text()}`);
    const eventHref = selfRow.find("a[href^='/events/']").first().attr("href");
    // Some bouts stay filed under the source's undated "Future Events" page
    // even after they happen. They are kept with an empty date; the caller
    // decides whether the pairing alone identifies the bout.
    if (!opponent || (!date && !eventHref?.startsWith("/events/future-events"))) continue;

    rows.push({
      opponent,
      date,
      eventUrl: eventHref ? `${BASE}${eventHref}` : null,
      self: lines(selfRow),
      opp: lines(oppRow),
    });
  }

  return { url, rows };
}

function strictSameName(a: string, b: string): boolean {
  const left = normName(a);
  const right = normName(b);
  return Boolean(left && right) && (left === right || left.replaceAll(" ", "") === right.replaceAll(" ", ""));
}

function cleanBookmakerName(value: string): string {
  return cleanText(value).replace(/\$\d+.*$/i, "").replace(/Up to .*$/i, "").trim();
}

function sideFromMarketPrefix(prefix: string, f1Name: string, f2Name: string): "f1" | "f2" | null {
  const candidate = normName(prefix);
  const belongsTo = (name: string) => {
    const full = normName(name);
    return candidate === full || full.endsWith(` ${candidate}`);
  };
  const f1 = belongsTo(f1Name);
  const f2 = belongsTo(f2Name);
  return f1 === f2 ? null : f1 ? "f1" : "f2";
}

function dataKey($: cheerio.CheerioAPI, cell: any, length: number): number[] | null {
  try {
    const data = JSON.parse($(cell).attr("data-li") ?? "");
    return Array.isArray(data) && data.length === length && data.every(Number.isSafeInteger) ? data : null;
  } catch {
    return null;
  }
}

/** Prop cells are keyed [book, outcome, matchup, propType, fighter] and
 * moneyline cells [book, corner, matchup]. Only cells whose key agrees with the
 * expected market are kept, so a price can never be attached to another
 * matchup, method or corner. */
function pricesFromRow(
  $: cheerio.CheerioAPI,
  row: cheerio.Cheerio<any>,
  books: Map<number, string>,
  accepts: (key: number[]) => boolean,
  keyLength = 5,
): MethodOddsPrice[] {
  const prices: MethodOddsPrice[] = [];
  for (const cell of row.find("td[data-li]").toArray()) {
    const key = dataKey($, cell, keyLength);
    if (!key || !accepts(key.slice(1))) continue;
    const bookmaker = books.get(key[0]) ?? "";
    const line = cleanText($(cell).find("span").first().text()).replace(/[−–]/g, "-");
    // Reject decimal prices, n/a cells, malformed labels and unnamed columns.
    if (!bookmaker || !/^[+-]\d+$/.test(line) || !Number.isSafeInteger(Number(line)) || Math.abs(Number(line)) < 100) continue;
    if (prices.some((price) => price.bookmaker === bookmaker)) continue;
    const move = $(cell).find("span.aru").length ? "up" : $(cell).find("span.ard").length ? "down" : null;
    prices.push(move ? { bookmaker, line, move } : { bookmaker, line });
  }
  return prices;
}

/** The mean-odds chart button is keyed [outcome, matchup, propType, fighter]. */
function meanKeyFromRow($: cheerio.CheerioAPI, row: cheerio.Cheerio<any>, accepts: (key: number[]) => boolean): number[] | undefined {
  const cell = row.find("td.but-sip").first();
  if (!cell.length) return undefined;
  const key = dataKey($, cell, 4);
  return key && accepts(key) ? key : undefined;
}

/** Only markets the matchup card displays are kept. Everything else would cost
 * storage and, on older boards, one extra source request each. */
const ADDITIONAL_MARKET = /^(?:Over|Under) \d+½ rounds$|^Fight (?:goes|doesn't go) to decision$|^Fight ends in (?:TKO\/KO(?:\/DQ)?|submission) in round [1-5]$/i;
const ROUND_METHOD_MARKET = /^(.+) wins by (?:TKO\/KO|submission) in round [1-5]$/i;
const METHOD_MARKET = /^(.+) wins by (TKO\/KO|submission|decision)$/i;
const METHOD_TYPE = { ko: 8, submission: 9, decision: 11 } as const;

/** The matchup id on a bout's first row. BestFightOdds carried it on a
 *  `/cnadm/matchups/ID` link until October 2026 and on `th[data-admin-matchup]`
 *  since; the first corner's chart button or moneyline cells, keyed [1, id]
 *  and [book, 1, id], are the fallbacks. A blank or malformed value falls
 *  through. Prop and second-corner rows have none. */
export function boardMatchupId($: cheerio.CheerioAPI, row: cheerio.Cheerio<any>): number | null {
  if (!row.find("th a[href^='/fighters/']").length) return null;
  const valid = (value: string | undefined) => value != null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  const header = valid(row.find("th[data-admin-matchup]").first().attr("data-admin-matchup"))
    ?? valid(row.find("a[href^='/cnadm/matchups/']").first().attr("href")?.split("/").filter(Boolean).at(-1));
  if (header != null) return header;
  const chart = dataKey($, row.find("td.but-si").first(), 2);
  if (chart && chart[0] === 1) return chart[1];
  return firstCornerKeys($, row)[0]?.[2] ?? null;
}

/** A row's first-corner moneyline cells, keyed [book, 1, matchup]. */
function firstCornerKeys($: cheerio.CheerioAPI, row: cheerio.Cheerio<any>): number[][] {
  return row.find("td[data-li]").toArray().map((cell) => dataKey($, cell, 3)).filter((key): key is number[] => !!key && key[1] === 1);
}

/** A board in a shape this parser no longer reads. BestFightOdds changed its
 *  markup in October 2026 and both parsers read nothing, silently, for a month. */
export class BoardMarkupError extends Error {}

/** The rows of a board's odds table, or null when it has none. A board with no
 *  prices yet reads as empty. Throws when a priced first corner can't be tied
 *  to a fighter and bout, or a bout's first corner isn't followed by its
 *  second: reading the rest would quietly drop that bout. */
export function boardRows($: cheerio.CheerioAPI, sourceUrl: string): cheerio.Cheerio<any>[] | null {
  const table = $("table.odds-table").filter((_, element) => $(element).find("td").length > 0).first();
  if (!table.length) return null;
  const rows = table.find("tbody tr").toArray().map((row) => $(row));
  // A bout reads as two rows in a row, one per corner: the second has a
  // fighter, no bout of its own, and any moneyline cells keyed to this bout's
  // second corner. A price shown in a cell with no key can't be read at all.
  const secondCorner = (row: cheerio.Cheerio<any> | undefined, id: number) => !!row && row.find("th a[href^='/fighters/']").length > 0
    && boardMatchupId($, row) == null
    && row.find("td[data-li]").toArray().every((cell) => { const key = dataKey($, cell, 3); return !key || (key[1] === 2 && key[2] === id); });
  // Shown prices are keyed [book, corner, bout] or, on a prop, [book, outcome, bout, market, corner].
  const unkeyedPrice = (row: cheerio.Cheerio<any>) => row.find("td").toArray()
    .some((cell) => /^[+−–-]\d{3,}/.test(cleanText($(cell).text())) && !dataKey($, cell, 3) && !dataKey($, cell, 5));
  // A second corner's row belongs to the bout on the row above.
  const orphanSecond = (row: cheerio.Cheerio<any>, i: number) => row.find("th a[href^='/fighters/']").length > 0
    && row.find("td[data-li]").toArray().some((cell) => {
      const key = dataKey($, cell, 3);
      return !!key && key[1] === 2 && (i === 0 || boardMatchupId($, rows[i - 1]) !== key[2]);
    });
  const unreadable = rows.filter((row, i) => {
    const id = boardMatchupId($, row);
    return unkeyedPrice(row) || (id == null ? firstCornerKeys($, row).length > 0 || orphanSecond(row, i)
      : firstCornerKeys($, row).some((key) => key[2] !== id) || !secondCorner(rows[i + 1], id));
  }).length;
  if (unreadable) {
    throw new BoardMarkupError(`BestFightOdds board markup unrecognized: ${unreadable} priced ${unreadable === 1 ? "bout" : "bouts"} without both fighters or a matchup id (${sourceUrl})`);
  }
  return rows;
}

/** Parse one archived/current event board. The result remains in the source's
 * fighter order until methodOddsForFight verifies and aligns an exact pair. */
export function parseEventMethodOddsHtml(html: string, sourceUrl: string): EventMethodMatchup[] {
  const $ = cheerio.load(html);
  const table = $("table.odds-table").filter((_, element) => $(element).find("td").length > 0).first();
  const rows = boardRows($, sourceUrl);
  if (!rows) return [];

  const books = new Map<number, string>();
  table.find("thead th[data-b]").each((_, element) => {
    const id = Number($(element).attr("data-b"));
    const name = cleanBookmakerName($(element).text());
    if (Number.isInteger(id) && name) books.set(id, name);
  });

  const matchups: EventMethodMatchup[] = [];
  for (let i = 0; i < rows.length; i++) {
    const firstRow = rows[i];
    const matchupId = boardMatchupId($, firstRow);
    if (matchupId == null || i + 1 >= rows.length) continue;
    const secondRow = rows[i + 1];
    const f1Name = cleanText(firstRow.find("th a[href^='/fighters/']").last().text());
    const f2Name = cleanText(secondRow.find("th a[href^='/fighters/']").last().text());
    if (!f1Name || !f2Name) continue;

    const matchup: EventMethodMatchup = { f1Name, f2Name, f1: {}, f2: {}, additional: [], sourceUrl };
    const moneylineKey = (row: cheerio.Cheerio<any>, side: number) => {
      const key = dataKey($, row.find("td.but-si").first(), 2);
      return key && key[0] === side && key[1] === matchupId ? key : null;
    };
    const f1Moneyline = moneylineKey(firstRow, 1);
    const f2Moneyline = moneylineKey(secondRow, 2);
    if (f1Moneyline && f2Moneyline) matchup.moneylineKeys = { f1: f1Moneyline, f2: f2Moneyline };
    // Book cells are keyed [book, corner, matchup]; boardRows has checked both rows'.
    const moneylineAccepts = (side: number) => (key: number[]) => key[0] === side && key[1] === matchupId;
    const f1Prices = pricesFromRow($, firstRow, books, moneylineAccepts(1), 3);
    const f2Prices = pricesFromRow($, secondRow, books, moneylineAccepts(2), 3);
    if (f1Prices.length && f2Prices.length) matchup.moneyline = { f1: f1Prices, f2: f2Prices };
    const quoteFor = (row: cheerio.Cheerio<any>, label: string, accepts: (key: number[]) => boolean): MethodOddsQuote | null => {
      const prices = pricesFromRow($, row, books, accepts);
      if (prices.length) return { label, prices };
      const meanKey = meanKeyFromRow($, row, accepts);
      return meanKey ? { label, prices: [], meanKey } : null;
    };

    for (let j = i + 2; j < rows.length; j++) {
      const row = rows[j];
      if (boardMatchupId($, row) != null) break;
      // The source escapes its labels twice ("Over 3&amp;#189; rounds"), so the
      // text still holds the entity for ½ after parsing.
      const label = cleanText(row.find("th").first().text()).replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));

      const method = METHOD_MARKET.exec(label);
      if (method) {
        const side = sideFromMarketPrefix(method[1], f1Name, f2Name);
        const key = method[2].toLowerCase() === "tko/ko" ? "ko" : method[2].toLowerCase() as "submission" | "decision";
        if (!side) continue;
        const expected = [1, matchupId, METHOD_TYPE[key], side === "f1" ? 1 : 2];
        const quote = quoteFor(row, label, (k) => k.every((value, index) => value === expected[index]));
        if (quote) matchup[side][key] = quote;
        continue;
      }

      const roundMethod = ROUND_METHOD_MARKET.exec(label);
      if (!ADDITIONAL_MARKET.test(label) && !(roundMethod && sideFromMarketPrefix(roundMethod[1], f1Name, f2Name))) continue;
      const quote = quoteFor(row, label, (k) => (k[0] === 1 || k[0] === 2) && k[1] === matchupId);
      if (quote) matchup.additional.push(quote);
    }
    if (matchup.moneylineKeys || matchup.moneyline || Object.keys(matchup.f1).length || Object.keys(matchup.f2).length || matchup.additional.length) {
      matchups.push(matchup);
    }
  }
  return matchups;
}

/** Spelling variants of one person: "Cam Nelson"/"Cameron Nelson",
 * "Stan"/"Stanley", or a mononym the source prints twice. */
function variantSameName(a: string, b: string): boolean {
  if (strictSameName(a, b)) return true;
  const left = nameParts(a);
  const right = nameParts(b);
  if (left.tokens.length && new Set(left.tokens).size === new Set([...left.tokens, ...right.tokens]).size
    && new Set(right.tokens).size === new Set([...left.tokens, ...right.tokens]).size) return true;
  return left.tokens.length === 2 && right.tokens.length === 2 && left.last === right.last
    && left.first.length >= 3 && right.first.length >= 3 && sameishToken(left.first, right.first);
}

/**
 * The source's own typos and name forms, accepted only beside an exact
 * opponent: the same surname (one typo allowed: "Buzukia", "Stirling"), the
 * same first name with the surname shortened ("Muhammad Said"), or one name
 * containing the other ("Carlos Leal Miranda").
 */
function looseSameName(a: string, b: string): boolean {
  if (variantSameName(a, b)) return true;
  const left = nameParts(a);
  const right = nameParts(b);
  if (left.tokens.length < 2 || right.tokens.length < 2) return false;
  const [short, long] = left.tokens.length <= right.tokens.length ? [left.tokens, right.tokens] : [right.tokens, left.tokens];
  if (short[0] === long[0] && short.every((token) => long.includes(token))) return true;
  if (left.compact.length >= 8 && oneEditApart(left.compact, right.compact)) return true;
  if (left.first === right.first && (left.last.startsWith(right.last) || right.last.startsWith(left.last) || oneEditApart(left.last, right.last))) return true;
  // A different first name with the same surname is usually a different
  // person (Michel and Alex Pereira), so the initial has to agree too.
  const surname = left.last === right.last || (Math.min(left.last.length, right.last.length) >= 4 && oneEditApart(left.last, right.last));
  return surname && left.first[0] === right.first[0];
}

export function methodOddsForFight(
  matchups: EventMethodMatchup[],
  fighter1: FighterNames,
  fighter2: FighterNames,
): BoardMatchup | null {
  // Both names exact; failing that, one exact and the other a spelling
  // variant; failing that, one exact and the other a loose match. A fighter
  // appears once on a card, so the exact name pins the bout. Each fighter may
  // carry aliases; any one of them counts as that fighter.
  const strict = (a: string, names: FighterNames) => namesOf(names).some((name) => strictSameName(a, name));
  const variant = (a: string, names: FighterNames) => namesOf(names).some((name) => variantSameName(a, name));
  const loose = (a: string, names: FighterNames) => namesOf(names).some((name) => looseSameName(a, name));
  const tiers = [
    (a: string, b: string, first: FighterNames, second: FighterNames) => strict(a, first) && strict(b, second),
    (a: string, b: string, first: FighterNames, second: FighterNames) =>
      (strict(a, first) && variant(b, second)) || (variant(a, first) && strict(b, second)),
    (a: string, b: string, first: FighterNames, second: FighterNames) =>
      (strict(a, first) && loose(b, second)) || (loose(a, first) && strict(b, second)),
    // Neither name exact, but one a close variant ("Hayisaer Maheshate" for
    // Maheshate Hayisaer) beside the source's typo of the other ("Borschev").
    // A surname or first name alone never counts: Michel and Alex Pereira.
    (a: string, b: string, first: FighterNames, second: FighterNames) =>
      (variant(a, first) && loose(b, second)) || (loose(a, first) && variant(b, second)),
    // Both names carry one of the source's typos ("Elizeu Zaleski" beside
    // "Luigi Vandramini"). Each still has to agree on surname and initial, or
    // contain the other, so two unrelated fighters never pass together.
    (a: string, b: string, first: FighterNames, second: FighterNames) => loose(a, first) && loose(b, second),
  ];
  for (const pair of tiers) {
    const candidates = matchups.filter((m) => pair(m.f1Name, m.f2Name, fighter1, fighter2) || pair(m.f1Name, m.f2Name, fighter2, fighter1));
    if (!candidates.length) continue;
    // Duplicate matches are deliberately rejected; choosing one would make
    // identity assignment probabilistic.
    if (candidates.length !== 1) return null;
    const { f1Name, f2Name, ...found } = candidates[0];
    const aligned = pair(f1Name, f2Name, fighter1, fighter2);
    if (aligned === pair(f1Name, f2Name, fighter2, fighter1)) return null;
    if (aligned) return found;
    const moneylineKeys = found.moneylineKeys && { f1: found.moneylineKeys.f2, f2: found.moneylineKeys.f1 };
    const moneyline = found.moneyline && { f1: found.moneyline.f2, f2: found.moneyline.f1 };
    const market = found.market && {
      f1: found.market.f2, f2: found.market.f1, volume: found.market.volume,
      ...(found.market.tickers ? { tickers: [found.market.tickers[1], found.market.tickers[0]] as [string, string] } : {}),
    };
    return { ...found, f1: found.f2, f2: found.f1, moneylineKeys, moneyline, market };
  }
  return null;
}

const sportsbook = (price: MethodOddsPrice) => !/^(kalshi|polymarket)$/i.test(price.bookmaker);

/** A book must quote both fighters. Never build a line from two unrelated
 * one-sided offers, or from the exchanges mixed into the board. */
export function sportsbookPrices(moneyline: BoardMatchup["moneyline"]) {
  const paired = (one: MethodOddsPrice[], two: MethodOddsPrice[]) => one
    .filter(price => sportsbook(price) && two.some(other => other.bookmaker === price.bookmaker))
    .map(({ bookmaker, line }) => ({ bookmaker, line }));
  const { f1, f2 } = moneyline ?? { f1: [], f2: [] };
  return { f1: paired(f1, f2), f2: paired(f2, f1) };
}

/** Only offers visible now. Chart keys can outlive the last posted price. */
export function postedProps(odds: ScrapedMethodOdds): ScrapedMethodOdds {
  const posted = (quote: MethodOddsQuote) => {
    const prices = quote.prices.filter(sportsbook);
    return prices.length ? [{ label: quote.label, prices }] : [];
  };
  const side = (markets: MethodOddsSide) => Object.fromEntries(Object.entries(markets)
    .flatMap(([method, quote]) => posted(quote).map(price => [method, price])));
  return { sourceUrl: odds.sourceUrl, f1: side(odds.f1), f2: side(odds.f2), additional: odds.additional.flatMap(posted) };
}

/** Opening and closing mean moneyline for both corners, or null if the
 * source has no usable chart. Throws on network failure. */
export async function fetchMeanMoneyline(keys: { f1: number[]; f2: number[] }): Promise<{ f1: { open: string; close: string }; f2: { open: string; close: string } } | null> {
  const side = async ([outcome, matchup]: number[]) => {
    const encoded = await fetchHtml(`${BASE}/api/ggd?m=${matchup}&p=${outcome}`, { retries: 1 });
    try { return meanPrices(decodePriceHistory(encoded)); } catch { return null; }
  };
  const f1 = await side(keys.f1);
  const f2 = f1 ? await side(keys.f2) : null;
  return f1 && f2 && consistentMoneyline(f1.close, f2.close) ? { f1, f2 } : null;
}

export async function scrapeEventMethodOdds(sourceUrl: string): Promise<EventMethodMatchup[]> {
  return parseEventMethodOddsHtml(await fetchHtml(sourceUrl, { retries: 0 }), sourceUrl);
}

/** Resolve quotes that had no priced book cell to the source's closing mean
 * price, one chart request each. Unresolvable quotes are dropped. Throws on
 * network failure so the caller can retry the whole fight later. */
export async function resolveMeanPrices(
  odds: ScrapedMethodOdds,
  beforeRequest: () => Promise<void> = async () => {},
): Promise<ScrapedMethodOdds> {
  const resolve = async (quote: MethodOddsQuote | undefined): Promise<MethodOddsQuote | undefined> => {
    if (!quote) return undefined;
    if (!quote.meanKey) return quote.prices.length ? quote : undefined;
    const [outcome, matchup, type, fighter] = quote.meanKey;
    await beforeRequest();
    const encoded = await fetchHtml(`${BASE}/api/ggd?m=${matchup}&p=${outcome}&pt=${type}&tn=${fighter}`, { retries: 1 });
    let line: string | null = null;
    try { line = closingMeanPrice(decodePriceHistory(encoded)); } catch { /* malformed chart */ }
    return line ? { label: quote.label, prices: [{ bookmaker: "Mean", line }] } : undefined;
  };
  const resolved: ScrapedMethodOdds = { ...odds, f1: {}, f2: {}, additional: [] };
  for (const side of ["f1", "f2"] as const) {
    for (const method of ["ko", "submission", "decision"] as const) {
      const quote = await resolve(odds[side][method]);
      if (quote) resolved[side][method] = quote;
    }
  }
  for (const market of odds.additional) {
    const quote = await resolve(market);
    if (quote) resolved.additional.push(quote);
  }
  return resolved;
}

export async function scrapeOdds(
  fighter1: FighterNames,
  fighter2: FighterNames,
  dateIso: string,
  cachedPageUrl?: string | null,
): Promise<ScrapedOdds | null> {
  const targets1 = namesOf(fighter1).map(nameParts);
  const targets2 = namesOf(fighter2).map(nameParts);
  const matchesAny = (name: string, targets: NameParts[]) => targets.some((target) => matchesName(name, target));
  const matchesAnyLast = (name: string, targets: NameParts[]) => targets.some((target) => matchesLastName(name, target));
  const candidateDates = [dateIso, shiftDate(dateIso, -1), shiftDate(dateIso, 1)];

  // The page that last held this bout goes first. If it no longer lists the
  // bout (a stale or wrong profile), every alias's profile is tried instead.
  const tried = new Set<string>();
  // A page or search that fails to load is not a page without the bout. When
  // nothing could be read at all, the source is down and the caller must not
  // record a completed look.
  let readPages = 0;
  let failures = 0;
  // An undated row is kept until every page has been looked through: another
  // page may hold the bout filed under its card.
  let undatedFallback: ScrapedOdds | null = null;
  const tryPages = async (pages: string[]) => {
    for (const pageUrl of pages) {
      if (tried.has(pageUrl)) continue;
      tried.add(pageUrl);
      const found = await scrapeOddsPage(pageUrl);
      if (found && !undatedRows.has(found)) return found;
      if (found) undatedFallback ??= found;
    }
    return null;
  };
  const undatedRows = new WeakSet<ScrapedOdds>();
  if (cachedPageUrl) {
    const found = await tryPages([cachedPageUrl]);
    if (found) return found;
  }
  for (const names of [fighter1, fighter2]) {
    let pages: string[] = [];
    try {
      // Duplicate profiles only for bouts already fought: an upcoming bout is
      // re-checked every few hours, and its line lives on the current profile.
      pages = await findFighterPages(names, { similar: dateIso < new Date().toISOString().slice(0, 10) });
    } catch {
      // search failed for this fighter; try the other
      failures++;
    }
    const found = await tryPages(pages);
    if (found) return found;
  }
  if (undatedFallback) return undatedFallback;
  if (!readPages && failures) throw new Error("odds source unreachable");
  return null;

  async function scrapeOddsPage(pageUrl: string): Promise<ScrapedOdds | null> {
    let $: cheerio.CheerioAPI;
    try {
      $ = cheerio.load(await fetchHtml(pageUrl, { retries: 0 }));
    } catch {
      failures++;
      return null;
    }
    readPages++;

    // A bout moved to a later card stays filed under the event it was first
    // booked on. Such a row is kept aside and used only when no row matches
    // the date, both full names match, and it is the page's only such row.
    const moved: ScrapedOdds[] = [];
    // A booked bout often sits on the undated "Future Events" page for weeks
    // before the source files it under its card, and a rematch's line
    // sometimes stays there beside the dated first meeting. Used when nothing
    // dated matches and it is the pair's only undated row.
    const undated: ScrapedOdds[] = [];
    for (const tr of $("tr.main-row").toArray()) {
      const row1 = $(tr);
      const row2 = row1.next("tr");
      if (!row2.length) continue;
      const opp1 = row1.find("th.oppcell").first();
      const opp2 = row2.find("th.oppcell").first();
      if (!opp1.length || !opp2.length) continue;

      const name1 = cleanText(opp1.text());
      const name2 = cleanText(opp2.text());
      const extract = (row: cheerio.Cheerio<any>) => {
        const values = row
          .find("td.moneyline span")
          .map((_: number, s: any) => cleanText($(s).text()))
          .get()
          .filter(Boolean);
        return { open: values[0] ?? null, close: closingLine(values), history: values };
      };

      let has1 = matchesAny(name1, targets1) || matchesAny(name2, targets1);
      let has2 = matchesAny(name1, targets2) || matchesAny(name2, targets2);
      if (!has1 || !has2) {
        has1 = has1 || matchesAnyLast(name1, targets1) || matchesAnyLast(name2, targets1);
        has2 = has2 || matchesAnyLast(name1, targets2) || matchesAnyLast(name2, targets2);
      }
      if (!has1 || !has2) continue;

      const rowText = `${row1.text()} ${row2.text()}`;
      const odds1 = extract(row1);
      const odds2 = extract(row2);
      // Rows are (opponent-name, line) pairs; map each row back to our fighters.
      // A full-name match decides the corner before a surname-only one does.
      const row1IsF1 = matchesAny(name1, targets1) || matchesAny(name2, targets2)
        || (!matchesAny(name1, targets2) && !matchesAny(name2, targets1) && matchesAnyLast(name1, targets1));
      const found = {
        f1: row1IsF1 ? odds1 : odds2,
        f2: row1IsF1 ? odds2 : odds1,
        sourceUrl: pageUrl,
      };
      if (candidateDates.some((d) => rowDateMatches(rowText, d))) return found;

      const rowDate = parseRowDate(rowText);
      const fullPair = (matchesAny(name1, targets1) && matchesAny(name2, targets2))
        || (matchesAny(name1, targets2) && matchesAny(name2, targets1));
      if (fullPair && rowDate && Math.abs(Date.parse(rowDate) - Date.parse(dateIso)) <= 14 * 86_400_000) moved.push(found);
      if (fullPair && !rowDate && row1.find("a[href^='/events/future-events']").length) undated.push(found);
    }
    if (moved.length === 1) return moved[0];
    if (moved.length === 0 && undated.length === 1) {
      undatedRows.add(undated[0]);
      return undated[0];
    }
    return null;
  }
}
