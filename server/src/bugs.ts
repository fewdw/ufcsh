import { crewGaps, eventBroadcast, syncCrewFeed, type CrewEvent } from "./event-crew.ts";
import { completedScorecardRounds, parseCommunityScorecard } from "./community-scorecards.ts";
import { fightIsComplete, fightIsUnderway } from "./live-state.ts";
import { potentialMatchups, syncPotentialMatchups } from "./potential-matchups.ts";
import { db, getMeta, setMeta } from "./db.ts";
import { unmatchedBouts } from "./odds-unmatched.ts";
import { comingOddsFreshness } from "./sync-status.ts";
import { confirmedTitleResults, missingCurrentRankingHistory, relinkRankingHistory } from "./ranking-history.ts";
import { validateFightActions } from "./action-stats.ts";
import { americanLine, fightIndex, impliedProbability, professionalBouts } from "./fight-index.ts";
import { fighterNamed, hasUfcFight, ufcFightExistsSql } from "./fighter-identity.ts";
import { SEARCH_ALIASES } from "./search-aliases.ts";
import { awardMisses, awardYearDue } from "./awards.ts";
import { ANTIDOPING_SOURCE, antidopingGaps, syncAntidopingTests, unlinkedAntidopingRows } from "./antidoping.ts";
import { AWARDS_SOURCE } from "./awards-data.ts";
import { normName } from "./util.ts";
import { SCAN_KEY, scanUpcoming, upcomingBouts, type ScanResult } from "./polymarket.ts";
import { noContestUnexplained } from "./no-contest.ts";
import { weighInDivision } from "./weigh-in-division.ts";
import { VERIFIED_NON_REPLACEMENTS } from "./replacement-announcements.ts";
import { pageNamesFighter } from "./scrape/odds.ts";
import { syncCareerRecord } from "./career-records.ts";
import { hasCompleteJudgeRounds, mergeJudgeRounds, type JudgeCard } from "./judge-scorecards.ts";
import { basePenaltyGrids, importVerdictEvent } from "./verdict-import.ts";
import { everyFor as verdictPickEvery, importVerdictPickCard } from "./verdict-picks.ts";
import { externalPicks } from "./predictions.ts";
import { deductionProblem, fightDeductionState, MMA_DECISIONS_BLOCKED, storedMedia, syncFightMediaScores, syncFightPointDeductions } from "./point-deductions.ts";
import type { DeductionFight } from "./point-deduction-rules.ts";
import { readCancelledBoardList, syncCancelledBouts } from "./cancelled-bouts.ts";
import { repairJudgeNames } from "./repair-judge-names.ts";
import { rereadUfcJudgeRounds } from "./ufc-judge-rounds.ts";
import { keptApart, mergedByHand, officialsIndex } from "./officials.ts";
import { venueIndex } from "./venues.ts";
import { rosterEventsByFighter, rosterMoveFighter, storedRosterMoves, syncRosterMoves, syncUfcSignings } from "./roster-moves.ts";
import { storedRosterHistory, validRosterDate } from "./roster-history.ts";
import { careerBands } from "./roster-timeline.ts";
import { feedStatus, newsAiOff, newsToJudge, syncNews } from "./news.ts";
import { judgeNews } from "./news-ai.ts";
import { judging } from "./judging.ts";
import { NEWS_FEEDS } from "./scrape/news.ts";
import { ROSTER_ARTICLE, samePlace } from "./scrape/wikipedia.ts";
import { complianceEstimate, storedPay, syncFightPay, VENUM_START, type PayIssues } from "./fight-pay.ts";
import { PURSE_REPORTS } from "./purse-reports-data.ts";
import { BONUS_LABELS, PAY_REPORT_DAYS } from "./scrape/payouts.ts";
import {
  fighterNames,
  forgetUfcPage,
  missingBonuses,
  syncEventDetail,
  syncEventSegments,
  syncEventSchedules,
  syncFightDetail,
  syncFighterBirthDate,
  syncMethodOddsForEvent,
  syncOddsForFight,
  syncCatchWeights,
  syncFightOdds,
  syncPastFightOdds,
  syncRankings,
} from "./sync.ts";

/** The data-quality board behind /admin?tab=bugs. Checks only read; repair
 * actions re-run one item's sync and are refused unless the request is local. */

export type BugLink = { label: string; href: string; internal?: boolean };
export type BugItem = {
  key: string;
  title: string;
  subtitle?: string;
  date?: string;
  facts: [label: string, value: string][];
  links: BugLink[];
  actions: { id: BugActionId; label: string; target: string }[];
  /** Set by the check's grade, not by the item itself. */
  level?: BugLevel;
};
/** How much an open item matters right now: wrong or missing where readers are
 *  looking (critical), soon to be (must), a real gap nobody is waiting on
 *  (minor), or expected / cosmetic (ok). Graded per item, so the same gap
 *  climbs as its card approaches. */
export type BugLevel = "critical" | "must" | "minor" | "ok";
export const BUG_LEVELS: BugLevel[] = ["critical", "must", "minor", "ok"];
type Grade = BugLevel | ((item: BugItem) => BugLevel);
export type BugCheck = {
  id: string;
  group: "Accounts" | "Scorecards" | "Odds" | "Records" | "Fights & events" | "Venues & officials" | "Fighters" | "Missing data";
  label: string;
  description: string;
  /** The worst level among its items; "ok" when there are none. */
  level: BugLevel;
  total: number;
  items: BugItem[];
};

const ITEM_LIMIT = 1000;
const UFCSTATS = "http://ufcstats.com";
const BFO = "https://www.bestfightodds.com";

const fightLinks = (id: string): BugLink[] => [
  { label: "Matchup", href: `/fights/${id}`, internal: true },
  { label: "UFCStats", href: `${UFCSTATS}/fight-details/${id}` },
];
const eventLink = (id: string): BugLink => ({ label: "Event", href: `/events/${id}`, internal: true });
const fighterLink = (id: string, name: string): BugLink => ({ label: name, href: `/fighters/${id}`, internal: true });
const bfoSearch = (name: string): BugLink => ({ label: `BFO search: ${name}`, href: `${BFO}/search?query=${encodeURIComponent(name)}` });
const sherdogSearch = (name: string): BugLink => ({
  label: "Sherdog search",
  href: `https://www.sherdog.com/stats/fightfinder?SearchTxt=${encodeURIComponent(name)}`,
});
const ago = (ms: number | null | undefined) => {
  if (!ms) return "never";
  const hours = (Date.now() - ms) / 3_600_000;
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m ago`;
  if (hours < 48) return `${Math.round(hours)}h ago`;
  return `${Math.round(hours / 24)}d ago`;
};
const recordText = (w: number, l: number, d: number) => `${w}-${l}${d ? `-${d}` : ""}`;

/** Whole days from today (UTC) to a date: 0 today, negative past, null undated. */
function daysFrom(date: string | undefined): number | null {
  const day = date ? Date.parse(`${date.slice(0, 10)}T00:00:00Z`) : NaN;
  if (!Number.isFinite(day)) return null;
  return Math.round((day - Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}
/** Graded by how soon the card is: the first [within days, level] step that
 *  holds, nearest first. Undated items take `otherwise`. */
const ahead = (steps: [number, BugLevel][], otherwise: BugLevel = "ok") => (item: BugItem): BugLevel => {
  const days = daysFrom(item.date);
  return (days != null && steps.find(([within]) => days <= within)?.[1]) || otherwise;
};
/** Graded by how recently it happened. */
const recent = (steps: [number, BugLevel][], otherwise: BugLevel = "ok") => (item: BugItem): BugLevel => {
  const days = daysFrom(item.date);
  return (days != null && steps.find(([within]) => -days <= within)?.[1]) || otherwise;
};

/** A research gap from the last year or on a coming card stays open; older
 *  history no source records is expected, still listed and searchable. */
const lastYear = (soon = 14) => (item: BugItem): BugLevel => {
  const days = daysFrom(item.date);
  return days != null && days >= -365 && days <= soon ? "minor" : "ok";
};

function check(meta: Omit<BugCheck, "total" | "items" | "level"> & { grade: Grade }, items: BugItem[], itemLimit = ITEM_LIMIT): BugCheck {
  const { grade, ...rest } = meta;
  const rank = (item: BugItem) => BUG_LEVELS.indexOf(item.level!);
  // Worst first; a stable sort keeps each check's own order within a level.
  const graded = items
    .map((item) => ({ ...item, level: typeof grade === "string" ? grade : grade(item) }))
    .sort((a, b) => rank(a) - rank(b));
  return { ...rest, level: graded[0]?.level ?? "ok", total: graded.length, items: graded.slice(0, itemLimit) };
}

/** Fighters with a bout since the start of last year or one booked. */
function activeFighterIds(): Set<string> {
  const rows = db.prepare(`
    SELECT f.f1_id AS id FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now', 'start of year', '-1 year') OR e.complete = 0
    UNION SELECT f.f2_id FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now', 'start of year', '-1 year') OR e.complete = 0
  `).all() as { id: string }[];
  return new Set(rows.map((row) => row.id).filter(Boolean));
}

type FightRow = {
  id: string; event_id: string; event_name: string; date: string; complete: number;
  f1_id: string; f2_id: string; f1_name: string; f2_name: string; weight_class: string;
};
const FIGHT_COLUMNS = "f.id, f.event_id, e.name AS event_name, e.date, e.complete, f.f1_id, f.f2_id, f.f1_name, f.f2_name, f.weight_class";

function fightItem(fight: FightRow, extra: Partial<BugItem> = {}): BugItem {
  return {
    key: fight.id,
    title: `${fight.f1_name} vs ${fight.f2_name}`,
    subtitle: `${fight.event_name}${fight.weight_class ? ` · ${fight.weight_class}` : ""}`,
    date: fight.date,
    facts: extra.facts ?? [],
    links: [...fightLinks(fight.id), eventLink(fight.event_id), ...(extra.links ?? [])],
    actions: extra.actions ?? [],
  };
}

/** Both names each fighter answers to, when the career record adds one. */
function aliasFact(fight: FightRow): [string, string][] {
  const facts: [string, string][] = [];
  for (const [id, name] of [[fight.f1_id, fight.f1_name], [fight.f2_id, fight.f2_name]] as const) {
    const names = fighterNames(id, name);
    if (names.length > 1) facts.push([`${name} also known as`, names.slice(1).join(", ")]);
  }
  return facts;
}

function fighterBfoLinks(fight: FightRow): BugLink[] {
  const rows = db.prepare("SELECT id, name, bfo_url FROM fighters WHERE id IN (?, ?)").all(fight.f1_id, fight.f2_id) as
    { id: string; name: string; bfo_url: string | null }[];
  const links: BugLink[] = [];
  for (const row of rows) {
    if (row.bfo_url) links.push({ label: `BFO: ${row.name}`, href: row.bfo_url });
    for (const name of fighterNames(row.id, row.name)) links.push(bfoSearch(name));
  }
  return links;
}

// ---------------------------------------------------------------------------
// odds

function upcomingMoneyline(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.bfo_url, MAX(COALESCE(o.fetched_at, 0), COALESCE(o.checked_at, 0)) AS fetched_at, o.source_url,
      (SELECT COUNT(*) FROM fights g JOIN odds p ON p.fight_id = g.id WHERE g.event_id = f.event_id AND p.f1_close IS NOT NULL) AS card_priced
    FROM fights f JOIN events e ON e.id = f.event_id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 0 AND o.f1_close IS NULL
    ORDER BY e.date ASC, f.ord ASC
  `).all() as (FightRow & { bfo_url: string | null; fetched_at: number | null; source_url: string | null; card_priced: number })[];
  // A card no source has priced at all is waiting on the books, not on us,
  // until fight week.
  const unopened = new Set(rows.filter((fight) => !fight.card_priced).map((fight) => fight.id));
  const soon = ahead([[1, "critical"], [7, "must"], [21, "minor"]]);
  return check({
    id: "odds-upcoming-moneyline",
    group: "Odds",
    label: "Upcoming bouts without a moneyline",
    description: "Announced bouts with no price stored. Usually no book has posted a line yet; a card with no lines at all stays OK until fight week. FightOdds.io matches bouts by UFCStats id, so a bout it lists but we don't price is one it filed under another fighter. If a BestFightOdds board or fighter page lists the bout, the names don't match: check the aliases, then add a fix to the name matching.",
    grade: (item) => {
      const level = soon(item);
      return level === "minor" && unopened.has(item.key) ? "ok" : level;
    },
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Last checked", ago(fight.fetched_at)], ["Card has lines", fight.card_priced ? "yes" : "not yet"], ...aliasFact(fight)],
    links: [
      ...(fight.bfo_url ? [{ label: "BFO event board", href: fight.bfo_url }] : []),
      ...fighterBfoLinks(fight),
    ],
    actions: [{ id: "odds", label: "Re-fetch odds", target: fight.id }],
  })));
}

/** Priced bouts an odds source lists for one of our coming cards that no bout
 *  on the card matched. One sharing a surname with an unpriced bout of ours is
 *  that bout under a spelling we don't match: its price is being missed. */
export function unmatchedSourceBouts(): BugCheck {
  const fight = db.prepare(`SELECT ${FIGHT_COLUMNS} FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.id = ? AND f.event_id = ? AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL`);
  const event = db.prepare("SELECT id, name, date FROM events WHERE id = ? AND complete = 0 AND date >= date('now', '-1 day')");
  const items: BugItem[] = [];
  const missed = new Set<string>();
  for (const { source, eventId, at, bout } of unmatchedBouts()) {
    const card = event.get(eventId) as { id: string; name: string; date: string } | undefined;
    if (!card) continue;
    const ours = bout.partner ? fight.get(bout.partner, eventId) as FightRow | undefined : undefined;
    const theirs = `${bout.f1} vs ${bout.f2}${bout.f1Line && bout.f2Line ? ` (${bout.f1Line} / ${bout.f2Line})` : ""}`;
    const facts: [string, string][] = [[`${source} lists`, theirs], ["Read", ago(at)]];
    const links = [{ label: `${source} page`, href: bout.url }];
    if (ours) {
      items.push({ ...fightItem(ours, {
        facts: [...facts, ["Ours", "no match on this card: check the names and aliases, then fix the name matching"], ...aliasFact(ours)],
        links: [...links, ...fighterBfoLinks(ours)],
        actions: [{ id: "odds", label: "Re-fetch odds", target: ours.id }],
      }), key: `${source} ${ours.id} ${bout.f1} ${bout.f2}` });
      missed.add(`${source} ${ours.id} ${bout.f1} ${bout.f2}`);
    } else {
      items.push({
        key: `${source} ${eventId} ${bout.f1} ${bout.f2}`, title: theirs, subtitle: `${card.name} · not on our UFCStats card`, date: card.date,
        facts: [...facts, ["Ours", "no bout with either fighter: UFCStats hasn't listed it, or the source still lists a bout that fell through"]],
        links: [eventLink(eventId), ...links], actions: [],
      });
    }
  }
  return check({
    id: "odds-source-unmatched",
    group: "Odds",
    label: "Priced bouts on a source we didn't match",
    description: "Bouts BestFightOdds (on the card's own board) or Kalshi prices for a coming card that no bout on our card matched, re-read with each pass. A shared surname can indicate a spelling difference or a change of opponent. Check both corners in fight week. One with neither fighter on our card is a bout UFCStats hasn't listed yet or one the source still lists after it fell through.",
    grade: (item) => {
      const days = daysFrom(item.date);
      if (missed.has(item.key)) return days != null && days <= 7 ? "critical" : "must";
      return days != null && days <= 2 ? "must" : days != null && days <= 7 ? "minor" : "ok";
    },
  }, items);
}

/** Bouts this week Polymarket has no market for, from the API's half-hourly
 *  scan; without one the live pill shows no percentages for that bout. */
function polymarketMissing(): BugCheck {
  let scan: ScanResult | null = null;
  try { scan = JSON.parse(getMeta(SCAN_KEY) ?? "null"); } catch { /* never scanned */ }
  const missing = Object.entries(scan?.fights ?? {}).filter(([, slug]) => slug === null).map(([id]) => id);
  const rows = missing.length ? db.prepare(`
    SELECT ${FIGHT_COLUMNS} FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.id IN (${missing.map(() => "?").join(",")}) AND e.complete = 0 AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL
    ORDER BY e.date ASC, f.ord ASC
  `).all(...missing) as FightRow[] : [];
  return check({
    id: "odds-polymarket",
    group: "Odds",
    label: "Bouts this week without a Polymarket market",
    description: "The live pill shows Polymarket's price for the bout on now. Each bout is matched by date and both fighters' names; these found no market, or more than one. Polymarket usually lists a card about two weeks out and adds a replacement bout within a day. If the bout is listed there under other names, add the spelling to the name matching (polymarket.ts). Scanned every 30 minutes.",
    grade: ahead([[1, "must"], [7, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Last scanned", ago(scan?.at)], ...aliasFact(fight)],
    links: [{ label: "Polymarket UFC", href: "https://polymarket.com/sports/ufc/games" }],
    actions: [{ id: "polymarket", label: "Scan again", target: "all" }],
  })));
}

function polymarketData(): BugCheck {
  const rows = db.prepare(`SELECT ${FIGHT_COLUMNS}, p.error AS market_error, p.history_error,
    p.checked_at AS market_checked, p.history_at, p.identity AS market_identity
    FROM polymarket_bouts p JOIN fights f ON f.id=p.fight_id JOIN events e ON e.id=f.event_id
    WHERE p.error IS NOT NULL OR p.history_error IS NOT NULL
      OR p.identity != (f.event_id || ':' || e.date || ':' || f.f1_id || ':' || f.f2_id)
    ORDER BY e.date DESC LIMIT 1000`).all() as (FightRow & { market_error: string | null; history_error: string | null; market_checked: number; history_at: number | null })[];
  return check({ id: "odds-polymarket-data", group: "Odds", label: "Polymarket feed and history gaps",
    description: "Source failures and mappings invalidated by a date or fighter change. Historical observations are retained, but old identities and stale prices are never shown as current. Re-read queues mapping and price-history discovery for the next request or background pass.",
    grade: lastYear(),
  }, rows.map(fight => fightItem(fight, {
    facts: [["Market read", ago(fight.market_checked)], ["History read", ago(fight.history_at)],
      ["Issue", fight.market_error ?? fight.history_error ?? "The matchup or event date changed."]],
    links: [{ label: "Market analysis", href: `/fights/${fight.id}?tab=odds`, internal: true }],
    actions: [{ id: "polymarket-data", label: "Re-read market and history", target: fight.id }],
  })));
}

function upcomingProps(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.bfo_url, e.bfo_checked_at, o.f1_close
    FROM fights f JOIN events e ON e.id = f.event_id
    LEFT JOIN method_odds m ON m.fight_id = f.id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 0 AND m.fight_id IS NULL
    ORDER BY (o.f1_close IS NULL), e.date ASC, f.ord ASC
  `).all() as (FightRow & { bfo_url: string | null; bfo_checked_at: number | null; f1_close: string | null })[];
  return check({
    id: "odds-upcoming-props",
    group: "Odds",
    label: "Upcoming bouts without method props",
    description: "No KO, submission or decision prices. Props go up late, usually fight week. Bouts that already have a moneyline come first, because the board is more likely to have their props.",
    grade: ahead([[2, "must"], [7, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Moneyline", fight.f1_close ? "yes" : "no"], ["Board last read", ago(fight.bfo_checked_at)], ...aliasFact(fight)],
    links: fight.bfo_url ? [{ label: "BFO event board", href: fight.bfo_url }] : [],
    actions: [{ id: "props", label: "Re-read board", target: fight.id }],
  })));
}

function pastMoneyline(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.bfo_url, MAX(COALESCE(o.fetched_at, 0), COALESCE(o.checked_at, 0)) AS fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 1 AND e.date >= '2008-01-01' AND o.f1_close IS NULL
    ORDER BY e.date DESC, f.ord ASC
  `).all() as (FightRow & { bfo_url: string | null; fetched_at: number | null })[];
  return check({
    id: "odds-past-moneyline",
    group: "Odds",
    label: "Completed bouts without a closing line",
    description: "Completed UFC bouts since 2008 with no price, which leaves them out of Market stats. Late replacements often never got a line. The rest are usually a name mismatch on the fighter's BFO page.",
    grade: recent([[30, "must"], [730, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Last checked", ago(fight.fetched_at)], ...aliasFact(fight)],
    links: [...(fight.bfo_url ? [{ label: "BFO event board", href: fight.bfo_url }] : []), ...fighterBfoLinks(fight)],
    actions: [{ id: "odds", label: "Re-fetch odds", target: fight.id }],
  })));
}

function pastProps(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.bfo_url, e.bfo_final_at
    FROM fights f JOIN events e ON e.id = f.event_id LEFT JOIN method_odds m ON m.fight_id = f.id
    WHERE e.complete = 1 AND e.date >= '2021-01-01' AND m.fight_id IS NULL
    ORDER BY e.date DESC, f.ord ASC
  `).all() as (FightRow & { bfo_url: string | null; bfo_final_at: number | null })[];
  return check({
    id: "odds-past-props",
    group: "Odds",
    label: "Completed bouts without method props (2021+)",
    description: "\"Board read in full\" means the event board was read after the card and had no props for this bout, so nothing is missing on our side. If the board wasn't read in full, the backfill hasn't reached the event yet.",
    grade: recent([[30, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Board read in full", fight.bfo_final_at ? ago(fight.bfo_final_at) : "no"], ...aliasFact(fight)],
    links: fight.bfo_url ? [{ label: "BFO event board", href: fight.bfo_url }] : [],
    actions: [{ id: "props", label: "Re-read board", target: fight.id }],
  })));
}

const ROUND_FINISH = /^Fight ends in (TKO\/KO(?:\/DQ)?|submission) in round ([1-5])$/i;
const ROUND_METHOD = /^(.+) wins by (TKO\/KO|submission) in round ([1-5])$/i;

/** Props exist, but the board never posted a single per-round price, so the
 * Odds tab's "By round" table has nothing to show — the case the moneyline
 * and total-props checks above can't see, since a method_odds row is there. */
function oddsMissingByRound(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.bfo_url, m.markets_json, m.final, m.fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id JOIN method_odds m ON m.fight_id = f.id
    WHERE (e.complete = 1 AND e.date >= '2021-01-01')
       -- Round prices are the last thing a book posts, so only flag an
       -- upcoming bout once it's in fight week; further out, missing them is normal.
       OR (e.complete = 0 AND e.date <= date('now', '+7 day'))
    ORDER BY e.date DESC, f.ord ASC
  `).all() as (FightRow & { bfo_url: string | null; markets_json: string; final: number; fetched_at: number })[];
  const items: BugItem[] = [];
  for (const fight of rows) {
    let additional: { label: string }[];
    try { additional = JSON.parse(fight.markets_json)?.additional ?? []; } catch { continue; }
    if (additional.some((q) => ROUND_FINISH.test(q.label) || ROUND_METHOD.test(q.label))) continue;
    items.push(fightItem(fight, {
      facts: [["Board read in full", fight.final ? "yes" : "no"], ["Fetched", ago(fight.fetched_at)]],
      links: fight.bfo_url ? [{ label: "BFO event board", href: fight.bfo_url }] : [],
      actions: [{ id: "props", label: "Re-read board", target: fight.id }],
    }));
  }
  return check({
    id: "odds-missing-by-round",
    group: "Odds",
    label: "Method props with no round-by-round breakdown",
    description: "Method props exist for this bout, but the board had no per-round KO/TKO or submission price, so the Odds tab's \"By round\" table is empty. For a bout more than a week out this is normal — round markets are usually the last thing a book posts — but for fight week or a completed bout it's worth a re-read.",
    grade: recent([[30, "minor"]]),
  }, items);
}

