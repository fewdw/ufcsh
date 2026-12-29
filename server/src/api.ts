import { fightPay } from "./fight-pay.ts";
import { kalshiDetail, sideBySide } from "./odds-sides.ts";
import { eventCrew } from "./event-crew.ts";
import { POTENTIAL_EVENT_ID, POTENTIAL_EVENT_NAME, potentialMatchups, potentialFight, potentialTakesBets } from "./potential-matchups.ts";
import { careerStatistics } from "./career-statistics.ts";
import { cachedDivisionMedians, currentDivision } from "./division-medians.ts";
import { decisionScores, roundOutcomes, roundStrikes } from "./fight-insights.ts";
import { opposition } from "./opposition.ts";
import { tapeHistory } from "./tape-history.ts";
import { boutIsLive, eventStatus, fightIsComplete, fightIsUnderway, isFightDay, resultOverdue, liveDetailDue } from "./live-state.ts";
import { ScoringStore, type ScoringFight } from "./scoring.ts";
import { createScoringHandler, scoringOrigins } from "./scoring-http.ts";
import { PredictionStore } from "./predictions.ts";
import { createPredictionsHandler } from "./predictions-http.ts";
import { betContext, betOpen, betsOpen, potentialBooking, cardPlaces, eventFightIds, predictionContext, predictionFights } from "./predictions-data.ts";
import { BetStore } from "./bets.ts";
import { createBetsHandler } from "./bets-http.ts";
import { createLeaderboards } from "./leaderboards.ts";
import { cardOrder, estimatedStart, scheduledBout, type SegmentTimes } from "./card-schedule.ts";
import { calendarAnswer, calendarFileName, calendarOptions, calendarQuery, calendarStart, calendarZone } from "./calendar.ts";
import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, timingSafeEqual } from "node:crypto";
import { backup, DatabaseSync } from "node:sqlite";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { promisify } from "node:util";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { prepared, getMeta, setMeta, DATA_DIR, dataRevision, db } from "./db.ts";
import { enqueueRefresh } from "./refresh-queue.ts";
import { QueryPool } from "./query-pool.ts";
import { ResponseCache, representation, acceptsEncoding, acceptsGzip, matchesEtag, OverloadedError, type Representation } from "./response-cache.ts";
import { HttpObservability, UNCOUNTED_ROUTES, pageRouteGroup, routeGroup } from "./observability.ts";
import { failureMessage, reportFailure } from "./request-failures.ts";
import { agentOf, isAutomated, sourceOf } from "./visitors.ts";
import { TrafficHistory } from "./traffic-history.ts";
import { createRepairRunner } from "./repair-guard.ts";
import { publicApi, cachePolicy, canonicalApiKey, clientAddress, EDGE, EDGE_CACHE_HEADER, RateLimiter, STATS_PAGE_OPENING } from "./api-policy.ts";
import { canonicalMethod, log, normName, todayIso } from "./util.ts";
import { currentRanking, currentRankings, rankingEntering, rankingSnapshot, rankingTimeline } from "./ranking-history.ts";
import { rankingArchive } from "./ranking-archive.ts";
import { bugReport, runBugAction } from "./bugs.ts";
import { AdminStore } from "./admins.ts";
import { createAdminHandler, type AdminLiveFight } from "./admin-http.ts";
import { ReportStore } from "./reports.ts";
import { createReportsHandler } from "./reports-http.ts";
import { CommentStore } from "./comments.ts";
import { createCommentsHandler } from "./comments-http.ts";
import { ACCOUNT_SYNC_MS, accountSyncCheck, adminAccounts, syncAccounts } from "./accounts.ts";
import { GOOGLE_SYNC_MS, GoogleCalendars } from "./google-calendar.ts";
import { createGoogleCalendarHandler } from "./google-calendar-http.ts";
import { clearSyncErrors, FIGHT_WEEK_ODDS_TTL, recentSyncError, syncStatus } from "./sync-status.ts";
import { adminLive, releasedRounds } from "./live-rounds.ts";
import { pruneBackups } from "./backup-retention.ts";
import { ensureImageVariant, normalizeHeadshot, variantPath, type ImageSize } from "./image-variants.ts";
import { syncEventDetail, syncFightDetail, syncFighterBirthDate, refreshLiveEvent, syncLiveEvents, ensureFightMethodOdds, syncOddsForFight, fighterNames } from "./sync.ts";
import { boutOdds, LiveOddsService, ODDS_WARM_MS, scanUpcoming, upcomingBouts, type FinishedBout, type LiveBout } from "./polymarket.ts";
import { PolymarketMarkets } from "./polymarket-markets.ts";
import { RATE_LIMITED, allowAgents, createMcpHandler, rpcError } from "./mcp.ts";
import { ApiActivity } from "./api-activity.ts";
import { publicQuery } from "./public-api.ts";
import { createMcpServer } from "./mcp-tools.ts";
import { BackgroundRefresh } from "./background-refresh.ts";
import { VersionCache } from "./version-cache.ts";
import { fuzzyQuery, fuzzyScore, fuzzyTarget, splitMatchup, type FuzzyTarget } from "./fuzzy.ts";
import { WEIGHT_LIMITS, type RankingType } from "./scrape/ufccom.ts";
import { getStats } from "./stats.ts";
import { titleNarratives } from "./titles.ts";
import { cancelledBoutsOf, cardCancellations, movedTo } from "./cancelled-bouts.ts";
import { fighterBoard, fighterRecords } from "./records.ts";
import { ufcFightExistsSql, fighterNamed, hasUfcFight, recordText, currentRecord, cachedPhotoUrl, cachedFullPhotoUrl, photoVersion } from "./fighter-identity.ts";
export { hasUfcFight };
import { boutsBefore, careerBefore, completeRecordBefore, fightIndex, indexesHeld, ageOn, opponentsRecordBefore, parseScheduledRounds, professionalBouts, professionalBoutsBefore, sideOf, ufcBoutsBefore, type FightRecord } from "./fight-index.ts";
import { syncCareerRecord } from "./career-records.ts";
import { summarizeCard } from "./card-stats.ts";
import { panelCards } from "./judge-scorecards.ts";
import { storedMedia, verifiedDeductions } from "./point-deductions.ts";
import { timingRows } from "./page-timing.ts";
import { fixedDocument, injectPageSeo, pageSeo as routeSeo, SITE_URL, sitemap, type PageSeo } from "./seo.ts";
import { landingEvent } from "./landing-event.ts";
export { sitemap };

/** A page's SEO lines; "/" also names the card it will open, so the page's
 *  first script asks for that card alongside the list instead of after it. */
export function pageSeo(pathname: string): PageSeo {
  const seo = routeSeo(pathname);
  if (seo.status !== 200 || (pathname !== "/" && pathname !== "/index.html")) return seo;
  return { ...seo, landing: landingEvent(eventsList())?.id };
}
import { judgeProfile, officialSlug, officialsDirectory, refereeProfile, searchOfficials } from "./officials.ts";
import { comebacksList, controversialList, controversyLabel, homeRecord, judgeExtras, matchupJudging, withNumbers } from "./judging.ts";
import { searchAliases } from "./search-aliases.ts";
import { awardsDirectory, fightAwards, fighterAwards } from "./awards.ts";
import { fighterAntidopingTests } from "./antidoping.ts";
import { locationDirectory, locationOfEvent, locationPage, searchLocations, searchVenues, venueDirectory, venueOfEvent, venuePage } from "./venues.ts";
import { newsView } from "./news.ts";
import { newsAiStatus, setNewsAi, startNewsReader } from "./news-ai.ts";
import { fighterRosterEvents, rosterMoveFighter, sameSigning, storedRosterMoves, ufcDepartures, ufcSignings, type UfcSigning } from "./roster-moves.ts";
import type { RosterMove } from "./scrape/wikipedia.ts";

const CLIENT_DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "client", "dist");
const IMAGE_CACHE = path.join(DATA_DIR, "images");
let queryPool: QueryPool | undefined;


// ---------------------------------------------------------------------------
// shared queries

type EventRow = {
  id: string; name: string; date: string; location: string; complete: number; detail_fetched_at: number | null;
  ufc_slug?: string | null;
  main_card_at?: number | null;
  prelims_at?: number | null;
  early_prelims_at?: number | null;
};

/** When each part of a card is announced to start, in epoch ms. */
function cardSchedule(e: EventRow): { main_card_at: number | null; prelims_at: number | null; early_prelims_at: number | null } {
  return {
    main_card_at: e.main_card_at ?? null,
    prelims_at: e.prelims_at ?? null,
    early_prelims_at: e.early_prelims_at ?? null,
  };
}

const segmentTimes = (e: EventRow): SegmentTimes => ({
  main: e.main_card_at ?? null,
  prelims: e.prelims_at ?? null,
  early: e.early_prelims_at ?? null,
});

const eventDetailRequests = new Map<string, Promise<void>>();
const fighterBirthDateRequests = new Map<string, Promise<void>>();
const fighterCareerRequests = new Map<string, Promise<boolean>>();

async function syncEventDetailOnce(id: string): Promise<void> {
  const running = eventDetailRequests.get(id);
  if (running) return running;
  const request = syncEventDetail(id).finally(() => eventDetailRequests.delete(id));
  eventDetailRequests.set(id, request);
  return request;
}

async function syncFighterBirthDateOnce(id: string): Promise<void> {
  const running = fighterBirthDateRequests.get(id);
  if (running) return running;
  const request = syncFighterBirthDate(id).finally(() => fighterBirthDateRequests.delete(id));
  fighterBirthDateRequests.set(id, request);
  return request;
}

async function syncFighterCareerOnce(id: string): Promise<boolean> {
  const running = fighterCareerRequests.get(id);
  if (running) return running;
  const request = syncCareerRecord(id).finally(() => fighterCareerRequests.delete(id));
  fighterCareerRequests.set(id, request);
  return request;
}

function ageOnDate(birthDate: string, date = todayIso()): number | null {
  const birth = birthDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const today = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!birth || !today) return null;
  const [, birthYear, birthMonth, birthDay] = birth.map(Number);
  const [, year, month, day] = today.map(Number);
  const birthdayPassed = month > birthMonth || month === birthMonth && day >= birthDay;
  const age = year - birthYear - (birthdayPassed ? 0 : 1);
  return age >= 0 && age < 130 ? age : null;
}

function nextEventDate(): string | null {
  return (prepared("SELECT MIN(date) AS d FROM events WHERE complete = 0 AND date > date('now')").get() as { d: string | null }).d;
}

type FighterSummary = {
  id: string; name: string; nickname: string; record: string;
  /** Profiles exist only after the athlete has a recorded UFC result. */
  profile_eligible: boolean;
  photo_url: string | null;
  /** The full-body cut-out, when ufc.com has one. Null falls back to the headshot. */
  photo_full_url: string | null;
  /** On a past card, the rank held going in; `as_of` dates the list it came from. */
  ranking: { division: string; rank: string; as_of?: string } | null;
  record_verified?: boolean;
  /** Nationality, and the code its flag is drawn from. Null when unknown. */
  country?: string | null;
  country_code?: string | null;
};

const fighterSummaryStmt = () =>
  prepared(`
    SELECT fr.id, fr.name, fr.nickname, fr.wins, fr.losses, fr.draws, fr.photo_url, fr.photo_full_url,
           fr.country, fr.country_code
    FROM fighters fr
    WHERE fr.id = ?
  `);

/** Viewing a fighter without a photo queues them for the next background photo batch. */
function requestPhoto(id: string): void {
  if (!id || warming) return;
  const row = prepared("SELECT photo_url, photo_full_url, photo_checked_at FROM fighters WHERE id = ?").get(id) as any;
  if (row && (row.photo_checked_at == null || Date.now() - row.photo_checked_at > ((!row.photo_url || !row.photo_full_url) ? 86_400_000 : 30 * 86_400_000))) {
    prepared("INSERT OR IGNORE INTO image_queue (fighter_id, requested_at) VALUES (?, ?)").run(id, Date.now());
  }
}

/** Where a bout sits, so a past card shows the ranks its fighters held then. */
type BoutMoment = { date: string; ord: number; division: string };

function fighterSummary(id: string, fallbackName: string, rankingType: RankingType = "meta", at?: BoutMoment): FighterSummary {
  const row = id ? (fighterSummaryStmt().get(id) as any) : null;
  if (!row) {
    return { id, name: fallbackName, nickname: "", record: "", profile_eligible: false, photo_url: null, photo_full_url: null, ranking: null, country: null, country_code: null };
  }
  const career = currentRecord(row.id, row);
  return {
    id: row.id,
    name: row.name,
    nickname: row.nickname,
    profile_eligible: hasUfcFight(row.id),
    record: recordText(career.value),
    record_verified: career.verified,
    photo_url: cachedPhotoUrl(row.id, row.photo_url),
    photo_full_url: cachedFullPhotoUrl(row.id, row.photo_full_url),
    ranking: at && at.date < todayIso()
      ? rankingEntering(row.id, rankingType, at.date, at.division, fightIndex().holdersBefore(at.division, at.date, at.ord))
      : currentRanking(row.id, rankingType),
    country: row.country ?? null,
    country_code: row.country_code ?? null,
  };
}

function fightOdds(fightId: string, includeMethodOdds = false): unknown {
  if (fightId.startsWith("potential-")) {
    const row = prepared("SELECT odds_json FROM potential_matchups WHERE id = ?").get(fightId) as { odds_json: string } | undefined;
    return row ? JSON.parse(row.odds_json) : null;
  }
  const o = prepared("SELECT * FROM odds WHERE fight_id = ?").get(fightId) as any;
  const method = includeMethodOdds
    ? prepared("SELECT * FROM method_odds WHERE fight_id = ?").get(fightId) as any
    : null;
  if ((!o || (!o.f1_close && !o.f2_close)) && !method) return null;
  const corners = (o?.books_json || o?.kalshi_json)
    ? prepared("SELECT f.f1_id, f.f2_id, e.date FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ?").get(fightId) as { f1_id: string; f2_id: string; date: string } | undefined
    : undefined;
  // Stop showing a sportsbook offer after three missed fight-week reads.
  // Further out, allow two of the longest (six-hour) board intervals.
  const booksFor = corners && Date.parse(`${corners.date}T00:00:00Z`) - Date.now() <= 7 * 86_400_000 ? FIGHT_WEEK_ODDS_TTL : 12 * 3_600_000;
  let props = null;
  if (method) {
    try {
      const markets = JSON.parse(method.markets_json);
      const fight = prepared("SELECT f1_id, f2_id FROM fights WHERE id = ?").get(fightId) as { f1_id: string; f2_id: string } | undefined;
      // Prices are only shown against the exact fighter pair they were verified for.
      if (fight && markets.f1_id === fight.f1_id && markets.f2_id === fight.f2_id) {
        props = {
          f1: markets.f1,
          f2: markets.f2,
          additional: markets.additional,
          source_url: method.source_url,
          fetched_at: method.fetched_at,
          final: !!method.final,
        };
      }
    } catch {
      // Never expose a malformed market payload.
    }
  }
  return {
    f1: { open: o?.f1_open ?? null, close: o?.f1_close ?? null },
    f2: { open: o?.f2_open ?? null, close: o?.f2_close ?? null },
    source_url: o?.source_url ?? null,
    ...(props ? { props } : {}),
    ...(corners ? sideBySide(o.books_json, corners, ({ f1, f2, at }) => Date.now() - at < booksFor ? { books: { f1, f2, at } } : {}) : {}),
    ...(corners ? sideBySide(o.kalshi_json, corners, ({ f1, f2, at, url, volume }) => ({ kalshi: { f1, f2, at, url, volume } })) : {}),
  };
}


/** What a card row can say about a fighter beyond the name: age on fight
 * night, the last five professional results entering the bout, and the streak they
 * bring in. Everything is "as of the bout", so a past card reads the way it
 * did on the night rather than with today's record. */
function sideContext(fighterId: string, date: string, ord: number): Record<string, unknown> {
  if (!fighterId) return { age: null, form: [], streak: null, ufc_record: null, ufc_bouts: 0, days_since: null, finish_rate: null };
  const index = fightIndex();
  const fighter = index.fighters.get(fighterId);
  const bouts = ufcBoutsBefore(index, fighterId, date, ord);
  const history = professionalBoutsBefore(index, fighterId, date, ord).map((bout) => ({
    outcome: bout.outcome,
    method: canonicalMethod(bout.method),
    ufc: bout.isUfc,
  }));
  const outcomes = bouts.map((bout) => bout.outcome);
  // A streak counts consecutive identical results, skipping no contests, which
  // in UFC bookkeeping neither extend nor end a run.
  const decided = history.filter((entry) => entry.outcome && entry.outcome !== "nc");
  const latest = decided.at(-1)?.outcome ?? null;
  let count = 0;
  if (latest) {
    for (let i = decided.length - 1; i >= 0 && decided[i].outcome === latest; i--) count += 1;
  }
  const wins = outcomes.filter((outcome) => outcome === "win").length;
  const losses = outcomes.filter((outcome) => outcome === "loss").length;
  const draws = outcomes.filter((outcome) => outcome === "draw").length;
  const finishes = bouts.filter((bout) => bout.outcome === "win"
    && ["KO/TKO", "SUB"].includes(canonicalMethod(bout.method) ?? "")).length;
  const last = bouts.at(-1);
  const complete = completeRecordBefore(index, fighterId, date, ord);
  return {
    age: fighter?.birthDate ? ageOn(fighter.birthDate, date) : null,
    form: history.slice(-5).map((entry) => entry.outcome),
    form_details: history.slice(-5),
    run_form: count ? decided.slice(-count) : [],
    streak: latest && count ? { count, outcome: latest, complete: Boolean(fighter?.careerVerified) } : null,
    ufc_record: bouts.length ? `${wins}-${losses}${draws ? `-${draws}` : ""}` : null,
    ufc_bouts: bouts.length,
    days_since: last ? Math.round((Date.parse(date) - Date.parse(last.date)) / 86400000) : null,
    finish_rate: wins > 0 ? Math.round((finishes / wins) * 100) : null,
    record: complete ? recordText(complete) : "",
    career_record: complete ? recordText(complete) : null,
    career_record_verified: Boolean(complete),
  };
}

/** Booked rounds from an official source only (UFCStats time format, or
 * ufc.com's rules for an announced bout); never inferred from card position. */
function scheduledRounds(f: any, detail: any): number | null {
  const format = detail?.methodInfo?.["Time format"];
  if (format) {
    const official = parseScheduledRounds(f, detail);
    return official > 0 ? official : null;
  }
  const booked = Number(f.scheduled_rounds);
  return Number.isInteger(booked) && booked > 0 ? booked : null;
}

/** UFCStats supplies the official final cards; Verdict supplies the rounds
 * behind them. Keep the independent totals authoritative and only attach a
 * round card when its judge and final score agree. */
function fightDetail(f: any): any {
  const detail = f.detail_json ? JSON.parse(f.detail_json) : null;
  if (!f.judge_rounds_json) {
    const deductions = verifiedDeductions(Array.isArray(detail?.judges) ? detail.judges : [], f.deductions_json);
    return deductions.length ? { ...detail, deductions } : detail;
  }
  try {
    const imported = JSON.parse(f.judge_rounds_json);
    const cards = Array.isArray(imported?.judges) ? imported.judges : [];
    const base = detail ?? { type: "past", bonuses: { perf: false, fotn: false } };
    const official = Array.isArray(base.judges) ? base.judges : [];
    const judges = panelCards(official, cards);
    const deductions = verifiedDeductions(judges, f.deductions_json);
    return { ...base, judges, scorecardSource: { name: imported.source, url: imported.sourceUrl }, ...(deductions.length ? { deductions } : {}) };
  } catch {
    return detail;
  }
}

/** The replaced fighter's profile: the one stored with the article read, or
 *  looked up by name for a read made before profiles were stored. */
function replacedProfile(name: string | null, stored: string | null, division: string, date: string): string | null {
  const id = stored || (name ? fighterNamed(name, division ?? "", date || todayIso()) : "");
  return id && hasUfcFight(id) ? id : null;
}

