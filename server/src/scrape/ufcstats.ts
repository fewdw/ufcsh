import * as cheerio from "cheerio";
import type { Cheerio, CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import { getMeta, setMeta } from "../db.ts";
import { fetchHtml, HttpRateLimitError } from "../http.ts";
import { cleanText, idFromUrl, normName, toIsoDate } from "../util.ts";

const BASE = "https://www.ufcstats.com";

/** When UFCStats began refusing this server, kept across restarts for Admin
 *  (`sync-status.ts`). Only a good read of the events list, due every ten
 *  minutes, clears it (`syncEventsList`): any page at all could be one more
 *  check we don't recognise. */
export const UFCSTATS_REFUSED = "ufcstats_refused_at";

function fetchPage(path: string, options?: { timeoutMs?: number; retries?: number }): Promise<string> {
  return fetchHtml(`${BASE}${path}`, options).catch((err) => {
    if (err instanceof HttpRateLimitError && err.blocked && !getMeta(UFCSTATS_REFUSED)) setMeta(UFCSTATS_REFUSED, String(err.blocked.since));
    throw err;
  });
}

export type ScrapedEvent = { id: string; name: string; date: string; location: string };

export async function scrapeEventsList(): Promise<ScrapedEvent[]> {
  const byId = new Map<string, ScrapedEvent>();
  for (const kind of ["upcoming", "completed"]) {
    const html = await fetchPage(`/statistics/events/${kind}?page=all`);
    const $ = cheerio.load(html);
    $("tr").each((_, tr) => {
      const link = $(tr).find("a[href*='event-details']").first();
      const id = idFromUrl(link.attr("href"), "event-details");
      if (!id) return;
      const date = toIsoDate($(tr).find("span.b-statistics__date").text());
      if (!date) return;
      const cols = $(tr).find("td");
      byId.set(id, {
        id,
        name: cleanText(link.text()),
        date,
        location: cleanText(cols.eq(1).text()),
      });
    });
  }
  if (byId.size === 0) throw new Error("events list scrape returned nothing");
  return [...byId.values()];
}

function twoTexts($: CheerioAPI, cell: Cheerio<AnyNode>): [string, string] {
  const values = cell
    .find("p")
    .map((_, p) => cleanText($(p).text()))
    .get()
    .filter(Boolean);
  return [values[0] ?? "", values[1] ?? ""];
}

function statValue(v: string): string | null {
  const c = cleanText(v);
  return c && c.toLowerCase() !== "view matchup" ? c : null;
}

export type ScrapedFight = {
  id: string;
  ord: number;
  weightClass: string;
  titleFight: boolean;
  f1: { id: string; name: string; outcome: string | null; kd: string | null; str: string | null; td: string | null; sub: string | null };
  f2: { id: string; name: string; outcome: string | null; kd: string | null; str: string | null; td: string | null; sub: string | null };
  method: string | null;
  methodDetails: string | null;
  round: string | null;
  time: string | null;
  bonuses: FightBonuses;
};

export type ScrapedEventDetail = {
  id: string;
  name: string;
  date: string;
  location: string;
  fights: ScrapedFight[];
};

export async function scrapeEventDetail(eventId: string, options?: { timeoutMs?: number; retries?: number }): Promise<ScrapedEventDetail> {
  const html = await fetchPage(`/event-details/${eventId}`, options);
  const $ = cheerio.load(html);

  let date = "";
  let location = "";
  $(".b-list__box-list-item").each((_, el) => {
    const text = cleanText($(el).text());
    if (text.toLowerCase().startsWith("date:")) date = toIsoDate(text.slice(5));
    if (text.toLowerCase().startsWith("location:")) location = cleanText(text.slice(9));
  });

  const fights: ScrapedFight[] = [];
  // Every bout row links its fight page and both fighters'; one that doesn't
  // is a page in a shape we can't read, and a card read without that bout, or
  // with a corner blank, would drop it.
  let unreadable = 0;
  // A row is a bout's when it links a fighter or its fight page: one carrying
  // only the fight link is a damaged bout row, not something else.
  $("tr").filter((_, tr) => $(tr).is(".js-fight-details-click, .b-fight-details__table-body .row-clickable, [data-link*='fight-details/'], [data-href*='fight-details/']")
    || $(tr).find("a[href*='fighter-details'], a[href*='fight-details']").length > 0).each((ord, tr) => {
    const row = $(tr);
    const cols = row.find("td");
    const fightId = idFromUrl(row.attr("data-href"), "fight-details") || idFromUrl(row.attr("data-link"), "fight-details");
    const fighters = cols.eq(1).find("a[href*='fighter-details']").toArray().map((a) => idFromUrl($(a).attr("href"), "fighter-details")).filter(Boolean);
    if (!fightId || fighters.length !== 2) {
      unreadable++;
      return;
    }

    const nameLinks = cols.eq(1).find("a[href*='fighter-details']");
    const [name1, name2] = twoTexts($, cols.eq(1));
    const [rawOutcome1, rawOutcome2] = twoTexts($, cols.eq(0)).map((v) => v.toLowerCase()) as [string, string];
    const valid = new Set(["win", "loss", "draw", "nc"]);
    let outcome1: string | null = valid.has(rawOutcome1) ? rawOutcome1 : null;
    let outcome2: string | null = valid.has(rawOutcome2) ? rawOutcome2 : null;
    if (outcome1 === "win" && !outcome2) outcome2 = "loss";
    if (outcome2 === "win" && !outcome1) outcome1 = "loss";
    // A single result cell ("win"/"draw"/"nc") describes the whole bout on ufcstats.
    if (outcome1 === "draw" || outcome1 === "nc") outcome2 = outcome1;

    const roundText = cleanText(cols.eq(8).text());
    const timeText = cleanText(cols.eq(9).text());
    const [method, methodDetails] = twoTexts($, cols.eq(7));
    const isDone =
      outcome1 !== null || /^\d+$/.test(roundText) || /^\d{1,2}:\d{2}$/.test(timeText);

    const [kd1, kd2] = twoTexts($, cols.eq(2));
    const [str1, str2] = twoTexts($, cols.eq(3));
    const [td1, td2] = twoTexts($, cols.eq(4));
    const [sub1, sub2] = twoTexts($, cols.eq(5));

    fights.push({
      id: fightId,
      ord,
      weightClass: cleanText(cols.eq(6).find("p").first().text()) || cleanText(cols.eq(6).text()),
      ...fightIcons(cols.eq(6)),
      f1: {
        id: idFromUrl(nameLinks.eq(0).attr("href"), "fighter-details"),
        name: name1,
        outcome: isDone ? outcome1 : null,
        kd: isDone ? statValue(kd1) : null,
        str: isDone ? statValue(str1) : null,
        td: isDone ? statValue(td1) : null,
        sub: isDone ? statValue(sub1) : null,
      },
      f2: {
        id: idFromUrl(nameLinks.eq(1).attr("href"), "fighter-details"),
        name: name2,
        outcome: isDone ? outcome2 : null,
        kd: isDone ? statValue(kd2) : null,
        str: isDone ? statValue(str2) : null,
        td: isDone ? statValue(td2) : null,
        sub: isDone ? statValue(sub2) : null,
      },
      method: isDone ? cleanText(method) || null : null,
      methodDetails: isDone ? cleanText(methodDetails) || null : null,
      round: isDone ? roundText || null : null,
      time: isDone ? timeText || null : null,
    });
  });
  if (unreadable) throw new Error(`Incomplete event page (${unreadable} bout ${unreadable === 1 ? "row" : "rows"} without a fight link or both fighters); keeping the last good card`);

  return {
    id: eventId,
    name: cleanText($(".b-content__title-highlight").text()) || cleanText($(".b-content__title").text()),
    date,
    location,
    fights,
  };
}

export type ScrapedFighter = {
  id: string;
  name: string;
  nickname: string;
  height: string;
  weight: string;
  reach: string;
  stance: string;
  wins: number;
  losses: number;
  draws: number;
  belt: boolean;
};

export async function scrapeRosterPage(char: string): Promise<ScrapedFighter[]> {
  const html = await fetchPage(`/statistics/fighters?char=${char}&page=all`);
  const $ = cheerio.load(html);
  const fighters: ScrapedFighter[] = [];
  $("table tbody tr").each((_, tr) => {
    const cols = $(tr).find("td");
    if (cols.length < 10) return;
    const id = idFromUrl(cols.eq(0).find("a").attr("href"), "fighter-details");
    if (!id) return;
    const first = cleanText(cols.eq(0).text());
    const last = cleanText(cols.eq(1).text());
    const clean = (i: number) => {
      const v = cleanText(cols.eq(i).text());
      return v === "--" ? "" : v;
    };
    fighters.push({
      id,
      name: cleanText(`${first} ${last}`),
      nickname: clean(2),
      height: clean(3),
      weight: clean(4),
      reach: clean(5),
      stance: clean(6),
      wins: Number(cleanText(cols.eq(7).text())) || 0,
      losses: Number(cleanText(cols.eq(8).text())) || 0,
      draws: Number(cleanText(cols.eq(9).text())) || 0,
      belt: cols.eq(10).find("img").length > 0,
    });
  });
  return fighters;
}

/** Birth dates live only on the individual UFCStats fighter page, not its roster feed. */
export async function scrapeFighterBirthDate(id: string): Promise<string> {
  const html = await fetchPage(`/fighter-details/${encodeURIComponent(id)}`);
  const $ = cheerio.load(html);
  // Every fighter page has the line, "DOB: --" when unknown.
  if (!/DOB:/i.test($.root().text())) throw new Error("Incomplete fighter page; keeping the last good birth date");
  let birthDate = "";
  $("li.b-list__box-list-item").each((_, item) => {
    const text = cleanText($(item).text());
    const match = text.match(/^DOB:\s*(.+)$/i);
    if (match) birthDate = toIsoDate(match[1]);
  });
  return birthDate;
}

export type ComparisonBlock = { labels: string[]; f1: string[]; f2: string[] };
/** Same columns as the matching ComparisonBlock, one entry per round fought. */
export type RoundBlock = { labels: string[]; rounds: { f1: string[]; f2: string[] }[] };

/** perfKind names the performance award: before 2014 the promotion gave
 * Knockout and Submission of the Night in place of Performance of the Night. */
export type FightBonuses = { perf: boolean; perfKind?: "perf" | "ko" | "sub"; fotn: boolean };

/** UFCStats labels its icons and fingerprints the filenames (perf.<hash>.png).
 * Older pages have plain filenames and sometimes no alt text. */
function fightIcons(el: Cheerio<AnyNode>): { titleFight: boolean; bonuses: FightBonuses } {
  const icons = new Set<string>();
  for (const { attribs } of el.find("img").toArray()) {
    const label = attribs.alt?.trim().toLowerCase();
    const file = /(?:^|\/)(belt|perf|ko|sub|fight)(?:\.[a-f0-9]+)?\.png(?:[?#]|$)/i.exec(attribs.src ?? "");
    if (label) icons.add(label === "title fight" ? "belt" : label);
    if (file) icons.add(file[1].toLowerCase());
  }
  const perfKind = (["perf", "ko", "sub"] as const).find(kind => icons.has(kind));
  return {
    titleFight: icons.has("belt"),
    bonuses: { perf: !!perfKind, ...(perfKind ? { perfKind } : {}), fotn: icons.has("fight") },
  };
}

export type FightDetail = {
  type: "past" | "future";
  bonuses: FightBonuses;
  /** Which belt is on the line, when one is. */
  titleBout?: "title" | "interim" | "tuf" | "tournament";
  // past fights
  methodInfo?: Record<string, string>;
  /** Scores normalised to f1/f2 order — see the note in scrapeFightDetail. */
  judges?: { judge: string; f1Score: number; f2Score: number }[];
  detailsText?: string;
  totals?: ComparisonBlock;
  sigStrikes?: ComparisonBlock;
  totalsRounds?: RoundBlock;
  sigStrikesRounds?: RoundBlock;
  // future fights
  taleOfTape?: { label: string; f1: string; f2: string }[];
  recentFights?: { f1: string[]; f2: string[] };
};

/** The same detail told from the other corner, for when the event page swaps
 * the fighters (it lists a winner first). */
export function swapDetailCorners(detail: FightDetail): FightDetail {
  const flip = <T extends { f1: unknown; f2: unknown }>(pair: T): T => ({ ...pair, f1: pair.f2, f2: pair.f1 });
  return {
    ...detail,
    ...(detail.judges ? { judges: detail.judges.map(card => ({ ...card, f1Score: card.f2Score, f2Score: card.f1Score })) } : {}),
    ...(detail.totals ? { totals: flip(detail.totals) } : {}),
    ...(detail.sigStrikes ? { sigStrikes: flip(detail.sigStrikes) } : {}),
    ...(detail.totalsRounds ? { totalsRounds: { ...detail.totalsRounds, rounds: detail.totalsRounds.rounds.map(flip) } } : {}),
    ...(detail.sigStrikesRounds ? { sigStrikesRounds: { ...detail.sigStrikesRounds, rounds: detail.sigStrikesRounds.rounds.map(flip) } } : {}),
    ...(detail.taleOfTape ? { taleOfTape: detail.taleOfTape.map(flip) } : {}),
    ...(detail.recentFights ? { recentFights: flip(detail.recentFights) } : {}),
  };
}

/**
 * Split one stat row into the two fighters' values, dropping the name column.
 * `swap` is set when the fight-details page lists the fighters in the opposite
 * order to the event page — see `pageOrderIsSwapped`.
 */
function parseStatRow($: CheerioAPI, row: Cheerio<AnyNode>, swap: boolean): { f1: string[]; f2: string[] } {
  const f1: string[] = [];
  const f2: string[] = [];
  row.find("td").each((i, td) => {
    if (i === 0) return;
    const values = $(td)
      .find("p")
      .map((_, p) => cleanText($(p).text()))
      .get();
    f1.push(values[swap ? 1 : 0] ?? "");
    f2.push(values[swap ? 0 : 1] ?? "");
  });
  return { f1, f2 };
}

function parseComparisonTable(
  $: CheerioAPI,
  table: Cheerio<AnyNode>,
  swap: boolean,
): ComparisonBlock | undefined {
  const labels = table
    .find("thead")
    .first()
    .find("th")
    .map((_, th) => cleanText($(th).text()))
    .get();
  const row = table.find("tbody tr").first();
  if (!row.length || labels.length < 2) return undefined;
  return { labels: labels.slice(1), ...parseStatRow($, row, swap) };
}

/**
 * The per-round tables repeat the overall table's columns, one `tbody tr` per
 * round (round numbers live in interleaved `thead`s, so DOM order is R1..Rn).
 * Labels come from the overall block because ufcstats mislabels the round
 * header — it prints "Td %" twice instead of "Td" then "Td %".
 */
function parseRoundTable(
  $: CheerioAPI,
  table: Cheerio<AnyNode>,
  labels: string[],
  swap: boolean,
): RoundBlock | undefined {
  const rounds = table
    .find("tbody tr")
    .map((_, tr) => parseStatRow($, $(tr), swap))
    .get()
    .filter((round) => round.f1.length > 0);
  return rounds.length ? { labels, rounds } : undefined;
}

/** Who the caller calls f1 and f2 — i.e. the order used on the event page. */
export type FightOrder = { f1Id: string; f2Id: string; f1Name: string; f2Name: string };

/** Detail-page tables follow the bout's original order, not the event page's
 * winner-first order, so match fighters by header id, then by table name. */
function pageOrderIsSwapped($: CheerioAPI, order: FightOrder | undefined): boolean {
  if (!order) return false;
  const ids = $("a.b-fight-details__person-link")
    .map((_, a) => idFromUrl($(a).attr("href"), "fighter-details"))
    .get()
    .filter(Boolean);
  if (ids.length === 2 && order.f1Id && order.f2Id) {
    if (ids[0] === order.f1Id) return false;
    if (ids[0] === order.f2Id) return true;
  }
  const names = $("h3.b-fight-details__person-name")
    .map((_, h) => normName($(h).text()))
    .get()
    .filter(Boolean);
  if (names.length === 2) {
    if (names[0] === normName(order.f1Name)) return false;
    if (names[0] === normName(order.f2Name)) return true;
  }
  return false;
}

export async function scrapeFightDetail(fightId: string, order?: FightOrder, options?: { timeoutMs?: number; retries?: number }): Promise<FightDetail> {
  const html = await fetchPage(`/fight-details/${fightId}`, options);
  const $ = cheerio.load(html);
  const swap = pageOrderIsSwapped($, order);

  const titleEl = $("i.b-fight-details__fight-title");
  const { bonuses } = fightIcons(titleEl);
  // "UFC Interim Heavyweight Title Bout" vs "UFC Flyweight Title Bout" vs
  // "Lightweight Bout". The original UFC 5–9 championship was labelled a
  // "Superfight" rather than a title bout. This is the only place the interim
  // belt is named — the event page shows the same plain belt icon for both.
  const titleText = cleanText(titleEl.text());
  const titleBout: FightDetail["titleBout"] = /title bout|\bsuperfight\b/i.test(titleText)
    ? /\btuf\b/i.test(titleText)
      ? "tuf"
      : /\btournament\b/i.test(titleText)
        ? "tournament"
        : /\binterim\b/i.test(titleText)
      ? "interim"
      : "title"
    : undefined;

  const previewRows = $("tr.b-fight-details__table-row-preview");
  if (previewRows.length > 0) {
    const taleOfTape: { label: string; f1: string; f2: string }[] = [];
    const recentFights = { f1: [] as string[], f2: [] as string[] };
    previewRows.each((_, tr) => {
      const cols = $(tr).find("td");
      if (cols.length !== 3) return;
      const label = cleanText(cols.eq(0).text());
      const v1 = cleanText(cols.eq(swap ? 2 : 1).text());
      const v2 = cleanText(cols.eq(swap ? 1 : 2).text());
      if (label) taleOfTape.push({ label, f1: v1, f2: v2 });
      else {
        if (v1) recentFights.f1.push(v1);
        if (v2) recentFights.f2.push(v2);
      }
    });
    return { type: "future", bonuses, titleBout, taleOfTape, recentFights };
  }

  if (!$(".b-fight-details__person").length || !$("p.b-fight-details__text").length) throw new Error("Incomplete fight page; keeping the last good detail");
  const detail: FightDetail = { type: "past", bonuses, titleBout };

  const textBlocks = $("p.b-fight-details__text");
  const methodInfo: Record<string, string> = {};
  textBlocks
    .eq(0)
    .find("i.b-fight-details__text-item, i.b-fight-details__text-item_first")
    .each((_, el) => {
      const text = cleanText($(el).text());
      const idx = text.indexOf(":");
      if (idx > 0) methodInfo[cleanText(text.slice(0, idx))] = cleanText(text.slice(idx + 1));
    });
  if (Object.keys(methodInfo).length) detail.methodInfo = methodInfo;

  if (textBlocks.length > 1) {
    // Scorecards read "<loser> - <winner>" whatever the page order, and the
    // event page lists the winner first, so the second number is f1. Draws and
    // no-contests keep the event's order.
    const judges: { judge: string; f1Score: number; f2Score: number }[] = [];
    textBlocks
      .eq(1)
      .find("i.b-fight-details__text-item")
      .each((_, el) => {
        const span = $(el).find("span").first();
        if (!span.length) return;
        // Cards from about 2008–2018 are printed with an empty name span. The
        // scores are still the panel's; the judge is simply unknown, kept as "".
        const judge = cleanText(span.text());
        const score = cleanText($(el).text().replace(span.text(), "")).replace(/\.$/, "");
        const pair = score.match(/^(\d+)\s*-\s*(\d+)$/);
        if (pair) judges.push({ judge, f1Score: Number(pair[2]), f2Score: Number(pair[1]) });
      });
    if (judges.length) detail.judges = judges;
    else {
      const raw = cleanText(textBlocks.eq(1).text()).replace(/^Details:\s*/i, "");
      if (raw) detail.detailsText = raw;
    }
  }

  // Four tables: totals, totals per round, significant strikes, sig. str. per round.
  const tables = $("table").toArray();
  if (tables[0]) detail.totals = parseComparisonTable($, $(tables[0]), swap);
  if (tables[2]) detail.sigStrikes = parseComparisonTable($, $(tables[2]), swap);
  if (tables[1] && detail.totals) {
    detail.totalsRounds = parseRoundTable($, $(tables[1]), detail.totals.labels, swap);
  }
  if (tables[3] && detail.sigStrikes) {
    detail.sigStrikesRounds = parseRoundTable($, $(tables[3]), detail.sigStrikes.labels, swap);
  }

  return detail;
}