const TOTAL_ROUNDS = /^(?:Over|Under) \d+½ rounds$/i;

/** Props exist but carry no Over/Under rounds line, the first prop a book
 *  posts. BestFightOdds escapes those labels twice, and in November 2026 the
 *  parser dropped every one of them unnoticed. */
export function oddsMissingTotals(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.bfo_url, m.markets_json, m.final, m.fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id JOIN method_odds m ON m.fight_id = f.id
    WHERE (e.complete = 1 AND e.date >= '2021-01-01') OR (e.complete = 0 AND e.date <= date('now', '+7 day'))
    ORDER BY e.date DESC, f.ord ASC
  `).all() as (FightRow & { bfo_url: string | null; markets_json: string; final: number; fetched_at: number })[];
  const items: BugItem[] = [];
  for (const fight of rows) {
    let additional: { label: string }[];
    try { additional = JSON.parse(fight.markets_json)?.additional ?? []; } catch { continue; }
    if (additional.some((q) => TOTAL_ROUNDS.test(q.label))) continue;
    items.push(fightItem(fight, {
      facts: [["Board read in full", fight.final ? "yes" : "no"], ["Fetched", ago(fight.fetched_at)]],
      links: fight.bfo_url ? [{ label: "BFO event board", href: fight.bfo_url }] : [],
      actions: [{ id: "props", label: "Re-read board", target: fight.id }],
    }));
  }
  return check({
    id: "odds-missing-totals",
    group: "Odds",
    label: "Props with no Over/Under rounds line",
    description: "Props are stored for this bout, but none of them is an Over/Under rounds line, which books usually post first. Re-reading the board replaces props it read before (FightOdds.io's are kept).",
    grade: recent([[30, "minor"]]),
  }, items);
}

function suspiciousOdds(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, o.f1_open, o.f1_close, o.f2_open, o.f2_close, o.source_url
    FROM odds o JOIN fights f ON f.id = o.fight_id JOIN events e ON e.id = f.event_id
    WHERE o.f1_close IS NOT NULL OR o.f2_close IS NOT NULL
    ORDER BY e.date DESC
  `).all() as (FightRow & { f1_open: string | null; f1_close: string | null; f2_open: string | null; f2_close: string | null; source_url: string | null })[];
  const items: BugItem[] = [];
  for (const fight of rows) {
    const reasons: string[] = [];
    const lines = [fight.f1_open, fight.f1_close, fight.f2_open, fight.f2_close];
    if (lines.some((line) => line != null && (americanLine(line) == null || Math.abs(americanLine(line)!) < 100))) {
      reasons.push("a line isn't a valid American price");
    }
    const p1 = impliedProbability(americanLine(fight.f1_close));
    const p2 = impliedProbability(americanLine(fight.f2_close));
    if ((p1 == null) !== (p2 == null)) reasons.push("only one corner has a closing line");
    if (p1 != null && p2 != null) {
      const book = p1 + p2;
      // A single book prices both corners at 100–110%. Much less means the two
      // lines came from different moments or different bouts.
      if (book < 0.94 || book > 1.12) reasons.push(`both closes add up to ${(book * 100).toFixed(0)}% (normal is 100–110%)`);
      const o1 = impliedProbability(americanLine(fight.f1_open));
      if (o1 != null && Math.abs(o1 - p1) >= 0.4) reasons.push(`${fight.f1_name} moved ${fight.f1_open} → ${fight.f1_close}, possibly swapped corners`);
    }
    if (!reasons.length) continue;
    items.push(fightItem(fight, {
      facts: [
        ["Why", reasons.join("; ")],
        [fight.f1_name, `${fight.f1_open ?? "–"} → ${fight.f1_close ?? "–"}`],
        [fight.f2_name, `${fight.f2_open ?? "–"} → ${fight.f2_close ?? "–"}`],
      ],
      links: fight.source_url ? [{ label: "Odds source", href: fight.source_url }] : [],
      actions: [{ id: "odds", label: "Re-fetch odds", target: fight.id }],
    }));
  }
  return check({
    id: "odds-suspicious",
    group: "Odds",
    label: "Prices that don't add up",
    description: "Stored lines that contradict themselves: implied probabilities outside a normal book, one corner priced without the other, an unreadable price, or a huge open-to-close swing. Old range prices and mismatched mean charts can cause this. Re-fetch from the fighter pages to verify both corners; a large move alone can be legitimate.",
    grade: (item) => (daysFrom(item.date) ?? -Infinity) >= -30 ? "critical" : "must",
  }, items);
}

function wrongFighterPages(): BugCheck {
  const rows = db.prepare(`
    SELECT fr.id, fr.name, fr.bfo_url, fr.bfo_checked_at,
      (SELECT COUNT(*) FROM odds o JOIN fights f ON f.id = o.fight_id
        WHERE o.source_url = fr.bfo_url AND (f.f1_id = fr.id OR f.f2_id = fr.id)) AS lines
    FROM fighters fr WHERE fr.bfo_url IS NOT NULL AND fr.bfo_url != ''
  `).all() as { id: string; name: string; bfo_url: string; bfo_checked_at: number | null; lines: number }[];
  const items = rows
    .filter((row) => !pageNamesFighter(row.bfo_url, fighterNames(row.id, row.name)))
    // A wrong page that already supplied prices has put another bout's line on
    // this fighter's record; one that supplied nothing only costs coverage.
    .sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name))
    .map((row): BugItem => ({
      key: row.id,
      title: row.name,
      subtitle: `Cached page: ${decodeURIComponent(row.bfo_url.split("/").at(-1) ?? "")}`,
      facts: [
        ["Lines stored from this page", String(row.lines)],
        ["Also known as", fighterNames(row.id, row.name).slice(1).join(", ") || "–"],
        ["Checked", ago(row.bfo_checked_at)],
      ],
      links: [fighterLink(row.id, row.name), { label: "Cached BFO page", href: row.bfo_url }, ...fighterNames(row.id, row.name).map(bfoSearch)],
      actions: [{ id: "clear-bfo", label: "Forget page", target: row.id }],
    }));
  return check({
    id: "odds-wrong-fighter-page",
    group: "Odds",
    label: "Odds page cached for the wrong fighter?",
    description: "The saved BestFightOdds page doesn't match the fighter's name or any alias (like \"Maicon Patricio\" saved for Patricio Pitbull). A wrong page means that fighter's past odds never match, or worse, get lines from another person's bouts. Pages that already supplied lines come first. Open the matchups to check them. Forgetting a page makes the next backfill look it up again.",
    grade: "must",
  }, items);
}

// ---------------------------------------------------------------------------
// records

function recordMismatch(active: Set<string>): BugCheck {
  const index = fightIndex();
  const rows = db.prepare(`
    SELECT fr.id, fr.name, fr.wins, fr.losses, fr.draws, cp.source_url, cp.source_name
    FROM fighters fr JOIN career_profiles cp ON cp.fighter_id = fr.id AND cp.status = 'verified'
  `).all() as { id: string; name: string; wins: number; losses: number; draws: number; source_url: string | null; source_name: string | null }[];
  // UFC bouts are the only part of a record both sources can see, so they are
  // the only part that can be checked. A UFCStats total that differs while
  // every UFC result agrees is a disagreement about regional bouts. Every such
  // case reviewed (2026-09-14, e.g. Carlos Ulberg 14-1 vs 15-1) was UFCStats
  // miscounting or not updating, so those are not listed.
  const disagreements = new Map<string, string[]>();
  const ufcResults = db.prepare(`
    SELECT side.fighter_id, e.date, side.outcome AS ours, b.outcome AS sherdog, side.opponent
    FROM (SELECT id, event_id, f1_id AS fighter_id, f1_outcome AS outcome, f2_name AS opponent FROM fights
          UNION ALL SELECT id, event_id, f2_id, f2_outcome, f1_name FROM fights) side
    JOIN events e ON e.id = side.event_id
    JOIN career_bouts b ON b.ufc_fight_id = side.id AND b.fighter_id = side.fighter_id
    WHERE e.complete = 1 AND side.outcome IS NOT NULL AND side.outcome != '' AND side.outcome != b.outcome
    ORDER BY e.date
  `).all() as { fighter_id: string; date: string; ours: string; sherdog: string; opponent: string }[];
  for (const result of ufcResults) {
    disagreements.set(result.fighter_id, [
      ...(disagreements.get(result.fighter_id) ?? []),
      `${result.date} vs ${result.opponent}: UFCStats ${result.ours}, Sherdog ${result.sherdog}`,
    ]);
  }
  const items: (BugItem & { weight: number })[] = [];
  for (const row of rows) {
    const career = index.fighters.get(row.id)?.career;
    const differing = disagreements.get(row.id);
    if (!career || !differing) continue;
    const diff = Math.abs(career.wins - row.wins) + Math.abs(career.losses - row.losses) + Math.abs(career.draws - row.draws);
    const fighter = index.fighters.get(row.id);
    items.push({
      key: row.id,
      title: row.name,
      subtitle: active.has(row.id) ? "Active" : "Inactive",
      date: fighter?.fights.at(-1)?.date,
      facts: [
        ["UFC results that differ", differing.join("; ")],
        ["Shown (Sherdog history)", `${recordText(career.wins, career.losses, career.draws)}${career.ncs ? ` (${career.ncs} NC)` : ""}`],
        ["UFCStats", recordText(row.wins, row.losses, row.draws)],
        ["UFC record here", fighter ? recordText(fighter.ufc.wins, fighter.ufc.losses, fighter.ufc.draws) : "–"],
      ],
      links: [
        fighterLink(row.id, row.name),
        { label: "UFCStats", href: `${UFCSTATS}/fighter-details/${row.id}` },
        ...(row.source_url ? [{ label: "Sherdog", href: row.source_url }] : []),
      ],
      actions: [{ id: "career", label: "Re-verify record", target: row.id }],
      weight: (active.has(row.id) ? 1000 : 0) + differing.length * 10 + diff,
    });
  }
  items.sort((a, b) => b.weight - a.weight || (b.date ?? "").localeCompare(a.date ?? ""));
  return check({
    id: "record-mismatch",
    group: "Records",
    label: "UFC results differ between sources",
    description: "A UFC bout in the verified Sherdog history has a different result than UFCStats (a win on one side, a no contest or loss on the other), so the record we show disagrees with the fight page. Usually an overturned result one source hasn't updated. Differences in the regional part of a record aren't listed: UFCStats can't see those bouts, and every case checked was UFCStats miscounting. Active fighters come first.",
    grade: (item) => item.subtitle === "Active" ? "must" : "minor",
  }, items.map(({ weight: _weight, ...item }) => item));
}

export function rankedRecordGaps(): BugCheck {
  const rows = db.prepare(`
    SELECT r.ranking_type, r.division, r.rank, r.fighter_name, fr.id, cp.status
    FROM rankings r LEFT JOIN fighters fr ON fr.id = r.fighter_id
    LEFT JOIN career_profiles cp ON cp.fighter_id = fr.id
    WHERE fr.id IS NULL OR cp.status IS NULL OR cp.status != 'verified'
    ORDER BY r.ranking_type, r.division, r.div_pos
  `).all() as { ranking_type: string; division: string; rank: string; fighter_name: string; id: string | null; status: string | null }[];
  return check({
    id: "ranked-record-gaps",
    group: "Records",
    label: "Ranked fighters without a linked, verified history",
    description: "Top 15 records need linked fighter identities and verified professional histories. Missing links or histories can undercount meetings with current ranked opponents. Re-sync rankings for missing identities; re-verify linked fighters' histories.",
    grade: "must",
  }, rows.map((row) => ({
    key: `${row.ranking_type}:${row.division}:${row.rank}:${row.fighter_name}`,
    title: row.fighter_name,
    subtitle: `${row.ranking_type} · ${row.division} · ${row.rank}`,
    facts: [["History", row.id ? row.status ?? "never checked" : "fighter identity missing"]],
    links: [{ label: "Rankings", href: "/rankings", internal: true }, ...(row.id ? [fighterLink(row.id, row.fighter_name)] : [])],
    actions: row.id ? [{ id: "career", label: "Re-verify history", target: row.id }] : [],
  })));
}

function rankedHistoryGaps(): BugCheck {
  return check({
    id: "ranked-history-gaps",
    group: "Records",
    label: "Ranked fighters missing ranking data",
    description: "Current ranks must appear in the latest stored list for their source and division. Missing rows or fighter links leave profile charts and past matchup ranks incomplete. Re-reading rankings stores the current list and retries unmatched names.",
    grade: "must",
  }, missingCurrentRankingHistory().map(row => ({
    key: `${row.ranking_type}:${row.division}:${row.rank}:${row.fighter_name}`,
    title: row.fighter_name,
    subtitle: `${row.ranking_type} · ${row.division} · ${row.rank}`,
    facts: [["Latest stored list", row.as_of ?? "none"], ["Missing", row.fighter_id ? "linked ranking entry" : "fighter identity"]],
    links: [{ label: "Rankings", href: "/rankings", internal: true }, ...(row.fighter_id ? [fighterLink(row.fighter_id, row.fighter_name)] : [])],
    actions: [{ id: "rankings", label: "Re-read rankings", target: "all" }],
  })));
}

function titleRankingEvidenceGaps(): BugCheck {
  const confirmed = new Set(confirmedTitleResults().map(result => result.id));
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.title_type, f.f1_outcome, f.f2_outcome, e.wiki_title, e.wiki_checked_at,
      f1.id AS linked_f1, f2.id AS linked_f2
    FROM fights f JOIN events e ON e.id = f.event_id
    LEFT JOIN fighters f1 ON f1.id = f.f1_id LEFT JOIN fighters f2 ON f2.id = f.f2_id
    WHERE f.title_fight = 1 AND f.title_type IN ('title', '') AND e.date <= date('now')
      AND e.date > (SELECT MIN(date) FROM (SELECT MAX(date) AS date FROM ranking_history GROUP BY ranking_type))
      AND (f.f1_outcome = 'win' OR f.f2_outcome = 'win')
      AND CASE WHEN f.f1_outcome = 'win' THEN f.f1_weight_miss ELSE f.f2_weight_miss END IS NULL
  `).all() as (FightRow & { title_type: string; f1_outcome: string | null; f2_outcome: string | null;
    wiki_title: string | null; wiki_checked_at: number | null; linked_f1: string | null; linked_f2: string | null })[];
  return check({
    id: "title-ranking-evidence",
    group: "Records",
    label: "Title results awaiting ranking confirmation",
    description: "An early champion update needs an identified undisputed title bout, linked fighters, matching win/loss outcomes and a successful weigh-in read after the event date. Missing evidence keeps the official ranking in place. A winner who missed weight is never promoted. Re-read the fight, event or weigh-ins to fill the gap.",
    grade: "must",
  }, rows.filter(row => !confirmed.has(row.id)).map(row => ({
    key: row.id,
    title: `${row.f1_name} vs ${row.f2_name}`,
    subtitle: `${row.event_name} · ${row.date}`,
    facts: [["Title type", row.title_type || "unknown"], ["Outcomes", `${row.f1_outcome ?? "unknown"} / ${row.f2_outcome ?? "unknown"}`],
      ["Fighter identities", row.linked_f1 && row.linked_f2 && row.f1_id !== row.f2_id ? "linked" : "missing or conflicting"],
      ["Weigh-ins", row.wiki_title && row.wiki_checked_at && row.wiki_checked_at >= Date.parse(row.date) ? "read" : "not confirmed"]],
    links: [{ label: "Fight", href: `/fights/${row.id}`, internal: true }],
    actions: [{ id: "detail", label: "Re-read fight", target: row.id },
      { id: "event", label: "Re-read event", target: row.event_id },
      { id: "wiki", label: "Re-read weigh-ins", target: row.event_id }],
  })));
}

function rankingHistoryGaps(): BugCheck {
  const rows = db.prepare(`
    SELECT fighter_name, division, MIN(date) AS first, MAX(date) AS last, COUNT(*) AS lists
    FROM ranking_history WHERE fighter_id = '' GROUP BY fighter_name, division ORDER BY last DESC
  `).all() as { fighter_name: string; division: string; first: string; last: string; lists: number }[];
  const backfill = getMeta("ranking_history_backfill");
  // Lists change most weeks; three weeks without a new one means the sync
  // or ufc.com's page has broken, and every card since shows today's ranks.
  const newest = (db.prepare("SELECT MAX(date) AS date FROM ranking_history").get() as { date: string | null }).date;
  const stale = newest != null && Date.now() - Date.parse(`${newest}T00:00:00Z`) > 21 * 86_400_000;
  const relink = { id: "ranking-history" as const, label: "Link and load again", target: "all" };
  return check({
    id: "ranking-history",
    group: "Records",
    label: "Past rankings incomplete",
    description: "Past matchups show the rank each fighter held going in, and profiles chart it, from a list stored each time the rankings sync sees ufc.com's change. A ranked name without a fighter loses that rank everywhere; an unfinished backfill leaves weeks since June 2026 out. Linking retries every unmatched name (add a spelling to ARCHIVE_NAMES in ranking-history.ts if it still misses); loading again re-reads Wayback on the next sync pass.",
    grade: (item) => item.key === "backfill" ? "minor" : "must",
  }, [
    ...(stale ? [{
      key: "stale",
      title: "No new rankings list in three weeks",
      facts: [["Newest list", newest!], ["Last sync error", getMeta("last_sync_error") || "none"]] as [string, string][],
      links: [{ label: "ufc.com rankings", href: "https://www.ufc.com/rankings" }],
      actions: [],
    }] : []),
    ...(backfill === "done" ? [] : [{
      key: "backfill",
      title: "Past rankings still loading",
      facts: [["Stage", backfill === "archive" ? "archive loaded, Wayback pending" : "not started"]] as [string, string][],
      links: [],
      actions: [relink],
    }]),
    ...rows.map((row) => ({
      key: `${row.fighter_name}:${row.division}`,
      title: row.fighter_name,
      subtitle: `${row.division} · ${row.first} to ${row.last}`,
      facts: [["Lists", String(row.lists)]] as [string, string][],
      links: [{ label: "Rankings", href: "/rankings", internal: true }],
      actions: [relink],
    })),
  ]);
}

function unverifiedRecords(active: Set<string>): BugCheck {
  const rows = db.prepare(`
    SELECT fr.id, fr.name, fr.nickname, fr.wins, fr.losses, fr.draws, cp.status, cp.error, cp.source_url, cp.checked_at
    FROM fighters fr LEFT JOIN career_profiles cp ON cp.fighter_id = fr.id
    WHERE (cp.status IS NULL OR cp.status != 'verified')
      AND EXISTS (SELECT 1 FROM fights f WHERE f.f1_id = fr.id OR f.f2_id = fr.id)
  `).all() as { id: string; name: string; nickname: string; wins: number; losses: number; draws: number; status: string | null; error: string | null; source_url: string | null; checked_at: number | null }[];
  // A fighter on a card in the next two weeks is about to be looked up by
  // everyone reading that card.
  const booked = new Map((db.prepare(`
    SELECT f.f1_id AS id, MIN(e.date) AS date FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 0 AND e.date >= date('now', '-1 day') AND e.date <= date('now', '+14 day') GROUP BY f.f1_id
    UNION ALL SELECT f.f2_id, MIN(e.date) FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 0 AND e.date >= date('now', '-1 day') AND e.date <= date('now', '+14 day') GROUP BY f.f2_id
  `).all() as { id: string; date: string }[]).map((row) => [row.id, row.date]));
  const statusOrder: Record<string, number> = { error: 0, ambiguous: 1, not_found: 2, pending: 3 };
  const items = rows
    .filter((row) => active.has(row.id))
    .sort((a, b) => (statusOrder[a.status ?? "pending"] ?? 4) - (statusOrder[b.status ?? "pending"] ?? 4) || a.name.localeCompare(b.name))
    .map((row): BugItem => ({
      key: row.id,
      title: row.name,
      subtitle: row.nickname ? `"${row.nickname}"` : undefined,
      date: booked.get(row.id),
      facts: [
        ...(booked.has(row.id) ? [["Booked", `fights ${booked.get(row.id)}`] as [string, string]] : []),
        ["Status", row.status ?? "never checked"],
        ...(row.error ? [["Reason", row.error] as [string, string]] : []),
        ["Shown instead (UFCStats)", recordText(row.wins, row.losses, row.draws)],
        ["Checked", ago(row.checked_at)],
      ],
      links: [
        fighterLink(row.id, row.name),
        { label: "UFCStats", href: `${UFCSTATS}/fighter-details/${row.id}` },
        ...(row.source_url ? [{ label: "Sherdog candidate", href: row.source_url }] : []),
        sherdogSearch(row.name),
      ],
      actions: [{ id: "career", label: "Retry verification", target: row.id }],
    }));
  return check({
    id: "record-unverified",
    group: "Records",
    label: "Active fighters without a verified history",
    description: "No Sherdog history could be tied to the fighter, so their profile shows only the UFCStats record: no outside-UFC bouts and no Road to UFC numbers. \"Ambiguous\" means candidates were found but none matched the UFC bouts closely enough.",
    grade: (item) => booked.has(item.key) ? "critical" : "must",
  }, items);
}

function unlinkedUfcBouts(): BugCheck {
  const rows = db.prepare(`
    SELECT b.fighter_id, fr.name, b.date, b.opponent_name, b.event_name, b.event_url, b.outcome, b.method, cp.source_url
    FROM career_bouts b JOIN fighters fr ON fr.id = b.fighter_id
    LEFT JOIN career_profiles cp ON cp.fighter_id = b.fighter_id
    WHERE b.is_ufc = 1 AND b.ufc_fight_id IS NULL
      AND b.event_name NOT LIKE '%Road to UFC%' AND b.event_name NOT LIKE '%Contender Series%'
      AND b.event_name NOT LIKE '%Ultimate Fighter%'
      -- UFCStats starts at UFC 2, so UFC 1 rows can never link.
      AND b.event_name NOT LIKE 'UFC 1 -%'
    ORDER BY b.date DESC
  `).all() as { fighter_id: string; name: string; date: string; opponent_name: string; event_name: string; event_url: string | null; outcome: string; method: string; source_url: string | null }[];
  const onDate = db.prepare(`
    SELECT f.id, f.f1_name, f.f2_name FROM fights f JOIN events e ON e.id = f.event_id
    WHERE (f.f1_id = ? OR f.f2_id = ?) AND abs(julianday(e.date) - julianday(?)) <= 2
  `);
  return check({
    id: "ufc-bout-unlinked",
    group: "Records",
    label: "Sherdog UFC bouts with no matching UFCStats fight",
    description: "Sherdog lists a UFC bout that isn't linked to any of our fights. It might be under a different opponent spelling, a bout UFCStats doesn't have, or a history row given to the wrong fighter. A candidate bout on the same date usually points to a name mismatch.",
    grade: "minor",
  }, rows.map((row): BugItem => {
    const nearby = onDate.all(row.fighter_id, row.fighter_id, row.date) as { id: string; f1_name: string; f2_name: string }[];
    return {
      key: `${row.fighter_id}:${row.date}:${row.opponent_name}`,
      title: `${row.name} vs ${row.opponent_name}`,
      subtitle: row.event_name,
      date: row.date,
      facts: [
        ["Sherdog result", `${row.outcome}${row.method ? ` · ${row.method}` : ""}`],
        ["Our bout on that date", nearby.map((f) => `${f.f1_name} vs ${f.f2_name}`).join("; ") || "none"],
      ],
      links: [
        fighterLink(row.fighter_id, row.name),
        ...nearby.map((f) => ({ label: "Candidate matchup", href: `/fights/${f.id}`, internal: true })),
        ...(row.source_url ? [{ label: "Sherdog", href: row.source_url }] : []),
        ...(row.event_url ? [{ label: "Sherdog event", href: row.event_url }] : []),
      ],
      actions: [{ id: "career", label: "Re-verify record", target: row.fighter_id }],
    };
  }));
}

function unexplainedNoContests(): BugCheck {
  const rows = db.prepare(`
    SELECT b.method, COUNT(*) AS bouts, MIN(b.fighter_id) AS fighter_id
    FROM career_bouts b WHERE b.outcome = 'nc' AND b.method IS NOT NULL GROUP BY b.method
  `).all() as { method: string; bouts: number; fighter_id: string }[];
  const name = db.prepare("SELECT name FROM fighters WHERE id = ?");
  return check({
    id: "nc-reason-unknown",
    group: "Records",
    label: "No contests with no short reason",
    description: "Compact results (Last five, rankings) shorten a no contest's method to a few words, like \"Groin strike\" or \"Result overturned\". These methods name a cause no rule in server/src/no-contest.ts recognises, so they show only the NC mark. Add a rule if the cause can be said plainly.",
    grade: "minor",
  }, rows.filter((row) => noContestUnexplained(row.method)).map((row): BugItem => {
    const fighter = (name.get(row.fighter_id) as { name: string } | undefined)?.name ?? row.fighter_id;
    return {
      key: row.method,
      title: row.method,
      facts: [["Bouts", String(row.bouts)]],
      links: [fighterLink(row.fighter_id, fighter)],
      actions: [],
    };
  }));
}

function fightsMissingFromHistory(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, side.fighter_id, side.name, cp.source_url
    FROM fights f JOIN events e ON e.id = f.event_id
    JOIN (SELECT id, f1_id AS fighter_id, f1_name AS name FROM fights UNION ALL SELECT id, f2_id, f2_name FROM fights) side ON side.id = f.id
    JOIN career_profiles cp ON cp.fighter_id = side.fighter_id AND cp.status = 'verified'
    WHERE e.complete = 1 AND (f.f1_outcome IS NOT NULL OR f.f2_outcome IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM career_bouts b WHERE b.ufc_fight_id = f.id AND b.fighter_id = side.fighter_id)
    ORDER BY e.date DESC
  `).all() as (FightRow & { fighter_id: string; name: string; source_url: string | null })[];
  return check({
    id: "ufc-fight-missing-from-history",
    group: "Records",
    label: "UFC fights missing from a verified history",
    description: "A completed fight is missing from the verified Sherdog history. The displayed record can already include the latest result when UFCStats confirms the new total. Recheck the source and the bout match.",
    grade: "must",
  }, rows.map((row) => ({
    ...fightItem(row, {
      facts: [["Missing from", row.name]],
      links: [fighterLink(row.fighter_id, row.name), ...(row.source_url ? [{ label: "Sherdog", href: row.source_url }] : [])],
      actions: [{ id: "career", label: `Re-verify ${row.name}`, target: row.fighter_id }],
    }),
    key: `${row.id}:${row.fighter_id}`,
  })));
}