function fightRowToJson(f: any, includeDetail = false, eventDate = "", rankingType: RankingType = "meta"): Record<string, unknown> {
  const detail = fightDetail(f);
  const contextOrd = f.event_id === POTENTIAL_EVENT_ID ? Number.MAX_SAFE_INTEGER : Number(f.ord) || 0;
  const at = eventDate ? { date: eventDate, ord: contextOrd, division: f.weight_class ?? "" } : undefined;
  const base: Record<string, unknown> = {
    id: f.id,
    ord: f.ord,
    weight_class: f.weight_class,
    catch_weight: f.catch_weight ?? null,
    title_fight: !!f.title_fight,
    /** Which kind: a belt, an interim belt, or a tournament/TUF final, which
     * carries the same flag at the source but is not a championship bout. */
    title_type: f.title_type || null,
    scheduled_rounds: f.event_id === POTENTIAL_EVENT_ID ? null : scheduledRounds(f, detail),
    /** Which part of the card: main card, prelims or early prelims. */
    segment: f.segment || null,
    method: f.method,
    method_details: f.method_details,
    round: f.round,
    time: f.time,
    f1: {
      ...fighterSummary(f.f1_id, f.f1_name, rankingType, at),
      weight_miss: f.f1_weight_miss,
      replaced: f.f1_replaced ?? null,
      replaced_id: replacedProfile(f.f1_replaced, f.f1_replaced_id, f.weight_class, eventDate),
      short_notice: !!f.f1_short_notice,
      notice: f.f1_notice ?? null,
      outcome: f.f1_outcome,
      stats: { kd: f.f1_kd, str: f.f1_str, td: f.f1_td, sub: f.f1_sub },
      ...(eventDate ? sideContext(f.f1_id, eventDate, contextOrd) : {}),
    },
    f2: {
      ...fighterSummary(f.f2_id, f.f2_name, rankingType, at),
      weight_miss: f.f2_weight_miss,
      replaced: f.f2_replaced ?? null,
      replaced_id: replacedProfile(f.f2_replaced, f.f2_replaced_id, f.weight_class, eventDate),
      short_notice: !!f.f2_short_notice,
      notice: f.f2_notice ?? null,
      outcome: f.f2_outcome,
      stats: { kd: f.f2_kd, str: f.f2_str, td: f.f2_td, sub: f.f2_sub },
      ...(eventDate ? sideContext(f.f2_id, eventDate, contextOrd) : {}),
    },
    // Method odds join the card's own listing (not just a single matchup) so
    // the all-odds view can show every market without a per-fight fetch.
    odds: fightOdds(f.id, true),
    bonuses: {
      perf: !!f.perf_bonus || !!detail?.bonuses?.perf,
      fotn: !!f.fotn_bonus || !!detail?.bonuses?.fotn,
    },
    // The main reason the fans' cards make a decision controversial, if they do.
    controversy: f.method?.endsWith("-DEC") ? controversyLabel(f.id) : null,
  };
  if (includeDetail) base.detail = detail;
  return base;
}

// ---------------------------------------------------------------------------
// endpoints

function listEvents(): unknown {
  if (process.env.SYNC_MODE !== "external" && process.env.NO_SYNC !== "1") void syncLiveEvents().catch(err => log("live events refresh failed:", String(err)));
  return eventsList();
}

function eventsList() {
  const next = nextEventDate();
  const rows = prepared(`
      SELECT e.id, e.name, e.date, e.location, e.complete, e.main_card_at, e.prelims_at, e.early_prelims_at, COUNT(f.id) AS fight_count
      FROM events e LEFT JOIN fights f ON f.event_id = e.id
      GROUP BY e.id ORDER BY e.date DESC
    `)
    .all() as (EventRow & { fight_count: number })[];
  return [{ id: POTENTIAL_EVENT_ID, name: POTENTIAL_EVENT_NAME, date: "", location: "",
    status: "future", potential: true, fight_count: potentialMatchups().length }, ...rows.map((e) => {
    const status = eventStatus(e, next);
    // A fight day starts at UTC midnight, hours before the card does: the
    // list needs the first announced start to know whether it is live yet.
    const starts = [e.early_prelims_at, e.prelims_at, e.main_card_at].filter((at): at is number => at != null);
    return {
      id: e.id,
      name: e.name,
      date: e.date,
      location: e.location,
      status,
      fight_count: e.fight_count,
      ...(status === "current" ? { starts_at: starts.length ? Math.min(...starts) : null } : {}),
    };
  })];
}

/** The bout on now for a running card (fought bottom-up, so the lowest one
 * without a result), or null when nothing is running. `started` is evidence it
 * has begun: UFCStats publishing its round totals, or the admin panel marking
 * it live or opening a round. `live` is what the site calls it (`boutIsLive`):
 * the header shows the previous result for a couple of minutes first. */
function currentBout() {
  const e = prepared(`SELECT * FROM events WHERE complete = 0
    AND date >= date('now', '-1 day') AND date <= date('now') ORDER BY date DESC LIMIT 1`).get() as EventRow | undefined;
  if (!e || !isFightDay(e.date)) return null;
  const fights = cardOrder(prepared("SELECT * FROM fights WHERE event_id = ?").all(e.id) as any[]);
  const bout = fights.findLast(fightIsUnderway) ?? fights.findLast(f => !fightIsComplete(f));
  if (!bout) return null;
  const starts_at = estimatedStart(fights.map(scheduledBout), Number(bout.ord) || 0, segmentTimes(e));
  const completed = fights.filter(fightIsComplete).length;
  const admin = adminLive(bout.id);
  const started = fightIsUnderway(bout) || admin.rounds > 0 || admin.mark > 0;
  const live = boutIsLive({
    started, held: admin.mark < 0, completed, startsAt: starts_at,
    segmentStart: bout.segment ? segmentTimes(e)[bout.segment as keyof SegmentTimes] : null,
  });
  return { event: e, fights, bout, starts_at, completed, live, started };
}

/** The bout on now as the Polymarket matcher needs it. */
function polymarketBout(): LiveBout | null {
  const current = currentBout();
  if (!current) return null;
  // Only evidence ends the previous result's hold early, never the card's rule.
  const { event, bout, started } = current;
  return { id: bout.id, date: event.date, f1: fighterNames(bout.f1_id, bout.f1_name), f2: fighterNames(bout.f2_id, bout.f2_name), underway: started };
}

export function boutResult(id: string): FinishedBout | null {
  const row = prepared(`SELECT id, event_id, f1_name, f2_name, f1_outcome, f2_outcome, method, round, time FROM fights WHERE id = ?`).get(id) as (Omit<FinishedBout, "fight_number" | "total_fights"> & { event_id: string }) | undefined;
  if (!row || !fightIsComplete(row)) return null;
  const { event_id, ...result } = row;
  const ids = eventFightIds(event_id) ?? [];
  const index = ids.indexOf(id);
  return { ...result, fight_number: index < 0 ? null : ids.length - index, total_fights: ids.length || null };
}

function liveCard(rankingType: RankingType): unknown | null {
  if (process.env.SYNC_MODE !== "external" && process.env.NO_SYNC !== "1") void syncLiveEvents().catch(err => log("live card refresh failed:", String(err)));
  const current = currentBout();
  if (!current) return null;
  const { event: e, fights, bout, starts_at, completed, live } = current;

  return {
    event: {
      id: e.id, name: e.name, date: e.date, location: e.location,
      status: eventStatus(e, nextEventDate()),
    },
    schedule: cardSchedule(e),
    completed_fights: completed,
    total_fights: fights.length,
    // Counted from the opener: the main event is total_fights of total_fights.
    fight_number: fights.length - fights.indexOf(bout),
    live,
    starts_at,
    fight: {
      id: bout.id,
      ord: bout.ord,
      segment: bout.segment || null,
      weight_class: bout.weight_class,
      title_fight: !!bout.title_fight,
      f1: fighterSummary(bout.f1_id, bout.f1_name, rankingType),
      f2: fighterSummary(bout.f2_id, bout.f2_name, rankingType),
    },
  };
}

/** Bouts booked for the card that never happened on it (`cardCancellations`);
 *  a fighter links only when they have a profile. */
function cancelledBouts(e: EventRow, rankingType: RankingType): unknown[] {
  // A cancelled bout has no position in the running order. Use the start of
  // the event date so replacement bouts on this card cannot enter its form.
  const beforeCard = Number.MAX_SAFE_INTEGER;
  const side = ({ id, name }: { id: string | null; name: string }, division: string | null) => ({
    ...fighterSummary(id ?? "", name, rankingType, { date: e.date, ord: beforeCard, division: division ?? "" }),
    ...sideContext(id ?? "", e.date, beforeCard),
    id: id && hasUfcFight(id) ? id : null,
    outcome: null,
    stats: { kd: null, str: null, td: null, sub: null },
  });
  return cardCancellations(e as any).map((bout) => {
    // A pairing that met on a later card was moved there, not dropped.
    const moved = bout.reason ? null : movedTo(bout);
    return { f1: side(bout.f1, bout.division), f2: side(bout.f2, bout.division), division: bout.division,
      reason: bout.reason ?? (moved ? `Moved to ${moved.event_name}` : null) };
  });
}

async function getEvent(id: string, rankingType: RankingType): Promise<unknown | null> {
  if (id === POTENTIAL_EVENT_ID) {
    const rows = potentialMatchups();
    const fights = rows.map((row, ord) => potentialFight(row, ord));
    return { id, name: POTENTIAL_EVENT_NAME, date: "", location: "", status: "future", potential: true,
      live: false, card_stats: summarizeCard(fights),
      odds_freshness: { updated_at: rows.length ? Math.min(...rows.map(row => row.fetched_at)) : null,
        final: false, priced: rows.length, sources: [...new Set(rows.map(row => JSON.parse(row.odds_json).source_url.startsWith("https://fightodds.io/") ? "FightOdds.io" : "BestFightOdds"))] },
      fights: fights.map((f, index) => ({ ...fightRowToJson(f, false, f.event_date, rankingType), potential: true, scheduled_rounds: null,
        bets_open: potentialTakesBets(rows[index]) })),
    };
  }
  const e = prepared("SELECT * FROM events WHERE id = ?").get(id) as EventRow | undefined;
  if (!e) return null;
  let refreshing = isFightDay(e.date) && matchupRefresh.request(`event:${id}`, () => refreshLiveEvent(id),
    err => log("live event refresh failed:", String(err)), 10_000);
  const fights = cardOrder(prepared(`SELECT f.*, o.f1_close AS card_f1_close, o.f2_close AS card_f2_close
      FROM fights f LEFT JOIN odds o ON o.fight_id = f.id
      WHERE f.event_id = ? ORDER BY f.ord ASC`)
    .all(id) as any[]);
  if (!fights.length || fights.some((fight) => fight.perf_bonus == null || fight.fotn_bonus == null)) {
    refreshing = matchupRefresh.request(`event-detail:${id}`, () => syncEventDetailOnce(id),
      err => log("lazy event bonus sync failed:", String(err))) || refreshing;
  }
  // Only the start of each segment is announced, so a bout that has not been
  // reached yet is estimated from its own segment's start and the bouts under
  // it. A bout that has happened, or is happening, has no estimate to give.
  const times = segmentTimes(e);
  const card = fights.map(scheduledBout);
  // A segment start is announced before the lineup is split. Until every
  // bout is placed, unknown bouts could change either broadcast window.
  const sectionsConfirmed = card.every((fight) => fight.segment != null);
  const overdue = resultOverdue(e.date);
  const open = e.complete || overdue ? new Set<string>() : betsOpen(e.id);
  const startsAt = (f: any): number | null =>
    overdue || !sectionsConfirmed || fightIsComplete(f) || fightIsUnderway(f) ? null : estimatedStart(card, Number(f.ord) || 0, times);

  return {
    id: e.id,
    name: e.name,
    refreshing,
    date: e.date,
    location: e.location,
    location_slug: locationOfEvent(e.id),
    venue: venueOfEvent(e.id),
    broadcasters: (() => { try { return (e as any).broadcast_json ? JSON.parse((e as any).broadcast_json) : null; } catch { return null; } })(),
    status: eventStatus(e, nextEventDate()),
    results_updated_at: e.detail_fetched_at,
    results_pending: overdue && (!e.complete || fights.some(f => !fightIsComplete(f))),
    live: isFightDay(e.date),
    schedule: cardSchedule(e),
    card_stats: summarizeCard(fights),
    odds_freshness: oddsFreshness(e.id),
    fights: fights.map((f) => ({ ...fightRowToJson(f, false, e.date, rankingType), starts_at: startsAt(f), bets_open: open.has(f.id) })),
    cancelled: cancelledBouts(e, rankingType),
    // The bout confirmed to be on now, as the header's pill has it.
    live_fight_id: (() => { const current = currentBout(); return current?.live && current.event.id === e.id ? current.bout.id : null; })(),
  };
}

async function ensureFighterTitleTypes(fighterId: string): Promise<void> {
  // Include earlier title bouts belonging to this fighter's title opponents;
  // those establish whether a later undisputed bout was a unification bout.
  const missing = prepared(`
    WITH direct AS (
      SELECT f.id, f.f1_id, f.f2_id, f.weight_class, e.date
      FROM fights f JOIN events e ON e.id = f.event_id
      WHERE f.title_fight = 1 AND (f.f1_id = ? OR f.f2_id = ?)
    ), prior_opponent AS (
      SELECT prior.id, prior.weight_class, pe.date
      FROM direct d
      JOIN fights prior
        ON prior.title_fight = 1
       AND prior.weight_class = d.weight_class
       AND (prior.f1_id = CASE WHEN d.f1_id = ? THEN d.f2_id ELSE d.f1_id END
         OR prior.f2_id = CASE WHEN d.f1_id = ? THEN d.f2_id ELSE d.f1_id END)
      JOIN events pe ON pe.id = prior.event_id AND pe.date < d.date
    ), anchors AS (
      SELECT id, weight_class, date FROM direct
      UNION
      SELECT id, weight_class, date FROM prior_opponent
    ), ranges AS (
      SELECT weight_class, MIN(date) AS first_date, MAX(date) AS last_date
      FROM anchors GROUP BY weight_class
    ), relevant AS (
      SELECT id FROM anchors
      UNION
      SELECT same_division.id
      FROM ranges r
      JOIN fights same_division
        ON same_division.title_fight = 1 AND same_division.weight_class = r.weight_class
      JOIN events se
        ON se.id = same_division.event_id AND se.date BETWEEN r.first_date AND r.last_date
    )
    SELECT f.id FROM fights f JOIN relevant r ON r.id = f.id
    WHERE f.title_type = '' AND f.detail_fetched_at IS NULL
  `).all(fighterId, fighterId, fighterId, fighterId) as { id: string }[];

  // Keep pressure on UFCStats modest while avoiding one-request-at-a-time page
  // loads for long-reigning champions. syncFightDetail persists every result.
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(missing.slice(i, i + 4).map(async ({ id }) => {
      try {
        await syncFightDetail(id);
      } catch (err) {
        log(`title type sync failed for ${id}:`, String(err));
      }
    }));
  }
}

/**
 * Turn the raw title-bout flag into the useful part of a fighter's story.
 * UFCStats does not tell us which athlete entered as champion, so we infer it
 * from this fighter's earlier completed title bouts in the same division.
 */
function opponentFormBefore(opponentId: string, date: string, ord?: number): unknown[] {
  if (!opponentId) return [];
  return professionalBoutsBefore(fightIndex(), opponentId, date, ord).slice(-5).map((bout) => ({
    date: bout.date,
    outcome: bout.outcome,
    method: canonicalMethod(bout.method),
    ufc: bout.isUfc,
    opponent: { id: "", name: bout.opponentName },
  }));
}

/** A UFC record entering a bout, counted from every UFC-branded bout before
 *  it (the same rows as the profile's UFC record), with the run it carried. */
function ufcRecordBefore(index: ReturnType<typeof fightIndex>, id: string, date: string, ord?: number, sourceOrder?: number) {
  const bouts = ufcBoutsBefore(index, id, date, ord, sourceOrder);
  const result: FightRecord = { wins: 0, losses: 0, draws: 0, ncs: 0 };
  for (const bout of bouts) {
    if (bout.outcome === "win") result.wins += 1;
    else if (bout.outcome === "loss") result.losses += 1;
    else if (bout.outcome === "draw") result.draws += 1;
    else result.ncs += 1;
  }
  const decided = bouts.filter((bout) => bout.outcome !== "nc");
  const latest = decided.at(-1)?.outcome ?? null;
  let streakCount = 0;
  for (let i = decided.length - 1; latest && i >= 0 && decided[i].outcome === latest; i--) streakCount += 1;
  return {
    ...result,
    text: recordText(result),
    streak: latest && streakCount ? { count: streakCount, outcome: latest } : null,
  };
}

function fighterHistory(fighterId: string, includeOpponentForm = false): unknown[] {
  const rows = prepared(`
      SELECT f.*, e.name AS event_name, e.date AS event_date, e.complete AS event_complete,
             o.f1_close, o.f2_close
      FROM fights f JOIN events e ON e.id = f.event_id
      LEFT JOIN odds o ON o.fight_id = f.id
      WHERE f.f1_id = ? OR f.f2_id = ?
      ORDER BY e.date ASC, f.ord ASC
    `)
    .all(fighterId, fighterId) as any[];
  const index = fightIndex();
  const narratives = titleNarratives(rows, fighterId, index);
  // The UFC record each fighter carried into that bout. Reading it from the
  // bouts that came before means a fighter who left the promotion and returned
  // gets the record they actually walked back in with, not a running total.
  const recordEntering = (id: string, date: string, ord: number, fightId: string) => {
    if (!id) return null;
    const indexed = index.byId.get(fightId);
    const indexedSide = indexed ? sideOf(indexed, id) : null;
    if (indexed && indexedSide?.id !== id) return null;
    // A bout not fought yet counts what the profile counts, so a UFC-branded
    // bout UFCStats never listed (Road to UFC, Contender Series) is included.
    if (!indexedSide) return ufcRecordBefore(index, id, date);
    const prior = indexedSide.prior;
    return {
      wins: prior.wins,
      losses: prior.losses,
      draws: prior.draws,
      ncs: prior.ncs,
      text: `${prior.wins}-${prior.losses}${prior.draws ? `-${prior.draws}` : ""}`,
      streak: prior.winStreak > 0 ? { count: prior.winStreak, outcome: "win" as const }
        : prior.lossStreak > 0 ? { count: prior.lossStreak, outcome: "loss" as const }
          : null,
    };
  };
  const completeRecordEntering = (id: string, date: string, ord: number) => {
    if (!id) return null;
    const record = completeRecordBefore(index, id, date, ord);
    return record ? { ...record, text: recordText(record), verified: true } : null;
  };
  // Verified history may already include the result while the card awaits
  // a fresh read. Never show the same pairing again as a future booking.
  const now = Date.now();
  return rows.reverse().filter(f => fightIsComplete(f) || !resultOverdue(f.event_date, now)).map((f) => {
    const isF1 = f.f1_id === fighterId;
    const opponentId = isF1 ? f.f2_id : f.f1_id;
    const opponentName = isF1 ? f.f2_name : f.f1_name;
    const fighterClose = isF1 ? f.f1_close : f.f2_close;
    const opponentClose = isF1 ? f.f2_close : f.f1_close;
    const detail = f.detail_json ? JSON.parse(f.detail_json) : null;
    return {
      promotion: "ufc" as const,
      fight_id: f.id,
      event_id: f.event_id,
      event_name: f.event_name,
      date: f.event_date,
      weight_class: f.weight_class,
      catch_weight: f.catch_weight ?? null,
      scheduled_rounds: scheduledRounds(f, detail),
      title_fight: !!f.title_fight,
      title_type: f.title_type || null,
      title_narrative: narratives.get(f.id) ?? null,
      outcome: isF1 ? f.f1_outcome : f.f2_outcome,
      method: f.method,
      method_detail: finishDetailText(f.method, detail, f.method_details),
      round: f.round,
      time: f.time,
      opponent: { id: opponentId, name: opponentName },
      record_before: recordEntering(fighterId, f.event_date, Number(f.ord) || 0, f.id),
      opponent_record_before: recordEntering(opponentId, f.event_date, Number(f.ord) || 0, f.id),
      career_record_before: completeRecordEntering(fighterId, f.event_date, Number(f.ord) || 0),
      opponent_career_record_before: completeRecordEntering(opponentId, f.event_date, Number(f.ord) || 0),
      // Completed rows use the final recorded closing line. Upcoming prices can
      // still move, so never present those as the odds "when the result happened."
      closing_odds: fightIsComplete(f) && (fighterClose || opponentClose)
        ? { fighter: fighterClose ?? null, opponent: opponentClose ?? null }
        : null,
      // A scheduled bout shows the latest line instead, labelled as current.
      current_odds: !fightIsComplete(f) && (fighterClose || opponentClose)
        ? { fighter: fighterClose ?? null, opponent: opponentClose ?? null }
        : null,
      opponent_form: includeOpponentForm ? opponentFormBefore(opponentId, f.event_date, Number(f.ord) || 0) : undefined,
      // A performance award goes to the winner; Fight of the Night to both.
      bonuses: fightIsComplete(f) ? {
        perf: f.perf_bonus && (isF1 ? f.f1_outcome : f.f2_outcome) === "win" ? PERF_BONUS_KIND[f.perf_bonus] ?? "perf" : null,
        perf_against: f.perf_bonus && (isF1 ? f.f1_outcome : f.f2_outcome) === "loss" ? PERF_BONUS_KIND[f.perf_bonus] ?? "perf" : null,
        fotn: !!f.fotn_bonus,
      } : null,
      // Pounds as text, "" when the weight is unknown, null when made or unread.
      weight_miss: {
        fighter: isF1 ? f.f1_weight_miss : f.f2_weight_miss,
        opponent: isF1 ? f.f2_weight_miss : f.f1_weight_miss,
      },
      upcoming: !fightIsComplete(f),
    };
  });
}

const PERF_BONUS_KIND: Record<number, "perf" | "ko" | "sub"> = { 1: "perf", 2: "ko", 3: "sub" };

/** How a bout that didn't go to the judges ended: the fight page's full line
 *  ("Knee to Head In Clinch"), else the kind of stoppage its method names
 *  ("TKO - Doctor's Stoppage"; UFCStats leaves most of those without a line),
 *  else the card's short one ("Knee"). */
function finishDetailText(method: string | null, detail: any, short: string | null): string | null {
  if (!method || /DEC$/i.test(method)) return null;
  const full = typeof detail?.detailsText === "string" ? detail.detailsText.trim() : "";
  const stated = typeof detail?.methodInfo?.Method === "string" ? /^[^-]+ - (.+)$/.exec(detail.methodInfo.Method)?.[1]?.trim() ?? "" : "";
  return full || stated || short?.trim() || null;
}

type SourceCareerRow = {
  source_bout_key: string;
  source_order: number;
  date: string;
  outcome: "win" | "loss" | "draw" | "nc";
  opponent_name: string;
  opponent_url: string | null;
  opponent_id: string | null;
  event_name: string;
  event_url: string | null;
  method: string;
  round: string;
  time: string;
  is_ufc: number;
  ufc_fight_id: string | null;
  profile_url: string | null;
};

/**
 * Merge the rich UFCStats rows with every dated bout from the independently
 * verified professional history. UFC rows retain local stats, odds and links;
 * outside rows link back to their source event/opponent.
 */
function professionalHistory(fighterId: string, ufcHistory: any[]): any[] {
  const rows = prepared(`
    SELECT cb.*, source_profile.source_url AS profile_url,
      -- Only an unambiguous match: two profiles on one source page must not
      -- list the bout twice.
      (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(opponent.fighter_id) END
       FROM career_profiles opponent
       WHERE opponent.source_url = cb.opponent_url AND opponent.status = 'verified') AS opponent_id
    FROM career_bouts cb
    JOIN career_profiles source_profile ON source_profile.fighter_id = cb.fighter_id
    WHERE cb.fighter_id = ? AND source_profile.status = 'verified'
    ORDER BY cb.date ASC, cb.source_order DESC
  `).all(fighterId) as SourceCareerRow[];
  if (!rows.length) return ufcHistory.filter((row) => !row.upcoming);

  const index = fightIndex();
  const running: FightRecord = { wins: 0, losses: 0, draws: 0, ncs: 0 };
  const completeRecordView = (record: FightRecord) => ({
    ...record,
    text: recordText(record),
    verified: true as const,
  });
  const before = new Map<string, ReturnType<typeof completeRecordView>>();
  for (const row of rows) {
    before.set(row.source_bout_key, completeRecordView(running));
    if (row.outcome === "win") running.wins += 1;
    else if (row.outcome === "loss") running.losses += 1;
    else if (row.outcome === "draw") running.draws += 1;
    else if (row.outcome === "nc") running.ncs += 1;
  }

  const sourceByUfcFight = new Map(rows.filter((row) => row.ufc_fight_id).map((row) => [row.ufc_fight_id!, row]));
  const usedSourceRows = new Set<string>();
  const sourceForLocal = (historyRow: any): SourceCareerRow | undefined => {
    const linked = sourceByUfcFight.get(historyRow.fight_id);
    if (linked) return linked;
    // A fresh local result can precede the next professional-history refresh.
    // Pair it with the still-unlinked source row instead of rendering/counting
    // the same UFC bout twice until reconciliation catches up.
    return rows.find((source) => source.is_ufc && !source.ufc_fight_id
      && !usedSourceRows.has(source.source_bout_key)
      && Math.abs(Date.parse(source.date) - Date.parse(historyRow.date)) <= 86_400_000
      && normName(source.opponent_name) === normName(historyRow.opponent?.name));
  };
  const ufcRecordView = (id: string, date: string, ord?: number, sourceOrder?: number) =>
    id ? ufcRecordBefore(index, id, date, ord, sourceOrder) : null;
  const merged: any[] = ufcHistory.filter((row) => !row.upcoming).map((row) => {
    const source = sourceForLocal(row);
    if (source) usedSourceRows.add(source.source_bout_key);
    const local = index.byId.get(row.fight_id);
    return {
      ...row,
      promotion: "ufc" as const,
      source_order: source?.source_order ?? Number.MAX_SAFE_INTEGER,
      source_url: source?.event_url ?? source?.profile_url ?? null,
      event_url: null,
      opponent: { ...row.opponent, source_url: source?.opponent_url ?? null },
      record_before: ufcRecordView(fighterId, row.date, local?.ord, source?.source_order),
      opponent_record_before: ufcRecordView(row.opponent.id, row.date, local?.ord),
      career_record_before: source ? before.get(source.source_bout_key) : row.career_record_before,
    };
  });

  for (const row of rows) {
    // Reconciled UFC rows already have a richer local row above. If UFCStats
    // lacks an old UFC bout, retain the verified source row instead of making
    // it disappear from an otherwise complete professional history.
    if (row.ufc_fight_id || usedSourceRows.has(row.source_bout_key)) continue;
    const opponentRecord = row.opponent_id ? completeRecordBefore(index, row.opponent_id, row.date) : null;
    const fighterUfc = ufcRecordView(fighterId, row.date, undefined, row.source_order);
    const opponentUfc = row.opponent_id ? ufcRecordView(row.opponent_id, row.date) : null;
    merged.push({
      promotion: row.is_ufc ? "ufc" as const : "outside" as const,
      source_order: row.source_order,
      fight_id: null,
      event_id: null,
      event_name: row.event_name,
      event_url: row.event_url,
      source_url: row.event_url ?? row.profile_url,
      date: row.date,
      weight_class: "",
      title_fight: false,
      title_type: null,
      title_narrative: null,
      outcome: row.outcome,
      method: row.method || null,
      round: row.round || null,
      time: row.time || null,
      opponent: {
        // A Sherdog match can be a directory entry with no profile here; its
        // bout then links out to Sherdog rather than to a page that 404s.
        id: row.opponent_id && hasUfcFight(row.opponent_id) ? row.opponent_id : "",
        name: row.opponent_name,
        source_url: row.opponent_url,
      },
      record_before: fighterUfc,
      opponent_record_before: opponentUfc,
      career_record_before: before.get(row.source_bout_key) ?? null,
      opponent_career_record_before: opponentRecord ? completeRecordView(opponentRecord) : null,
      closing_odds: null,
      opponent_form: row.opponent_id ? opponentFormBefore(row.opponent_id, row.date) : undefined,
      upcoming: false,
    });
  }

  return merged.sort((a, b) => b.date.localeCompare(a.date) || a.source_order - b.source_order);
}

const backgroundRefresh = new BackgroundRefresh(process.env.NO_SYNC === "1" ? () => false : process.env.SYNC_MODE === "external" ? enqueueRefresh : undefined);
const matchupRefresh = {
  request: (...args: Parameters<BackgroundRefresh["request"]>) => !warming && backgroundRefresh.request(...args),
};

/** Set while a query worker warms itself: reading pages to compile their code
 *  and fill its caches is not a reader's visit, so it queues no source
 *  refreshes and no photo checks. */
let warming = false;
export async function warmingUp(work: () => Promise<void>): Promise<void> {
  warming = true;
  try { await work(); } finally { warming = false; }
}

/** Fixed job vocabulary; persisted queue entries never contain executable code or URLs. */
export async function runRefreshJob(key: string): Promise<unknown> {
  const [kind, id] = key.split(":");
  if (!/^[a-f0-9]{16}$/i.test(id ?? "")) throw new Error("Invalid refresh target");
  switch (kind) {
    case "event": return refreshLiveEvent(id);
    case "event-detail": return syncEventDetailOnce(id);
    case "detail": return syncFightDetail(id);
    case "odds": return ensureFightMethodOdds(id);
    case "moneyline": {
      const fight = db.prepare(`SELECT f.id, f.f1_id, f.f2_id, f.f1_name, f.f2_name, e.date
        FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ?`).get(id) as
        { id: string; f1_id: string; f2_id: string; f1_name: string; f2_name: string; date: string } | undefined;
      if (fight && !await syncOddsForFight(fight)) throw new Error("Moneyline source not available yet");
      return;
    }
    case "birth": return syncFighterBirthDateOnce(id);
    case "career": return syncFighterCareerOnce(id);
    case "titles": return ensureFighterTitleTypes(id);
    default: throw new Error("Unknown refresh job");
  }
}

/** The bout being fought now: the one the LIVE tag in the header names, once
 * it has started. Its Score tab opens then, before any round is. */
function fightInProgress(f: { id: string; event_date: string; f1_outcome: string | null; f2_outcome: string | null }): boolean {
  if (fightIsComplete(f) || !isFightDay(f.event_date)) return false;
  const current = currentBout();
  if (current?.live && current.bout.id === f.id) return true;
  // A result stored after `f` was read moves the card on to the next bout
  // while `f` still has none: it is still on until the next read says how it
  // ended, rather than neither live nor finished for a poll.
  return fightIsComplete(prepared("SELECT f1_outcome, f2_outcome FROM fights WHERE id = ?").get(f.id) as { f1_outcome: string | null; f2_outcome: string | null } | undefined ?? {});
}

/** The bout the card moves to next, before it starts: its Score tab opens
 * early, so a streamer can set up the overlay ahead of the bell. */
function fightUpNext(f: { id: string; event_date: string; f1_outcome: string | null; f2_outcome: string | null }): boolean {
  if (fightIsComplete(f) || !isFightDay(f.event_date)) return false;
  const current = currentBout();
  return current != null && !current.live && current.bout.id === f.id;
}

async function getFight(id: string, rankingType: RankingType): Promise<unknown | null> {
  const potential = id.startsWith("potential-") ? potentialMatchups().find(row => row.id === id) : null;
  const f = potential ? potentialFight(potential) : prepared(`
      SELECT f.*, e.name AS event_name, e.date AS event_date, e.location AS event_location, e.complete AS event_complete
      FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ?
    `)
    .get(id) as any;
  if (!f) return null;

  let refreshing = false;
  if (!potential && isFightDay(f.event_date)) refreshing = matchupRefresh.request(
    `event:${f.event_id}`, () => refreshLiveEvent(f.event_id),
    err => log("live matchup event refresh failed:", String(err)), 10_000,
  );

  // Any matchup not covered by the scheduler is fetched lazily exactly once.
  // This gives far-future fights their career comparison data on first view,
  // while old completed fights still pick up totals and strike distributions.
  if (!potential && ((!f.detail_json && !f.detail_fetched_at) || (isFightDay(f.event_date) && liveDetailDue(f)))) {
    refreshing = matchupRefresh.request(`detail:${id}`, () => syncFightDetail(id),
      err => log("lazy fight detail failed:", String(err))) || refreshing;
  }

  // Return stored odds now; recover missing quotes outside the request path.
  // Do not also scrape the entire event before recovering this one matchup.
  if (!potential) refreshing = matchupRefresh.request(`odds:${id}`, () => ensureFightMethodOdds(id),
    err => log("matchup method odds recovery failed:", String(err)), 5 * 60_000) || refreshing;

  const index = fightIndex();
  const fullFighter = (fid: string, fallback: string, opponentId: string) => {
    requestPhoto(fid);
    const summary = fighterSummary(fid, fallback, rankingType, { date: f.event_date, ord: Number(f.ord) || 0, division: f.weight_class ?? "" });
    const bio = fid
      ? (prepared("SELECT height, weight, reach, stance, birth_date FROM fighters WHERE id = ?").get(fid) as any)
      : null;
    const history = fid ? fighterHistory(fid) : [];
    const proHistory = fid ? professionalHistory(fid, history) : [];
    const ufcHistory = proHistory.filter((row) => row.promotion === "ufc");
    const recentHistory = professionalBoutsBefore(index, fid, f.event_date, Number(f.ord) || 0)
      .slice(-5).reverse().map((bout) => proHistory.find((row) => bout.ufcFightId
        ? row.fight_id === bout.ufcFightId
        : !row.fight_id && row.date === bout.date && row.opponent.name === bout.opponentName
          && (row.promotion === "ufc") === bout.isUfc)).filter(Boolean);
    const birthDate: string = bio?.birth_date ?? "";
    const completeRecord = fid ? completeRecordBefore(index, fid, f.event_date, Number(f.ord) || 0) : null;
    const earlier = fid ? boutsBefore(index, fid, f.event_date, Number(f.ord) || 0) : [];
    const context = sideContext(fid, f.event_date, Number(f.ord) || 0);
    const opponentsRecord = fid ? opponentsRecordBefore(index, fid, f.event_date, Number(f.ord) || 0) : null;
    return {
      ...summary,
      // A matchup is a historical snapshot. Never show today's fallback total
      // on an old bout while its dated career source is still pending.
      record: completeRecord ? recordText(completeRecord) : "",
      height: bio?.height ?? "",
      weight: bio?.weight ?? "",
      reach: bio?.reach ?? "",
      stance: bio?.stance ?? "",
      birth_date: birthDate || null,
      age: birthDate ? ageOn(birthDate, potential ? todayIso() : f.event_date) : null,
      // Career numbers as they stood walking into this bout, from our own
      // fight records: never today's totals projected back onto an old card.
      career_before: fid ? careerBefore(index, fid, f.event_date, f.weight_class ?? "", Number(f.ord) || 0, opponentId) : null,
      ufc_record_before: context.ufc_record ?? null,
      ufc_days_since_before: context.days_since ?? null,
      ufc_five_round_fights_before: fid ? earlier.filter(bout => bout.scheduledRounds === 5).length : null,
      ufc_opponents_record_before: opponentsRecord ? recordText(opponentsRecord) : null,
      streak: context.streak ?? null,
      form_details: context.form_details ?? [],
      run_form: context.run_form ?? [],
      complete_record_before: completeRecord ? { ...completeRecord, text: recordText(completeRecord), verified: true } : null,
      insights: fid ? { rounds: roundOutcomes(earlier, fid), strikes: roundStrikes(earlier, fid), decisions: decisionScores(earlier, fid) } : null,
      history: ufcHistory,
      recent_history: recentHistory,
    };
  };

  const f1 = fullFighter(f.f1_id, f.f1_name, f.f2_id);
  const f2 = fullFighter(f.f2_id, f.f2_name, f.f1_id);

  // Common opponents & head-to-head, computed from our own data.
  const oppResults = (history: any[], selfIds: Set<string>) => {
    const map = new Map<string, any[]>();
    for (const h of history) {
      // Common-opponent cards link to an in-app matchup, so source-only rows
      // remain in Last Five but do not create a broken `/fights/null` link.
      if (!h.fight_id || !h.opponent.id || h.upcoming || selfIds.has(h.opponent.id)) continue;
      const list = map.get(h.opponent.id) ?? [];
      list.push(h);
      map.set(h.opponent.id, list);
    }
    return map;
  };
  const selfIds = new Set([f.f1_id, f.f2_id].filter(Boolean));
  // The shared chronology distinguishes earlier tournament rounds from later
  // bouts on the same night. Carry the cutoff with the public history rows.
  const priorFightIds = new Set([f.f1_id, f.f2_id].flatMap(fid =>
    boutsBefore(index, fid, f.event_date, Number(f.ord) || 0).map(bout => bout.id)));
  const atFight = (row: any) => ({ ...row, before_fight: !!potential || priorFightIds.has(row.fight_id) });
  const m1 = oppResults((f1.history as any[]).map(atFight), selfIds);
  const m2 = oppResults((f2.history as any[]).map(atFight), selfIds);
  const common = [...m1.keys()]
    .filter((k) => m2.has(k))
    .map((k) => ({
      opponent: (m1.get(k)![0] as any).opponent,
      f1_fights: m1.get(k),
      f2_fights: m2.get(k),
    }));

  const headToHead = (f1.history as any[]).filter(
    (h: any) => h.fight_id && h.opponent.id && h.opponent.id === f.f2_id && h.fight_id !== f.id,
  ).map(atFight);

  const official = fightDetail(f);
  // Journalists' cards, only on the matchup: event lists never send them.
  const media = storedMedia(f.media_scores_json);
  const detail = media?.items.length && official?.type === "past"
    ? { ...official, media: { name: "MMA Decisions", url: media.sourceUrl, cards: media.items } } : official;
  const referee: string | null = detail?.methodInfo?.Referee || f.referee_assigned || null;
  const pending = !potential && !fightIsComplete(f) && resultOverdue(f.event_date);
  return {
    id: f.id,
    event: { id: f.event_id, name: f.event_name, date: potential ? "" : f.event_date, location: f.event_location, location_slug: locationOfEvent(f.event_id), venue: venueOfEvent(f.event_id) },
    /** Profile addresses for the officials the card names; judges in card order. */
    officials: {
      referee: referee ? { name: referee, slug: officialSlug("referee", referee), assigned: !detail?.methodInfo?.Referee } : null,
      judges: Array.isArray(detail?.judges) ? detail.judges.map((card: any) => officialSlug("judge", card?.judge)) : [],
    },
    refreshing,
    status: fightIsComplete(f) ? "past" : pending ? "pending" : "upcoming",
    // Completed picks remain readable from a profile. Upcoming fights only
    // advertise Predict while their card is inside the server's event horizon.
    potential: !!potential,
    prediction_available: !pending && !potential && (fightIsComplete(f) || predictionContext(f.id)?.eventOpen !== false),
    // Its prices are offered for betting only while the server would take the bet.
    // A finished bout never takes one, so its whole card isn't read to say so.
    bets_open: !pending && !fightIsComplete(f) && betOpen(f.id),
    live: !potential && isFightDay(f.event_date),
    in_progress: !potential && fightInProgress(f),
    up_next: !potential && fightUpNext(f),
    stats_updated_at: f.detail_fetched_at,
    /** Rounds the admin panel has released for scoring, so a reader watching a
     *  live card sees the Score tab open without reloading the page. */
    rounds_open: releasedRounds(f.id),
    weight_class: f.weight_class,
    catch_weight: f.catch_weight ?? null,
    /** The division's middle walking into this bout, for the career bars. */
    division_medians: potential ? null : cachedDivisionMedians(index, f.weight_class ?? "", f.event_date),
    title_fight: !!f.title_fight,
    /** Which kind: a belt, an interim belt, or a tournament/TUF final, which
     * carries the same flag at the source but is not a championship bout. */
    title_type: f.title_type || null,
    scheduled_rounds: f.event_id === POTENTIAL_EVENT_ID ? null : scheduledRounds(f, detail),
    method: f.method,
    method_details: f.method_details,
    round: f.round,
    time: f.time,
    f1: { ...f1, weight_miss: f.f1_weight_miss, replaced: f.f1_replaced ?? null, replaced_id: replacedProfile(f.f1_replaced, f.f1_replaced_id, f.weight_class, f.event_date),
      short_notice: !!f.f1_short_notice, notice: f.f1_notice ?? null, outcome: f.f1_outcome, stats: { kd: f.f1_kd, str: f.f1_str, td: f.f1_td, sub: f.f1_sub } },
    f2: { ...f2, weight_miss: f.f2_weight_miss, replaced: f.f2_replaced ?? null, replaced_id: replacedProfile(f.f2_replaced, f.f2_replaced_id, f.weight_class, f.event_date),
      short_notice: !!f.f2_short_notice, notice: f.f2_notice ?? null, outcome: f.f2_outcome, stats: { kd: f.f2_kd, str: f.f2_str, td: f.f2_td, sub: f.f2_sub } },
    odds: fightOdds(f.id, true),
    bonuses: {
      perf: !!f.perf_bonus || !!(f.detail_json && JSON.parse(f.detail_json)?.bonuses?.perf),
      perf_kind: PERF_BONUS_KIND[f.perf_bonus] ?? (f.detail_json && JSON.parse(f.detail_json)?.bonuses?.perfKind) ?? "perf",
      fotn: !!f.fotn_bonus || !!(f.detail_json && JSON.parse(f.detail_json)?.bonuses?.fotn),
    },
    awards: potential ? [] : fightAwards(f.id),
    // Disclosed purses, bonus amounts and estimated fight-week pay.
    pay: !potential && fightIsComplete(f) ? fightPay(f) : null,
    // The stats card, the fans' controversy and each judge's leanings.
    judging: !potential && f.method?.endsWith("-DEC") ? matchupJudging(f.id) : null,
    detail,
    common_opponents: common,
    head_to_head: headToHead,
  };
}