function duplicateFighters(): BugCheck {
  // Only profiles a reader can reach: booked or fought, or signed. A stray
  // UFCStats directory entry with no bout has no page and is never searched,
  // so it can't be confused with the one that does (often that same signee).
  const rows = db.prepare(`
    WITH visible AS (SELECT * FROM fighters fr WHERE fr.signee = 1 OR ${ufcFightExistsSql("fr.id", "f")})
    SELECT fr.id, fr.name, fr.norm_name, fr.wins, fr.losses, fr.draws, fr.weight,
           (SELECT MAX(e.date) FROM fights f JOIN events e ON e.id = f.event_id WHERE f.f1_id = fr.id OR f.f2_id = fr.id) AS last_fight
    FROM visible fr
    WHERE fr.norm_name IN (SELECT norm_name FROM visible GROUP BY norm_name HAVING COUNT(*) > 1)
    ORDER BY fr.norm_name, last_fight DESC
  `).all() as { id: string; name: string; norm_name: string; wins: number; losses: number; draws: number; weight: string; last_fight: string | null }[];
  const groups = new Map<string, typeof rows>();
  for (const row of rows) groups.set(row.norm_name, [...(groups.get(row.norm_name) ?? []), row]);
  return check({
    id: "duplicate-fighter-names",
    group: "Fighters",
    label: "Different fighters with the same name",
    description: "More than one fighter with a profile (booked, fought or signed) goes by this name. Usually they really are different people, but name-only matching (odds, rankings, search) can pick the wrong one. Check that each record and weight looks like a separate person.",
    grade: "ok",
  }, [...groups.values()].map((group): BugItem => ({
    key: group[0].norm_name,
    title: group[0].name,
    subtitle: `${group.length} fighters`,
    facts: group.map((row) => [row.id, `${recordText(row.wins, row.losses, row.draws)} · ${row.weight || "?"} · last ${row.last_fight ?? "never fought"}`]),
    links: group.flatMap((row) => [
      { label: `Profile ${row.id.slice(0, 6)}`, href: `/fighters/${row.id}`, internal: true },
      { label: `UFCStats ${row.id.slice(0, 6)}`, href: `${UFCSTATS}/fighter-details/${row.id}` },
    ]),
    actions: [],
  })));
}

function sharedCareerProfiles(): BugCheck {
  const rows = db.prepare(`
    WITH shown AS (
      -- A UFCStats page with no UFC bout (a booking that fell through) is no
      -- profile anyone sees; the signee stays the one shown until they fight.
      SELECT cp.source_url, fr.id, fr.name, fr.signee FROM career_profiles cp JOIN fighters fr ON fr.id = cp.fighter_id
      WHERE cp.status = 'verified' AND (fr.signee = 1 OR ${ufcFightExistsSql("fr.id", "f")}))
    SELECT * FROM shown WHERE source_url IN (SELECT source_url FROM shown GROUP BY source_url HAVING COUNT(*) > 1)
    ORDER BY source_url, signee, name
  `).all() as { source_url: string; id: string; name: string; signee: number }[];
  const groups = new Map<string, typeof rows>();
  for (const row of rows) groups.set(row.source_url, [...(groups.get(row.source_url) ?? []), row]);
  return check({
    id: "career-shared-source",
    group: "Fighters",
    label: "One person with two profiles",
    description: "Two fighters were verified against the same Sherdog page, so they are one person with two profiles, usually a signee whose Wikipedia name differs from UFCStats' (Joseph / Joe). Their opponents can't be linked to either. Re-read the roster moves to drop the signee; if the names don't match, extend the name matching in server/src/roster-moves.ts.",
    grade: "minor",
  }, [...groups.entries()].map(([url, group]): BugItem => ({
    key: url,
    title: group.map((row) => row.name).join(" / "),
    subtitle: `${group.length} profiles`,
    facts: group.map((row) => [row.name, row.signee ? "signee" : "UFCStats"]),
    links: [...group.map((row) => fighterLink(row.id, row.name)), { label: "Sherdog", href: url }],
    actions: group.some((row) => row.signee) ? [{ id: "roster-moves", label: "Re-read roster moves", target: "roster" }] : [],
  })));
}

function searchAliasMisses(): BugCheck {
  // The same fighters search indexes: those with a UFC bout.
  const counts = new Map((db.prepare(`
    SELECT fr.norm_name, COUNT(*) AS n FROM fighters fr WHERE ${ufcFightExistsSql("fr.id", "f")} GROUP BY fr.norm_name
  `).all() as { norm_name: string; n: number }[]).map((row) => [row.norm_name, row.n]));
  return check({
    id: "search-alias-misses",
    group: "Fighters",
    label: "Search aliases that miss",
    description: "A name in server/src/search-aliases.ts no longer matches exactly one fighter with a UFC bout, so its aliases find nobody or more than one fighter. Fix the name in the file.",
    grade: "minor",
  }, Object.keys(SEARCH_ALIASES).flatMap((name): BugItem[] => {
    const found = counts.get(normName(name)) ?? 0;
    return found === 1 ? [] : [{
      key: name,
      title: name,
      subtitle: found ? `${found} fighters share this name` : "No fighter with this name",
      facts: [["Aliases", SEARCH_ALIASES[name].join(", ")]],
      links: [],
      actions: [],
    }];
  }));
}

function awardLinkMisses(): BugCheck {
  return check({
    id: "award-link-misses",
    group: "Fighters",
    label: "Awards that miss a fighter or bout",
    description: "A UFC award in server/src/awards-data.ts names a fighter or a dated bout the archive no longer finds, so it shows without a link and is missing from the profile and matchup. Fix the name or date in the file.",
    grade: "minor",
  }, awardMisses().map((miss): BugItem => ({
    key: `${miss.category}:${miss.row.period}`,
    title: `${miss.category} ${miss.row.period}`,
    subtitle: `Not found: ${miss.missing}`,
    facts: [["Winner", miss.row.winner], ...(miss.row.opponent ? [["Opponent", miss.row.opponent] as [string, string]] : [])],
    links: [],
    actions: [],
  })));
}

function awardYearMissing(): BugCheck {
  const year = awardYearDue(new Date().toISOString().slice(0, 10));
  return check({
    id: "award-year-missing",
    group: "Fighters",
    label: "Awards missing the latest year",
    description: "Sherdog has published its year-end awards and server/src/awards-data.ts does not have them yet. Read each award's article from the index and add one row per category at the top of its list; the awards test then checks every UFC bout against the archive.",
    grade: "must",
  }, year ? [{
    key: String(year),
    title: `${year} awards are not in the list`,
    subtitle: "One row to add in each category",
    facts: [],
    links: [{ label: AWARDS_SOURCE.name, href: AWARDS_SOURCE.url }],
    actions: [],
  }] : []);
}

function antidopingMisses(): BugCheck {
  const synced = Number(getMeta("antidoping_synced_at") ?? 0);
  const thisYear = new Date().getUTCFullYear();
  const error = getMeta("antidoping_error");
  const stale: BugItem[] = error || Date.now() - synced > 3 * 86_400_000 ? [{
    key: "sync",
    title: error ? "Test history refresh failed" : synced ? "Test history not read for 3 days" : "Test history never read online",
    subtitle: error || "The daily read hasn't succeeded; bundled data stays available",
    facts: [],
    links: [{ label: "UFC Anti-Doping test history", href: ANTIDOPING_SOURCE }],
    actions: [{ id: "antidoping", label: "Read again", target: "all" }],
  }] : [];
  return check({
    id: "antidoping-misses",
    group: "Fighters",
    label: "Fighters with no anti-doping tests in a year they fought",
    description: "The UFC Anti-Doping Program lists athletes by registered name. Review the source before adding a name to SOURCE_NAMES in server/src/antidoping.ts; spelling similarity alone is not identity evidence. Current and previous years refresh daily, history monthly. Read again rechecks every year. Years before last are graded OK.",
    grade: (item) => item.key === "sync" ? "must" : Number(item.key.split(":")[1]) >= thisYear - 1 ? "minor" : "ok",
  }, [...stale, ...antidopingGaps().map((gap): BugItem => ({
    key: `${gap.id}:${gap.year}`,
    title: gap.name,
    subtitle: `Fought in ${gap.year}, no tests tied that year`,
    facts: gap.unmatched.length ? [["Leads", gap.unmatched.join(", ")]] : [],
    links: [fighterLink(gap.id, gap.name), { label: `${gap.year} tests`, href: `${ANTIDOPING_SOURCE}?year=${gap.year}` }],
    actions: [],
  }))]);
}

function antidopingUnlinked(): BugCheck {
  return check({
    id: "antidoping-unlinked",
    group: "Fighters",
    label: "Unlinked anti-doping test records",
    description: "Every source row without a confirmed profile link, including people not yet booked and years without a bout. These rows are retained, never counted as zero or assigned by spelling similarity. Review identity evidence and add a verified SOURCE_NAMES alias when appropriate, then read again.",
    grade: () => "minor",
  }, unlinkedAntidopingRows().map((row) => ({
    key: `${row.year}:${row.name}`,
    title: row.name,
    subtitle: `${row.year}: ${row.tests} test sessions, no confirmed profile link`,
    facts: [],
    links: [{ label: `${row.year} source table`, href: `${ANTIDOPING_SOURCE}?year=${row.year}` }],
    actions: [{ id: "antidoping", label: "Read again", target: "all" }],
  })));
}

// ---------------------------------------------------------------------------
// fights, events, fighters

function decisionsWithoutJudges(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.method, f.detail_fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method LIKE '%DEC' AND (f.detail_json IS NULL OR f.detail_json NOT LIKE '%"judges":[{%')
      -- UFCStats has no scorecards for 2002 and earlier, so nothing there is fixable.
      AND e.date >= '2003-01-01'
    ORDER BY e.date DESC
  `).all() as (FightRow & { method: string; detail_fetched_at: number | null })[];
  return check({
    id: "decision-no-judges",
    group: "Fights & events",
    label: "Decisions without judges' scorecards",
    description: "The bout went to the judges but no scorecards are stored, so it's missing from the judges' room and the scorecard panel. Bouts from 2002 and earlier are skipped, since UFCStats never had their scorecards. For recent bouts, re-fetching usually fixes it.",
    grade: recent([[3, "must"], [365, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Method", fight.method], ["Detail fetched", ago(fight.detail_fetched_at)]],
    actions: [{ id: "detail", label: "Re-fetch fight detail", target: fight.id }],
  })));
}

/** Finishes with no line saying how they came. UFCStats prints none for most
 *  doctor stoppages, but names them in the method, and that is shown instead. */
function finishesWithoutDetail(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.method, f.method_details, f.detail_fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method IN ('KO/TKO', 'SUB', 'DQ')
      AND COALESCE(TRIM(json_extract(f.detail_json, '$.detailsText')), '') = ''
      -- "TKO - Doctor's Stoppage" says how it ended; the profile shows that.
      AND COALESCE(json_extract(f.detail_json, '$.methodInfo.Method'), '') NOT LIKE '% - %'
    ORDER BY e.date DESC
  `).all() as (FightRow & { method: string; method_details: string | null; detail_fetched_at: number | null })[];
  return check({
    id: "finish-no-detail",
    group: "Fights & events",
    label: "Finishes without how they ended",
    description: "KO/TKOs, submissions and disqualifications whose UFCStats fight page gives no detail line (\"Knee to Head In Clinch\", \"Rear Naked Choke\"), so the profile's bout row shows only the method, or the card's one-word version when it has one. A doctor's stoppage with no line shows \"Doctor's Stoppage\" from the fight's method and isn't listed; for a bout just fought, re-fetching usually fills it.",
    grade: recent([[3, "must"]], "minor"),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Method", fight.method], ["Card's short line", fight.method_details || "none"], ["Detail fetched", ago(fight.detail_fetched_at)]],
    actions: [{ id: "detail", label: "Re-fetch fight detail", target: fight.id }],
  })));
}

/** FightOdds.io boards whose cancelled bouts couldn't be read, and cards we
 *  list that it has no board for: their cancellations are missing. */
function cancelledBoutsUnread(): BugCheck {
  const items: BugItem[] = [];
  const listedAt = Number(getMeta("cancelled_boards_listed_at")) || null;
  const listError = getMeta("cancelled_boards_error");
  // Blocked by FightOdds.io's firewall, its boards wait; UFCStats card drops
  // and event articles still list each card's cancellations meanwhile.
  const blocked = /Cloudflare blocked this server/.test(`${listError} ${getMeta("fightodds_error") ?? ""}`);
  if (listError || !listedAt || Date.now() - listedAt > 2 * 86_400_000) {
    items.push({
      key: "list",
      title: "FightOdds.io UFC event list",
      subtitle: listError || (listedAt ? "Not read in two days" : "Never read"),
      date: new Date().toISOString().slice(0, 10),
      facts: [["Last read", ago(listedAt)]],
      links: [{ label: "FightOdds.io", href: "https://fightodds.io/upcoming-mma-events/ufc" }],
      actions: [{ id: "cancelled", label: "Read again", target: "list" }],
    });
  }
  const boards = db.prepare(`SELECT pk, date, slug, name, read_at, error FROM cancelled_boards
    WHERE error != '' OR read_at IS NULL ORDER BY date DESC`).all() as { pk: number; date: string; slug: string; name: string; read_at: number | null; error: string }[];
  const unread = boards.filter((board) => !board.error);
  for (const board of boards.filter((board) => board.error)) {
    items.push({
      key: `board:${board.pk}`,
      title: board.name,
      subtitle: board.error,
      date: board.date,
      facts: [["Last read", ago(board.read_at)]],
      links: [{ label: "FightOdds.io", href: `https://fightodds.io/mma-events/${board.pk}/${board.slug}/odds` }],
      actions: [{ id: "cancelled", label: "Re-read board", target: String(board.pk) }],
    });
  }
  // The archive is read a batch at a time; until it's through, one line says so.
  if (unread.length) {
    items.push({
      key: "unread",
      title: `${unread.length.toLocaleString("en-US")} ${unread.length === 1 ? "board" : "boards"} not read yet`,
      subtitle: `Newest: ${unread[0].name}`,
      date: unread[0].date,
      facts: [["Oldest", unread.at(-1)!.date]],
      links: [],
      actions: [{ id: "cancelled", label: "Read newest now", target: String(unread[0].pk) }],
    });
  }
  // A card we list with no board on its date: FightOdds.io has a board for
  // every UFC card since 2008 (all 695 when this was written), so a missing
  // one is a gap, not the source's age.
  const orphans = listedAt ? db.prepare(`SELECT e.id, e.name, e.date FROM events e
    WHERE e.date >= '2008-01-01' AND e.date <= date('now', '+21 days')
      AND NOT EXISTS (SELECT 1 FROM cancelled_boards b WHERE b.date BETWEEN date(e.date, '-1 day') AND date(e.date, '+1 day'))
    ORDER BY e.date DESC`).all() as { id: string; name: string; date: string }[] : [];
  for (const event of orphans) {
    items.push({
      key: `event:${event.id}`,
      title: event.name,
      subtitle: "No FightOdds.io board on this date",
      date: event.date,
      facts: [],
      links: [eventLink(event.id), { label: "FightOdds.io", href: "https://fightodds.io/upcoming-mma-events/ufc" }],
      actions: [{ id: "cancelled", label: "Re-read event list", target: "list" }],
    });
  }
  return check({
    id: "cancelled-unread",
    group: "Fights & events",
    label: "Cancelled bouts not read",
    description: "Profiles list a fighter's cancelled bouts (behind the Cancelled switch on Fights) from FightOdds.io, which keeps every bout ever posted to a UFC card and flags the ones that fell through, with both fighters linked to their UFCStats page. It began keeping them in October 2013: an earlier card's cancellations are only on its event page, from Wikipedia. Its board list is read daily, each coming card every six hours and every past card once after it's over. Listed here: the board list or a board that failed (check the error; \"Unknown query\" means FightOdds.io rebuilt its app, see the FightOdds.io check under Odds), boards the archive pass hasn't reached yet, and cards we list that have no board on their date, whose cancellations are missing. Bouts UFCStats drops from a coming card, and the article's scrapped bouts, are listed without it, so while FightOdds.io's firewall blocks this server everything here is minor.",
    grade: (item) => blocked && item.key !== "unread" ? "minor"
      : item.key === "list" ? "must"
      : item.key === "unread" ? "ok"
        : (daysFrom(item.date) ?? -999) >= -3 ? "must" : "minor",
  }, items);
}