const profileCache = new VersionCache<Record<string, unknown>>();

export async function getFighter(id: string, rankingType: RankingType): Promise<unknown | null> {
  const fr = prepared("SELECT * FROM fighters WHERE id = ?").get(id) as any;
  // UFCStats contains directory-only identities; only fighters with a UFC bout,
  // booked or fought, get a profile.
  if (!fr || !hasUfcFight(id)) return null;
  let refreshing = false;
  if (!fr.birth_fetched_at) {
    refreshing = matchupRefresh.request(`birth:${id}`, () => syncFighterBirthDateOnce(id),
      err => log("lazy fighter birth date failed:", String(err)));
  }
  const careerState = prepared("SELECT status, checked_at FROM career_profiles WHERE fighter_id = ?").get(id) as { status: string; checked_at: number | null } | undefined;
  const retryAfter = careerState?.status === "error" ? 86_400_000 : 30 * 86_400_000;
  const shouldFetchCareer = !careerState
    || careerState.status === "pending"
    || (careerState.status !== "verified" && Date.now() - (careerState.checked_at ?? 0) >= retryAfter);
  if (shouldFetchCareer) {
    refreshing = matchupRefresh.request(`career:${id}`, () => syncFighterCareerOnce(id),
      err => log("lazy professional history failed:", String(err))) || refreshing;
  }
  refreshing = matchupRefresh.request(`titles:${id}`, () => ensureFighterTitleTypes(id),
    err => log("lazy fighter titles failed:", String(err)), 5 * 60_000) || refreshing;
  requestPhoto(id);
  const index = fightIndex();
  const version = `${dataRevision("profiles")}:${index.version}:${todayIso()}:${getMeta("roster_history_revision")}:${getMeta("roster_moves_synced_at")}:${getMeta("ufc_signings_synced_at")}`;
  const cacheKey = `${id}:${rankingType}`;
  const cachedProfile = profileCache.get(cacheKey, version);
  if (cachedProfile) return { ...cachedProfile, refreshing };
  const summary = fighterSummary(fr.id, fr.name, rankingType);
  const indexedFighter = index.fighters.get(fr.id);
  const history = fighterHistory(id, true) as any[];
  const proHistory = professionalHistory(id, history);
  // Each side's rank going into every UFC bout: the list in force before the
  // card (the current one for a bout not yet fought), belts from the lineage.
  const ordOf = prepared("SELECT ord FROM fights WHERE id = ?");
  const mergedUfcHistory = [
    ...history.filter((row) => row.upcoming),
    ...proHistory.filter((row) => row.promotion === "ufc"),
  ].map((row) => {
    if (!row.fight_id || !row.opponent?.id) return row;
    const ord = Number((ordOf.get(row.fight_id) as { ord: number } | undefined)?.ord) || 0;
    const holders = index.holdersBefore(row.weight_class ?? "", row.date, ord);
    return {
      ...row,
      rank: rankingEntering(fr.id, rankingType, row.date, row.weight_class ?? "", holders),
      opponent_rank: rankingEntering(row.opponent.id, rankingType, row.date, row.weight_class ?? "", holders),
    };
  });
  const ranking = currentRanking(id, rankingType);
  const records = fighterRecords(id);
  const profile = {
    id: fr.id,
    name: fr.name,
    refreshing,
    nickname: fr.nickname,
    height: fr.height,
    weight: fr.weight,
    reach: fr.reach,
    stance: fr.stance,
    birth_date: fr.birth_date || null,
    age: ageOnDate(fr.birth_date),
    country: fr.country || null,
    country_code: fr.country_code || null,
    birthplace: fr.birthplace || null,
    record: summary.record,
    record_verified: summary.record_verified ?? false,
    ufc_record: indexedFighter ? recordText(indexedFighter.ufc) : "0-0",
    outside_ufc_record: indexedFighter?.careerVerified ? recordText(indexedFighter.outside) : null,
    career_source_url: (prepared("SELECT source_url FROM career_profiles WHERE fighter_id = ? AND status = 'verified'").get(fr.id) as { source_url: string } | undefined)?.source_url ?? null,
    photo_url: cachedPhotoUrl(fr.id, fr.photo_url),
    photo_full_url: cachedFullPhotoUrl(fr.id, fr.photo_full_url),
    ranking: ranking ?? null,
    ranking_history: rankingTimeline(fr.id, rankingType),
    // Where this fighter sits at the top of the sport, recomputed from the
    // same index the leaderboards use, so it moves the moment a result lands.
    records,
    career_stats: careerStatistics(index, fr.id)?.totals,
    // Their current division's middle over the last three years, today included.
    division_medians: (() => {
      const division = currentDivision(index, fr.id);
      return division ? cachedDivisionMedians(index, division, new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) : null;
    })(),
    insights: { rounds: roundOutcomes(indexedFighter?.fights ?? [], fr.id), strikes: roundStrikes(indexedFighter?.fights ?? [], fr.id), decisions: decisionScores(indexedFighter?.fights ?? [], fr.id) },
    history: mergedUfcHistory,
    // Bookings that fell through; the profile shows them only when asked.
    cancelled: cancelledBoutsOf(fr.id, [...history, ...proHistory]),
    roster_events: fighterRosterEvents(fr.id),
    awards: fighterAwards(fr.id),
    antidoping: fighterAntidopingTests(fr.id),
    // The professional list shows the same ranks on its UFC bouts.
    pro_history: proHistory.map((row) => {
      const ranked = row.fight_id ? mergedUfcHistory.find((entry) => entry.fight_id === row.fight_id) : undefined;
      return ranked && "rank" in ranked ? { ...row, rank: ranked.rank, opponent_rank: ranked.opponent_rank } : row;
    }),
  };
  profileCache.set(cacheKey, profile);
  return profile;
}

const dayAfter = (date: string) => new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
const validPastDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
  && new Date(date).toISOString().slice(0, 10) === date && date <= todayIso();

export function getFighterPreview(id: string, date?: string): unknown | null {
  const fighter = prepared("SELECT id, name, nickname, wins, losses, draws, photo_url FROM fighters WHERE id = ?").get(id) as any;
  const indexed = fightIndex().fighters.get(id);
  if (!fighter || !indexed?.ufcBouts.length) return null;
  const localHistory = fighterHistory(id) as any[];
  const mapFight = (fight: any) => ({
    fight_id: fight.fight_id ?? null,
    event_id: fight.event_id ?? null,
    event_name: fight.event_name,
    date: fight.date,
    weight_class: fight.weight_class,
    catch_weight: fight.catch_weight ?? null,
    outcome: fight.outcome,
    method: fight.method,
    opponent: fight.opponent,
    upcoming: !!fight.upcoming,
    source_url: fight.source_url ?? null,
    ufc: fight.promotion !== "outside",
  });
  const upcoming = date ? [] : localHistory
    .filter((fight) => fight.upcoming && fight.date >= todayIso())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 1)
    .map(mapFight);
  const completed = professionalHistory(id, localHistory)
    .filter((fight) => !fight.upcoming && fight.date <= (date ?? todayIso()));
  const historicalRecord = date ? completeRecordBefore(fightIndex(), id, dayAfter(date)) : null;
  return {
    id: fighter.id,
    name: fighter.name,
    nickname: fighter.nickname,
    record: date ? (historicalRecord ? recordText(historicalRecord) : "") : fighterSummary(fighter.id, fighter.name).record,
    photo_url: cachedPhotoUrl(fighter.id, fighter.photo_url),
    upcoming,
    // A booking is separate: it must never displace one of the last five results.
    recent: completed.slice(0, 5).map(mapFight),
  };
}

/** A fighter counts as active if they fought within this many days (or have a bout booked). */
const ACTIVE_WINDOW_DAYS = 45;

/** When a background sync last finished, in epoch ms, or null if it never has.
 * This is the moment the data reached this database, not the moment the source
 * changed: a page can say how old its copy is, never that the copy is right. */