/** Cancelled bouts with a corner we couldn't tie to a fighter: they're missing
 *  from that fighter's profile. */
function cancelledBoutsUnlinked(): BugCheck {
  const rows = db.prepare(`SELECT slug, board_pk, date, event_name, weight_class, f1_id, f2_id, f1_name, f2_name
    FROM cancelled_bouts WHERE f1_id IS NULL OR f2_id IS NULL ORDER BY date DESC`).all() as
    { slug: string; board_pk: number; date: string; event_name: string; weight_class: string; f1_id: string | null; f2_id: string | null; f1_name: string; f2_name: string }[];
  return check({
    id: "cancelled-unlinked",
    group: "Fights & events",
    label: "Cancelled bouts with an unknown fighter",
    description: "A cancelled bout whose corner FightOdds.io hasn't linked to a UFCStats page, and whose name matches no fighter we hold (or more than one), so it's missing from that fighter's profile. Usually a fighter whose UFC debut never happened. Once FightOdds.io links the corner or the fighter reaches UFCStats, re-reading the board fixes it.",
    grade: (item) => (daysFrom(item.date) ?? -999) >= -7 ? "minor" : "ok",
  }, rows.map((row) => ({
    key: row.slug,
    title: `${row.f1_name} vs ${row.f2_name}`,
    subtitle: `${row.event_name}${row.weight_class ? ` · ${row.weight_class}` : ""}`,
    date: row.date,
    facts: [["Unknown", [row.f1_id ? "" : row.f1_name, row.f2_id ? "" : row.f2_name].filter(Boolean).join(", ")]],
    links: [
      ...[[row.f1_id, row.f1_name], [row.f2_id, row.f2_name]].filter(([id]) => id && hasUfcFight(id)).map(([id, name]) => fighterLink(id!, name!)),
      { label: "FightOdds.io", href: `https://fightodds.io/fights/${row.slug}/odds` },
    ],
    actions: [{ id: "cancelled", label: "Re-read board", target: String(row.board_pk) }],
  })));
}

export function decisionsWithoutJudgeRounds(): BugCheck {
  const linkedEvents = new Set((db.prepare("SELECT DISTINCT event_id FROM verdict_events WHERE event_id IS NOT NULL").all() as { event_id: string }[]).map(row => row.event_id));
  const candidates = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.method, f.detail_json, f.judge_rounds_json, f.verdict_checked_at, f.ufc_rounds_checked_at, e.ufc_event_id
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method LIKE '%DEC' AND e.date >= '2003-01-01'
    ORDER BY e.date DESC
  `).all() as (FightRow & { method: string; detail_json: string | null; judge_rounds_json: string | null; verdict_checked_at: number | null; ufc_rounds_checked_at: number | null; ufc_event_id: number | null })[];
  const rows = candidates.filter(fight => {
    if (!fight.judge_rounds_json) return true;
    try {
      const detail = fight.detail_json ? JSON.parse(fight.detail_json) : null;
      const imported = JSON.parse(fight.judge_rounds_json);
      return !hasCompleteJudgeRounds(Array.isArray(detail?.judges) ? detail.judges : [],
        Array.isArray(imported?.judges) ? imported.judges : []);
    } catch { return true; }
  });
  return check({
    id: "decision-no-judge-rounds",
    group: "Scorecards",
    label: "Official cards missing round scores",
    description: "Decisions since 2003 where one or more official cards still lack round scores. ufc.com's fight feed (read within minutes of a decision), Verdict and MMA Decisions are matched by both fighter names, and each judge's final total is verified before rounds are attached.",
    grade: recent([[7, "minor"]]),
  }, rows.map(fight => fightItem(fight, {
    facts: [["Official totals", fight.detail_json?.includes('"judges"') ? "yes" : "no"], ["ufc.com checked", ago(fight.ufc_rounds_checked_at)], ["Verdict checked", ago(fight.verdict_checked_at)]],
    links: [{ label: "Verdict events", href: "https://verdictmma.com/events" }],
    actions: [
      ...(fight.ufc_event_id ? [{ id: "ufc-rounds" as const, label: "Re-read ufc.com feed", target: fight.id }] : []),
      ...(linkedEvents.has(fight.event_id) ? [{ id: "verdict" as const, label: "Re-read scorecards", target: fight.id }] : []),
    ],
  })));
}

/** Decisions whose point deductions can't be shown: a round no judge scored
 *  10 with no deduction to explain it, or a stated deduction that doesn't fit
 *  every judge's card. Nothing is inferred; the matchup shows only a fit. */
function pointDeductionsUnshown(): BugCheck {
  const candidates = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.detail_json, f.judge_rounds_json, f.deductions_json, f.deductions_checked_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method LIKE '%DEC' AND (f.judge_rounds_json IS NOT NULL OR f.deductions_json IS NOT NULL)
    ORDER BY e.date DESC
  `).all() as (FightRow & { detail_json: string | null; judge_rounds_json: string | null; deductions_json: string | null; deductions_checked_at: number | null })[];
  const linkedEvents = new Set((db.prepare("SELECT DISTINCT event_id FROM verdict_events WHERE event_id IS NOT NULL").all() as { event_id: string }[]).map(row => row.event_id));
  const items = candidates.flatMap(fight => {
    const { cards, record } = fightDeductionState(fight);
    // Without round cards nothing can be checked; re-reading MMA Decisions
    // can't help, and "Official cards missing round scores" lists the gap.
    if (!cards.some(card => card.rounds?.length)) return [];
    const problem = fight.deductions_json && !record ? "Unreadable point deduction record" : deductionProblem(cards, record?.items ?? []);
    if (!problem) return [];
    const listed = record?.items.map(item => `${item.side === "f1" ? fight.f1_name : fight.f2_name}, round ${item.round}, −${item.points}${item.reason ? ` (${item.reason})` : ""}`).join("; ");
    return [fightItem(fight, {
      facts: [["Problem", problem], [record?.source ?? "MMA Decisions", record ? listed || "no deduction listed" : "page not read or not matched"], ["Checked", ago(fight.deductions_checked_at)]],
      links: record ? [{ label: `${record.source} page`, href: record.sourceUrl }] : [],
      actions: [{ id: "deductions" as const, label: "Re-read MMA Decisions", target: fight.id },
        ...(linkedEvents.has(fight.event_id) ? [{ id: "verdict" as const, label: "Re-read Verdict MMA", target: fight.id }] : [])],
    })];
  });
  return check({
    id: "point-deductions-unshown",
    group: "Scorecards",
    label: "Point deductions that can't be shown",
    description: "Decisions with round cards and an unreadable deduction record, a round no judge scored 10 without a stated deduction to explain it, or a stated deduction that doesn't fit every judge's round card. These records cannot automatically override fan cards. Re-read MMA Decisions to repair them, or Verdict MMA while that site is unreachable (its round data stands in until MMA Decisions is read, after the event article's Wikipedia results notes, which are re-read hourly for 45 days).",
    grade: "minor",
  }, items);
}

/** Decisions whose MMA Decisions page hasn't been read yet: the hourly pass
 *  works through them newest first, so this empties as the archive fills in. */
function mmaDecisionsUnread(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS} FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method LIKE '%DEC' AND f.deductions_checked_at IS NULL
    ORDER BY e.date DESC
  `).all() as FightRow[];
  const blockedAt = Number(getMeta(MMA_DECISIONS_BLOCKED)) || null;
  const blocked: BugItem[] = blockedAt ? [{ key: "blocked", title: "MMA Decisions refuses this server", subtitle: "HTTP 403 for every page; retried daily",
    date: new Date(blockedAt).toISOString().slice(0, 10), facts: [["Last refused", ago(blockedAt)], ["Effect", "No new media scores or judges' round scores; point deductions come from Wikipedia results notes and Verdict MMA"]],
    links: [{ label: "MMA Decisions", href: "https://mmadecisions.com/" }], actions: [] }] : [];
  return check({
    id: "mma-decisions-unread",
    group: "Scorecards",
    label: "Decisions not yet read from MMA Decisions",
    description: "Decisions whose MMA Decisions page (point deductions and media scores) hasn't been read. The hourly pass reads every recent decision and 200 older ones, newest first, so after a reset the archive fills in within about a day.",
    grade: recent([[7, "minor"]]),
  }, [...blocked, ...rows.map(fight => fightItem(fight, { actions: [{ id: "media", label: "Read MMA Decisions", target: fight.id }] }))]);
}

/** Media scores that are missing where they should exist, or that dropped
 *  cards whose stated winner disagrees with their own score. */
function mediaScoresIncomplete(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.media_scores_json, f.deductions_checked_at FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method LIKE '%DEC' AND f.deductions_checked_at IS NOT NULL
      AND ((f.media_scores_json IS NULL AND e.date BETWEEN date('now', '-90 days') AND date('now', '-3 days'))
        OR f.media_scores_json LIKE '%"dropped"%')
    ORDER BY e.date DESC
  `).all() as (FightRow & { media_scores_json: string | null; deductions_checked_at: number })[];
  const items = rows.flatMap(fight => {
    const media = storedMedia(fight.media_scores_json);
    if (fight.media_scores_json && !media?.dropped.length) return [];
    const dropped = media?.dropped.map(card => `${card.name || card.outlet}: ${card.f1Score}-${card.f2Score}, "${card.winner}"`).join("; ");
    return [fightItem(fight, {
      facts: media
        ? [["Problem", `${media.dropped.length} of ${media.dropped.length + media.items.length} media cards don't agree with their stated winner`], ["Dropped", dropped ?? ""], ["Checked", ago(fight.deductions_checked_at)]]
        : [["Problem", "No media cards: MMA Decisions has none yet, or no page matched this bout"], ["Checked", ago(fight.deductions_checked_at)]],
      links: media ? [{ label: "MMA Decisions page", href: media.sourceUrl }] : [],
      actions: [{ id: "media", label: "Re-read MMA Decisions", target: fight.id }],
    })];
  });
  return check({
    id: "media-scores-incomplete",
    group: "Scorecards",
    label: "Media scores missing or dropped",
    description: "Recent decisions (3 to 90 days old) with no media cards after their MMA Decisions page was read, and any decision where a journalist's card was dropped because its stated winner (or draw) doesn't match its score or names neither fighter. Dropped cards are never shown.",
    grade: "minor",
  }, items);
}

/** Decisions with round cards whose UFCStats round tables are missing or
 *  unreadable: they have no stats card, and their rounds are left out of every
 *  judge's "How they score" and the stats model behind it. */
function decisionsWithoutStatsCard(): BugCheck {
  const state = judging();
  const missing = [...state.fights].filter(([, entry]) => !entry.stats && entry.officiated.cards.some((card) => card.rounds.length)).map(([id]) => id);
  const rows = missing.length ? db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.method, f.detail_fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.id IN (${missing.map(() => "?").join(",")})
    ORDER BY e.date DESC
  `).all(...missing) as (FightRow & { method: string; detail_fetched_at: number | null })[] : [];
  return check({
    id: "decision-no-stats-card",
    group: "Scorecards",
    label: "Decisions without round-by-round stats",
    description: "Decisions with judges' round cards but no complete UFCStats round tables (significant strikes, head and ground strikes, control). They get no stats card on the matchup or the Controversial list, and their rounds are left out of each judge's scoring tendencies. Re-fetching the fight detail usually fixes it.",
    grade: recent([[7, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Method", fight.method], ["Detail fetched", ago(fight.detail_fetched_at)]],
    actions: [{ id: "detail", label: "Re-fetch fight detail", target: fight.id }],
  })));
}

export function fightsWithoutCommunityScores(): BugCheck {
  const linkedEvents = new Set((db.prepare("SELECT DISTINCT event_id FROM verdict_events WHERE event_id IS NOT NULL").all() as { event_id: string }[]).map(row => row.event_id));
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.method, f.round, f.verdict_checked_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND (f.method LIKE '%DEC' OR CAST(f.round AS INTEGER) > 1)
      AND (f.community_score_json IS NULL OR json_valid(f.community_score_json) = 0)
      AND (e.date >= date('now', '-30 day') OR f.verdict_error IS NOT NULL OR NOT EXISTS (SELECT 1 FROM verdict_events v
        WHERE v.event_id = e.id AND v.checked_at > (julianday(e.date) + 1 - 2440587.5) * 86400000))
    ORDER BY e.date DESC
  `).all() as (FightRow & { method: string; round: string | null; verdict_checked_at: number | null })[];
  return check({
    id: "fight-no-community-scores",
    group: "Scorecards",
    label: "Fights missing community scorecards",
    description: "Completed bouts with at least one scoreable round but no imported community aggregate. After 30 days a bout is left out once its Verdict card has been read since the fight: Verdict has no fan cards for it, or doesn't list it (many older prelims). The background pass re-reads those every 90 days, since fans keep scoring the archive. Imported counts and averages stay separate from user profiles and are weighted with new ufc.sh cards at read time.",
    grade: recent([[7, "minor"]]),
  }, rows.map(fight => fightItem(fight, {
    facts: [["Method", fight.method ?? "unknown"], ["Rounds reached", fight.round ?? "unknown"], ["Verdict checked", ago(fight.verdict_checked_at)]],
    links: [{ label: "Verdict events", href: "https://verdictmma.com/events" }],
    actions: linkedEvents.has(fight.event_id) ? [{ id: "verdict", label: "Re-read scorecards", target: fight.id }] : [],
  })));
}

export function invalidCommunityScores(): BugCheck {
  const rows = db.prepare(`SELECT ${FIGHT_COLUMNS}, f.method, f.round, f.detail_json, f.community_score_json
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.community_score_json IS NOT NULL ORDER BY e.date DESC`)
    .all() as (FightRow & { method: string; round: string | null; detail_json: string | null; community_score_json: string })[];
  const invalid = rows.filter(fight => !parseCommunityScorecard(fight.community_score_json, completedScorecardRounds(fight)));
  return check({
    id: "fight-invalid-community-scores", group: "Scorecards", label: "Community scorecards with incompatible rounds or averages",
    description: "Stored source aggregates must cover exactly the bout's completed rounds, with consecutive rounds and totals consistent with their round averages. Incompatible aggregates are excluded from displayed averages until the source is corrected.",
    grade: recent([[7, "minor"]]),
  }, invalid.map(fight => {
    let source: any = null;
    try { source = JSON.parse(fight.community_score_json); } catch { /* malformed source */ }
    const matched = typeof source?.sourceUrl === "string"
      ? source.sourceUrl.match(/^https:\/\/verdictmma\.com\/event\/(\d+)\/fight\/\d+$/) : null;
    return fightItem(fight, {
      facts: [["Completed rounds", String(completedScorecardRounds(fight))],
        ["Source rounds", Array.isArray(source?.rounds) ? String(source.rounds.length) : "invalid"]],
      links: matched ? [{ label: "Stored scorecard", href: source.sourceUrl }] : [],
      actions: matched ? [{ id: "verdict", label: "Re-read source scorecards", target: `card:${matched[1]}` }] : [],
    });
  }));
}

function basePenaltyCommunityScores(): BugCheck {
  const pending = new Map(basePenaltyGrids().map(fight => [fight.id, fight]));
  const rows = pending.size ? (db.prepare(`SELECT ${FIGHT_COLUMNS} FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.id IN (SELECT value FROM json_each(?)) ORDER BY e.date DESC`).all(JSON.stringify([...pending.keys()])) as FightRow[]) : [];
  return check({
    id: "fight-community-base-penalties", group: "Scorecards", label: "Fan cards on penalised bouts not yet checked for Verdict's own deductions",
    description: "Since late 2026 Verdict takes the referee's point deductions off some of its fan grids itself (Albazi–Costa R2 7.77, his point taken) and leaves others as base scores (Stamann–Song, 2019); its page data says which. These grids were stored without that, so ufc.sh takes the penalty off as if they were base scores, which loses it twice on a grid Verdict already adjusted. The background pass re-reads them with the page data (a few cards a pass, each bout at most daily). One that stays here means Verdict's page data no longer matches its grid.",
    grade: () => "minor",
  }, rows.map(fight => fightItem(fight, {
    facts: [["Verdict checked", ago(pending.get(fight.id)?.verdict_checked_at ?? null)]],
    actions: [{ id: "verdict", label: "Re-read Verdict MMA", target: fight.id }],
  })));
}

function verdictImportErrors(): BugCheck {
  const fights = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.verdict_error, f.verdict_checked_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.verdict_error IS NOT NULL ORDER BY e.date DESC
  `).all() as (FightRow & { verdict_error: string; verdict_checked_at: number | null })[];
  const cards = db.prepare(`SELECT verdict_id, date, checked_at, error FROM verdict_events
    WHERE error IS NOT NULL ORDER BY verdict_id DESC`).all() as { verdict_id: number; date: string | null; checked_at: number; error: string }[];
  return check({
    id: "verdict-import-errors",
    group: "Scorecards",
    label: "Verdict reads that failed",
    description: "The last read of these Verdict pages failed: the page didn't load, didn't parse, or named other fighters. The background pass retries on its schedule; a retry here reads the card again now.",
    grade: recent([[7, "must"], [365, "minor"]]),
  }, [
    ...fights.map(fight => fightItem(fight, {
      facts: [["Error", fight.verdict_error], ["Verdict checked", ago(fight.verdict_checked_at)]],
      actions: [{ id: "verdict", label: "Retry Verdict", target: fight.id }],
    })),
    ...cards.map(card => ({
      key: `verdict-${card.verdict_id}`,
      title: `Verdict card ${card.verdict_id}`,
      date: card.date ?? undefined,
      facts: [["Error", card.error], ["Tried", ago(card.checked_at)]] as [string, string][],
      links: [{ label: "Verdict card", href: `https://verdictmma.com/event/${card.verdict_id}` }],
      actions: [{ id: "verdict" as const, label: "Retry Verdict", target: `card:${card.verdict_id}` }],
    })),
  ]);
}

/** Verdict MMA pick cards (`verdict-picks.ts`) whose last read failed. */
function verdictPickErrors(): BugCheck {
  const cards = db.prepare(`SELECT verdict_id, date, checked_at, error FROM verdict_pick_cards
    WHERE error IS NOT NULL ORDER BY verdict_id DESC`).all() as { verdict_id: number; date: string | null; checked_at: number; error: string }[];
  return check({
    id: "verdict-pick-errors",
    group: "Missing data",
    label: "Verdict picks reads that failed",
    description: "The last read of these Verdict cards' fan picks failed, so their bouts keep the picks of an earlier read, or none. Open cards are retried on their schedule and archive cards when the walk passes them; a retry here reads the card again now.",
    grade: recent([[7, "must"], [365, "minor"]]),
  }, cards.map(card => ({
    key: `verdict-picks-${card.verdict_id}`,
    title: `Verdict card ${card.verdict_id}`,
    date: card.date ?? undefined,
    facts: [["Error", card.error], ["Tried", ago(card.checked_at)]] as [string, string][],
    links: [{ label: "Verdict card", href: `https://verdictmma.com/event/${card.verdict_id}` }],
    actions: [{ id: "verdict-picks" as const, label: "Read picks again", target: `card:${card.verdict_id}` }],
  })));
}

/** The trust checks on Verdict's picks: a card still taking picks that the
 * background pass has stopped reading, and a final split whose prices fit no
 * total, the first sign Verdict changed how it prices. */
function verdictPickDrift(): BugCheck {
  // Overdue by more than three hours on the card's own schedule.
  const now = Date.now();
  const stale = (db.prepare(`SELECT verdict_id, date, checked_at, error FROM verdict_pick_cards
    WHERE final = 0 AND event_id IS NOT NULL AND date BETWEEN date('now', '-30 day') AND date('now', '+30 day')
    ORDER BY date`).all() as { verdict_id: number; date: string; checked_at: number; error: string | null }[])
    .filter(card => card.checked_at < now - verdictPickEvery(card.date, true, now, !!card.error?.startsWith("empty:")) - 3 * 3_600_000);
  const unfit = db.prepare(`SELECT verdict_id, date, checked_at, unfit FROM verdict_pick_cards
    WHERE final = 1 AND unfit > 0 ORDER BY date DESC`).all() as { verdict_id: number; date: string; checked_at: number; unfit: number }[];
  const item = (card: { verdict_id: number; date: string; checked_at: number }, kind: string, facts: [string, string][]) => ({
    key: `verdict-picks-${kind}-${card.verdict_id}`,
    title: `Verdict card ${card.verdict_id}`,
    date: card.date,
    facts,
    links: [{ label: "Verdict card", href: `https://verdictmma.com/event/${card.verdict_id}` }],
    actions: [{ id: "verdict-picks" as const, label: "Read picks again", target: `card:${card.verdict_id}` }],
  });
  return check({
    id: "verdict-pick-drift",
    group: "Missing data",
    label: "Verdict picks that may be wrong",
    description: "Cards still taking picks (or whose final read was missed) more than three hours overdue for a read on their schedule, so their bouts show stale Verdict picks; and finished cards with bouts whose Verdict prices fit no pick total, which show no Verdict picks. Many of the second at once means Verdict changed how it prices picks and verdict-picks.ts needs updating.",
    grade: recent([[7, "must"], [365, "minor"]]),
  }, [
    ...stale.map(card => item(card, "stale", [["Last read", ago(card.checked_at)]])),
    ...unfit.map(card => item(card, "unfit", [["Bouts whose prices fit no total", String(card.unfit)], ["Read", ago(card.checked_at)]])),
  ]);
}

/** Bouts whose community picks show none of Verdict MMA's fans' picks, by
 * the same test the Predict tab applies (`externalPicks`). */
function verdictPicksMissing(): BugCheck {
  const fights = (db.prepare(`SELECT ${FIGHT_COLUMNS}, f.verdict_picks_json FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.date BETWEEN '2016-11-12' AND date('now', '+35 day') ORDER BY e.date DESC, f.ord`).all() as (FightRow & { verdict_picks_json: string | null })[])
    .filter(fight => !externalPicks(fight.verdict_picks_json, fight));
  const cards = new Map<string, { verdict_id: number; association: string | null; read_at: number | null }[]>();
  for (const card of db.prepare(`SELECT event_id, verdict_id, association, read_at FROM verdict_pick_cards
    WHERE event_id IS NOT NULL ORDER BY verdict_id`).all() as { event_id: string; verdict_id: number; association: string | null; read_at: number | null }[]) {
    cards.set(card.event_id, [...cards.get(card.event_id) ?? [], card]);
  }
  return check({
    id: "verdict-picks-missing",
    group: "Missing data",
    label: "Bouts without Verdict picks",
    description: "Bouts whose community picks include no Verdict MMA fan picks: Verdict has no card for them yet, the archive walk (newest first) hasn't read their card, Verdict took no picks on the bout (a late replacement), its prices fit no total, or the matchup changed since it was read. Verdict took picks on main cards from UFC 205 (November 2016) and on prelims only from 2024, so older prelims are expected here. Each lists the Verdict cards matched to its event; reading one again fetches it now.",
    grade: item => {
      const days = daysFrom(item.date) ?? -9999;
      return days >= -7 && days <= 7 ? "must" : days >= -365 ? "minor" : "ok";
    },
  }, fights.map(fight => {
    const read = cards.get(fight.event_id) ?? [];
    return fightItem(fight, {
      facts: [["Verdict cards", read.length ? read.map(card => `${card.verdict_id} (${card.association ?? "?"}, read ${ago(card.read_at)})`).join(", ") : "none matched yet"]],
      links: read.map(card => ({ label: `Verdict card ${card.verdict_id}`, href: `https://verdictmma.com/event/${card.verdict_id}` })),
      actions: read.map(card => ({ id: "verdict-picks" as const, label: `Read card ${card.verdict_id} again`, target: `card:${card.verdict_id}` })),
    });
  }));
}

/** Tonight's safety net for `verdict-live.ts`: a read that goes wrong only
 * shows as a bout with no live state, on a card that otherwise imports fine. */
export function verdictLiveMissed(): BugCheck {
  const fights = (db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.method, f.round, f.f1_outcome, f.f2_outcome, f.detail_json
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.date BETWEEN date('now', '-2 day') AND date('now') AND f.verdict_live_json IS NULL
    ORDER BY e.date DESC, f.ord
  `).all() as (FightRow & { method: string | null; round: string | null; f1_outcome: string | null; f2_outcome: string | null; detail_json: string | null })[])
    .filter(fight => fightIsComplete(fight) ? completedScorecardRounds(fight) > 0 : fightIsUnderway(fight));
  return check({
    id: "verdict-live-missed",
    group: "Scorecards",
    label: "Bouts Verdict's live read missed",
    description: "Bouts fought in the last two days past their first round with nothing read from Verdict MMA while they were on, so their rounds never opened from it and its fans' average never joined the Score tab. Finished bouts get their tally from the import regardless; a list covering a whole card or half of one means the live read has stopped working (see verdict-live.ts).",
    grade: "must",
  }, fights.map(fight => fightItem(fight, {
    facts: [["State", fightIsComplete(fight) ? `Finished, ${fight.method ?? "unknown"} round ${fight.round ?? "?"}` : "Being fought"]],
    links: [{ label: "Verdict events", href: "https://verdictmma.com/events" }],
  })));
}

function untrustworthyFightStats(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.round, f.f1_str, f.f2_str, f.f1_td, f.f2_td, f.f1_kd, f.f2_kd, f.f1_sub, f.f2_sub,
      f.detail_json, f.detail_fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.detail_json IS NOT NULL
      AND (f.f1_outcome IS NOT NULL OR f.f2_outcome IS NOT NULL)
    ORDER BY e.date DESC
  `).all() as (FightRow & { detail_fetched_at: number | null; detail_json: string })[];
  const items = rows.flatMap((fight) => {
    const issues = validateFightActions(fight);
    return issues.length ? [fightItem(fight, {
      facts: [["Problem", issues.join("; ")], ["Detail fetched", ago(fight.detail_fetched_at)]],
      actions: [{ id: "event", label: "Re-fetch event", target: fight.event_id }, { id: "detail", label: "Re-fetch fight detail", target: fight.id }],
    })] : [];
  });
  return check({
    id: "fight-stats-untrustworthy",
    group: "Fights & events",
    label: "Stored stats that contradict the source",
    description: "The stored fight page disagrees with the card's summary row, or its per-round tables stop short of the round the bout ended in — the shape of a page read while the bout was still being fought. Re-fetching the event and then the fight detail settles both.",
    grade: "critical",
  }, items);
}

/** The card row prints "--" in every stat column: UFCStats never recorded
 *  the bout's numbers (early 1990s cards), so re-fetching can't fill them. */
const unrecordedStats = (row: Record<string, unknown>) =>
  ["kd", "str", "td", "sub"].every(stat => row[`f1_${stat}`] === "--" && row[`f2_${stat}`] === "--");

/** Missing samples remain visible here rather than silently becoming zero rates. */
function careerStatGaps(): BugCheck {
  const unrecorded = new Set<string>();
  const items = fightIndex().fights.flatMap(fight => {
    const gaps = new Set<string>();
    if (fight.elapsed == null) gaps.add("Fight time");
    for (const side of fight.sides) {
      if (side.actions.significantStrikes?.attempted == null) gaps.add("Significant strike attempts");
      if (side.actions.takedowns?.attempted == null) gaps.add("Takedown attempts");
      if (!side.actions.knockdowns) gaps.add("Knockdowns");
      if (!side.actions.submissions) gaps.add("Submission attempts");
    }
    if (fight.sides.some(side => side.actions.control) && fight.sides.some(side => !side.actions.control)) gaps.add("Paired control time");
    if (gaps.size && unrecordedStats(fight.row)) unrecorded.add(fight.id);
    return gaps.size ? [fightItem({ ...fight.row, event_name: fight.eventName, date: fight.date }, {
      facts: [["Missing samples", [...gaps].join("; ")], ...(unrecorded.has(fight.id) ? [["UFCStats", "no stats recorded (--)"] as [string, string]] : [])],
      actions: [{ id: "event", label: "Re-fetch event", target: fight.eventId }, { id: "detail", label: "Re-fetch fight detail", target: fight.id }],
    })] : [];
  }).reverse();
  return check({
    id: "career-stat-gaps", group: "Fighters", label: "Career statistics missing samples",
    description: "Completed bouts missing attempt counts, recorded actions or fight time. Those samples are excluded from the corresponding career averages. Re-fetch the event and fight detail when the source has the data. Bouts whose UFCStats card prints \"--\" for every statistic (early 1990s cards) were never recorded and are graded OK.",
    grade: (item) => unrecorded.has(item.key) ? "ok" : "minor",
  }, items);
}

export function upcomingCardCoverage(now = Date.now()): BugCheck {
  const rows = db.prepare(`SELECT id, name, date, ufc_slug, segments_fetched_at FROM events
    WHERE complete = 0 AND date >= date('now', '-2 day')
      AND (ufc_slug IS NULL OR segments_fetched_at IS NULL OR segments_fetched_at < ?)
    ORDER BY date`).all(now - 30 * 60_000) as
    { id: string; name: string; date: string; ufc_slug: string | null; segments_fetched_at: number | null }[];
  return check({
    id: "upcoming-card-coverage", group: "Fights & events", label: "Upcoming cards missing a recent section check",
    description: "Every announced event needs a matched UFC page and a successful card read, even when it has no bouts yet. Missing pages and reads older than 30 minutes can conceal new sections. Re-read to discover the page and refresh its card; UFC may still have no placements published.",
    grade: ahead([[3, "must"], [14, "minor"]]),
  }, rows.map(event => ({
    key: event.id, title: event.name, date: event.date,
    facts: [["ufc.com page", event.ufc_slug ?? "not matched"], ["Sections read", ago(event.segments_fetched_at)]],
    links: [eventLink(event.id), ...(event.ufc_slug ? [{ label: "ufc.com event", href: `https://www.ufc.com/event/${event.ufc_slug}` }] : [])],
    actions: [{ id: "segments", label: event.ufc_slug ? "Re-read ufc.com card" : "Find ufc.com card", target: event.id }],
  })));
}

function upcomingWithoutSegment(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.ufc_slug, e.segments_fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 0 AND (
      f.segment IS NULL
      -- Without ufc.com's place, the bout sits where UFCStats lists it, which
      -- for a late addition is the bottom of the card, whatever it is booked on.
      OR (f.card_pos IS NULL
        AND EXISTS (SELECT 1 FROM fights o WHERE o.event_id = f.event_id AND o.card_pos IS NOT NULL)))
    ORDER BY e.date ASC, f.ord ASC
  `).all() as (FightRow & { ufc_slug: string | null; segments_fetched_at: number | null })[];
  return check({
    id: "upcoming-no-segment",
    group: "Fights & events",
    label: "Upcoming bouts not placed on ufc.com's card",
    description: "A bout is missing its section (early prelims, prelims or main card) or its place on ufc.com's card. Confirmed sections remain visible; unplaced bouts have their own confirmation notice. Bout start estimates wait for the full split. Missing positions fall back to UFCStats' list, which puts a late addition at the bottom. Tracked from announcement, even weeks out: ufc.com may not have listed the booking or published its section yet, its names differ from UFCStats, or the bout is off and UFCStats, which we can't read, hasn't dropped it. After six hours unread, a bout ufc.com's full feed leaves out on two reads is removed, unless a name matches a bout the feed adds.",
    grade: ahead([[3, "must"], [14, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["ufc.com slug", fight.ufc_slug ?? "none"], ["Segments read", ago(fight.segments_fetched_at)]],
    links: fight.ufc_slug ? [{ label: "ufc.com event", href: `https://www.ufc.com/event/${fight.ufc_slug}` }] : [],
    actions: fight.ufc_slug ? [{ id: "segments", label: "Re-read ufc.com card", target: fight.event_id }] : [],
  })));
}

function eventsWithoutBonuses(): BugCheck {
  return check({
    id: "event-bonuses",
    group: "Fights & events",
    label: "Completed cards missing bonus data",
    description: "An award field is unread or a card since 2007 has no post-fight awards. UFCStats can post bonuses after the results. These cards are checked again every six hours.",
    grade: item => (daysFrom(item.date) ?? 0) >= -1 ? "minor" : "must",
  }, missingBonuses().map((event): BugItem => ({
    key: event.id, title: event.name, date: event.date,
    facts: [["Last event read", ago(event.detail_fetched_at)]],
    links: [eventLink(event.id), { label: "UFCStats", href: `${UFCSTATS}/event-details/${event.id}` }],
    actions: [{ id: "event", label: "Re-read event", target: event.id }],
  })));
}

function staleEvents(): BugCheck {
  const rows = db.prepare(`
    SELECT e.id, e.name, e.date, e.detail_fetched_at,
      (SELECT COUNT(*) FROM fights f WHERE f.event_id = e.id) AS bouts,
      (SELECT COUNT(*) FROM fights f WHERE f.event_id = e.id AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL AND f.method IS NULL) AS open
    FROM events e
    WHERE (e.complete = 0 AND e.date < date('now', '-1 day'))
       OR (e.complete = 1 AND EXISTS (SELECT 1 FROM fights f WHERE f.event_id = e.id AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL AND f.method IS NULL))
       OR NOT EXISTS (SELECT 1 FROM fights f WHERE f.event_id = e.id)
       OR (e.complete = 0 AND e.date >= date('now') AND COALESCE(e.detail_fetched_at, 0) < ?)
    ORDER BY e.date DESC
  `).all(Date.now() - 60 * 60_000) as { id: string; name: string; date: string; detail_fetched_at: number | null; bouts: number; open: number }[];
  const fresh = new Set(rows.filter((event) => !event.bouts && (event.detail_fetched_at ?? 0) > Date.now() - 86_400_000).map((event) => event.id));
  return check({
    id: "event-stale",
    group: "Fights & events",
    label: "Events with missing results, no bouts or a stale card",
    description: "An overdue card is still awaiting results despite automatic retries, a completed event has bouts without a result, an event has no bouts at all, or an upcoming card hasn't been read from UFCStats in over an hour.",
    grade: (item) => {
      const days = daysFrom(item.date) ?? 0;
      // A card announced weeks out, freshly read, that UFCStats lists no bouts for yet.
      if (days > 21 && fresh.has(item.key)) return "ok";
      return Math.abs(days) <= 7 ? "critical" : days > 7 ? "minor" : "must";
    },
  }, rows.map((event): BugItem => ({
    key: event.id,
    title: event.name,
    date: event.date,
    facts: [["Bouts", String(event.bouts)], ["Without result", String(event.open)], ["Detail fetched", ago(event.detail_fetched_at)]],
    links: [eventLink(event.id), { label: "UFCStats", href: `${UFCSTATS}/event-details/${event.id}` }],
    actions: [{ id: "event", label: "Re-fetch event", target: event.id }],
  })));
}

function eventsWithoutWiki(): BugCheck {
  const rows = db.prepare(`
    SELECT id, name, date, wiki_checked_at FROM events
    WHERE complete = 1 AND wiki_title IS NULL AND wiki_checked_at IS NOT NULL
    ORDER BY date DESC
  `).all() as { id: string; name: string; date: string; wiki_checked_at: number }[];
  return check({
    id: "event-no-wiki",
    group: "Fights & events",
    label: "Events with no Wikipedia article found",
    description: "No Wikipedia article was found, so this event's missed weigh-ins are unknown (not the same as \"everyone made weight\"). Usually a Fight Night whose article has a different title. Re-checking queues it for the next background pass.",
    grade: recent([[90, "minor"]]),
  }, rows.map((event): BugItem => ({
    key: event.id,
    title: event.name,
    date: event.date,
    facts: [["Checked", ago(event.wiki_checked_at)]],
    links: [
      eventLink(event.id),
      { label: "Wikipedia search", href: `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(event.name)}` },
    ],
    actions: [{ id: "wiki", label: "Queue re-check", target: event.id }],
  })));
}

type PayFightRow = {
  id: string; event_id: string; f1_id: string | null; f2_id: string | null; f1_name: string; f2_name: string;
  f1_outcome: string | null; f2_outcome: string | null; perf_bonus: number | null; fotn_bonus: number | null;
  title_fight: number; title_type: string; pay_json: string | null; f1_career: string | null; f2_career: string | null;
  weight_class: string; ord: number;
};
type PayEventRow = { id: string; name: string; date: string; location: string; wiki_title: string | null; pay_checked_at: number | null; pay_issues_json: string | null };

const payLinks = (event: PayEventRow): BugLink[] => [
  eventLink(event.id),
  ...PURSE_REPORTS.filter((report) => report.date === event.date).flatMap((report) => [
    { label: report.source.label, href: report.source.url },
    ...(report.source.archive ? [{ label: report.source.archive.label, href: report.source.archive.url }] : []),
  ]),
  ...(event.wiki_title ? [{ label: "Event article", href: `https://en.wikipedia.org/wiki/${encodeURIComponent(event.wiki_title.replace(/ /g, "_"))}` }] : []),
  { label: "MMA Payout search", href: `https://mmapayout.com/?s=${encodeURIComponent(event.name.split(":")[0])}` },
  { label: "CombatReg results", href: "https://www.combatreg.com/events/results" },
];
const listed = (names: string[], limit = 6) => names.length > limit ? `${names.slice(0, limit).join(", ")} and ${names.length - limit} more` : names.join(", ");

/** Every finished card with a fighter whose pay for the bout is unknown: no
 *  purse disclosed, a post-fight bonus without its amount, or (from April
 *  2021) fight-week pay that can't be estimated. Most commissions never
 *  disclose purses, so older cards are expected; the last 180 days, and
 *  any card whose disclosure skipped a bout, stay open. */
export function fightPayUnknown(): BugCheck {
  const events = db.prepare(`SELECT id, name, date, location, wiki_title, pay_checked_at, pay_issues_json FROM events
    WHERE complete = 1 ORDER BY date DESC`).all() as PayEventRow[];
  const fights = db.prepare(`
    SELECT f.id, f.event_id, f.f1_id, f.f2_id, f.f1_name, f.f2_name, f.f1_outcome, f.f2_outcome, f.perf_bonus, f.fotn_bonus,
      f.title_fight, f.title_type, f.weight_class, f.ord, f.pay_json, c1.status AS f1_career, c2.status AS f2_career
    FROM fights f JOIN events e ON e.id = f.event_id
    LEFT JOIN career_profiles c1 ON c1.fighter_id = f.f1_id LEFT JOIN career_profiles c2 ON c2.fighter_id = f.f2_id
    WHERE e.complete = 1 AND f.method IS NOT NULL
  `).all() as PayFightRow[];
  const byEvent = new Map<string, PayFightRow[]>();
  for (const fight of fights) byEvent.set(fight.event_id, [...byEvent.get(fight.event_id) ?? [], fight]);
  const items: BugItem[] = [];
  const skipped = new Set<string>();
  for (const event of events) {
    const card = byEvent.get(event.id) ?? [];
    if (!card.length) continue;
    const purseless: string[] = [];
    const bonusless: string[] = [];
    const unestimated: string[] = [];
    let disclosed = 0;
    for (const fight of card) {
      const pay = storedPay(fight.pay_json);
      const corners = [["f1", fight.f1_name, fight.f1_id, fight.f1_outcome, fight.f1_career], ["f2", fight.f2_name, fight.f2_id, fight.f2_outcome, fight.f2_career]] as const;
      if (pay?.purse?.f1 || pay?.purse?.f2) disclosed++;
      for (const [corner, name, id, outcome, career] of corners) {
        if (!pay?.purse?.[corner]) purseless.push(name);
        const bonuses = pay?.bonuses?.[corner] ?? [];
        for (const bonus of bonuses) {
          if (bonus.amount == null) bonusless.push(`${name} (${BONUS_LABELS[bonus.kind]}${bonus.note ? `: ${bonus.note}` : ""})`);
        }
        const wants = [...(fight.fotn_bonus ? ["fotn"] : []), ...(fight.perf_bonus && outcome === "win" ? ["perf"] : [])];
        for (const kind of wants) {
          const found = bonuses.find((bonus) => kind === "fotn" ? bonus.kind === "fotn" : ["potn", "kotn", "sotn"].includes(bonus.kind));
          if (!found) bonusless.push(`${name} (${kind === "fotn" ? "Fight" : "Performance"} of the Night)`);
        }
        if (event.date >= VENUM_START) {
          const gap = !id ? "no profile" : fight.title_fight && fight.title_type === "interim" ? "interim title bout"
            : career !== "verified" ? "record not verified"
            // The matchup also withholds estimates for vacant title bouts.
            // Use its own eligibility rule for these few bouts so Bugs agrees.
            : fight.title_fight && fight.title_type === "title" ? complianceEstimate(id, { ...fight, event_date: event.date }).gap : null;
          if (gap) unestimated.push(`${name} (${gap})`);
        }
      }
    }
    if (!purseless.length && !bonusless.length && !unestimated.length) continue;
    // A disclosure that skipped some bouts is a reading problem, not an unknown.
    if (disclosed > 0 && purseless.length > 0) skipped.add(event.id);
    items.push({
      key: event.id,
      title: event.name,
      subtitle: event.location,
      date: event.date,
      facts: [
        ["Disclosed purses", `${disclosed} of ${card.length} bouts`],
        ["Missing purses", `${purseless.length} of ${card.length * 2} fighters`],
        ...(purseless.length ? [["No disclosed purse", listed(purseless)] as [string, string]] : []),
        ...(bonusless.length ? [["Bonus amount unknown", listed(bonusless, 3)] as [string, string]] : []),
        ...(unestimated.length ? [["Fight-week pay not estimated", listed(unestimated)] as [string, string]] : []),
        ["Sources read", event.pay_checked_at ? ago(event.pay_checked_at) : "not yet"],
      ],
      links: payLinks(event),
      actions: [{ id: "pay", label: "Re-read pay sources", target: event.id }],
    });
  }
  return check({
    id: "fight-pay-unknown",
    group: "Missing data",
    label: "Fighter pay unknown",
    description: "Finished cards with a fighter whose pay is unknown on the matchup. Purses are shown only where an athletic commission disclosed them (Wikipedia's \"Reported payout\" section, reviewed historical commission reports and MMA Payout's salary posts); most commissions never do, so older cards are expected here. Bonus amounts come from the article's \"Bonus awards\" section; a forfeited or reassigned bonus is left without an amount until checked. Fight-week pay is estimated from April 2021 when the fighter's record (WEC and Strikeforce bouts count) is verified. Open: the last 180 days, and any card whose disclosure skipped a bout. Re-reading fetches the article and MMA Payout now and reapplies the reviewed historical reports.",
    grade: (item) => skipped.has(item.key) ? "minor" : recent([[PAY_REPORT_DAYS, "minor"]])(item),
  }, items);
}