export function syncedAt(key: string): number | null {
  const value = Number(getMeta(key));
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** When this event's prices were last fetched, and whether they are frozen.
 * Odds stop being refreshed once an event is over, so a completed card reports
 * final prices rather than an ever-growing age. */
export function oddsFreshness(eventId: string): { updated_at: number | null; final: boolean; priced: number; sources: string[] } {
  const row = prepared(`
    SELECT MAX(o.fetched_at) AS updated_at,
           COUNT(o.fight_id) AS priced,
           SUM(CASE WHEN o.final = 1 THEN 1 ELSE 0 END) AS frozen,
           MAX(o.source_url LIKE 'https://fightodds.io/%') AS fightodds,
           MAX(o.source_url LIKE 'https://kalshi.com/%') AS kalshi,
           MAX(o.source_url IS NULL OR (o.source_url NOT LIKE 'https://fightodds.io/%' AND o.source_url NOT LIKE 'https://kalshi.com/%')) AS bestfightodds
    FROM odds o JOIN fights f ON f.id = o.fight_id
    WHERE f.event_id = ? AND o.f1_close IS NOT NULL
  `).get(eventId) as { updated_at: number | null; priced: number; frozen: number | null; fightodds: number | null; kalshi: number | null; bestfightodds: number | null };
  return {
    updated_at: row.updated_at ?? null,
    final: Boolean(row.priced) && row.frozen === row.priced,
    priced: row.priced ?? 0,
    // Sources of the card's stored odds.
    sources: [...(row.fightodds ? ["FightOdds.io"] : []), ...(row.bestfightodds ? ["BestFightOdds"] : []), ...(row.kalshi ? ["Kalshi"] : [])],
  };
}

function opponentResults(bouts: { opponentId?: string | null; outcome: string }[], rankedIds: Set<string>) {
  const results: Record<string, string[]> = {};
  for (const bout of bouts) {
    if (!bout.opponentId || !rankedIds.has(bout.opponentId)) continue;
    (results[bout.opponentId] ??= []).push(bout.outcome);
  }
  return results;
}

/** Activity and opponent records evaluated at the end of the requested day. */
function rankingActivity(fighterId: string, date: string, division: string,
  divisionOpponentIds: Set<string>, selectedRankedIds: Set<string>, rankedIds: Set<string>, next: any = null) {
  if (!fighterId) return { status: "unknown" };
  const index = fightIndex();
  const completed = professionalBouts(index, fighterId)
    .filter((bout) => bout.date <= date);
  const last = completed.at(-1) ?? null;
  const daysSince = last?.date ? Math.round((Date.parse(date) - Date.parse(last.date)) / 86400000) : null;
  let status = "normal";
  if (next) status = "scheduled";
  else if (daysSince != null && daysSince <= ACTIVE_WINDOW_DAYS) status = "active";
  // No contests do not start or end a sporting streak.
  const decided = completed.filter((bout) => bout.outcome !== "nc");
  const latestOutcome = decided.at(-1)?.outcome ?? null;
  let streakCount = 0;
  if (latestOutcome) {
    for (let i = decided.length - 1; i >= 0; i--) {
      if (decided[i].outcome !== latestOutcome) break;
      streakCount += 1;
    }
  }
  const streakSuffix: Record<string, string> = { win: "W", loss: "L", draw: "D", nc: "NC" };
  // Same UFC-branded bouts as the profile's UFC record, through the requested day.
  const ufc = ufcRecordBefore(index, fighterId, dayAfter(date));
  const top15Record = division.includes("Pound-for-Pound") ? null : { wins: 0, losses: 0, draws: 0 };
  const rankedRecord = { wins: 0, losses: 0, draws: 0 };
  for (const bout of completed) {
    if (!bout.opponentId || bout.opponentId === fighterId) continue;
    const result = bout.outcome === "win" ? "wins" : bout.outcome === "loss" ? "losses" : bout.outcome === "draw" ? "draws" : null;
    if (!result) continue;
    if (top15Record && divisionOpponentIds.has(bout.opponentId)) top15Record[result]++;
    if (selectedRankedIds.has(bout.opponentId)) rankedRecord[result]++;
  }
  return {
    status,
    ufc_record: ufc.wins + ufc.losses + ufc.draws + ufc.ncs
      ? { wins: ufc.wins, losses: ufc.losses, draws: ufc.draws, ncs: ufc.ncs, text: ufc.text } : null,
    top15_record: top15Record,
    ranked_record: rankedRecord,
    last_fight_date: last?.date ?? null,
    last_fight_opponent: last?.opponentName ?? null,
    last_fight_outcome: last?.outcome ?? null,
    days_since: daysSince,
    next_fight: next ?? null,
    current_streak: latestOutcome && streakCount
      ? { count: streakCount, outcome: latestOutcome, label: `${streakCount}${streakSuffix[latestOutcome] ?? ""}` }
      : null,
    // The last five professional results, oldest first, drawn as the
    // card view's dots.
    form: completed.slice(-5).map((bout) => ({ outcome: bout.outcome, method: canonicalMethod(bout.method), ufc: bout.isUfc })),
    // Each distinct result against a ranked opponent, ordered by when
    // it last happened: a rematch moves its result to the end.
    opponent_history: opponentResults(completed, rankedIds),
  };
}

export function getHistoricalRankings(rankingType: RankingType, date: string) {
  const snapshot = rankingSnapshot(rankingType, date);
  const lists = [snapshot];
  // Keep the current view's Media P4P fallback, using its own dated snapshot.
  if (snapshot.source === "meta") {
    const media = rankingSnapshot("media", date);
    lists.push({ ...media, rows: media.rows.filter(row => row.division.includes("Pound-for-Pound")
      && !snapshot.rows.some(own => own.division === row.division)) });
  }
  const rows = lists.flatMap(list => list.rows);
  const rankedIds = new Set(rows.filter(row => row.fighter_id).map(row => row.fighter_id));
  const top15 = (row: typeof rows[number]) => row.fighter_id && (row.rank === "C" || row.rank === "IC"
    || (Number(row.rank) >= 1 && Number(row.rank) <= 15));
  const selectedRankedIds = new Set(rows.filter(top15).map(row => row.fighter_id));
  const index = fightIndex();
  const through = dayAfter(date);
  return {
    updated_at: null, as_of: snapshot.as_of, source: snapshot.source,
    divisions: lists.flatMap(list => [...new Set(list.rows.map(row => row.division))].map(division => {
      const entries = list.rows.filter(row => row.division === division);
      const divisionOpponentIds = new Set(entries.filter(top15).map(row => row.fighter_id));
      const holders = index.holdersBefore(division, through);
      return {
        division, weight_limit: WEIGHT_LIMITS[division.replace(/^Women's /, "")] ?? "",
        source: list.source, as_of: list.as_of,
        entries: entries.map(row => {
          const record = row.fighter_id ? completeRecordBefore(index, row.fighter_id, through) : null;
          return {
            rank: row.rank, name: row.fighter_name,
            fighter_id: row.profile_eligible ? row.fighter_id : null,
            photo_url: cachedPhotoUrl(row.fighter_id, row.photo_url),
            is_interim_champion: row.rank === "IC" || (row.rank !== "C" && holders.interim === row.fighter_id),
            rank_change: row.rank_change, record: record ? recordText(record) : "",
            // Bookings have no announcement-date archive, so they cannot be
            // reconstructed safely. Results and activity use the selected day.
            activity: rankingActivity(row.fighter_id, date, division, divisionOpponentIds, selectedRankedIds, rankedIds),
          };
        }),
      };
    })),
  };
}

export function getRankings(rankingType: RankingType): unknown {
  const today = todayIso();
  const activeInterimChampions = new Map<string, string>();
  const completedTitleFights = prepared(`
    SELECT f.*, e.date AS event_date
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND e.date <= ?
      AND f.title_fight = 1 AND f.title_type IN ('title', 'interim')
    ORDER BY e.date ASC, f.ord ASC
  `).all(today) as any[];
  for (const fight of completedTitleFights) {
    const winner = fight.f1_outcome === "win" ? fight.f1_id : fight.f2_outcome === "win" ? fight.f2_id : null;
    if (!winner) continue;
    if (fight.title_type === "interim") activeInterimChampions.set(fight.weight_class, winner);
    // A completed undisputed-title result resolves any older interim claim in
    // that division, including an in-cage unification or a vacant-title bout.
    else activeInterimChampions.delete(fight.weight_class);
  }
  const divisionsOf = (type: RankingType) =>
    prepared(`
        SELECT division, weight_limit, MIN(rowid) AS first_row
        FROM rankings WHERE ranking_type = ?
        GROUP BY division, weight_limit ORDER BY first_row
      `)
      .all(type) as { division: string; weight_limit: string }[];

  const divisions: { division: string; weight_limit: string; source: RankingType }[] = divisionsOf(rankingType)
    .map((d) => ({ ...d, source: rankingType }));

  // The meta view publishes no pound-for-pound list. Rather than hide the
  // question, borrow the media one and label it: a P4P list is a cross-
  // divisional opinion either way, and readers still want to see it.
  if (rankingType === "meta") {
    const borrowed = divisionsOf("media")
      .filter((d) => d.division.includes("Pound-for-Pound"))
      .map((d) => ({ ...d, source: "media" as RankingType }));
    for (const p4p of borrowed) {
      // Each sits where the media view puts it: the men's list at the top,
      // the women's immediately before the women's divisions.
      const at = p4p.division.startsWith("Women's")
        ? divisions.findIndex((d) => d.division.startsWith("Women's"))
        : 0;
      divisions.splice(at === -1 ? divisions.length : at, 0, p4p);
    }
  }

  const rankedIds = new Set((prepared("SELECT DISTINCT fighter_id FROM rankings WHERE fighter_id IS NOT NULL").all() as { fighter_id: string }[])
    .map((row) => row.fighter_id));
  const selectedRankedIds = new Set((prepared(`
    SELECT DISTINCT fighter_id FROM rankings
    WHERE (ranking_type = ? OR (ranking_type = 'media' AND division LIKE '%Pound-for-Pound%'))
      AND (rank IN ('C', 'IC') OR CAST(rank AS INTEGER) BETWEEN 1 AND 15)
      AND fighter_id != ''
  `).all(rankingType) as { fighter_id: string }[]).map((row) => row.fighter_id));
  const nextFightStmt = prepared(`
    SELECT e.date AS date, e.name AS event_name, e.id AS event_id, f.id AS fight_id,
           CASE WHEN f.f1_id = ? THEN f.f2_name ELSE f.f1_name END AS opponent,
           CASE WHEN f.f1_id = ? THEN f.f2_id ELSE f.f1_id END AS opponent_id
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE (f.f1_id = ? OR f.f2_id = ?) AND e.complete = 0 AND e.date >= ?
      AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL
    ORDER BY e.date ASC LIMIT 1
  `);
  return divisions.map((d) => {
    const entries = currentRankings(d.source).filter(row => row.division === d.division)
      .sort((a, b) => a.div_pos - b.div_pos);
    // Membership comes from this published division today, not a fighter's
    // historic rank or another weight class. Include the champion and ties.
    const divisionOpponentIds = new Set<string>(entries
      .filter((entry) => entry.fighter_id && (entry.rank === "C" || entry.rank === "IC"
        || (Number(entry.rank) >= 1 && Number(entry.rank) <= 15)))
      .map((entry) => entry.fighter_id));
    return {
      division: d.division,
      weight_limit: d.weight_limit,
      /** Which published view this list came from; differs from the requested
       * one only for a pound-for-pound list borrowed into the meta view. */
      source: d.source,
      entries: entries.map((e) => {
        const next = e.fighter_id
          ? nextFightStmt.get(e.fighter_id, e.fighter_id, e.fighter_id, e.fighter_id, today) : null;
        const activity = rankingActivity(e.fighter_id, today, d.division,
          divisionOpponentIds, selectedRankedIds, rankedIds, next);
        return {
          rank: e.rank,
          is_interim_champion: e.rank === "IC"
            || (e.rank !== "C" && activeInterimChampions.get(d.division) === e.fighter_id),
          name: e.fighter_name,
          fighter_id: e.profile_eligible ? e.fighter_id : null,
          rank_change: e.rank_change,
          photo_url: cachedPhotoUrl(e.fighter_id, e.photo_url),
          record: e.fighter_id ? recordText(currentRecord(e.fighter_id, e).value) : "",
          activity,
        };
      }),
    };
  });
}

const SEARCH_LIMIT = 8;
type SearchIndex = {
  fighters: { id: string; name: string; nickname: string; wins: number; losses: number; draws: number; photo_url: string | null; ufc_fights: number; names: string; target: FuzzyTarget }[];
  events: { id: string; name: string; date: string; target: FuzzyTarget }[];
  // `names` is "a vs b" and "b vs a" lowercased, one per line, for the exact match,
  // with each side also written as each of its search aliases.
  fights: { id: string; date: string; names: string; target: FuzzyTarget }[];
};
const searchIndexCache = new VersionCache<SearchIndex>(1);
let heldSearchIndex: SearchIndex | null = null;

/** Everything the typo-tolerant fallback scans, rebuilt when the data changes
 *  (a query worker keeps its first one; the pool replaces the worker). */
function searchIndex(): SearchIndex {
  if (heldSearchIndex && indexesHeld()) return heldSearchIndex;
  const version = dataRevision("search");
  const cached = searchIndexCache.get("index", version);
  if (cached) return cached;
  const fighters = (prepared(`
    SELECT fr.id, fr.name, fr.nickname, fr.norm_name, fr.wins, fr.losses, fr.draws, fr.photo_url,
           (SELECT COUNT(*) FROM fights f
             WHERE (f.f1_id = fr.id OR f.f2_id = fr.id)
               AND (f.f1_outcome IS NOT NULL OR f.f2_outcome IS NOT NULL)) AS ufc_fights
    FROM fighters fr
    WHERE ${ufcFightExistsSql("fr.id", "fought")} OR fr.signee = 1
  `).all() as any[]).map(({ norm_name, ...f }) => ({
    ...f, target: fuzzyTarget(f.name, f.nickname, ...searchAliases(f.name)),
    names: [norm_name, (f.nickname ?? "").toLowerCase(), ...searchAliases(f.name)].join("\n"),
  }));
  const events = (prepared("SELECT id, name, date FROM events").all() as any[])
    .map((e) => ({ ...e, target: fuzzyTarget(e.name) }));
  const fights = (prepared(`
    SELECT f.id, f.f1_name, f.f2_name, e.date FROM fights f JOIN events e ON e.id = f.event_id
  `).all() as any[]).map((f) => {
    const [a, b] = [f.f1_name, f.f2_name].map((name: string) => [name.toLowerCase(), ...searchAliases(name)]);
    return {
      id: f.id, date: f.date, target: fuzzyTarget(`${f.f1_name} ${f.f2_name}`, ...a.slice(1), ...b.slice(1)),
      names: a.flatMap((x) => b.flatMap((y) => [`${x} vs ${y}`, `${y} vs ${x}`])).join("\n"),
    };
  });
  const index = { fighters, events, fights };
  searchIndexCache.set("index", index);
  if (indexesHeld()) heldSearchIndex = index;
  return index;
}

/**
 * Rows that the fuzzy matcher accepts, best first. When exact matching already
 * found something, only reordered-word matches (no edits) are added, so a
 * working query never gains look-alike noise.
 */
function fuzzyMatches<T extends { id: string; target: FuzzyTarget }>(
  rows: T[], query: string, exclude: Set<string>, exactCount: number, tiebreak: (a: T, b: T) => number,
): { row: T; score: number }[] {
  if (exactCount >= SEARCH_LIMIT) return [];
  const matches: { row: T; score: number }[] = [];
  const words = fuzzyQuery(query);
  for (const row of rows) {
    if (exclude.has(row.id)) continue;
    const score = fuzzyScore(words, row.target);
    if (score === Infinity || (exactCount && score > 0)) continue;
    matches.push({ row, score });
  }
  return matches
    .sort((a, b) => a.score - b.score || tiebreak(a.row, b.row))
    .slice(0, SEARCH_LIMIT - exactCount);
}

export function search(q: string): unknown {
  const norm = normName(q);
  if (!norm) return { fighters: [], events: [], fights: [], officials: [], venues: [], locations: [] };
  const like = `%${norm.replace(/\s+/g, "%")}%`;
  const index = searchIndex();
  // The query's words in order within one line of a row's `names`, as SQL LIKE
  // '%a%b%' would match, over the in-memory index.
  const wordPattern = (query: string) => new RegExp(query.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*"));
  const words = wordPattern(norm);

  const exactFighters = index.fighters.filter((fighter) => words.test(fighter.names))
    .sort((a, b) => b.ufc_fights - a.ufc_fights || b.wins - a.wins)
    .slice(0, SEARCH_LIMIT);
  const fighters = [
    ...exactFighters.map((f) => ({ f, approximate: false })),
    ...fuzzyMatches(index.fighters, norm, new Set(exactFighters.map((f) => f.id)), exactFighters.length,
      (a, b) => b.ufc_fights - a.ufc_fights || b.wins - a.wins)
      .map(({ row, score }) => ({ f: row, approximate: score > 0 })),
  ];

  const exactEvents = prepared(`SELECT id, name, date FROM events WHERE lower(name) LIKE ? ORDER BY date DESC LIMIT ${SEARCH_LIMIT}`)
    .all(like) as any[];
  const events = [
    ...exactEvents,
    ...fuzzyMatches(index.events, norm, new Set(exactEvents.map((e) => e.id)), exactEvents.length,
      (a, b) => b.date.localeCompare(a.date))
      .map(({ row: { id, name, date }, score }) => ({ id, name, date, ...(score > 0 ? { approximate: true } : {}) })),
  ];

  const fightColumns = `
      SELECT f.id, f.f1_name, f.f2_name, e.name AS event_name, e.date,
        -- Which meeting of this pairing it was, counted over every bout the two
        -- have had, so a rematch reads as "fight 2" however the search matched.
        (SELECT COUNT(*) FROM fights g JOIN events ge ON ge.id = g.event_id
          WHERE ((g.f1_id = f.f1_id AND g.f2_id = f.f2_id) OR (g.f1_id = f.f2_id AND g.f2_id = f.f1_id))
            AND (ge.date < e.date OR (ge.date = e.date AND g.id <= f.id))) AS meeting,
        (SELECT COUNT(*) FROM fights g
          WHERE (g.f1_id = f.f1_id AND g.f2_id = f.f2_id) OR (g.f1_id = f.f2_id AND g.f2_id = f.f1_id)) AS meetings
      FROM fights f JOIN events e ON e.id = f.event_id`;
  // Full rows, with their meeting counts, are read only for the fights returned.
  // A trailing number in a matchup refers to its meeting, not a fighter's name.
  const numbered = norm.match(/^(.*) (\d+)$/);
  const fightNorm = numbered && splitMatchup(numbered[1]) ? numbered[1] : norm;
  const meeting = fightNorm !== norm ? Number(numbered![2]) : null;
  const fightWords = wordPattern(fightNorm);
  const exactFights = index.fights.filter((fight) => fightWords.test(fight.names))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, SEARCH_LIMIT);
  // "a vs b" names both corners; the matcher wants just the names.
  const sides = splitMatchup(fightNorm);
  const fightQuery = sides ? sides.join(" ") : fightNorm;
  const fuzzyFights = fuzzyMatches(index.fights, fightQuery, new Set(exactFights.map((f) => f.id)), exactFights.length,
    (a, b) => b.date.localeCompare(a.date));
  const found = [...exactFights.map((row) => ({ row, score: 0 })), ...fuzzyFights];
  const fightRows = new Map(found.length
    ? (prepared(`${fightColumns} WHERE f.id IN (${found.map(() => "?").join(",")})`).all(...found.map(({ row }) => row.id)) as any[]).map((f) => [f.id, f])
    : []);
  const fights = found.flatMap(({ row, score }) => {
    const fight = fightRows.get(row.id);
    return fight && (meeting === null || fight.meeting === meeting)
      ? [{ ...fight, ...(score > 0 ? { approximate: true } : {}) }] : [];
  });

  return {
    fighters: fighters.map(({ f, approximate }) => ({
      id: f.id,
      name: f.name,
      nickname: f.nickname,
      record: recordText(currentRecord(f.id, f).value),
      photo_url: cachedPhotoUrl(f.id, f.photo_url),
      ufc_fights: f.ufc_fights,
      ...(approximate ? { approximate: true } : {}),
    })),
    events,
    fights,
    officials: searchOfficials(q),
    venues: searchVenues(q),
    locations: searchLocations(q),
  };
}

function status(): unknown {
  const count = (sql: string) => (prepared(sql).get() as any).c as number;
  return {
    events: count("SELECT COUNT(*) AS c FROM events"),
    events_backfilled: count("SELECT COUNT(*) AS c FROM events WHERE detail_fetched_at IS NOT NULL"),
    fights: count("SELECT COUNT(*) AS c FROM fights"),
    fight_stats: count("SELECT COUNT(*) AS c FROM fights f JOIN events e ON e.id = f.event_id WHERE e.complete = 1 AND f.detail_json IS NOT NULL"),
    fight_stats_pending: count("SELECT COUNT(*) AS c FROM fights f JOIN events e ON e.id = f.event_id WHERE e.complete = 1 AND (f.f1_outcome IS NOT NULL OR f.f2_outcome IS NOT NULL) AND f.detail_fetched_at IS NULL"),
    fighters: count("SELECT COUNT(*) AS c FROM fighters"),
    ranked: count("SELECT COUNT(*) AS c FROM rankings WHERE ranking_type = 'meta'"),
    rankings_meta: count("SELECT COUNT(*) AS c FROM rankings WHERE ranking_type = 'meta'"),
    rankings_media: count("SELECT COUNT(*) AS c FROM rankings WHERE ranking_type = 'media'"),
    odds: count("SELECT COUNT(*) AS c FROM odds WHERE f1_close IS NOT NULL"),
    method_odds: count("SELECT COUNT(*) AS c FROM method_odds"),
    photos: count("SELECT COUNT(*) AS c FROM fighters WHERE photo_url IS NOT NULL AND photo_url != ''"),
    photos_full_body: count("SELECT COUNT(*) AS c FROM fighters WHERE photo_full_url IS NOT NULL AND photo_full_url != ''"),
    birth_dates: count("SELECT COUNT(*) AS c FROM fighters WHERE birth_date != ''"),
    birth_dates_pending: count("SELECT COUNT(*) AS c FROM fighters WHERE birth_fetched_at IS NULL"),
    career_records_verified: count("SELECT COUNT(*) AS c FROM career_profiles WHERE status = 'verified'"),
    career_records_pending: count("SELECT COUNT(*) AS c FROM fighters fr WHERE EXISTS (SELECT 1 FROM fights f WHERE f.f1_id = fr.id OR f.f2_id = fr.id) AND NOT EXISTS (SELECT 1 FROM career_profiles cp WHERE cp.fighter_id = fr.id AND cp.status = 'verified')"),
    outside_ufc_bouts: count("SELECT COUNT(*) AS c FROM career_bouts cb JOIN career_profiles cp ON cp.fighter_id = cb.fighter_id WHERE cp.status = 'verified' AND cb.is_ufc = 0"),
    last_tick_at: getMeta("last_tick_at"),
    sync_worker_heartbeat_at: getMeta("sync_worker_heartbeat_at"),
    last_sync_error: getMeta("last_sync_error"),
  };
}

// ---------------------------------------------------------------------------
// http server

const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8",
};

/** `stale`: the fighter's previous picture, served while the current one cannot be fetched. */
type CachedImage = { data: Buffer; contentType: string; imagePath: string; stale?: boolean };
const imageRequests = new Map<string, Promise<CachedImage>>();
/** A picture that could not be fetched is not asked for again for a while:
 *  each reader would otherwise wait out the same failure (several seconds for
 *  an oversized original) before the placeholder shows. */
const PHOTO_RETRY_MS = 10 * 60_000;
const photoFailures = new Map<string, number>();
const RECENT_PHOTO_FAILURE = "photo failed recently";
/** ufc.com serves some headshots as originals of 10 MB and more; they are
 *  framed and shrunk once, then served from the cache. */
const PHOTO_MAX_BYTES = 30_000_000;

/** A picture's type from its first bytes, or null when it is none we serve. */
export function pictureType(data: Buffer): string | null {
  const head = data.subarray(0, 12).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return null;
}

/** Headshot and full body are cached side by side under one fighter id. */
export type PhotoVariant = "head" | "full";

/**
 * Copies of a picture ufc.com has since replaced, and the unversioned files
 * written before pictures were cached by content. Best effort: failing to tidy
 * up only costs disk, so it must never fail a request that already succeeded.
 */
async function discardOldPhotos(id: string, suffix: string, keep: string): Promise<void> {
  // Anchored so the headshot's own prefix cannot sweep up the full body's files.
  const belongsHere = new RegExp(`^${id}${suffix.replace(".", "\\.")}\\.(?:([0-9a-f]+)\\.)?(?:img|type|tiny\\.webp|small\\.webp|large\\.webp)$`);
  try {
    for (const name of await fs.readdir(IMAGE_CACHE)) {
      const match = belongsHere.exec(name);
      if (!match || match[1] === keep) continue;
      await fs.rm(path.join(IMAGE_CACHE, name), { force: true });
    }
  } catch {
    // Nothing to tidy, or the cache directory is not readable.
  }
}

/** One-time migration of photos cached before content-addressed names:
 * matching files are renamed, retired ones dropped. */
async function adoptUnversionedPhotos(): Promise<void> {
  if (getMeta("image_cache_versioned") === "1") return;
  const rows = prepared(`
    SELECT id, photo_url, photo_full_url, photo_checked_at FROM fighters
    WHERE photo_url IS NOT NULL OR photo_full_url IS NOT NULL
  `).all() as {
    id: string; photo_url: string | null; photo_full_url: string | null; photo_checked_at: number | null;
  }[];
  for (const row of rows) {
    for (const [suffix, remote] of [["", row.photo_url], [".full", row.photo_full_url]] as const) {
      if (!remote) continue;
      for (const ext of ["img", "type"] as const) {
        const legacy = path.join(IMAGE_CACHE, `${row.id}${suffix}.${ext}`);
        try {
          const stat = await fs.stat(legacy);
          if (row.photo_checked_at && stat.mtimeMs < row.photo_checked_at) await fs.rm(legacy, { force: true });
          else await fs.rename(legacy, path.join(IMAGE_CACHE, `${row.id}${suffix}.${photoVersion(remote, "full")}.${ext}`));
        } catch {
          // Nothing cached under the old name; the next request fetches it.
        }
      }
    }
  }
  setMeta("image_cache_versioned", "1");
}

/** Where a fighter's current picture is cached, named after the remote URL. */
function fighterImageFile(id: string, variant: PhotoVariant) {
  if (!/^[a-f0-9]+$/i.test(id)) return null;
  const row = prepared("SELECT photo_url, photo_full_url FROM fighters WHERE id = ?").get(id) as
    | { photo_url: string | null; photo_full_url: string | null }
    | undefined;
  if (!row) return null;
  // A fighter with no full-body art falls back to the headshot rather than
  // 404ing, so a client that asks for one always gets a picture when a
  // picture exists at all.
  const remote = variant === "full" ? row.photo_full_url ?? row.photo_url : row.photo_url;
  if (!remote) return null;
  const suffix = variant === "full" && row.photo_full_url ? ".full" : "";
  const version = photoVersion(remote, suffix ? "full" : "head");
  return {
    remote, suffix, version,
    imagePath: path.join(IMAGE_CACHE, `${id}${suffix}.${version}.img`),
    typePath: path.join(IMAGE_CACHE, `${id}${suffix}.${version}.type`),
  };
}

async function loadFighterImage(id: string, variant: PhotoVariant): Promise<CachedImage | null> {
  const file = fighterImageFile(id, variant);
  if (!file) return null;
  const { remote, suffix, version, imagePath, typePath } = file;
  const readCached = async () => {
    const [data, contentType] = await Promise.all([
      fs.readFile(imagePath),
      fs.readFile(typePath, "utf8").catch(() => "image/jpeg"),
    ]);
    return { data, contentType: contentType.trim() || "image/jpeg", imagePath };
  };

  try {
    // The file is named after the picture it holds, so its mere existence means
    // it is the current one — a re-check that found the same URL cannot make a
    // cached copy look stale, and new art cannot be mistaken for the old.
    return await readCached();
  } catch {
    // First request downloads the image; later requests are local disk reads.
  }

  const requestKey = `${id}${suffix}.${version}`;
  const existing = imageRequests.get(requestKey);
  if (existing) return existing;
  const request = (async () => {
    try {
      // Reuse the pre-framing cache during upgrade, including when UFC's CDN
      // is unavailable. Full bodies retain their original cache/version.
      const previousPath = path.join(IMAGE_CACHE, `${id}.${photoVersion(remote, "full")}`);
      let data: Buffer | null = !suffix ? await fs.readFile(`${previousPath}.img`).catch(() => null) : null;
      let contentType = data ? await fs.readFile(`${previousPath}.type`, "utf8").catch(() => "image/jpeg") : "";
      if (!data) {
        if (Date.now() - (photoFailures.get(requestKey) ?? -Infinity) < PHOTO_RETRY_MS) throw new Error(RECENT_PHOTO_FAILURE);
        const response = await fetchPhoto(remote);
        if (!response.ok) throw new Error(`photo HTTP ${response.status}`);
        const declared = (response.headers.get("content-type") ?? "").split(";")[0].trim();
        // ufc.com serves some PNGs as application/octet-stream: the bytes decide.
        if (declared && !declared.startsWith("image/") && !declared.endsWith("/octet-stream")) throw new Error(`unexpected photo type ${declared}`);
        data = Buffer.from(await response.arrayBuffer());
        if (!data.length || data.length > PHOTO_MAX_BYTES) throw new Error("invalid photo size");
        contentType = pictureType(data) ?? (!declared ? "image/jpeg" : declared.startsWith("image/") ? declared : "");
        if (!contentType) throw new Error(`unexpected photo type ${declared || "none"}`);
      }
      if (!suffix) {
        const framed = await normalizeHeadshot(data);
        if (framed) { data = framed; contentType = "image/png"; }
      }
      await fs.mkdir(IMAGE_CACHE, { recursive: true });
      await Promise.all([fs.writeFile(imagePath, data), fs.writeFile(typePath, contentType)]);
      void discardOldPhotos(id, suffix, version);
      photoFailures.delete(requestKey);
      return { data, contentType, imagePath };
    } catch (error) {
      try {
        return await readCached();
      } catch {
        if (photoFailures.size >= 5000) photoFailures.clear();
        if (!String(error).includes(RECENT_PHOTO_FAILURE)) photoFailures.set(requestKey, Date.now());
        const previous = await previousPhoto(id, suffix);
        if (previous) return previous;
        throw error;
      }
    } finally {
      imageRequests.delete(requestKey);
    }
  })();
  imageRequests.set(requestKey, request);
  return request;
}

/** ufc.com's CDN refuses or times out now and then; one more try a moment
 *  later usually gets the picture. */
async function fetchPhoto(remote: string): Promise<Response> {
  const attempt = () => fetch(remote, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ufc.sh image cache)" },
    signal: AbortSignal.timeout(15_000),
  });
  try {
    const response = await attempt();
    if (response.status < 500 && response.status !== 429) return response;
    await response.body?.cancel();
  } catch {
    // Unreachable or slow: tried once more below.
  }
  await new Promise(resolve => setTimeout(resolve, 1000));
  return attempt();
}

/** The newest earlier picture still cached for this fighter: when ufc.com
 *  replaces a photo and then cannot serve the new one, the old one stands in. */