/** Pay rows a source printed that could not be read or placed on the card,
 *  and purses two sources disagree on. */
function fightPayUnread(): BugCheck {
  const events = db.prepare(`SELECT id, name, date, location, wiki_title, pay_checked_at, pay_issues_json FROM events
    WHERE pay_issues_json IS NOT NULL ORDER BY date DESC`).all() as PayEventRow[];
  const disagree = new Set<string>();
  const items = events.flatMap((event): BugItem[] => {
    const issues = JSON.parse(event.pay_issues_json!) as PayIssues;
    if (issues.conflicts.length) disagree.add(event.id);
    if (!issues.unread.length && !issues.conflicts.length && !issues.failed.length) return [];
    return [{
      key: event.id,
      title: event.name,
      subtitle: issues.conflicts.length ? "Sources disagree" : issues.failed.length ? "A source could not be read" : "Rows not read",
      date: event.date,
      facts: [
        ...issues.conflicts.map((row): [string, string] => ["Disagree", row]),
        ...issues.unread.slice(0, 8).map((row): [string, string] => ["Not read", row]),
        ...(issues.unread.length > 8 ? [["More", `${issues.unread.length - 8} more rows`] as [string, string]] : []),
        ...issues.failed.map((row): [string, string] => ["Failed", row]),
        ["Sources read", ago(event.pay_checked_at)],
      ],
      links: payLinks(event),
      actions: [{ id: "pay", label: "Re-read pay sources", target: event.id }],
    }];
  });
  return check({
    id: "fight-pay-unread",
    group: "Missing data",
    label: "Pay rows not read",
    description: "A payout list named someone or an amount that could not be placed: a bout cancelled on the night (the commission still lists both purses), a name neither UFCStats nor the search aliases know, a bundled report whose bout no longer matches, or a malformed amount (\"$10,00\"), which is never guessed. Also disagreements between Wikipedia, reviewed commission reports and MMA Payout; the matchup keeps the earlier source's figure with the other figure beside it. Reviewed historical reports and their archive copies are linked on the card's item.",
    grade: (item) => disagree.has(item.key) ? "minor" : recent([[365, "minor"]])(item),
  }, items);
}

const DIVISION_LIMITS: Record<string, number> = {
  Strawweight: 115, Flyweight: 125, Bantamweight: 135, Featherweight: 145,
  Lightweight: 155, Welterweight: 170, Middleweight: 185, "Light Heavyweight": 205, Heavyweight: 265,
};