async function previousPhoto(id: string, suffix: string): Promise<CachedImage | null> {
  const pattern = new RegExp(`^${id}${suffix.replace(".", "\\.")}\\.[0-9a-f]+\\.img$`);
  const names = (await fs.readdir(IMAGE_CACHE).catch(() => [] as string[])).filter(name => pattern.test(name));
  const dated = await Promise.all(names.map(async name => ({ name, at: (await fs.stat(path.join(IMAGE_CACHE, name)).catch(() => null))?.mtimeMs ?? 0 })));
  const newest = dated.sort((a, b) => b.at - a.at)[0];
  if (!newest) return null;
  const imagePath = path.join(IMAGE_CACHE, newest.name);
  const data = await fs.readFile(imagePath).catch(() => null);
  if (!data) return null;
  const contentType = (await fs.readFile(imagePath.replace(/\.img$/, ".type"), "utf8").catch(() => "")).trim() || "image/jpeg";
  return { data, contentType, imagePath, stale: true };
}

/** Placeholders are a few hundred bytes and small copies a few KB, so every
 *  fighter's pair fits in memory and never touches the disk twice. Large
 *  copies are read from disk each time, like the originals. */
const variantMemory = new Map<string, Buffer>();
async function fighterImageVariant(id: string, variant: PhotoVariant, size: ImageSize): Promise<{ data: Buffer; stale?: boolean } | null> {
  const file = fighterImageFile(id, variant);
  if (!file) return null;
  const target = variantPath(file.imagePath, size);
  const remembered = variantMemory.get(target);
  if (remembered) return { data: remembered };
  let data: Buffer;
  try {
    data = await fs.readFile(target);
  } catch {
    const image = await loadFighterImage(id, variant);
    if (!image) return null;
    data = await ensureImageVariant(image.imagePath, size, image.data);
    // Never remembered under the current picture's name.
    if (image.stale) return { data, stale: true };
  }
  if (size === "large") return { data };
  variantMemory.set(target, data);
  if (variantMemory.size > 10_000) variantMemory.delete(variantMemory.keys().next().value!);
  return { data };
}

/** Pictures sync re-checked since the last pass, fetched and encoded before a
 *  reader asks: the first view of new art otherwise waits on UFC's CDN and an
 *  encode (300–700 ms). A picture already cached is one disk read. */
let photosWarmedAt = Date.now();
async function warmCheckedPhotos(): Promise<void> {
  const since = photosWarmedAt;
  photosWarmedAt = Date.now();
  const checked = prepared("SELECT id FROM fighters WHERE photo_checked_at >= ? AND (photo_url IS NOT NULL OR photo_full_url IS NOT NULL)")
    .all(since) as { id: string }[];
  for (const { id } of checked) {
    for (const variant of ["head", "full"] as const) {
      for (const size of ["tiny", "small", "large"] as const) await fighterImageVariant(id, variant, size).catch(() => null);
    }
  }
}

/** The rest of the roster, a few a minute after each start: about 2,000 pictures
 *  had never been viewed, and each first view waited on the CDN and an encode. */
let photoBacklog: string[] | null = null;
async function warmUncachedPhotos(limit = 20): Promise<void> {
  photoBacklog ??= (prepared("SELECT id FROM fighters WHERE photo_url IS NOT NULL OR photo_full_url IS NOT NULL ORDER BY id").all() as { id: string }[]).map(row => row.id);
  for (let warmed = 0; photoBacklog.length && warmed < limit;) {
    const id = photoBacklog.shift()!;
    for (const variant of ["head", "full"] as const) {
      const file = fighterImageFile(id, variant);
      if (!file || await fs.access(file.imagePath).then(() => true, () => false)) continue;
      warmed++;
      for (const size of ["tiny", "small", "large"] as const) await fighterImageVariant(id, variant, size).catch(() => null);
    }
  }
}

async function serveFighterImage(res: http.ServerResponse, id: string, variant: PhotoVariant, size: ImageSize | null, versioned: boolean): Promise<void> {
  try {
    const image = size ? await fighterImageVariant(id, variant, size) : await loadFighterImage(id, variant);
    const data = image?.data;
    if (!data) {
      res.writeHead(404, { "Cache-Control": "public, max-age=300" });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": size ? "image/webp" : (image as CachedImage).contentType,
      "Content-Length": data.length,
      // A ?v= address names one exact picture, so it never needs revalidating;
      // an earlier picture standing in for it is kept only briefly.
      "Cache-Control": image!.stale
        ? "public, max-age=300"
        : versioned
          ? "public, max-age=31536000, immutable"
          : "public, max-age=86400, stale-while-revalidate=2592000",
    });
    res.end(data);
  } catch (error) {
    if (!String(error).includes(RECENT_PHOTO_FAILURE)) log(`fighter image ${id} (${variant}) failed:`, String(error));
    res.writeHead(502, { "Cache-Control": "no-store" });
    res.end();
  }
}

async function sendText(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  text: string,
  contentType: string,
  cacheControl = "public, max-age=3600",
): Promise<void> {
  sendRepresentation(req, res, await representation({ json: text, status: 200 }), cacheControl, contentType);
}

/** Repairs write to the database and hit the sources, so only a browser on
 * this machine may trigger them — never one arriving through a proxy. */
function isLocalRequest(req: http.IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? "";
  const loopback = address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
  return loopback && !req.headers["x-forwarded-for"] && !req.headers["x-real-ip"] && !req.headers["forwarded"];
}

function isAdmin(req: http.IncomingMessage): boolean {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return process.env.NODE_ENV !== "production" && isLocalRequest(req);
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(req.headers.authorization ?? "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** `edge` is Cloudflare's lifetime for an answer every reader shares (`EDGE`);
 *  only a 200 carries it. */
export function sendRepresentation(req: http.IncomingMessage, res: http.ServerResponse, value: Representation,
  cacheControl: string, contentType = "application/json; charset=utf-8", edge?: string): void {
  if (res.destroyed || res.writableEnded) return;
  const headers: Record<string, string | number> = {
    "Content-Type": contentType,
    "Cache-Control": value.status === 200 ? cacheControl : "no-store",
    "Vary": "Accept-Encoding",
    "ETag": value.etag,
    "X-Content-Type-Options": "nosniff",
  };
  if (edge && value.status === 200) headers[EDGE_CACHE_HEADER] = edge;
  if (value.status === 200 && cacheControl !== "no-store" && matchesEtag(req.headers["if-none-match"], value.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const gzipped = Boolean(value.compressed) && acceptsGzip(req.headers["accept-encoding"]);
  const body = gzipped ? value.compressed! : value.body;
  if (gzipped) headers["Content-Encoding"] = "gzip";
  headers["Content-Length"] = body.length;
  res.writeHead(value.status, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

async function sendJson(req: http.IncomingMessage, res: http.ServerResponse, data: unknown, statusCode = 200): Promise<void> {
  sendRepresentation(req, res, await representation({ json: JSON.stringify(data), status: statusCode }), "no-store");
}

type StaticFile = { data: Buffer; gzip?: Buffer; br?: Buffer; etag: string; mtimeMs: number; checkedAt: number };
const staticFiles = new Map<string, StaticFile>();
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".svg", ".json", ".webmanifest", ".txt", ".xml"]);
const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

/** A build file held in memory with its gzip and Brotli bytes; a rebuild is noticed
 * within two seconds because the file's mtime is re-checked that often. */
async function readStatic(filePath: string): Promise<StaticFile | null> {
  const now = Date.now();
  const cached = staticFiles.get(filePath);
  if (cached && now - cached.checkedAt < 2_000) return cached;
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat?.isFile()) { staticFiles.delete(filePath); return null; }
  if (cached && cached.mtimeMs === stat.mtimeMs) { cached.checkedAt = now; return cached; }
  const data = await fs.readFile(filePath);
  const file: StaticFile = {
    data, mtimeMs: stat.mtimeMs, checkedAt: now,
    gzip: COMPRESSIBLE.has(path.extname(filePath)) && data.length > 1024 ? await gzipAsync(data) : undefined,
    etag: `W/"${createHash("sha256").update(data).digest("base64url")}"`,
  };
  staticFiles.set(filePath, file);
  // Brotli is about a seventh smaller than gzip for the build, but at its best
  // setting the largest chunk takes most of a second, so it is made off the
  // event loop and gzip answers until it is ready. One file at a time: zlib
  // shares its four threads with every file read and gzip, so a first load's
  // forty files all compressing at once would leave none for the files asked
  // for a moment later.
  if (file.gzip) {
    brotliQueue = brotliQueue
      .then(() => brotliAsync(data, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: data.length } }))
      .then(br => { if (br.length < file.gzip!.length) file.br = br; }, () => {});
  }
  return file;
}
let brotliQueue: Promise<void> = Promise.resolve();

/** Reads and compresses the whole build as a release starts, beside the query
 *  workers' warm-up and before `/readyz` passes, so the first reader of each
 *  file (and Cloudflare, which keeps what it is first given for as long as the
 *  file lives) gets Brotli rather than waiting on a compression or being
 *  handed gzip. A few seconds, once. */
const STATIC_WARM_LIMIT_MS = 60_000;
async function warmStatic(): Promise<number> {
  const assets = path.join(CLIENT_DIST, "assets");
  const names = (await fs.readdir(assets).catch(() => [] as string[])).filter(name => COMPRESSIBLE.has(path.extname(name)));
  for (const name of names) await readStatic(path.join(assets, name));
  await readStatic(path.join(CLIENT_DIST, "index.html"));
  await brotliQueue;
  return names.length;
}

/** Earlier builds' chunks, on the data volume that outlives each release, so a
 *  tab opened before a deploy still finds the scripts it names instead of a
 *  404 and a reload. A chunk is kept two weeks after the last build with it. */
const ASSET_ARCHIVE = path.join(DATA_DIR, "assets");
const ASSET_KEEP_MS = 14 * 86_400_000;
async function archiveAssets(): Promise<void> {
  const current = new Set(await fs.readdir(path.join(CLIENT_DIST, "assets")).catch(() => [] as string[]));
  if (!current.size) return;
  await fs.mkdir(ASSET_ARCHIVE, { recursive: true });
  const now = new Date();
  for (const name of current) {
    const target = path.join(ASSET_ARCHIVE, name);
    // Releases overlap: write aside, then rename, so no reader sees half a file.
    const partial = `${target}.${process.pid}.partial`;
    if (!await fs.utimes(target, now, now).then(() => true, () => false)) {
      await fs.copyFile(path.join(CLIENT_DIST, "assets", name), partial);
      await fs.rename(partial, target);
    }
  }
  for (const name of await fs.readdir(ASSET_ARCHIVE)) {
    if (current.has(name)) continue;
    const file = path.join(ASSET_ARCHIVE, name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat && now.getTime() - stat.mtimeMs > ASSET_KEEP_MS) await fs.rm(file, { force: true });
  }
}

/** An archived chunk's file name, decoded, or null when it could name anything else. */
function decodedAssetName(name: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(name); } catch { return null; }
  return /^[\w.-]+$/.test(decoded) && !decoded.startsWith(".") && !decoded.endsWith(".partial") ? decoded : null;
}

/** Crawlers that build backlink and keyword indexes for SEO products. They
 *  run the app on every page, so each page they open is also its data
 *  requests: in the week to Nov 9, 2026 they were 622,000 of production's
 *  764,000 requests (`agentOf` in visitors.ts, "seo") and sent no reader.
 *  Search engines, link previews and AI assistants are not on this list. */
const SEO_TOOL_CRAWLERS = ["AhrefsBot", "SemrushBot", "MJ12bot", "DotBot", "DataForSeoBot", "BLEXBot", "serpstatbot", "Barkrowler"];

export function robotsTxt(): string {
  return [
    "User-agent: *", "Allow: /", "Disallow: /admin", "",
    ...SEO_TOOL_CRAWLERS.map(name => `User-agent: ${name}`), "Disallow: /", "",
    `Sitemap: ${SITE_URL}/sitemap.xml`, "",
  ].join("\n");
}