export function weightMissesUnderLimit(): BugCheck {
  const rows = db.prepare(`
    SELECT f.id, f.event_id, f.f1_name, f.f2_name, f.weight_class, f.f1_weight_miss, f.f2_weight_miss,
      e.name AS event_name, e.date, e.wiki_title
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.f1_weight_miss IS NOT NULL OR f.f2_weight_miss IS NOT NULL
    ORDER BY e.date DESC
  `).all() as { id: string; event_id: string; f1_name: string; f2_name: string; weight_class: string;
    f1_weight_miss: string | null; f2_weight_miss: string | null; event_name: string; date: string; wiki_title: string | null }[];
  const items = rows.flatMap((fight) => {
    const division = weighInDivision(fight.id, fight.weight_class);
    const limit = DIVISION_LIMITS[division.replace(/^Women's /, "")];
    return ([[fight.f1_name, fight.f1_weight_miss], [fight.f2_name, fight.f2_weight_miss]] as const)
      .filter(([, pounds]) => limit != null && pounds && Number(pounds) <= limit)
      .map(([name, pounds]): BugItem => ({
        key: `${fight.id}:${name}`,
        title: `${name}: ${pounds} lb at ${fight.weight_class}`,
        subtitle: `${fight.f1_name} vs ${fight.f2_name} · ${fight.event_name}`,
        date: fight.date,
        facts: [["Recorded weight", `${pounds} lb`], ["Weigh-in division", division], ["Division limit", `${limit} lb`]],
        links: [
          ...fightLinks(fight.id),
          ...(fight.wiki_title ? [{ label: "Event article", href: `https://en.wikipedia.org/wiki/${encodeURIComponent(fight.wiki_title.replace(/ /g, "_"))}` }] : []),
        ],
        actions: [{ id: "wiki", label: "Re-read weigh-ins", target: fight.event_id }],
      }));
  });
  return check({
    id: "weight-miss-under-limit",
    group: "Fights & events",
    label: "Missed weight at or under the division limit",
    description: "A fighter is marked as missing weight at a weight that makes the weigh-in division. Confirmed bouts moved up a division after the miss are checked against their original limit. Usually the article's sentence was about someone else (a namesake, or another bout on the card). Re-reading queues the event's weigh-ins for the next background pass.",
    grade: "minor",
  }, items);
}

function catchweightsWithoutLimit(): BugCheck {
  const rows = db.prepare(`
    SELECT f.id, f.event_id, f.f1_name, f.f2_name, f.catch_weight_checked_at, e.name AS event_name, e.date, e.wiki_title
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.weight_class = 'Catch Weight' AND f.catch_weight IS NULL
    ORDER BY e.date DESC
  `).all() as { id: string; event_id: string; f1_name: string; f2_name: string; catch_weight_checked_at: number | null; event_name: string; date: string; wiki_title: string | null }[];
  return check({
    id: "catchweight-no-limit",
    group: "Fights & events",
    label: "Catchweight bouts without their weight",
    description: "Catchweight bouts whose agreed limit is unknown, so profiles say \"Catch Weight\" without the pounds. It is read from the event's Wikipedia results table, then from either fighter's record table; a bout neither mentions stays here. Re-checking reads both again now.",
    grade: ahead([[7, "minor"]]),
  }, rows.map((fight): BugItem => ({
    key: fight.id,
    title: `${fight.f1_name} vs ${fight.f2_name}`,
    subtitle: fight.event_name,
    date: fight.date,
    facts: [["Checked", ago(fight.catch_weight_checked_at)], ["Article", fight.wiki_title ?? "none found"]],
    links: [
      ...fightLinks(fight.id),
      eventLink(fight.event_id),
      ...(fight.wiki_title ? [{ label: "Event article", href: `https://en.wikipedia.org/wiki/${encodeURIComponent(fight.wiki_title.replace(/ /g, "_"))}` }] : []),
      { label: `Wikipedia: ${fight.f1_name}`, href: `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(fight.f1_name)}` },
    ],
    actions: [{ id: "catchweight", label: "Re-check now", target: fight.id }],
  })));
}

function replacementIdentityConflicts(): BugCheck {
  const items = VERIFIED_NON_REPLACEMENTS.flatMap(report => {
    const rows = db.prepare(`SELECT ${FIGHT_COLUMNS} FROM fights f JOIN events e ON e.id = f.event_id
      WHERE e.date = ? AND ((f.f1_name = ? AND f.f1_replaced = ?) OR (f.f2_name = ? AND f.f2_replaced = ?))`)
      .all(report.eventDate, report.name, report.replaced, report.name, report.replaced) as FightRow[];
    return rows.map(fight => fightItem(fight, {
      facts: [["Incorrect replacement", `${report.name} for ${report.replaced}`]],
      links: [{ label: "Verified report", href: report.source }],
      actions: [{ id: "article", label: "Re-read event article", target: fight.event_id }],
    }));
  });
  return check({ id: "replacement-identity-conflicts", group: "Fights & events", label: "Confirmed replacement identity errors",
    description: "The original report names a different replacement. Re-read the event article to remove the incorrect association while preserving the actual bout.",
    grade: "must" }, items);
}

function replacementsUnnamed(): BugCheck {
  const rows = db.prepare(`
    SELECT f.id, f.event_id, e.name AS event_name, e.date, e.wiki_title, f.f1_name AS name, f.f1_replaced AS replaced
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.f1_replaced = '' OR f.f1_replaced NOT LIKE '% %' OR (f.f1_short_notice = 1 AND f.f1_replaced IS NULL)
    UNION ALL
    SELECT f.id, f.event_id, e.name, e.date, e.wiki_title, f.f2_name, f.f2_replaced
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.f2_replaced = '' OR f.f2_replaced NOT LIKE '% %' OR (f.f2_short_notice = 1 AND f.f2_replaced IS NULL)
    ORDER BY date DESC
  `).all() as { id: string; event_id: string; event_name: string; date: string; wiki_title: string | null; name: string; replaced: string }[];
  return check({
    id: "replacement-unnamed",
    group: "Fights & events",
    label: "Replacements without the fighter they replaced",
    description: "The event article says this fighter came in as a replacement or on short notice, but not in a way we could read whom they replaced in full, so the matchup says \"Late replacement\", \"Took this fight on short notice\" or a surname alone. Read from the article's Background prose (boutChanges in scrape/wikipedia.ts); re-reading picks up a later edit. Older than a year is graded OK.",
    grade: lastYear(7),
  }, rows.map((row): BugItem => ({
    key: `${row.id}:${row.name}`,
    title: row.name,
    subtitle: row.event_name,
    date: row.date,
    facts: [["Replaced", row.replaced || "not said"]],
    links: [
      ...fightLinks(row.id),
      ...(row.wiki_title ? [{ label: "Event article", href: `https://en.wikipedia.org/wiki/${encodeURIComponent(row.wiki_title.replace(/ /g, "_"))}` }] : []),
    ],
    actions: [{ id: "article", label: "Re-read event article", target: row.event_id }],
  })));
}

function replacedWithoutProfile(): BugCheck {
  const rows = (db.prepare(`
    SELECT f.id, f.event_id, e.name AS event_name, e.date, f.weight_class, f.f1_name AS name, f.f1_replaced AS replaced, f.f1_replaced_id AS replaced_id
    FROM fights f JOIN events e ON e.id = f.event_id WHERE f.f1_replaced LIKE '% %'
    UNION ALL
    SELECT f.id, f.event_id, e.name, e.date, f.weight_class, f.f2_name, f.f2_replaced, f.f2_replaced_id
    FROM fights f JOIN events e ON e.id = f.event_id WHERE f.f2_replaced LIKE '% %'
    ORDER BY date DESC
  `).all() as { id: string; event_id: string; event_name: string; date: string; weight_class: string; name: string; replaced: string; replaced_id: string | null }[])
    .filter((row) => { const id = row.replaced_id || fighterNamed(row.replaced, row.weight_class, row.date); return !id || !hasUfcFight(id); });
  // UFCStats lists this fighter (by id, or every profile of exactly this name)
  // and they never had a UFC bout: the unlinked name is right.
  const named = db.prepare("SELECT id FROM fighters WHERE norm_name = ?");
  const neverFought = new Set(rows.filter((row) => {
    const ids = row.replaced_id ? [row.replaced_id] : (named.all(normName(row.replaced)) as { id: string }[]).map((found) => found.id);
    return ids.length > 0 && !ids.some(hasUfcFight);
  }).map((row) => `${row.id}:${row.name}`));
  return check({
    id: "replaced-no-profile",
    group: "Fights & events",
    label: "Replaced fighters without a profile",
    description: "The fighter a replacement took the place of has no UFC profile we can link, so their name shows without a link. Graded OK when UFCStats lists them under that name with no UFC bout (they never fought in the UFC); otherwise the article may spell them differently from UFCStats.",
    grade: (item) => neverFought.has(item.key) ? "ok" : lastYear()(item),
  }, rows.map((row): BugItem => ({
    key: `${row.id}:${row.name}`,
    title: row.replaced,
    subtitle: `Replaced by ${row.name} · ${row.event_name}`,
    date: row.date,
    facts: [["Matched fighter", neverFought.has(`${row.id}:${row.name}`) ? "no UFC bouts" : "none"]],
    links: fightLinks(row.id),
    actions: [{ id: "article", label: "Re-read event article", target: row.event_id }],
  })));
}

function replacementsWithoutNotice(): BugCheck {
  const rows = db.prepare(`
    SELECT f.id, f.event_id, e.name AS event_name, e.date, e.wiki_title, f.f1_name AS name, f.f1_replaced AS replaced
    FROM fights f JOIN events e ON e.id = f.event_id WHERE f.f1_replaced IS NOT NULL AND f.f1_notice IS NULL
    UNION ALL
    SELECT f.id, f.event_id, e.name, e.date, e.wiki_title, f.f2_name, f.f2_replaced
    FROM fights f JOIN events e ON e.id = f.event_id WHERE f.f2_replaced IS NOT NULL AND f.f2_notice IS NULL
    ORDER BY date DESC
  `).all() as { id: string; event_id: string; event_name: string; date: string; wiki_title: string | null; name: string; replaced: string }[];
  return check({
    id: "replacement-no-notice",
    group: "Fights & events",
    label: "Replacements without their days' notice",
    description: "A replacement whose notice the event article doesn't state, so the matchup says \"Replaced X\" (or \"on short notice\") without how many days. Stated notice (\"on 10 days' notice\", \"less than two weeks before\", \"during fight week\") is read with the article. A dated cited report naming both fighters and their replacement or withdrawal/new booking gives \"announced N days before\", rather than claiming when the fighter accepted. Individually verified primary reports are retained in replacement-announcements.ts. The rest wait for another source; older than a year is graded OK.",
    grade: lastYear(),
  }, rows.map((row): BugItem => ({
    key: `${row.id}:${row.name}`,
    title: row.name,
    subtitle: row.event_name,
    date: row.date,
    facts: [["Replaced", row.replaced || "not named"]],
    links: [
      ...fightLinks(row.id),
      ...(row.wiki_title ? [{ label: "Event article", href: `https://en.wikipedia.org/wiki/${encodeURIComponent(row.wiki_title.replace(/ /g, "_"))}` }] : []),
    ],
    actions: [{ id: "article", label: "Re-read event article", target: row.event_id }],
  })));
}

function fighterGaps(active: Set<string>): BugCheck {
  const rows = db.prepare(`
    SELECT id, name, photo_url, photo_checked_at, birth_date, birth_fetched_at, country, height, reach, stance
    FROM fighters ORDER BY name
  `).all() as { id: string; name: string; photo_url: string | null; photo_checked_at: number | null; birth_date: string; birth_fetched_at: number | null; country: string | null; height: string; reach: string; stance: string }[];
  const blank = (value: string | null) => !value || value === "--";
  const items: BugItem[] = [];
  for (const row of rows) {
    if (!active.has(row.id)) continue;
    const missing = [
      !row.photo_url && "photo",
      blank(row.birth_date) && "birth date",
      blank(row.country) && "country",
      blank(row.height) && "height",
      blank(row.reach) && "reach",
      blank(row.stance) && "stance",
    ].filter((field): field is string => Boolean(field));
    if (!missing.length) continue;
    items.push({
      key: row.id,
      title: row.name,
      facts: [["Missing", missing.join(", ")], ["Photo checked", ago(row.photo_checked_at)], ["Birth date checked", ago(row.birth_fetched_at)]],
      links: [
        fighterLink(row.id, row.name),
        { label: "UFCStats", href: `${UFCSTATS}/fighter-details/${row.id}` },
        { label: "ufc.com search", href: `https://www.ufc.com/athletes/all?search=${encodeURIComponent(row.name)}` },
      ],
      actions: blank(row.birth_date) ? [{ id: "birth", label: "Re-fetch birth date", target: row.id }] : [],
    });
  }
  return check({
    id: "fighter-profile-gaps",
    group: "Fighters",
    label: "Active fighters with profile gaps",
    description: "Fighters with a bout since the start of last year, or one booked, who are missing a photo, birth date (which drives age), country, height, reach or stance.",
    grade: "minor",
  }, items);
}


// ---------------------------------------------------------------------------
// venues, broadcasts and officials

type EventVenueRow = {
  id: string; name: string; date: string; complete: number; location: string; ufc_slug: string | null;
  venue_id: number | null; wiki_venue: string | null; wiki_title: string | null;
  venue_checked_at: number | null; wiki_info_checked_at: number | null; segments_fetched_at: number | null;
};

function venueLinks(event: EventVenueRow): BugLink[] {
  return [
    eventLink(event.id),
    ...(event.ufc_slug ? [{ label: "ufc.com event", href: `https://www.ufc.com/event/${event.ufc_slug}` }] : []),
    event.wiki_title
      ? { label: "Wikipedia", href: `https://en.wikipedia.org/wiki/${encodeURIComponent(event.wiki_title.replace(/ /g, "_"))}` }
      : { label: "Wikipedia search", href: `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(event.name)}` },
  ];
}

const venueActions = (event: EventVenueRow): BugItem["actions"] => [
  ...(event.ufc_slug ? [{ id: "segments" as const, label: "Re-read ufc.com card", target: event.id }] : []),
  { id: "article" as const, label: "Re-read event article", target: event.id },
];

const VENUE_COLUMNS = `id, name, date, complete, location, ufc_slug, venue_id, wiki_venue, wiki_title,
  venue_checked_at, wiki_info_checked_at, segments_fetched_at`;

function eventsWithoutVenue(): BugCheck {
  const rows = db.prepare(`
    SELECT ${VENUE_COLUMNS} FROM events
    WHERE venue_id IS NULL AND wiki_venue IS NULL
      AND (complete = 1 OR date <= date('now', '+60 day'))
      -- Not yet looked at is a backfill still running, not a gap: every source
      -- this card has must have been read before its silence counts.
      AND (ufc_slug IS NULL OR venue_checked_at IS NOT NULL)
      AND (wiki_title IS NULL OR wiki_info_checked_at IS NOT NULL)
      -- The article is looked for only in the last six weeks before a card.
      AND (complete = 1 OR wiki_info_checked_at IS NOT NULL)
      AND (ufc_slug IS NOT NULL OR wiki_title IS NOT NULL OR wiki_checked_at IS NOT NULL)
    ORDER BY date DESC
  `).all() as EventVenueRow[];
  return check({
    id: "event-no-venue",
    group: "Venues & officials",
    label: "Events with no venue",
    description: "Neither the promotion's live-card feed nor the event's Wikipedia article named a venue, so the event has no venue page and matchups show only the city. Pre-2011 cards have no ufc.com page; their venue can only come from Wikipedia.",
    grade: (item) => { const days = daysFrom(item.date); return days != null && days >= -30 && days <= 14 ? "must" : "minor"; },
  }, rows.map((event): BugItem => ({
    key: event.id,
    title: event.name,
    subtitle: event.location,
    date: event.date,
    facts: [
      ["ufc.com slug", event.ufc_slug ?? "none (card predates ufc.com's archive or was never matched)"],
      ["Feed read", ago(event.venue_checked_at)],
      ["Article read", ago(event.wiki_info_checked_at)],
      ["Article", event.wiki_title ?? "not found"],
    ],
    links: venueLinks(event),
    actions: venueActions(event),
  })));
}

const placeKey = (text: string | null | undefined) =>
  (text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");

/** The promotion's feed or the event article placing a card in another city
 *  than UFCStats does: the page matched to the card was another event's. */
function venueInWrongCity(): BugCheck {
  const rows = db.prepare(`
    SELECT ${VENUE_COLUMNS}, venue_name, venue_city, wiki_city FROM events
    WHERE (venue_id IS NOT NULL AND venue_city IS NOT NULL) OR wiki_city IS NOT NULL ORDER BY date DESC
  `).all() as (EventVenueRow & { venue_name: string | null; venue_city: string | null; wiki_city: string | null })[];
  const feedWrong = (event: typeof rows[number]) => {
    const feed = placeKey(event.venue_city);
    const listed = event.location.split(",").map(placeKey);
    return Boolean(event.venue_id && feed && listed[0] && !listed.includes(feed));
  };
  const items = rows.flatMap((event): BugItem[] => {
    const base = { title: event.name, subtitle: event.location, date: event.date, links: venueLinks(event) };
    return [
      ...(feedWrong(event) ? [{
        ...base, key: event.id,
        facts: [["Feed venue", `${event.venue_name ?? "?"}, ${event.venue_city}`], ["ufc.com slug", event.ufc_slug ?? "none"]] as [string, string][],
        actions: [...venueActions(event).filter((action) => action.id === "segments"), { id: "forget-ufc" as const, label: "Forget ufc.com page", target: event.id }],
      }] : []),
      ...(!samePlace(event.wiki_city, event.location) ? [{
        ...base, key: `${event.id}:article`,
        facts: [["Article venue", `${event.wiki_venue ?? "?"}, ${event.wiki_city}`], ["Article", event.wiki_title ?? "?"]] as [string, string][],
        actions: venueActions(event).filter((action) => action.id === "article"),
      }] : []),
    ];
  });
  return check({
    id: "venue-wrong-city",
    group: "Venues & officials",
    label: "Venue in a different city from the card",
    description: "The promotion's feed or the event's Wikipedia article names a venue in another city than UFCStats gives for the card, so the page matched to it belongs to another event and its venue (and, from the feed, broadcasters and start times) are wrong. Re-reading the card rejects a page whose bouts or city aren't ours; a ufc.com page that lists no bouts has to be forgotten, after which the archive offers the card its own page.",
    grade: "must",
  }, items);
}

function venuesFromWikipediaOnly(): BugCheck {
  const rows = db.prepare(`
    SELECT ${VENUE_COLUMNS} FROM events WHERE venue_id IS NULL AND wiki_venue IS NOT NULL ORDER BY date DESC
  `).all() as EventVenueRow[];
  const index = venueIndex();
  // A name some other card already ties to the promotion's venue id is settled.
  const official = new Set((db.prepare("SELECT id FROM events WHERE venue_id IS NOT NULL").all() as { id: string }[]).map((row) => row.id));
  const unlinked = rows.filter((event) => !index.byEvent.get(event.id)?.events.some((card) => official.has(card.id)));
  return check({
    id: "venue-wikipedia-only",
    group: "Venues & officials",
    label: "Venues known only from Wikipedia",
    description: "The venue name comes from the event article alone, and no other card links that name to the promotion's venue id, so a renamed arena (Staples Center / Crypto.com Arena) can show as two venues. Cards whose name another card already ties to the id are left out. Re-reading the ufc.com card usually attaches the id; otherwise the name may need an alias.",
    grade: "ok",
  }, unlinked.map((event): BugItem => {
    const venue = index.byEvent.get(event.id);
    return {
      key: event.id,
      title: event.name,
      subtitle: `${event.wiki_venue} · ${event.location}`,
      date: event.date,
      facts: [["Grouped under", venue ? `${venue.name} (${venue.events.length} cards)` : "no venue"], ["ufc.com slug", event.ufc_slug ?? "none"]],
      links: [...venueLinks(event), ...(venue ? [{ label: `Venue: ${venue.name}`, href: `/venues/${venue.slug}`, internal: true }] : [])],
      actions: venueActions(event),
    };
  }));
}

function upcomingWithoutBroadcast(): BugCheck {
  const rows = db.prepare(`
    SELECT ${VENUE_COLUMNS}, broadcast_json FROM events
    WHERE complete = 0 AND date >= date('now', '-1 day') AND date <= date('now', '+14 day') AND broadcast_json IS NULL
    ORDER BY date ASC
  `).all() as (EventVenueRow & { broadcast_json: string | null })[];
  return check({
    id: "upcoming-no-broadcast",
    group: "Venues & officials",
    label: "Upcoming cards without a broadcaster",
    description: "Nothing says where this card airs. The promotion's feed usually names broadcasters in fight week; before that this is expected.",
    grade: ahead([[1, "must"], [7, "minor"]]),
  }, rows.map((event): BugItem => ({
    key: event.id, title: event.name, date: event.date,
    facts: [["Feed read", ago(event.venue_checked_at)], ["ufc.com slug", event.ufc_slug ?? "none"]],
    links: venueLinks(event),
    actions: event.ufc_slug ? [{ id: "segments", label: "Re-read ufc.com card", target: event.id }] : [],
  })));
}

function upcomingWithoutReporting(): BugCheck {
  const rows = db.prepare(`
    SELECT ${VENUE_COLUMNS} FROM events
    WHERE complete = 0 AND date >= date('now', '-1 day') AND date <= date('now', '+21 day')
      AND wiki_info_checked_at IS NOT NULL AND wiki_title IS NULL
    ORDER BY date ASC
  `).all() as EventVenueRow[];
  return check({
    id: "upcoming-no-article",
    group: "Venues & officials",
    label: "Upcoming cards with no event article",
    description: "No Wikipedia article was found, so the card has no venue name from the night, attendance or gate yet. A new card's article often appears a few weeks out.",
    grade: ahead([[7, "minor"]]),
  }, rows.map((event): BugItem => ({
    key: event.id, title: event.name, date: event.date,
    facts: [["Article", event.wiki_title ?? "not found"], ["Article read", ago(event.wiki_info_checked_at)]],
    links: venueLinks(event),
    actions: [{ id: "article", label: "Re-read event article", target: event.id }],
  })));
}

function fightsWithoutReferee(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.detail_fetched_at FROM fights f JOIN events e ON e.id = f.event_id
    WHERE (f.f1_outcome IS NOT NULL OR f.f2_outcome IS NOT NULL) AND f.detail_json IS NOT NULL
      AND COALESCE(json_extract(f.detail_json, '$.methodInfo.Referee'), '') = ''
    ORDER BY e.date DESC
  `).all() as (FightRow & { detail_fetched_at: number | null })[];
  return check({
    id: "fight-no-referee",
    group: "Venues & officials",
    label: "Completed bouts with no referee",
    description: "The official result page names no referee, so the bout is missing from every referee's record. Some early cards genuinely never recorded one.",
    grade: recent([[7, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    facts: [["Detail fetched", ago(fight.detail_fetched_at)]],
    actions: [{ id: "detail", label: "Re-fetch fight detail", target: fight.id }],
  })));
}

function upcomingWithoutReferee(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, e.ufc_slug FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 0 AND e.date >= date('now', '-1 day') AND e.date <= date('now', '+2 day')
      AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL AND f.referee_assigned IS NULL
    ORDER BY e.date ASC, f.ord ASC
  `).all() as (FightRow & { ufc_slug: string | null })[];
  return check({
    id: "upcoming-no-referee",
    group: "Venues & officials",
    label: "Fight-week bouts with no referee assigned",
    description: "The promotion usually assigns referees in its feed shortly before the card. Until then matchups show no referee.",
    grade: ahead([[0, "minor"]]),
  }, rows.map((fight) => fightItem(fight, {
    actions: fight.ufc_slug ? [{ id: "segments", label: "Re-read ufc.com card", target: fight.event_id }] : [],
  })));
}

function unnamedJudges(): BugCheck {
  const rows = db.prepare(`
    SELECT ${FIGHT_COLUMNS}, f.detail_json, f.judge_rounds_json FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.detail_json LIKE '%"judges"%'
      AND EXISTS (SELECT 1 FROM json_each(json_extract(f.detail_json, '$.judges')) j
        WHERE COALESCE(TRIM(json_extract(j.value, '$.judge')), '') = '')
    ORDER BY e.date DESC
  `).all() as (FightRow & { detail_json: string; judge_rounds_json: string | null })[];
  const unresolved = rows.filter(fight => {
    const official = JSON.parse(fight.detail_json).judges as JudgeCard[];
    let imported: JudgeCard[] = [];
    try { imported = JSON.parse(fight.judge_rounds_json ?? "{}").judges ?? []; } catch { /* malformed source remains a gap */ }
    return mergeJudgeRounds(official, Array.isArray(imported) ? imported : []).some(card => !card.judge?.trim());
  });
  return check({
    id: "judge-unnamed",
    group: "Venues & officials",
    label: "Scorecards with an unnamed judge",
    description: "The official card gives a score but no judge's name, so it counts toward the panel but toward no judge's profile. Common on early cards; MMA Decisions sometimes names them.",
    grade: "ok",
  }, unresolved.map((fight) => fightItem(fight, {
    links: [{ label: "MMA Decisions search", href: `http://mmadecisions.com/search.jsp?s=${encodeURIComponent(fight.f1_name.split(" ").at(-1) ?? "")}` }],
    actions: [
      ...(fight.judge_rounds_json?.includes("https://mmadecisions.com/decision/")
        ? [{ id: "judge-names" as const, label: "Recover judge names", target: fight.id }] : []),
      { id: "detail", label: "Re-fetch fight detail", target: fight.id },
    ],
  })));
}

type OfficialIdentity = ReturnType<typeof officialsIndex>["judges"] extends Map<string, infer V> ? V : never;

/** People the name matcher may have split: same surname, different first
 * names, careers that overlap. Merging is a decision for a person. */
function possibleDuplicateOfficials(): BugCheck {
  const index = officialsIndex();
  const items: BugItem[] = [];
  for (const [role, table] of [["judge", index.judges], ["referee", index.referees]] as const) {
    const bySurname = new Map<string, OfficialIdentity[]>();
    for (const identity of table.values()) {
      const surname = identity.key.split(" ").slice(1).join(" ");
      if (!surname) continue;
      bySurname.set(surname, [...(bySurname.get(surname) ?? []), identity]);
    }
    for (const group of bySurname.values()) {
      if (group.length < 2) continue;
      for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
        const [a, b] = [group[i], group[j]];
        const firstA = a.key.split(" ")[0];
        const firstB = b.key.split(" ")[0];
        // An initial, or one first name starting the other, is the usual shape of one person listed twice.
        if (firstA[0] !== firstB[0] || keptApart(a.key, b.key)) continue;
        items.push({
          key: `${role}:${a.slug}:${b.slug}`,
          title: `${a.name} / ${b.name}`,
          subtitle: `Possible duplicate ${role}`,
          facts: [
            [a.name, `${a.fights.length} bouts · ${a.fights.at(-1)?.fight.date ?? "?"} to ${a.fights[0]?.fight.date ?? "?"}`],
            [b.name, `${b.fights.length} bouts · ${b.fights.at(-1)?.fight.date ?? "?"} to ${b.fights[0]?.fight.date ?? "?"}`],
            ["To merge", "add the pair to ALIASES or NICKNAMES in server/src/officials.ts"],
            ["If they are two people", "add the pair to KEPT_APART there"],
          ],
          links: [
            { label: a.name, href: `/${role === "judge" ? "judges" : "referees"}/${a.slug}`, internal: true },
            { label: b.name, href: `/${role === "judge" ? "judges" : "referees"}/${b.slug}`, internal: true },
          ],
          actions: [],
        });
      }
    }
  }
  return check({
    id: "official-possible-duplicate",
    group: "Venues & officials",
    label: "Officials who may be one person",
    description: "Two profiles share a surname and a first initial but were kept apart because their first names are not known variants of each other. If they are the same official, merge them so their records combine.",
    grade: "ok",
  }, items);
}

/** Spellings the matcher did merge, so an administrator can confirm them. */
function mergedOfficialSpellings(): BugCheck {
  const index = officialsIndex();
  const items: BugItem[] = [];
  for (const [role, table] of [["judge", index.judges], ["referee", index.referees]] as const) {
    for (const identity of table.values()) {
      const spellings = new Map<string, number>();
      for (const officiated of identity.fights) {
        const names = role === "referee" ? [officiated.referee] : officiated.cards.filter((card) => card.key === identity.key).map((card) => card.judge);
        for (const name of names) if (name) spellings.set(name, (spellings.get(name) ?? 0) + 1);
      }
      // Spellings merged by hand in officials.ts were already reviewed.
      if ([...spellings.keys()].filter((name) => !mergedByHand(name)).length < 2) continue;
      items.push({
        key: `${role}:${identity.slug}`,
        title: identity.name,
        subtitle: `${role === "judge" ? "Judge" : "Referee"} · ${identity.fights.length} bouts`,
        facts: [...spellings].sort((a, b) => b[1] - a[1]).map(([name, n]) => [name, `${n} ${n === 1 ? "bout" : "bouts"}`] as [string, string]),
        links: [{ label: "Profile", href: `/${role === "judge" ? "judges" : "referees"}/${identity.slug}`, internal: true }],
        actions: [],
      });
    }
  }
  return check({
    id: "official-merged-spellings",
    group: "Venues & officials",
    label: "Official names merged from several spellings",
    description: "These spellings were treated as one person (a short first name, a joined surname particle, a title). Review that each group really is one official; a wrong merge mixes two records.",
    grade: "ok",
  }, items);
}
export function rosterHistoryGaps(): BugCheck {
  const items: BugItem[] = [];
  for (const event of storedRosterHistory()) {
    const fighterId = rosterMoveFighter(event.name, event.date);
    const missing = [!validRosterDate(event.date) && "valid date", !/^https:\/\//.test(event.source_url) && "source",
      !fighterId && "unambiguous profile"].filter(Boolean);
    if (!missing.length) continue;
    items.push({ key: `${event.name}:${event.date}:${event.kind}`, title: event.name,
      subtitle: `Roster timeline · missing ${missing.join(", ")}`, date: event.date,
      facts: [["Date", event.date], ["Change", event.kind], ["Reason", event.reason ?? "Not reported"]],
      links: [...(fighterId ? [fighterLink(fighterId, event.name)] : []),
        ...(/^https:\/\//.test(event.source_url) ? [{ label: "Report", href: event.source_url }] : [])],
      actions: [{ id: "roster-moves", label: "Re-read roster reports", target: "roster" }],
    });
  }
  const index = fightIndex();
  const reports = rosterEventsByFighter();
  const missingLabel = { signing_date: "exact signing date", departure_date: "departure date", departure_reason: "departure reason" };
  for (const fighter of index.fighters.values()) {
    const bouts = professionalBouts(index, fighter.id).reverse();
    const rows = bouts.map(bout => ({
      date: bout.date, event_name: bout.eventName, promotion: bout.isUfc ? "ufc" as const : "outside" as const,
      fight_id: bout.ufcFightId, title_type: bout.ufcFightId ? index.byId.get(bout.ufcFightId)?.titleType ?? null : null,
      upcoming: false, outcome: bout.outcome,
    }));
    const bands = careerBands(rows, reports.get(fighter.id));
    for (const [slot, entries] of bands.entries()) {
      for (const band of entries) {
        if (!band.unknown?.length) continue;
        const older = bouts[slot], newer = bouts[slot - 1];
        const facts: BugItem["facts"] = [["Band", band.label], ["Missing", band.unknown.map(field => missingLabel[field]).join(", ")]];
        if (band.date) facts.push([band.observed ? "First observed" : "Reported change", band.date]);
        if (older) facts.push(["Previous fight", `${older.date} · ${older.opponentName} · ${older.eventName}`]);
        if (newer) facts.push(["Next fight", `${newer.date} · ${newer.opponentName} · ${newer.eventName}`]);
        const links: BugLink[] = [fighterLink(fighter.id, fighter.name)];
        if (band.source_url) links.push({ label: "Roster report", href: band.source_url });
        const proof = band.signing ? newer : older;
        if (proof?.ufcFightId) links.push(...fightLinks(proof.ufcFightId));
        const source = db.prepare("SELECT source_url FROM career_profiles WHERE fighter_id = ? AND status = 'verified'").get(fighter.id) as { source_url: string | null } | undefined;
        if (source?.source_url) links.push({ label: "Professional history", href: source.source_url });
        const date = band.date ?? newer?.date ?? older?.date;
        items.push({ key: `gap:${fighter.id}:${band.signing ? "signed" : "left"}:${date ?? "undated"}`, date,
          title: fighter.name, subtitle: `${band.label} · unknown ${band.unknown.map(field => missingLabel[field]).join(", ")}`,
          facts, links, actions: [],
        });
      }
    }
  }
  return check({ id: "roster-history", group: "Fighters", label: "UFC roster timeline evidence",
    description: "Manual research backlog for unknown signing/return dates, unconfirmed departure dates/reasons, observed-only roster changes, and incomplete source reports. Every item links to the profile and available bout/source evidence. Recruitment appearances alone never establish a signing. Add a verified dated report and source in server/src/roster-history.ts or retained roster_history metadata; the corresponding gap disappears on refresh. Re-read current roster reports to repair source fields. Gaps older than a year are graded OK: no source dates most past signings. All timeline gaps remain searchable; the list loads in pages.",
    grade: lastYear() }, items, Infinity);
}

function rosterMovesUnread(): BugCheck {
  const wiki: BugLink = { label: "Wikipedia", href: `https://en.wikipedia.org/wiki/${encodeURIComponent(ROSTER_ARTICLE.replaceAll(" ", "_"))}` };
  const reread = { id: "roster-moves" as const, label: "Re-read Wikipedia", target: "roster" };
  const synced = Number(getMeta("roster_moves_synced_at")) || null;
  const items: BugItem[] = [];
  if (!synced || Date.now() - synced > 24 * 3_600_000) items.push({
    key: "sync",
    title: synced ? "Not read in over a day" : "Never read",
    facts: [["Last read", ago(synced)], ["Last tried", ago(Number(getMeta("roster_moves_checked_at")) || null)]],
    links: [wiki],
    actions: [reread],
  });
  const { signed, cut } = storedRosterMoves();
  for (const [list, moves] of [["Signed", signed], ["Cut", cut]] as const) {
    for (const move of moves) {
      // Anyone cut has fought for the UFC, so a release without a profile
      // is almost always a name spelled differently from UFCStats.
      const missing = [!move.date && "date", !move.division && "division", !move.record && "record", !move.country && "country",
        list === "Cut" && !rosterMoveFighter(move.name) && "profile", list === "Cut" && !move.reason && "reason"].filter(Boolean);
      if (missing.length) items.push({
        key: `${list}:${move.name}`,
        title: move.name,
        subtitle: `${list} · missing ${missing.join(", ")}`,
        facts: [["Date", move.date ?? "unread"], ["Division", move.division ?? "unread"], ["Record", move.record ?? "unread"]],
        links: [wiki, { label: "UFCStats search", href: `${UFCSTATS}/statistics/fighters/search?query=${encodeURIComponent(move.name.split(" ").at(-1) ?? move.name)}` }],
        actions: [reread],
      });
    }
  }
  // ufc.com's newest profiles are read every 5 minutes: an hour without a
  // read means its search page changed or turned us away, and signings are
  // only reported once Wikipedia has them.
  const signingsRead = Number(getMeta("ufc_signings_synced_at")) || null;
  if (!signingsRead || Date.now() - signingsRead > 3_600_000) items.push({
    key: "ufc-signings",
    title: signingsRead ? "ufc.com's newest athletes not read in over an hour" : "ufc.com's newest athletes never read",
    facts: [["Last read", ago(signingsRead)], ["Last tried", ago(Number(getMeta("ufc_signings_checked_at")) || null)]],
    links: [{ label: "ufc.com newest athletes", href: "https://www.ufc.com/search?type=athletes&query=" }],
    actions: [{ id: "roster-moves", label: "Read again", target: "ufc" }],
  });
  // ufc.com: a markup change would leave every status unread, and a fighter
  // whose page can't be found is never watched for leaving.
  const statuses = db.prepare("SELECT COUNT(*) AS checked, COUNT(status) AS read FROM ufc_status WHERE checked_at > ?").get(Date.now() - 24 * 3_600_000) as { checked: number; read: number };
  if (statuses.checked >= 20 && statuses.read < statuses.checked / 2) items.push({
    key: "ufc-status",
    title: "ufc.com statuses mostly unreadable",
    facts: [["Read in the last day", `${statuses.read} of ${statuses.checked}`]],
    links: [{ label: "ufc.com athletes", href: "https://www.ufc.com/athletes/all" }],
    actions: [],
  });
  const unfound = db.prepare(`SELECT s.fighter_id, fr.name, s.url, s.checked_at FROM ufc_status s JOIN fighters fr ON fr.id = s.fighter_id
    WHERE s.status IS NULL ORDER BY fr.name`).all() as { fighter_id: string; name: string; url: string | null; checked_at: number }[];
  for (const fighter of unfound) items.push({
    key: `ufc:${fighter.fighter_id}`,
    title: fighter.name,
    // A page whose status reads something new (once "Retired") is a reader gap in parseAthleteStatus.
    subtitle: fighter.url ? "ufc.com page's status not understood, so a departure can't be seen" : "No ufc.com page found, so a departure can't be seen",
    facts: [["Last tried", ago(fighter.checked_at)]],
    links: [fighterLink(fighter.fighter_id, fighter.name), fighter.url ? { label: "ufc.com page", href: fighter.url }
      : { label: "ufc.com search", href: `https://www.ufc.com/search?query=${encodeURIComponent(fighter.name)}` }],
    actions: [{ id: "ufc-status", label: "Look again", target: fighter.fighter_id }],
  });
  return check({
    id: "roster-moves",
    group: "Fighters",
    label: "Signings and releases not read",
    description: "The /roster page lists Wikipedia's recent signings and releases (checked every 10 minutes), ufc.com's newest athlete profiles (every 5 minutes: a signing shows before anyone writes it up; a profile not yet Active is watched until it is), plus fighters whose ufc.com page turned from Active to Not Fighting or Retired, or back (each recent fighter read twice a day, anyone read before weekly; a page may give a longer or shorter form of the name, and a namesake's must show their division). A stale read means the article couldn't be reached or its tables changed shape (the last good read stays up). A row missing a field was written in a form the reader doesn't understand; a release with no profile is usually a name spelled differently from UFCStats.",
    grade: (item) => item.key === "sync" || item.key === "ufc-status" || item.key === "ufc-signings" ? "must" : item.key.startsWith("ufc:") ? "ok" : "minor",
  }, items);
}
function potentialMatchupGaps(): BugCheck {
  const items: BugItem[] = [];
  for (const [source, label, url] of [["fightodds", "FightOdds.io", "https://fightodds.io"],
    ["bestfightodds", "BestFightOdds", "https://www.bestfightodds.com/events/future-events-197"]]) {
    const readAt = Number(getMeta(`potential_${source}_read_at`)) || null;
    if (!readAt || Date.now() - readAt > 30 * 60_000) items.push({
      key: `board:${source}`, title: `${label} potential matchups are stale`,
      subtitle: getMeta(`potential_${source}_error`) || undefined,
      facts: [["Last read", ago(readAt)]], links: [{ label: "Future fights", href: url }],
      actions: [{ id: "potential-odds", label: "Re-read boards", target: "all" }],
    });
  }
  for (const row of potentialMatchups()) {
    const missing = [row.f1_id, row.f2_id].some(id => !id || !db.prepare("SELECT 1 FROM fighters WHERE id = ?").get(id));
    if (!missing) continue;
    items.push({ key: row.id, title: `${row.f1_name} vs ${row.f2_name}`, facts: [["Problem", "Fighter identity missing from archive"]],
      links: [{ label: "Odds source", href: JSON.parse(row.odds_json).source_url }],
      actions: [{ id: "potential-odds", label: "Re-read board", target: "all" }],
    });
  }
  return check({ id: "odds-potential-matchups", group: "Odds", label: "Potential matchup coverage",
    description: "The BestFightOdds and FightOdds.io future boards supply unconfirmed matchup prices at startup and every five minutes. Stale reads preserve the last snapshot. Missing fighter identities leave career comparisons incomplete; re-reading retries identity matching.",
    // FightOdds.io's board is the extra one: while BestFightOdds' reads, its
    // loss costs a few unconfirmed pairings, not the list.
    grade: item => item.key === "board:fightodds" && items.every(other => other.key !== "board:bestfightodds") ? "minor"
      : item.key.startsWith("board:") ? "must" : "minor",
  }, items);
}

/** FightOdds.io prices upcoming bouts every five minutes. Unread for half an
 *  hour, BestFightOdds still prices the card: the app's API moved,
 *  rebuilt the queries it accepts, started asking for its bot check, or its
 *  Cloudflare blocked this server (since 2026-11-17). While the next card's
 *  prices stay fresh the loss of this source is minor. */
function fightOddsUnread(): BugCheck {
  const readAt = Number(getMeta("fightodds_read_at")) || null;
  const coming = comingOddsFreshness();
  const covered = !coming.odds.late && !coming.props.late;
  const items: BugItem[] = readAt && Date.now() - readAt < 30 * 60_000 ? [] : [{
    key: "fightodds",
    title: "FightOdds.io",
    subtitle: getMeta("fightodds_error") || "Never read",
    facts: [["Last read", ago(readAt)], ["Last tried", ago(Number(getMeta("fightodds_tried_at")) || null)]],
    links: [{ label: "FightOdds.io", href: "https://fightodds.io" }],
    actions: [],
  }];
  return check({
    id: "odds-fightodds-unread",
    group: "Odds",
    label: "FightOdds.io not read",
    description: "BestFightOdds reads each card's lines and props every five minutes in fight week. Fighter pages fill gaps. FightOdds.io also supplies moneylines every five minutes and props every thirty minutes, matched by UFCStats id. While it is unread, its cancelled-bout boards wait (UFCStats card drops and event articles still list cancellations). Minor while the next card in fight week has fresh lines and props from either source (Admin → Overview, Odds and Props (next card)). HTTP 429 means the host is rate limiting us: all requests in the worker pause until Retry-After (five minutes when omitted), then the next scheduled pass retries. \"Cloudflare blocked this server\" is a firewall rule against our address: the host is tried after an hour, then each block in a row doubles the wait up to a day; only FightOdds.io can lift it. \"Unknown query\" (HTTP 403) means FightOdds.io rebuilt its app: it only answers its app's own query texts, so copy the new ones into server/src/scrape/fightodds-queries.ts. Otherwise: a changed field, or the API now requiring its Cloudflare Turnstile token.",
    grade: covered ? "minor" : "must",
  }, items);
}

function newsFeedsUnread(): BugCheck {
  const items: BugItem[] = [];
  for (const feed of NEWS_FEEDS) {
    const status = feedStatus(feed.source);
    if (status?.ok_at && Date.now() - status.ok_at < 2 * 3_600_000) continue;
    items.push({
      key: feed.source,
      title: feed.source,
      subtitle: status?.error ?? "Never read",
      facts: [["Last read", ago(status?.ok_at ?? null)], ["Last tried", ago(status?.tried_at ?? null)]],
      links: [{ label: "Feed", href: feed.url }],
      actions: [{ id: "news", label: "Read again", target: "all" }],
    });
  }
  return check({
    id: "news-feeds",
    group: "Fights & events",
    label: "News outlets not read",
    description: "The /news page reads each outlet's feed every ten minutes (ESPN, MMA Junkie, UFC.com, Yahoo, CBS, talkSPORT and MMA News through Google News, which they allow; the rest directly). An outlet unread for two hours drops out of the page until it is read again: its feed moved, changed shape or turned us away.",
    grade: "minor",
  }, items);
}

function eventCrewChecks(): BugCheck[] {
  // Crew reports live in a short feed, so only cards from the last 30 days are
  // expected to have one; older cards are a research backlog, not a bug.
  const events = db.prepare("SELECT e.id, e.name, e.date, c.url, c.error FROM events e LEFT JOIN event_crews c ON c.event_id = e.id WHERE e.date BETWEEN date('now', '-30 days') AND date('now', '+3 days') ORDER BY e.date DESC").all() as (CrewEvent & { url: string | null; error: string | null })[];
  const items: BugItem[] = events.flatMap(event => {
    const missing = crewGaps(event, eventBroadcast(event));
    if (!missing.length) return [];
    const links: BugLink[] = [eventLink(event.id), ...(event.url ? [{ label: "Crew report", href: event.url }] : [])];
    return [{ key: event.id, title: event.name, date: event.date, subtitle: event.error || `Missing ${missing.join(", ")}`,
      facts: [["Missing", missing.join(", ")], ...(event.error ? [["Report", event.error] as [string, string]] : [])], links,
      actions: [{ id: "event-crew", label: "Re-read crew feed", target: event.id }] }];
  });
  return [check({ id: "event-crew-missing", group: "Fights & events", label: "Event broadcast crew missing",
    grade: item => (daysFrom(item.date) ?? 0) >= 0 ? "must" : "minor",
    description: "From three days before a card, its six core broadcast roles. Crews come from MMA Junkie's reports in Yahoo's MMA feed, read every half hour, and are never guessed; a report whose roles can't all be read is linked here. The feed keeps about a day and a half, so for a missed or older report run import:event-crew --event-id=ID --url=URL, or add reviewed evidence to event-broadcast-data.ts." }, items)];
}

export function bugReport(): { generated_at: number; sync: { last_tick_at: string | null; last_sync_error: string | null }; checks: BugCheck[] } {
  const active = activeFighterIds();
  // Most important first within each group: wrong data on screen, then data
  // that will cause wrong data, then gaps on upcoming cards, then history.
  const checks = [
    decisionsWithoutJudgeRounds(),
    pointDeductionsUnshown(),
    mediaScoresIncomplete(),
    mmaDecisionsUnread(),
    decisionsWithoutStatsCard(),
    fightsWithoutCommunityScores(),
    invalidCommunityScores(),
    basePenaltyCommunityScores(),
    verdictImportErrors(),
    verdictPickErrors(),
    verdictPickDrift(),
    verdictPicksMissing(),
    verdictLiveMissed(),
    suspiciousOdds(),
    wrongFighterPages(),
    fightOddsUnread(),
    potentialMatchupGaps(),
    upcomingMoneyline(),
    unmatchedSourceBouts(),
    polymarketMissing(),
    polymarketData(),
    pastMoneyline(),
    upcomingProps(),
    pastProps(),
    oddsMissingByRound(),
    oddsMissingTotals(),
    unverifiedRecords(active),
    rankedRecordGaps(),
    rankedHistoryGaps(),
    rankingHistoryGaps(),
    titleRankingEvidenceGaps(),
    fightsMissingFromHistory(),
    unlinkedUfcBouts(),
    unexplainedNoContests(),
    recordMismatch(active),
    staleEvents(),
    eventsWithoutBonuses(),
    untrustworthyFightStats(),
    careerStatGaps(),
    upcomingWithoutSegment(),
    upcomingCardCoverage(),
    decisionsWithoutJudges(),
    finishesWithoutDetail(),
    cancelledBoutsUnread(),
    cancelledBoutsUnlinked(),
    ...eventCrewChecks(),
    eventsWithoutWiki(),
    fightPayUnknown(),
    fightPayUnread(),
    weightMissesUnderLimit(),
    catchweightsWithoutLimit(),
    replacementIdentityConflicts(),
    replacementsUnnamed(),
    replacementsWithoutNotice(),
    replacedWithoutProfile(),
    venueInWrongCity(),
    eventsWithoutVenue(),
    venuesFromWikipediaOnly(),
    upcomingWithoutBroadcast(),
    upcomingWithoutReferee(),
    upcomingWithoutReporting(),
    fightsWithoutReferee(),
    unnamedJudges(),
    possibleDuplicateOfficials(),
    mergedOfficialSpellings(),
    fighterGaps(active),
    duplicateFighters(),
    sharedCareerProfiles(),
    searchAliasMisses(),
    awardLinkMisses(),
    awardYearMissing(),
    antidopingMisses(),
    antidopingUnlinked(),
    rosterMovesUnread(),
    rosterHistoryGaps(),
    newsFeedsUnread(),
    newsUnjudged(),
  ];
  return {
    generated_at: Date.now(),
    sync: { last_tick_at: getMeta("last_tick_at"), last_sync_error: getMeta("last_sync_error") },
    checks,
  };
}

/** /news: Gemini reads each new story within ten minutes. Stories unread for
 *  two hours mean it's failing: out of credit, a changed API, a bad answer. */
function newsUnjudged(): BugCheck {
  const items: BugItem[] = [];
  const unread = process.env.GEMINI_API_KEY && !newsAiOff() ? newsToJudge().pending.filter((story) => Date.now() - story.published_at > 2 * 3_600_000) : [];
  if (unread.length) {
    items.push({
      key: "gemini",
      title: `${unread.length} ${unread.length === 1 ? "story" : "stories"} not read by Gemini`,
      subtitle: getMeta("news_ai_error") || "Waiting for the next pass",
      facts: [["Last read", ago(Number(getMeta("news_ai_at")) || null)], ["Tokens used", Number(getMeta("news_ai_tokens") ?? 0).toLocaleString("en-US")]],
      links: [{ label: "AI Studio", href: "https://aistudio.google.com/usage" }],
      actions: [{ id: "news-ai", label: "Read now", target: "all" }],
    });
  }
  return check({
    id: "news-ai",
    group: "Fights & events",
    label: "News not read by Gemini",
    description: "Every ten minutes Gemini reads the new /news stories: it drops what isn't news (ads, betting codes, galleries, streams), folds a story into another outlet's report of the same news, and summarizes the article (not for ESPN, MMA Junkie and the other outlets read through Google News, whose links can't be followed from the server unless another outlet ran it too). An unread story shows as the feeds built it.",
    grade: "minor",
  }, items);
}

export type BugActionId = "event-crew" | "cancelled" | "potential-odds" | "odds" | "props" | "career" | "detail" | "segments" | "event" | "clear-bfo" | "birth" | "wiki" | "article" | "catchweight" | "forget-ufc" | "verdict" | "verdict-picks" | "ufc-rounds" | "roster-moves" | "ufc-status" | "news" | "news-ai" | "ranking-history" | "rankings" | "judge-names" | "polymarket" | "polymarket-data" | "deductions" | "media" | "antidoping" | "pay";

/** Runs one repair and says in a sentence what it found. */
export async function runBugAction(action: string, target: string): Promise<{ ok: boolean; message: string }> {
  const fight = () => db.prepare(`
    SELECT f.id, f.event_id, f.f1_id, f.f2_id, f.f1_name, f.f2_name, e.date
    FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ?
  `).get(target) as { id: string; event_id: string; f1_id: string; f2_id: string; f1_name: string; f2_name: string; date: string } | undefined;

  switch (action) {
    case "event-crew": {
      const stored = await syncCrewFeed();
      return { ok: true, message: `${stored} crew report(s) read from the feed. A card still missing its crew needs a manual import.` };
    }
    case "judge-names": return repairJudgeNames(target);
    case "ufc-rounds": return rereadUfcJudgeRounds(target);
    case "potential-odds": {
      const result = await syncPotentialMatchups({ props: true });
      return { ok: result.failed < 2, message: `${potentialMatchups().length} potential matchups with odds.${result.failed ? ` ${result.failed} source(s) could not be read; stored prices were kept.` : ""}` };
    }
    case "odds": {
      const row = fight();
      if (!row) return { ok: false, message: "Fight not found." };
      let stored = false;
      try {
        // FightOdds.io's boards first: they hold the freshest upcoming lines.
        if (row.date >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)) await syncFightOdds().catch(() => null);
        const fresh = db.prepare("SELECT 1 FROM odds WHERE fight_id = ? AND f1_close IS NOT NULL AND fetched_at > ?").get(row.id, Date.now() - 60_000);
        stored = Boolean(fresh) || await syncOddsForFight(row);
        // A completed bout BestFightOdds never priced: FightOdds.io's board for the date.
        if (!stored && row.date < new Date().toISOString().slice(0, 10)) stored = await syncPastFightOdds(row.event_id) > 0;
      } catch (err) {
        return { ok: false, message: `Couldn't reach the odds source (${String(err)}). Nothing was changed.` };
      }
      const props = await syncMethodOddsForEvent(row.event_id, row.id);
      const odds = db.prepare("SELECT f1_close, f2_close FROM odds WHERE fight_id = ?").get(row.id) as { f1_close: string | null; f2_close: string | null } | undefined;
      // The event board can fill a line the fighter pages never had.
      return {
        ok: stored || Boolean(odds?.f1_close),
        message: odds?.f1_close
          ? `Stored ${row.f1_name} ${odds.f1_close} / ${row.f2_name} ${odds.f2_close}${props.fights ? ", plus props" : ""}.`
          : `No line found for this pairing on the source${props.fights ? ", but props were stored" : ""}.`,
      };
    }
    case "props": {
      const row = fight();
      if (!row) return { ok: false, message: "Fight not found." };
      if (row.date >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)) {
        await syncFightOdds({ props: true }).catch(() => null);
        if (db.prepare("SELECT 1 FROM method_odds WHERE fight_id = ? AND fetched_at > ?").get(row.id, Date.now() - 60_000)) {
          return { ok: true, message: "Props stored from FightOdds.io." };
        }
      }
      const result = await syncMethodOddsForEvent(row.event_id, row.id);
      return { ok: result.fights > 0, message: result.fights ? "Props stored." : result.failed ? "The board couldn't be read." : "The board has no props for this bout." };
    }
    case "career": {
      const verified = await syncCareerRecord(target);
      const row = db.prepare("SELECT status, error FROM career_profiles WHERE fighter_id = ?").get(target) as { status: string; error: string } | undefined;
      return { ok: verified, message: verified ? "History verified and re-stored." : `Still ${row?.status ?? "unverified"}${row?.error ? `: ${row.error}` : ""}.` };
    }
    case "verdict": {
      const ids = target.startsWith("card:") ? [Number(target.slice(5))]
        : (db.prepare("SELECT verdict_id FROM verdict_events WHERE event_id = (SELECT event_id FROM fights WHERE id = ?)").all(target) as { verdict_id: number }[]).map(row => row.verdict_id);
      if (!ids.length) return { ok: false, message: "No Verdict card is matched to this event." };
      for (const id of ids) await importVerdictEvent(id, "recent");
      const error = target.startsWith("card:")
        ? (db.prepare("SELECT error FROM verdict_events WHERE verdict_id = ?").get(ids[0]) as { error: string | null } | undefined)?.error
        : (db.prepare("SELECT verdict_error AS error FROM fights WHERE id = ?").get(target) as { error: string | null } | undefined)?.error;
      return { ok: !error, message: error ? `Still failing: ${error}` : "Read again without errors." };
    }
    case "verdict-picks": {
      const id = Number(target.slice(5));
      try {
        const result = await importVerdictPickCard(id);
        return { ok: true, message: `Read ${result.bouts} bouts: ${result.matched} matched ours, ${result.stored} updated.` };
      } catch (error) { return { ok: false, message: `Still failing: ${String(error)}` }; }
    }
    case "deductions": {
      const items = await syncFightPointDeductions(target);
      if (!items) return { ok: false, message: "MMA Decisions has no page matching this bout, or its deduction names fit neither fighter." };
      const read = items.length ? `${items.length} ${items.length === 1 ? "deduction" : "deductions"} listed` : "no deduction listed";
      const fight = db.prepare("SELECT detail_json, judge_rounds_json, deductions_json FROM fights WHERE id = ?").get(target) as DeductionFight;
      const { cards, record } = fightDeductionState(fight);
      const problem = deductionProblem(cards, record?.items ?? []);
      return problem ? { ok: false, message: `Read: ${read}, but it still can't be shown: ${problem}.` } : { ok: true, message: `Read: ${read}. It now fits every judge's card.` };
    }
    case "media": {
      const { matched, media } = await syncFightMediaScores(target);
      if (!matched) return { ok: false, message: "MMA Decisions has no page matching this bout." };
      const cards = media?.items.length ?? 0;
      const read = `${cards} media ${cards === 1 ? "card" : "cards"}`;
      return media?.dropped.length
        ? { ok: false, message: `Read: ${read}; ${media.dropped.length} still dropped because the winner doesn't match the score.` }
        : { ok: cards > 0, message: cards ? `Read: ${read}.` : "Read the page: it has no media cards yet." };
    }
    case "detail":
      await syncFightDetail(target);
      return { ok: true, message: "Fight detail re-fetched." };
    case "cancelled": {
      if (target === "list") return { ok: true, message: `Event list read: ${await readCancelledBoardList()} UFC boards.` };
      const result = await syncCancelledBouts({ pk: Number(target) });
      return { ok: true, message: `Board read: ${result.bouts} cancelled ${result.bouts === 1 ? "bout" : "bouts"}.` };
    }
    case "segments": {
      const before = db.prepare("SELECT ufc_slug FROM events WHERE id = ?").get(target) as { ufc_slug: string | null } | undefined;
      if (!before) return { ok: false, message: "Event not found." };
      if (!before.ufc_slug) await syncEventSchedules();
      await syncEventSegments(target);
      const row = db.prepare("SELECT ufc_slug FROM events WHERE id = ?").get(target) as { ufc_slug: string | null } | undefined;
      return row?.ufc_slug ? { ok: true, message: "ufc.com card re-read." }
        : { ok: false, message: "No matching UFC page was found. Page discovery will retry on the next schedule pass." };
    }
    case "forget-ufc":
      forgetUfcPage(target);
      return { ok: true, message: "Forgotten, with everything read from it. The archive offers this card its own page on its next pass." };
    case "event":
      await syncEventDetail(target);
      return { ok: true, message: "Event re-fetched." };
    case "ufc-status":
      db.prepare("UPDATE ufc_status SET url = NULL, checked_at = 0 WHERE fighter_id = ?").run(target);
      return { ok: true, message: "Queued; ufc.com is searched again on the next pass." };
    case "polymarket-data": {
      db.prepare("UPDATE polymarket_bouts SET checked_at=0, history_at=NULL WHERE fight_id=?").run(target);
      return { ok: true, message: "Queued a new mapping and history read. Open the matchup’s Odds tab to refresh; upcoming bouts also retry in the background." };
    }
    case "polymarket": {
      const { fights } = await scanUpcoming(upcomingBouts(fighterNames));
      const missing = Object.values(fights).filter((slug) => slug === null).length;
      return { ok: true, message: `Scanned ${Object.keys(fights).length} bouts; ${missing} without a market.` };
    }
    case "antidoping":
      try {
        await syncAntidopingTests(new Date(), { history: true });
        setMeta("antidoping_synced_at", String(Date.now()));
        setMeta("antidoping_error", "");
      } catch (err) {
        setMeta("antidoping_error", String(err));
        return { ok: false, message: `Couldn't read it (${String(err)}). The stored years stay up.` };
      }
      return { ok: true, message: "Read the test history and tied its names again." };
    case "news":
      await syncNews();
      return { ok: true, message: "Read every outlet again." };
    case "news-ai":
      if (!process.env.GEMINI_API_KEY) return { ok: false, message: "GEMINI_API_KEY isn't set." };
      if (newsAiOff()) return { ok: false, message: "Gemini is switched off on the Health tab." };
      // Flex can take minutes: the pass runs on, its outcome on this board.
      void judgeNews();
      return { ok: true, message: "Gemini is reading; reload the board in a few minutes." };
    case "roster-moves": {
      try {
        if (target === "ufc") {
          await syncUfcSignings();
          return { ok: true, message: "Read ufc.com's newest athletes." };
        }
        await syncRosterMoves();
      } catch (err) {
        return { ok: false, message: `Couldn't read it (${String(err)}). The last good list stays up.` };
      }
      const { signed, cut } = storedRosterMoves();
      return { ok: true, message: `Read ${signed.length} signings and ${cut.length} releases.` };
    }
    case "rankings": {
      await syncRankings();
      const linked = relinkRankingHistory();
      return { ok: true, message: `Re-read current rankings and linked ${linked} ranked rows.` };
    }
    case "ranking-history": {
      const linked = relinkRankingHistory();
      // The sync worker owns the backfill; clearing its clock retries it next pass.
      setMeta("ranking_history_tried_at", "0");
      return { ok: true, message: `Linked ${linked} ranked rows. Wayback is re-read on the next sync pass if anything is missing.` };
    }
    case "birth":
      await syncFighterBirthDate(target);
      return { ok: true, message: "Birth date re-fetched." };
    case "clear-bfo":
      db.prepare("UPDATE fighters SET bfo_url = NULL, bfo_checked_at = NULL WHERE id = ?").run(target);
      return { ok: true, message: "Forgotten. The next odds backfill looks the page up again." };
    case "article":
      db.prepare("UPDATE events SET wiki_info_checked_at = NULL WHERE id = ?").run(target);
      return { ok: true, message: "Queued: the event article is re-read on the next background pass." };
    case "wiki":
      db.prepare("UPDATE events SET wiki_checked_at = NULL WHERE id = ?").run(target);
      return { ok: true, message: "Queued for the next weigh-in pass." };
    case "pay": {
      const result = await syncFightPay(1, [target]);
      if (!result.read) return { ok: false, message: "Wikipedia couldn't be reached, or another read is running. Nothing was changed." };
      const row = db.prepare("SELECT COUNT(*) AS n, SUM(f.pay_json LIKE '%\"purse\"%') AS purses FROM fights f WHERE f.event_id = ?").get(target) as { n: number; purses: number | null };
      return { ok: true, message: `Read again: ${row.purses ?? 0} of ${row.n} bouts have a disclosed purse.` };
    }
    case "catchweight": {
      const result = await syncCatchWeights(1, [target]);
      const row = db.prepare("SELECT catch_weight FROM fights WHERE id = ?").get(target) as { catch_weight: number | null } | undefined;
      if (result.failed) return { ok: false, message: "Wikipedia couldn't be reached. Nothing was changed." };
      return { ok: row?.catch_weight != null, message: row?.catch_weight != null ? `Stored ${row.catch_weight} lb.` : "Neither the event article nor either fighter's record table gives a weight." };
    }
    default:
      return { ok: false, message: `Unknown action ${action}.` };
  }
}