/** `pages` caches the SEO-filled document per route; without it each is built on request. */
export async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, pages?: ResponseCache): Promise<void> {
  // iOS also asks for sized icons no page names ("-120x120-precomposed"): one icon serves all.
  if (/^\/apple-touch-icon-\d+x\d+(-precomposed)?\.png$/.test(pathname)) pathname = "/apple-touch-icon.png";
  // Each page had its own share image until October 2026. Link previews saved
  // since still ask for them; the one site image stands in.
  if (/^\/og\/.+\.jpg$/.test(pathname)) {
    res.writeHead(301, { Location: "/og.jpg", "Cache-Control": "public, max-age=86400" });
    res.end();
    return;
  }
  let filePath = path.join(CLIENT_DIST, path.normalize(pathname).replace(/^([/\\])+/, ""));
  if (filePath !== CLIENT_DIST && !filePath.startsWith(CLIENT_DIST + path.sep)) filePath = path.join(CLIENT_DIST, "index.html");
  // The document itself is never sent raw: "/" and "/index.html" fall through
  // to the SEO fill below, so the homepage carries its link-preview image too.
  const document = filePath === path.join(CLIENT_DIST, "index.html");
  // Some crawlers escape what needs no escaping ("statsDefaults-C%5fzQMFvE.js").
  const asset = pathname.startsWith("/assets/") ? decodedAssetName(pathname.slice(8)) : null;
  const file = document ? null : await readStatic(filePath)
    ?? (asset ? await readStatic(path.join(CLIENT_DIST, "assets", asset)) ?? await readStatic(path.join(ASSET_ARCHIVE, asset)) : null);
  if (file) {
    const immutable = pathname.startsWith("/assets/");
    const headers: Record<string, string | number> = {
      "Content-Type": MIME[path.extname(filePath)] ?? "application/octet-stream",
      "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      "ETag": file.etag,
    };
    if (file.gzip) headers["Vary"] = "Accept-Encoding";
    if (matchesEtag(req.headers?.["if-none-match"], file.etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const accepted = req.headers?.["accept-encoding"];
    const encoding = file.br && acceptsEncoding(accepted, "br") ? "br" : file.gzip && acceptsGzip(accepted) ? "gzip" : null;
    if (encoding) headers["Content-Encoding"] = encoding;
    const body = encoding === "br" ? file.br! : encoding === "gzip" ? file.gzip! : file.data;
    headers["Content-Length"] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }
  // Never send the SPA document for a missing script, stylesheet or image.
  // In particular, HTML under /assets/ must not be cached as immutable JS.
  if (!document && (pathname.startsWith("/assets/") || path.extname(pathname))) {
    res.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("Asset not found");
    return;
  }
  const index = await readStatic(path.join(CLIENT_DIST, "index.html"));
  if (!index) {
    res.writeHead(404);
    res.end("client not built - run `npm run build` in client/");
    return;
  }
  const build = async () => {
    const seo = queryPool ? JSON.parse((await queryPool.run(`/_seo?path=${encodeURIComponent(pathname)}`)).json) as PageSeo : pageSeo(pathname);
    // A redirect's body is only its target, read back below.
    if (seo.redirect) return { json: seo.redirect, status: 301 };
    return { json: injectPageSeo(index.data.toString(), pathname, seo), status: seo.status ?? 200 };
  };
  const page = pages ? await pages.get(`page:${index.etag}:${pathname}`, 60_000, build, 60 * 60_000) : await representation(await build());
  if (page.status === 301) {
    const query = req.url?.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    res.writeHead(301, { Location: `${page.body.toString()}${query}`, "Cache-Control": "public, max-age=3600" });
    res.end();
    return;
  }
  sendRepresentation(req, res, page, "no-cache", "text/html", fixedDocument(pathname) ? EDGE.shell : EDGE.page);
}

/** /roster: Wikipedia's signings and releases, plus departures ufc.com shows
 *  that nobody has written up yet. A fighter with a profile is shown as the
 *  profile has them — name, records, photo — so the two never disagree. */
function rosterView() {
  const { signed, cut } = storedRosterMoves();
  const index = fightIndex();
  const view = (move: RosterMove, fighterId: string | null, photo: string | null = null) => {
    const summary = fighterId ? fighterSummary(fighterId, move.name) : null;
    const indexed = fighterId ? index.fighters.get(fighterId) : undefined;
    return {
      date: move.date,
      name: summary?.name ?? move.name,
      nickname: move.nickname || summary?.nickname || null,
      country: summary?.country_code ?? move.country,
      division: move.division,
      reason: move.reason,
      record: summary?.record_verified ? summary.record : move.record ?? summary?.record ?? null,
      ufc_record: indexed ? recordText(indexed.ufc) : null,
      photo_url: summary?.photo_url ?? photo,
      fighter_id: fighterId,
    };
  };
  const cuts = cut.map(move => view(move, rosterMoveFighter(move.name)));
  const reported = new Set(cuts.map(move => move.fighter_id));
  const lastDivision = prepared(`SELECT f.weight_class FROM fights f JOIN events e ON e.id = f.event_id
    WHERE (f.f1_id = ?1 OR f.f2_id = ?1) AND f.weight_class NOT LIKE '%Catch%' ORDER BY e.date DESC LIMIT 1`);
  const divisionOf = (id: string) => (lastDivision.get(id) as { weight_class: string } | undefined)?.weight_class ?? null;
  for (const { fighter_id, left_at, status } of ufcDepartures()) {
    if (reported.has(fighter_id)) continue;
    cuts.push(view({ date: new Date(left_at).toISOString().slice(0, 10), name: "", nickname: null, country: null, division: divisionOf(fighter_id),
      reason: status === "retired" ? "Retired" : "Off UFC roster", record: null }, fighter_id));
  }
  // ufc.com's signings fill in who Wikipedia hasn't listed; once it does, its
  // entry (with record and date) is the one shown. The same person is matched
  // by profile or by name (`sameSigning`).
  const signings = signed.map(move => view(move, rosterMoveFighter(move.name)));
  const listed = new Set(signings.map(move => move.fighter_id).filter(Boolean));
  const shown: UfcSigning[] = [];
  for (const signing of ufcSignings()) {
    const fighterId = rosterMoveFighter(signing.name);
    if ((fighterId && listed.has(fighterId)) || [...signed, ...shown].some(move => sameSigning(move, signing))) continue;
    if (fighterId) listed.add(fighterId);
    shown.push(signing);
    signings.push(view({ date: signing.date, name: signing.name, nickname: null, country: null,
      division: signing.division ?? (fighterId ? divisionOf(fighterId) : null), reason: null, record: null }, fighterId, signing.photo ?? null));
  }
  const newestFirst = (a: { date: string | null }, b: { date: string | null }) => (b.date ?? "").localeCompare(a.date ?? "");
  return {
    updated_at: syncedAt("roster_moves_synced_at"),
    signed: signings.sort(newestFirst),
    cut: cuts.sort(newestFirst),
  };
}

/** The only public data dispatcher, also used inside isolated query workers. */
export async function resolvePublicApi(url: URL): Promise<unknown> {
  const p = url.pathname;
  const id = p.split("/")[3] ?? "";
  const rankingType: RankingType = url.searchParams.get("ranking") === "media" || url.searchParams.get("type") === "media" ? "media" : "meta";
  if (p === "/api/events") return listEvents();
  if (p === "/api/live") return liveCard(rankingType);
  if (/^\/api\/events\/[^/]+\/crew$/.test(p)) return eventCrew(id);
  if (p.startsWith("/api/events/")) return await getEvent(id, rankingType) ?? undefined;
  if (/^\/api\/fights\/[^/]+\/tape-history$/.test(p)) {
    const potential = id.startsWith("potential-") ? potentialMatchups().find(row => row.id === id) : null;
    const bout = potential ? potentialFight(potential) : prepared(`SELECT f.f1_id, f.f2_id, e.date AS event_date, f.ord
      FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ?`).get(id) as { f1_id: string; f2_id: string; event_date: string; ord: number } | undefined;
    if (!bout) return undefined;
    return tapeHistory(fightIndex(), bout.f1_id ?? "", bout.f2_id ?? "", bout.event_date, Number(bout.ord) || 0);
  }
  if (p.startsWith("/api/fights/")) return await getFight(id, rankingType) ?? undefined;
  if (p === "/api/awards") return awardsDirectory();
  if (p === "/api/officials") return officialsDirectory();
  if (p === "/api/controversial") {
    return (url.searchParams.get("view") === "comebacks" ? comebacksList(url.searchParams) : controversialList(url.searchParams)) ?? undefined;
  }
  if (p.startsWith("/api/judges/")) {
    const profile = judgeProfile(id, url.searchParams);
    return profile ? { ...profile, rows: withNumbers((profile as { rows: { fight_id: string }[] }).rows), ...judgeExtras(id, url.searchParams) } : undefined;
  }
  if (p.startsWith("/api/referees/")) return refereeProfile(id, url.searchParams) ?? undefined;
  if (p === "/api/venues") return venueDirectory();
  if (p.startsWith("/api/venues/")) return venuePage(id) ?? undefined;
  if (p === "/api/locations") return locationDirectory();
  if (p.startsWith("/api/locations/")) {
    // Fighters from the location's country on the cards at every event held in it.
    const page = locationPage(id) as { country: string | null } | null;
    return page ? { ...page, home: page.country ? homeRecord(page.country) : null } : undefined;
  }
  if (/^\/api\/fighters\/[a-f0-9]{16}\/(career-stats|opposition)$/i.test(p)) {
    if (!hasUfcFight(id)) return undefined;
    const beforeId = url.searchParams.get("before");
    let before: { id: string; date: string; ord: number } | undefined;
    if (beforeId !== null) {
      if (!/^[a-f0-9]{16}$/i.test(beforeId)) return undefined;
      before = prepared(`SELECT f.id, e.date, f.ord FROM fights f JOIN events e ON e.id = f.event_id
        WHERE f.id = ? AND (f.f1_id = ? OR f.f2_id = ?)`).get(beforeId, id, id) as typeof before;
      if (!before) return undefined;
    }
    const index = fightIndex();
    if (!p.endsWith("/opposition")) return careerStatistics(index, id, before) ?? undefined;
    return opposition(index, id, before, (opponentId, fight) => {
      const rank = rankingEntering(opponentId, rankingType, fight.date, fight.weightClass, index.holdersBefore(fight.weightClass, fight.date, fight.ord));
      return rank ? { rank: rank.rank, division: rank.division } : null;
    }, url.searchParams.get("records") === "now") ?? undefined;
  }
  if (/^\/api\/fighters\/[a-f0-9]{16}\/stats$/i.test(p)) {
    // Every profile asks for this beside the fighter, before it knows whether
    // they have a completed UFC bout; a debutant has no board, which is not a 404.
    if (!prepared("SELECT 1 FROM fighters WHERE id = ?").get(id)) return undefined;
    return (hasUfcFight(id) && fighterBoard(id, url.searchParams.get("scope") ?? "ufc", Number(url.searchParams.get("minBouts") ?? 0))) || null;
  }
  if (p.startsWith("/api/fighters/")) return await getFighter(id, rankingType) ?? undefined;
  if (p.startsWith("/api/previews/")) {
    const date = url.searchParams.get("date");
    if (date !== null && !validPastDate(date)) return undefined;
    return getFighterPreview(id, date ?? undefined) ?? undefined;
  }
  if (p === "/api/rankings/history") return rankingArchive(rankingType, url.searchParams.get("division") ?? "");
  if (p === "/api/rankings") {
    const date = url.searchParams.get("date");
    if (date !== null) {
      if (!validPastDate(date)) return undefined;
      return getHistoricalRankings(rankingType, date);
    }
    return { updated_at: syncedAt("rankings_synced_at"), divisions: getRankings(rankingType) };
  }
  if (p === "/api/stats") return getStats(url.searchParams);
  if (p === "/api/roster") return rosterView();
  if (p === "/api/news") return newsView(url.searchParams);
  if (p === "/api/search") return search(url.searchParams.get("q") ?? "");
  if (p === "/api/bugs") return bugReport();
  return undefined;
}

async function repairSnapshot(day: string): Promise<void> {
  const directory = path.join(DATA_DIR, "backups");
  const destination = path.join(directory, `repair-ufc-${day}.db`);
  await fs.mkdir(directory, { recursive: true });
  const exists = await fs.stat(destination).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (!exists) {
    const temporary = `${destination}.${process.pid}.tmp`;
    try {
      await backup(db, temporary);
      const copy = new DatabaseSync(temporary, { readOnly: true });
      try {
        const result = copy.prepare("PRAGMA quick_check").get() as { quick_check: string };
        if (result.quick_check !== "ok") throw new Error("Repair snapshot failed integrity check.");
      } finally { copy.close(); }
      await fs.rename(temporary, destination);
    } finally { await fs.rm(temporary, { force: true }); }
  }
  const files = (await fs.readdir(directory)).filter(name => /^repair-ufc-\d{4}-\d{2}-\d{2}\.db$/.test(name)).sort();
  for (const old of files.slice(0, -3)) await fs.rm(path.join(directory, old));
}

/** Today's card for the admin panel, opening bout first. */
function liveFights(): AdminLiveFight[] {
  return cardOrder(prepared(`
    SELECT f.id, f.ord, f.segment, f.card_pos, f.f1_name, f.f2_name, f.weight_class, f.scheduled_rounds,
      f.round, f.time, f.method, f.detail_json, f.verdict_live_json, f.f1_outcome, f.f2_outcome,
      f.f1_id, f.f2_id, NULL AS f1_photo, NULL AS f2_photo,
      e.id AS event_id, e.name AS event_name, e.date AS event_date
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.id = (SELECT id FROM events WHERE date >= date('now', '-1 day') AND date <= date('now') ORDER BY date DESC LIMIT 1)
    ORDER BY f.ord
  `).all() as (AdminLiveFight & { segment: string | null; card_pos: number | null })[]).reverse();
}

export function startApi(port: number): http.Server {
  // Scoring keeps its own database, so a scorecard's bouts are read from this
  // one in a single batch per request.
  const scoringFightsQuery = (count: number) => prepared(`SELECT f.*, e.date AS event_date, e.name AS event_name,
        a.photo_url AS f1_remote_photo, b.photo_url AS f2_remote_photo
        FROM fights f JOIN events e ON e.id = f.event_id
        LEFT JOIN fighters a ON a.id = f.f1_id LEFT JOIN fighters b ON b.id = f.f2_id
        WHERE f.id IN (${Array.from({ length: count }, () => "?").join(",")})`);
  const scoringFights = (ids: string[]) => {
    if (!ids.length) return [];
    const rows = scoringFightsQuery(ids.length).all(...ids) as any[];
    const places = cardPlaces(rows.map(fight => fight.event_id));
    return rows.map(fight => ({ ...fight, card_place: places.get(fight.id) ?? null,
      f1_photo: cachedPhotoUrl(fight.f1_id, fight.f1_remote_photo),
      f2_photo: cachedPhotoUrl(fight.f2_id, fight.f2_remote_photo) }) as ScoringFight);
  };
  const scoreStore = new ScoringStore(path.join(DATA_DIR, "scoring.db"), scoringFights, () => dataRevision("analytics"));
  const scoring = createScoringHandler(scoreStore);
  const predictionStore = new PredictionStore(scoreStore, predictionContext, predictionFights);
  const predictions = createPredictionsHandler(predictionStore);
  const betStore = new BetStore(scoreStore, betContext, predictionFights, Date.now, potentialBooking);
  const bets = createBetsHandler(betStore, createLeaderboards(scoreStore, predictionStore, betStore));
  const reportStore = new ReportStore(scoreStore);
  const googleCalendars = new GoogleCalendars(scoreStore.db);
  const googleCalendar = createGoogleCalendarHandler(googleCalendars, user => { scoreStore.identity(user); });
  const reports = createReportsHandler(reportStore);
  const commentStore = new CommentStore(scoreStore, scoringFights);
  const comments = createCommentsHandler(commentStore);
  const adminStore = new AdminStore(scoreStore.db);
  const productionRepair = createRepairRunner(repairSnapshot, runBugAction, entry =>
    console.log(JSON.stringify({ timestamp: new Date().toISOString(), ...entry })));
  // The data-quality report holds a query worker, half of what serves readers,
  // for up to five seconds: opening the board again within a minute reuses it.
  const BUG_BOARD_REUSE_MS = 60_000;
  let bugBoard: { at: number; report: Promise<any> } | null = null;
  const activity = new ApiActivity(getMeta("public_api_limits"), value => setMeta("public_api_limits", value));
  const admin = createAdminHandler({
    activity,
    admins: adminStore,
    scores: scoreStore,
    reports: reportStore,
    comments: commentStore,
    metrics: () => adminMetrics(),
    traffic: range => {
      const summary = trafficHistory.summary(range);
      const count = (sql: string) => Number((scoreStore.db.prepare(sql).get(summary.since) as { n: number }).n);
      return {
        ...summary,
        community: {
          accounts: count("SELECT COUNT(*) AS n FROM scorers WHERE created_at >= ?"),
          comments: count("SELECT COUNT(*) AS n FROM comments WHERE created_at >= ?"),
          bets: count("SELECT COUNT(*) AS n FROM bets WHERE placed_at >= ?"),
        },
      };
    },
    accounts: () => adminAccounts({ scores: scoreStore }),
    errors: () => ({ http: trafficHistory.errors.list(), sync: syncStatus() }),
    clearErrors: clear => {
      if (clear.list === "sync") clearSyncErrors(clear.row);
      else trafficHistory.errors.clear(clear.list, clear.row);
    },
    slow: hours => trafficHistory.slow.list(hours),
    report: async () => {
      if (!bugBoard || Date.now() - bugBoard.at >= BUG_BOARD_REUSE_MS) {
        const built = (async () => queryPool ? JSON.parse((await queryPool.run("/api/bugs")).json) : bugReport())();
        const entry = bugBoard = { at: Date.now(), report: built };
        built.catch(() => { if (bugBoard === entry) bugBoard = null; });
      }
      const report = await bugBoard.report;
      return { ...report, checks: [accountSyncCheck(), googleCalendars.check(), ...report.checks] };
    },
    runAction: async (action, target, actor) => {
      // The board reloads after a repair and must show what it changed.
      bugBoard = null;
      try {
        return await (process.env.NODE_ENV === "production" ? productionRepair(action, target, actor) : runBugAction(action, target));
      } finally { bugBoard = null; }
    },
    // Administrators may pause online repairs without disabling the report.
    canAct: () => process.env.DISABLE_REPAIRS !== "1",
    newsAi: { status: newsAiStatus, set: setNewsAi },
    liveFights,
    currentBout: () => {
      const current = currentBout();
      return current ? { id: current.bout.id, live: current.live } : null;
    },
  });
  // A result settles its bout's rounds whether or not anyone has the panel
  // open: rounds it never reached are deleted, not just hidden.
  const settler = setInterval(() => {
    try { for (const fight of liveFights()) scoreStore.settle(fight); }
    catch (error) { log("settling live rounds failed:", String(error)); }
  }, 15_000);
  settler.unref();
  // Accounts deleted or changed at Clerk are caught up here.
  const accountStores = { scores: scoreStore, comments: commentStore, predictions: predictionStore, bets: betStore, calendars: googleCalendars };
  const accountSync = setInterval(() => {
    void syncAccounts(accountStores)
      .then(({ forgotten }) => { if (forgotten) log(`forgot ${forgotten} deleted account(s)`); })
      .catch(error => log("account sync failed:", String(error)));
  }, ACCOUNT_SYNC_MS);
  accountSync.unref();
  // Connected Google calendars follow bookings and start times within minutes.
  const googleSync = setInterval(() => {
    void googleCalendars.syncAll()
      .then(({ failed }) => { if (failed) log(`google calendars: ${failed} did not update`); })
      .catch(error => log("google calendar sync failed:", String(error)));
  }, GOOGLE_SYNC_MS);
  googleSync.unref();
  // Old database copies are thinned out every day (backup-retention.ts), so
  // backups never fill the disk however long the site runs unattended.
  const thinBackups = () => void pruneBackups(DATA_DIR)
    .then(({ removed, moved, freedBytes }) => {
      if (removed || moved) log(`backups: removed ${removed} old copies (${(freedBytes / 1e9).toFixed(2)} GB), moved ${moved}`);
    })
    .catch(error => log("backup retention failed:", String(error)));
  setTimeout(thinBackups, 10 * 60_000).unref();
  setInterval(thinBackups, 86_400_000).unref();
  if (process.env.NODE_ENV === "production") void archiveAssets().catch(error => log("asset archive failed:", String(error)));
  // A release is not ready until its build is compressed (`warmStatic`), so the
  // proxy sends it no reader, and Cloudflare no request, that would get gzip.
  // Bounded: a build that will not compress must not keep a release from serving.
  let staticReady = process.env.NODE_ENV !== "production";
  if (!staticReady) {
    const limit = new Promise<void>(resolve => { setTimeout(resolve, STATIC_WARM_LIMIT_MS).unref(); });
    void Promise.race([warmStatic().then(() => {}), limit])
      .catch(error => log("static warm-up failed:", String(error)))
      .finally(() => { staticReady = true; });
  }
  // Polymarket's live price is read here, on the main thread, so every reader
  // shares one price and one "just finished" moment (polymarket.ts).
  const liveOdds = new LiveOddsService({ current: polymarketBout, result: boutResult });
  const oddsWarmer = setInterval(() => {
    try { liveOdds.keepWarm(); } catch (error) { log("live odds warm-up failed:", String(error)); }
  }, ODDS_WARM_MS);
  oddsWarmer.unref();
  const markets = new PolymarketMarkets(scoreStore.db, fighterNames, () => {
    const current = currentBout();
    return current?.live ? current.bout.id : null;
  });
  if (process.env.NODE_ENV !== "test") markets.start();
  const previewOdds = process.env.NODE_ENV !== "production" || SITE_URL === "https://dev.ufc.sh";
  if (process.env.NO_SYNC !== "1") {
    // Fight week: every bout should have a market; Admin → Bugs lists the ones that don't.
    const scan = () => void scanUpcoming(upcomingBouts(fighterNames)).catch(error => log("polymarket scan failed:", String(error)));
    setTimeout(scan, 60_000).unref();
    setInterval(scan, 30 * 60_000).unref();
    let warmingPhotos = false;
    setInterval(() => {
      if (warmingPhotos) return;
      warmingPhotos = true;
      void warmCheckedPhotos().then(() => warmUncachedPhotos()).catch(error => log("photo warm-up failed:", String(error))).finally(() => { warmingPhotos = false; });
    }, 60_000).unref();
  }
  const workerCount = Number(process.env.API_WORKERS ?? (process.env.NODE_ENV === "production" ? 2 : 0));
  if (!Number.isInteger(workerCount) || workerCount < 0 || workerCount > 8) throw new Error("API_WORKERS must be an integer from 0 to 8");
  let refresher: NodeJS.Timeout | undefined;
  if (workerCount) {
    const pool = queryPool = new QueryPool(workerCount);
    // Workers keep their indexes; when the data changes each is replaced by a
    // freshly built one, at most every half minute, so a burst of sync writes
    // costs one rebuild and no request waits on one.
    let seen = dataRevision("analytics");
    let lastRefreshAt = Date.now();
    refresher = setInterval(() => {
      if (!pool.ready || Date.now() - lastRefreshAt < 30_000) return;
      const revision = dataRevision("analytics");
      if (revision === seen) return;
      seen = revision;
      lastRefreshAt = Date.now();
      void pool.refresh().catch(error => log("index refresh failed:", String(error)));
    }, 5_000);
    refresher.unref();
  }
  if (process.env.NO_SYNC !== "1") {
    const pool = queryPool;
    startNewsReader(pool ? async () => JSON.parse((await pool.run("/_news-judge")).json) : undefined);
  }
  const cacheMb = Number(process.env.RESPONSE_CACHE_MB ?? 128);
  const cache = new ResponseCache((Number.isFinite(cacheMb) && cacheMb > 0 ? cacheMb : 128) * 1024 * 1024);
  const limiter = new RateLimiter();
  /** A public API answer: the shared cache, filled by a query worker. */
  const publicAnswer = (url: URL) => {
    const policy = cachePolicy(url);
    const key = canonicalApiKey(url);
    // Switching AI off must also bypass any already-cached AI news response.
    const cacheKey = url.pathname === "/api/news" ? `${key}:ai-off=${getMeta("news_ai_off")}` : key;
    return cache.get(cacheKey, policy.ttl, async () => {
      if (queryPool) return queryPool.run(key);
      const data = await resolvePublicApi(url);
      return { json: JSON.stringify(data === undefined ? { error: "not found" } : data), status: data === undefined ? 404 : 200 };
    }, policy.stale);
  };
  // Tools read exactly what the site publishes, through the same cache and
  // workers; anything `publicApi` refuses (admin, bugs) stays out of reach.
  const mcpCalls = new Map<string, number>();
  const mcpServer = createMcpServer({
    read: async (path) => {
      const url = new URL(path, "http://localhost");
      if (!publicApi(url.pathname)) throw new Error(`Not a public route: ${url.pathname}`);
      const answer = await publicAnswer(url);
      if (answer.status === 404) return undefined;
      if (answer.status !== 200) throw new Error(`${url.pathname} answered ${answer.status}`);
      return JSON.parse(answer.body.toString());
    },
    fanScores: async (fightId) => {
      const value = await cache.get(`mcp-scores:${fightId}`, 5_000, async () => ({ json: JSON.stringify(scoreStore.summary(fightId)), status: 200 }));
      return JSON.parse(value.body.toString());
    },
    markets: filter => markets.board(filter),
    liveOdds: () => liveOdds.answer(),
  }, tool => { mcpCalls.set(tool, (mcpCalls.get(tool) ?? 0) + 1); });
  const mcp = createMcpHandler(mcpServer, sendJson);
  // The lists every visit starts from are in memory before the first reader
  // asks, so no one meets a cold build after a deploy.
  const warmLists = setInterval(() => {
    if (queryPool && !queryPool.ready) return;
    clearInterval(warmLists);
    if (!queryPool) return;
    for (const path of ["/api/events", "/api/live", "/api/stats", STATS_PAGE_OPENING, "/api/rankings?ranking=media", "/api/rankings?ranking=meta",
      "/api/officials", "/api/venues", "/api/locations", "/api/news", "/api/awards"]) {
      void publicAnswer(new URL(path, "http://localhost")).catch(() => {});
    }
  }, 1000);
  warmLists.unref();
  const observability = new HttpObservability();
  const trafficHistory = new TrafficHistory(scoreStore.db);
  observability.history = trafficHistory;
  const flushTraffic = () => { try { trafficHistory.flush(); } catch (err) { log("traffic history flush failed:", String(err)); } };
  const trafficFlusher = setInterval(flushTraffic, 60_000);
  trafficFlusher.unref();
  const eventLoop = monitorEventLoopDelay({ resolution: 20 });
  eventLoop.enable();
  // The dashboard's process gauges: event-loop delay, CPU and memory, sampled
  // every fifteen seconds into the minute they belong to.
  const recentLoop = monitorEventLoopDelay({ resolution: 20 });
  recentLoop.enable();
  let lastCpu = process.cpuUsage();
  let lastSampleAt = performance.now();
  let latestGauges = { eventLoopP50Ms: 0, eventLoopP95Ms: 0, eventLoopMaxMs: 0, cpuPercent: 0 };
  const sampler = setInterval(() => {
    activity.expire();
    const cpu = process.cpuUsage(lastCpu);
    const elapsedMs = performance.now() - lastSampleAt;
    lastCpu = process.cpuUsage();
    lastSampleAt = performance.now();
    latestGauges = {
      eventLoopP50Ms: recentLoop.percentile(50) / 1e6, eventLoopP95Ms: recentLoop.percentile(95) / 1e6,
      eventLoopMaxMs: recentLoop.max / 1e6, cpuPercent: elapsedMs > 0 ? (cpu.user + cpu.system) / 1000 / elapsedMs * 100 : 0,
    };
    recentLoop.reset();
    observability.sample({ eventLoopP95Ms: latestGauges.eventLoopP95Ms, cpuPercent: latestGauges.cpuPercent, memoryBytes: process.memoryUsage().rss });
  }, 15_000);
  sampler.unref();
  // Counts from the databases change slowly and cost queries, so the dashboard
  // reads them at most every fifteen seconds.
  let communityCache: { at: number; value: unknown } | null = null;
  const community = () => {
    if (communityCache && Date.now() - communityCache.at < 15_000) return communityCache.value;
    const count = (sql: string, ...params: number[]) => {
      try { return Number((scoreStore.db.prepare(sql).get(...params) as { n: number }).n); } catch { return null; }
    };
    const value = {
      ...commentStore.stats(),
      accounts: count("SELECT COUNT(*) AS n FROM scorers WHERE deleted_at IS NULL"),
      accountsLastDay: count("SELECT COUNT(*) AS n FROM scorers WHERE created_at > ?", Date.now() - 86_400_000),
      predictionsLastDay: count("SELECT COUNT(*) AS n FROM predictions WHERE updated_at > ?", Date.now() - 86_400_000),
    };
    communityCache = { at: Date.now(), value };
    return value;
  };
  const adminMetrics = () => {
    const memory = process.memoryUsage();
    const timestamp = (key: string) => Number(getMeta(key)) || null;
    return {
      generatedAt: Date.now(),
      ready: ready(),
      node: process.version,
      process: {
        uptimeSeconds: process.uptime(), rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal,
        ...latestGauges,
      },
      http: observability.snapshot(),
      cache: { hits: cache.hits, misses: cache.misses, entries: cache.size, bytes: cache.byteSize },
      queries: { pending: queryPool?.pending ?? 0, workers: workerCount },
      sync: { lastTickAt: timestamp("last_tick_at"), heartbeatAt: timestamp("sync_worker_heartbeat_at"), lastError: getMeta("last_sync_error") || null },
      community: community(),
      grafanaUrl: process.env.GRAFANA_URL || null,
    };
  };
  let requests = 0;
  let failures = 0;
  /** How long a public API answer took to come from the cache or a query
   *  worker, for Admin → Slow. */
  const answerTimes = new WeakMap<http.ServerResponse, number>();
  const latencies = new Map<string, { count: number; total_ms: number; max_ms: number }>();
  let stopping = false;
  let draining = false;
  const ready = () => !draining && staticReady && (!queryPool || queryPool.ready);
  void adoptUnversionedPhotos().catch((err) => log("photo cache migration failed:", String(err)));
  const server = http.createServer(async (req, res) => {
    const started = performance.now();
    requests++;
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    // No other site may frame a page and steer a signed-in reader's clicks
    // (scorecards, bets, comments, the admin panel). The policy restricts no
    // scripts or styles, so it cannot break the app or sign-in.
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    // Nothing is kept by a browser or Cloudflare unless its handler says so:
    // a personal answer that forgot its header must never be shared.
    res.setHeader("Cache-Control", "no-store");
    let usage: { channel: "api" | "mcp"; name: string; args?: unknown; failed?: boolean } | undefined;
    res.on("finish", () => {
      if (res.statusCode >= 500) failures++;
      const pathname = (req.url ?? "/").split("?")[0];
      // Fixed labels also bound rejected requests with arbitrary IDs or slugs.
      const key = routeGroup(pathname);
      const entry = latencies.get(key) ?? { count: 0, total_ms: 0, max_ms: 0 };
      const duration = performance.now() - started;
      if (usage) activity.record(usage.channel, usage.name, usage.args, res.statusCode, duration, usage.failed);
      const logPath = usage ? pathname : req.url ?? "/";
      observability.record(req.method ?? "OTHER", pathname, res.statusCode, duration / 1000, clientAddress(req), agentOf(req.headers["user-agent"]));
      // A 503 from /readyz is Docker's health probe while a release warms up,
      // not a reader's request that failed.
      if ((res.statusCode >= 500 || res.statusCode === 404) && pathname !== "/readyz") {
        const referer = req.headers.referer;
        trafficHistory.errors.record({
          status: res.statusCode, method: req.method ?? "OTHER", path: logPath, message: failureMessage(res),
          fromSite: typeof referer === "string" && referer.startsWith(`${SITE_URL}/`),
        });
      }
      if (!UNCOUNTED_ROUTES.has(key)) {
        trafficHistory.slow.record({
          method: req.method ?? "OTHER", path: logPath, route: key, status: res.statusCode, ms: duration, answerMs: answerTimes.get(res),
        });
      }
      entry.count++; entry.total_ms += duration; entry.max_ms = Math.max(entry.max_ms, duration);
      latencies.set(key, entry);
    });
    try {
      if ((req.url?.length ?? 0) > 16_384) return await sendJson(req, res, { error: "URL too long" }, 414);
      // A request names a path, never a host: "//example.com/api/events" is not
      // /api/events. A target that reads as no address at all is refused.
      const url = URL.parse((req.url ?? "/").replace(/^\/{2,}/, "/"), "http://localhost");
      if (!url) return await sendJson(req, res, { error: "bad request" }, 400);
      const p = url.pathname;
      // Page views, and how the first page of each visit loaded (page-timing.ts).
      if (p === "/api/pageview" || p === "/api/timing") {
        res.setHeader("Cache-Control", "no-store");
        if (req.method !== "POST") {
          res.setHeader("Allow", "POST");
          return await sendJson(req, res, { error: "method not allowed" }, 405);
        }
        if (stopping) return await sendJson(req, res, { error: "server is stopping" }, 503);
        const origin = req.headers.origin;
        const localDevelopmentOrigin = process.env.NODE_ENV !== "production" &&
          /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin ?? "");
        if (req.headers["sec-fetch-site"] === "cross-site" ||
            (origin && !scoringOrigins().includes(origin) && !localDevelopmentOrigin)) {
          return await sendJson(req, res, { error: "request origin is not allowed" }, 403);
        }
        if (!limiter.allow(`pageview:${clientAddress(req)}`, 30, 1)) return await sendJson(req, res, { error: "too many page views" }, 429);
        if (!req.headers["content-type"]?.startsWith("text/plain")) return await sendJson(req, res, { error: "send a page path" }, 415);
        if (Number(req.headers["content-length"]) > 400) { req.resume(); return await sendJson(req, res, { error: "path too long" }, 413); }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 400) return await sendJson(req, res, { error: "path too long" }, 413);
          chunks.push(chunk);
        }
        if (p === "/api/timing") {
          const userAgent = String(req.headers["user-agent"] ?? "");
          const rows = timingRows(Buffer.concat(chunks).toString("utf8"), userAgent);
          if (!rows) return await sendJson(req, res, { error: "unknown timing" }, 400);
          if (!isAutomated(userAgent)) for (const row of rows) trafficHistory.record(row.route, 200, row.ms);
          res.writeHead(204);
          res.end();
          return;
        }
        // The path, then this browser's random visitor id, then — on the first
        // page of a visit only — the referring site's host (maybe empty).
        const [path = "", browser = "", referrer] = Buffer.concat(chunks).toString("utf8").split("\n");
        const route = pageRouteGroup(path);
        if (!route) return await sendJson(req, res, { error: "unknown page" }, 400);
        // Crawlers that run the app (Googlebot does) are not readers.
        const userAgent = String(req.headers["user-agent"] ?? "");
        if (!isAutomated(userAgent)) {
          observability.recordPageView(path);
          const country = req.headers["cf-ipcountry"];
          trafficHistory.people.visit({
            browser: /^[A-Za-z0-9_-]{16,32}$/.test(browser) ? browser : null,
            address: clientAddress(req), userAgent,
            country: typeof country === "string" ? country.toUpperCase() : null,
            entry: referrer === undefined ? null : { route, source: referrer ? sourceOf(referrer) : null },
          });
        }
        res.writeHead(204);
        res.end();
        return;
      }
      if (!stopping && await scoring(req, res, url)) return;
      if (!stopping && await predictions(req, res, url)) return;
      if (!stopping && await bets(req, res, url)) return;
      if (!stopping && await googleCalendar(req, res, url)) return;
      if (!stopping && await reports(req, res, url)) return;
      if (!stopping && await comments(req, res, url)) return;
      if (!stopping && await admin(req, res, url)) return;
      const part = (i: number) => p.split("/")[i] ?? "";
      if (p === "/api" || p === "/api/" || p === "/mcp") {
        res.setHeader("Link", '</api/v1>; rel="service-desc"; type="application/json"');
      }
      if (p === "/api/v1" || p.startsWith("/api/v1/")) {
        allowAgents(res);
        res.setHeader("Access-Control-Expose-Headers", "Retry-After, ETag");
        if (req.method === "OPTIONS") {
          res.writeHead(204, { "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Access-Control-Allow-Headers": "Accept, If-None-Match, Content-Type", "Access-Control-Max-Age": "86400" });
          res.end();
          return;
        }
        const endpoint = publicQuery(url);
        usage = { channel: "api", name: endpoint.name, args: endpoint.args };
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.setHeader("Allow", "GET, HEAD, OPTIONS");
          return await sendJson(req, res, { error: "Use GET." }, 405);
        }
        if (stopping) return await sendJson(req, res, { error: "Server is restarting." }, 503);
        const limit = activity.limits.api;
        if (!limiter.allow(`${clientAddress(req)}:v1`, limit.burst, limit.perSecond)) {
          res.setHeader("Retry-After", "1");
          return await sendJson(req, res, { error: "Too many requests. Retry in one second." }, 429);
        }
        const value = await endpoint.answer(cache, mcpServer.query, limit);
        answerTimes.set(res, performance.now() - started);
        if (value.status === 503) res.setHeader("Retry-After", "5");
        return sendRepresentation(req, res, value, "private, no-cache");
      }
      if (p === "/mcp") {
        allowAgents(res);
        if (req.method !== "OPTIONS") usage = { channel: "mcp", name: "unknown" };
        if (stopping) return await sendJson(req, res, rpcError(null, RATE_LIMITED, "Server is restarting. Retry in a few seconds."), 503);
        const limit = activity.limits.mcp;
        if (req.method !== "OPTIONS" && !limiter.allow(`${clientAddress(req)}:mcp`, limit.burst, limit.perSecond)) {
          res.setHeader("Retry-After", "1");
          return await sendJson(req, res, rpcError(null, RATE_LIMITED, "Too many requests. Retry in one second."), 429);
        }
        return await mcp(req, res, (method, name, args, failed) => {
          usage = { channel: "mcp", name: method === "tools/call" && typeof name === "string" ? name : method,
            args: method === "tools/call" ? args : undefined, failed };
        });
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        return await sendJson(req, res, { error: "method not allowed" }, 405);
      }
      if (p === "/healthz" || p === "/readyz") {
        const isReady = ready();
        return await sendJson(req, res, { ok: p === "/healthz" || isReady }, p === "/readyz" && !isReady ? 503 : 200);
      }
      if (stopping) return await sendJson(req, res, { error: "server is stopping" }, 503);
      const address = clientAddress(req);
      const expensive = p === "/api/search" || p === "/api/stats";
      const imageRequest = p.startsWith("/api/images/");
      // The application's own files (scripts, styles, icons) are served from
      // memory and a page load asks for a couple of dozen of them, so they have
      // a bucket of their own: reloading quickly, or many readers behind one
      // address, must never be answered with a 429 in place of a script.
      const staticFile = !p.startsWith("/api/") && path.extname(p) !== "" && p !== "/sitemap.xml";
      const bucket = imageRequest ? "image" : staticFile ? "static" : "request";
      const allowed = limiter.allow(`${address}:${bucket}`, imageRequest || staticFile ? 600 : 120, imageRequest || staticFile ? 100 : 12);
      if (!allowed || (expensive && !limiter.allow(`${address}:expensive`, 30, 3))) {
        res.setHeader("Retry-After", "5");
        return await sendJson(req, res, { error: "too many requests" }, 429);
      }
      if (imageRequest) {
        if (!/^\/api\/images\/[a-f0-9]{16}(\/full)?$/i.test(p)) return await sendJson(req, res, { error: "not found" }, 404);
        const size = url.searchParams.get("size");
        if (size !== null && size !== "tiny" && size !== "small" && size !== "large") return await sendJson(req, res, { error: "invalid image size" }, 400);
        return await serveFighterImage(res, part(3), part(4) === "full" ? "full" : "head", size,
          /^[a-f0-9]{12}$/.test(url.searchParams.get("v") ?? ""));
      }
      if ((url.searchParams.get("q")?.length ?? 0) > 120) return await sendJson(req, res, { error: "search query too long" }, 400);
      const kalshi = /^\/api\/kalshi\/fights\/([a-f0-9]{16})$/i.exec(p);
      if (kalshi) {
        const detail = kalshiDetail(kalshi[1]);
        return await sendJson(req, res, detail ?? { error: "Fight not found." }, detail ? 200 : 404);
      }
      if (p.startsWith("/api/polymarket/")) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.setHeader("Allow", "GET, HEAD");
          return await sendJson(req, res, { error: "Method not allowed." }, 405);
        }
        const fight = /^\/api\/polymarket\/fights\/([a-f0-9]{16})$/i.exec(p);
        if (fight) {
          const detail = await markets.detail(fight[1]);
          return await sendJson(req, res, detail ?? { error: "Fight not found." }, detail ? 200 : 404);
        }
        if (p === "/api/polymarket/board") {
          const event = url.searchParams.get("event") ?? undefined;
          const ids = url.searchParams.get("ids")?.split(",");
          if ((event && !/^[a-f0-9]{16}$/i.test(event)) || (ids && (ids.length > 40 || ids.some(id => !/^[a-f0-9]{16}$/i.test(id)))))
            return await sendJson(req, res, { error: "Invalid market filter." }, 400);
          return await sendJson(req, res, { fights: markets.board({ event, ids }) });
        }
        return await sendJson(req, res, { error: "Not found." }, 404);
      }
      if (p === "/api/live/odds") {
        // ?fight= prices any bout, for previewing the pill on a dev site.
        const fightId = url.searchParams.get("fight");
        // Every reader polls the same answer: Cloudflare holds it two seconds.
        if (fightId === null) return sendRepresentation(req, res, await representation({ json: JSON.stringify(await liveOdds.answer()), status: 200 }),
          "no-cache", undefined, EDGE.odds);
        if (!previewOdds || !/^[a-f0-9]{16}$/i.test(fightId)) return await sendJson(req, res, { error: "not found" }, 404);
        const row = prepared("SELECT f.id, f.f1_id, f.f1_name, f.f2_id, f.f2_name, e.date FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ?")
          .get(fightId) as { id: string; f1_id: string; f1_name: string; f2_id: string; f2_name: string; date: string } | undefined;
        if (!row) return await sendJson(req, res, { error: "not found" }, 404);
        const odds = await boutOdds({ id: row.id, date: row.date, f1: fighterNames(row.f1_id, row.f1_name), f2: fighterNames(row.f2_id, row.f2_name) });
        return await sendJson(req, res, { fight_id: row.id, odds, finished: null });
      }
      if (p === "/cal/ufc.ics" || p.startsWith("/cal/events/")) {
        // Calendars: the subscription feed, and one card as a file or as a
        // Google Calendar link. Built in a query worker, kept a minute.
        const card = /^\/cal\/events\/([a-f0-9]{16})(\.ics|\/google)$/i.exec(p);
        if (p !== "/cal/ufc.ics" && !card) return await sendJson(req, res, { error: "not found" }, 404);
        const zone = card ? calendarZone(url.searchParams.get("tz")) : null;
        const query = card
          ? new URLSearchParams({ event: card[1], from: calendarStart(url.searchParams.get("from")), ...(zone ? { tz: zone } : {}), ...(card[2] === "/google" ? { as: "google" } : {}) }).toString()
          : calendarQuery(calendarOptions(url.searchParams));
        const value = await cache.get(`calendar:${query}`, 60_000, async () => {
          if (!queryPool) {
            const answer = calendarAnswer(new URLSearchParams(query));
            return answer === undefined ? { json: JSON.stringify({ error: "not found" }), status: 404 } : { json: answer, status: 200 };
          }
          const result = await queryPool.run(`/_calendar?${query}`);
          return result.status === 200 ? { json: JSON.parse(result.json), status: 200 } : result;
        }, 10 * 60_000);
        if (value.status !== 200) return sendRepresentation(req, res, value, "no-store");
        if (card?.[2] === "/google") {
          res.writeHead(302, { Location: value.body.toString(), "Cache-Control": "no-store" });
          res.end();
          return;
        }
        const title = card ? (prepared("SELECT name FROM events WHERE id = ?").get(card[1]) as { name: string } | undefined)?.name ?? "" : "";
        res.setHeader("Content-Disposition", card ? `attachment; filename="${calendarFileName(title)}"` : 'inline; filename="ufc.ics"');
        return sendRepresentation(req, res, value, "public, max-age=60", "text/calendar; charset=utf-8");
      }
      if (publicApi(p)) {
        const asked = performance.now();
        const answer = await publicAnswer(url);
        answerTimes.set(res, performance.now() - asked);
        const policy = cachePolicy(url);
        return sendRepresentation(req, res, answer, policy.control, undefined, policy.edge);
      }
      if (p === "/api/status" || p === "/api/metrics") {
        if (!isAdmin(req)) return await sendJson(req, res, { error: "authentication required" }, 401);
      }
      if (p === "/api/metrics") return await sendJson(req, res, {
        requests, failures, cache: { hits: cache.hits, misses: cache.misses, entries: cache.size, bytes: cache.byteSize },
        queries_pending: queryPool?.pending ?? 0, memory: process.memoryUsage(), uptime_seconds: process.uptime(),
        mcp_tool_calls: Object.fromEntries(mcpCalls),
        event_loop_ms: { p95: eventLoop.percentile(95) / 1e6, max: eventLoop.max / 1e6 },
        routes: Object.fromEntries([...latencies].map(([key, value]) => [key, { count: value.count, mean_ms: value.total_ms / value.count, max_ms: value.max_ms }])),
      });
      if (p === "/api/status") return await sendJson(req, res, status());
      if (p.startsWith("/api/") && p !== "/api/") return await sendJson(req, res, { error: "not found" }, 404);

      if (p === "/robots.txt") return await sendText(req, res, robotsTxt(), "text/plain; charset=utf-8");
      // Chrome asks before prefetching a link through its private proxy.
      if (p === "/.well-known/traffic-advice") {
        return await sendText(req, res, `[{"user_agent":"prefetch-proxy","fraction":1.0}]`, "application/trafficadvice+json", "public, max-age=86400");
      }
      if (p === "/sitemap.xml") {
        const value = await cache.get("sitemap", 300_000, async () => ({ json: queryPool ? JSON.parse((await queryPool.run("/_sitemap")).json) : sitemap(), status: 200 }));
        return sendRepresentation(req, res, value, "public, max-age=300", "application/xml; charset=utf-8");
      }

      await serveStatic(req, res, p === "/" ? "/index.html" : p === "/api/" ? "/api" : p, cache);
    } catch (err) {
      reportFailure(res, "request", err);
      if (!res.headersSent && !res.destroyed) {
        const overloaded = err instanceof OverloadedError;
        if (overloaded) res.setHeader("Retry-After", "5");
        await sendJson(req, res, { error: overloaded ? "server busy; retry shortly" : "internal error" }, overloaded ? 503 : 500);
      } else res.destroy();
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 1000;
  const metricsPort = Number(process.env.METRICS_PORT ?? 0);
  const metricsServer = Number.isInteger(metricsPort) && metricsPort > 0 && metricsPort < 65536
    ? http.createServer((req, res) => {
      if (req.method !== "GET" || req.url !== "/metrics") {
        res.writeHead(404, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      const memory = process.memoryUsage();
      const output = observability.render({
        cacheHits: cache.hits, cacheMisses: cache.misses, cacheEntries: cache.size, cacheBytes: cache.byteSize,
        queriesPending: queryPool?.pending ?? 0, memoryBytes: memory.rss, uptimeSeconds: process.uptime(),
        eventLoopP95Ms: eventLoop.percentile(95) / 1e6, eventLoopMaxMs: eventLoop.max / 1e6,
        ready: ready(),
        lastTickMs: Number(getMeta("last_tick_at")) || 0,
        heartbeatMs: Number(getMeta("sync_worker_heartbeat_at")) || 0,
        syncError: recentSyncError(),
      });
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" });
      res.end(output);
    })
    : undefined;
  metricsServer?.listen(metricsPort, process.env.METRICS_HOST ?? "0.0.0.0");
  // Behind the proxy, /readyz fails first and requests are still answered for
  // SHUTDOWN_DRAIN_MS, so the proxy moves new requests to the release taking
  // over before this one stops accepting them and finishes the rest.
  const drainMs = Number(process.env.SHUTDOWN_DRAIN_MS ?? 0);
  const shutdown = () => {
    if (draining) return;
    draining = true;
    const stop = () => {
      stopping = true;
      server.close(() => { void queryPool?.close(); });
      setTimeout(() => { server.closeAllConnections(); void queryPool?.close(); }, 10_000).unref();
    };
    if (drainMs > 0) setTimeout(stop, drainMs);
    else stop();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  server.on("close", () => {
    markets.stop();
    metricsServer?.close();
    clearInterval(trafficFlusher);
    flushTraffic();
    scoreStore.db.close();
    eventLoop.disable();
    recentLoop.disable();
    clearInterval(sampler);
    clearInterval(warmLists);
    clearInterval(settler);
    clearInterval(oddsWarmer);
    clearInterval(accountSync);
    clearInterval(googleSync);
    clearInterval(refresher);
    process.removeListener("SIGTERM", shutdown);
    process.removeListener("SIGINT", shutdown);
    void queryPool?.close();
  });
  server.listen(port, process.env.HOST ?? "0.0.0.0", () => log(`api listening on port ${port}`));
  return server;
}
