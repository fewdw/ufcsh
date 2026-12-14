import { applyVerifiedBonuses } from "./verified-bonuses.ts";
import { syncFightPay } from "./fight-pay.ts";
import { syncCrew } from "./event-crew.ts";
import { startPotentialMatchupSync } from "./potential-matchups.ts";
import { isFightDay, resultOverdue, LIVE_EVENT_INTERVAL, liveDetailDue, fightIsComplete, fightIsUnderway } from "./live-state.ts";
import { verifiedReplacementAnnouncement, verifiedReplacementIdentity } from "./replacement-announcements.ts";
import { db, getMeta, metaAgeMs, setMeta, touchMeta } from "./db.ts";
import { HttpRateLimitError } from "./http.ts";
import { FIGHT_WEEK_ODDS_MS, isTransientUpstream, outageReport, recordSyncError } from "./sync-status.ts";
export { isTransientUpstream };
import { daysBetween, firstLastName, log, normName, todayIso } from "./util.ts";
import {
  scrapeEventDetail,
  scrapeEventsList,
  scrapeFightDetail,
  scrapeFighterBirthDate,
  scrapeRosterPage,
  swapDetailCorners,
  UFCSTATS_REFUSED,
  type ScrapedEventDetail,
} from "./scrape/ufcstats.ts";
import { scrapeAthleteDirectoryPage, scrapeEventCard, scrapeEventSchedules, scrapeFighterImages, scrapeRankings } from "./scrape/ufccom.ts";
import { assignPerBout, assignPositions, assignRounds, assignSegments, boutsOffFeed, cardOrder, CARD_REFRESH_INTERVAL as CARD_INTERVAL, matchEventSchedule, sharesBout, upcomingSegmentTargets } from "./card-schedule.ts";
import {
  alignScrapedOdds,
  BoardMarkupError,
  findOddsEventPages,
  methodOddsForFight,
  fetchMeanMoneyline,
  rangeMiddle,
  postedProps,
  sportsbookPrices,
  resolveMeanPrices,
  scrapeEventMethodOdds,
  scrapeFighterOddsHistory,
  scrapeOdds,
  type BoardMatchup,
  type ScrapedMethodOdds,
} from "./scrape/odds.ts";
import { isSummaryAgeDisagreement, isUnsettledSourceIssue, validateFightActions } from "./action-stats.ts";
import { correctOfficialJudges } from "./verified-scorecard-corrections.ts";
import { cardChanges, catchweights, eventInfobox, eventSection, fetchArticleByTitle, fetchEventArticle, fetchFighterArticle, recordCatchweight, samePlace, weightMisses } from "./scrape/wikipedia.ts";
import { staleCareerRecords, syncCareerRecords } from "./career-records.ts";
import { syncVerdictScorecards } from "./verdict-import.ts";
import { syncUfcJudgeRounds } from "./ufc-judge-rounds.ts";
import { syncVerdictPicks } from "./verdict-picks.ts";
import { syncRecentPointDeductions, syncWikiPointDeductions } from "./point-deductions.ts";
import { syncVerdictLive, VERDICT_LIVE_MS } from "./verdict-live.ts";
import { syncRosterMoves, syncUfcSignings, syncUfcStatuses } from "./roster-moves.ts";
import { syncNews } from "./news.ts";
import { backfillRankingHistory, recordScrapedRankings } from "./ranking-history.ts";
import { fighterNamed } from "./fighter-identity.ts";
import { americanLine, impliedProbability } from "./fight-index.ts";
import { consistentMoneyline } from "./method-odds.ts";
import { decisionFromCards } from "./judge-scorecards.ts";
import { syncCancelledBouts } from "./cancelled-bouts.ts";
import { frozenAtBell, frozenNow } from "./odds-freeze.ts";
import { recordUnmatched, partnerFight, unmatchedBouts, type UnmatchedBout } from "./odds-unmatched.ts";
import { kalshiHistory, scrapeKalshiBouts, type KalshiBout } from "./scrape/kalshi.ts";
import { syncAntidopingTests } from "./antidoping.ts";
import { boutLines, boutProps, fightOddsBoard, fightOddsEvents, fightOddsOpeners, fightOddsProps, matchBout } from "./scrape/fightodds.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------------------
// events list

export async function syncEventsList(): Promise<void> {
  const events = await scrapeEventsList();
  const upsert = db.prepare(`
    INSERT INTO events (id, name, date, location) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, date = excluded.date, location = excluded.location
  `);
  for (const e of events) upsert.run(e.id, e.name, e.date, e.location);
  touchMeta("events_list_synced_at");
  setMeta(UFCSTATS_REFUSED, "");
  log(`events list synced (${events.length} events)`);
}

// ---------------------------------------------------------------------------
// event detail (fights)

function upsertFighterStub(id: string, name: string): void {
  if (!id || !name) return;
  db.prepare(
    `INSERT INTO fighters (id, name, norm_name) VALUES (?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
  ).run(id, name, normName(name));
}

/** fights.perf_bonus: 0 none, 1 Performance, 2 Knockout, 3 Submission of the Night. */
export const PERF_BONUS_CODE = { perf: 1, ko: 2, sub: 3 } as const;

/** A bout missing from the card this long after it was first missed, on a
 *  later read, is a cancellation rather than a page that briefly omitted it.
 *  Coming cards are read every ten minutes, a card on fight day every two. */
export const DROP_CONFIRM_MS = 5 * 60_000;
/** A card page that lost most of its pairings, by card: what it listed and
 *  when it was first seen. The same page for six hours of reads is a real
 *  revision; a truncated page rarely lasts that long. */
const SUSPECT_PAGE_MS = 6 * 60 * 60_000;
const suspectPages = new Map<string, { shape: string; since: number }>();

type Booked = { id: string; f1_id: string; f2_id: string; f1_name: string; f2_name: string; weight_class: string;
  f1_outcome: string | null; f2_outcome: string | null; detail_json: string | null };

/** Stored in one order, so the same pairing is one row whichever corner each had. */
function storeDrop(eventId: string, row: Booked, { confirmed = false, moved = false, at = Date.now(), source = null as string | null } = {}): void {
  if (row.f1_outcome != null || row.f2_outcome != null || !row.f1_id || !row.f2_id || row.f1_id === row.f2_id) return;
  const [a, b] = row.f1_id < row.f2_id ? [[row.f1_id, row.f1_name], [row.f2_id, row.f2_name]] : [[row.f2_id, row.f2_name], [row.f1_id, row.f1_name]];
  db.prepare(`INSERT INTO dropped_bouts (event_id, f1_id, f2_id, fight_id, weight_class, f1_name, f2_name, dropped_at, confirmed, moved, source_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id, f1_id, f2_id) DO UPDATE SET
      confirmed = max(confirmed, excluded.confirmed), moved = max(moved, excluded.moved), fight_id = excluded.fight_id`)
    .run(eventId, a[0], b[0], row.id, row.weight_class ?? "", a[1], b[1], at, confirmed ? 1 : 0, moved ? 1 : 0, source);
}

function deleteBout(id: string): void {
  db.prepare("DELETE FROM fights WHERE id = ?").run(id);
  db.prepare("DELETE FROM odds WHERE fight_id = ?").run(id);
  db.prepare("DELETE FROM method_odds WHERE fight_id = ?").run(id);
}

export function storeEventDetail(detail: ScrapedEventDetail): void {
  if (!detail.date || !detail.name) throw new Error("Incomplete event page; keeping the last good card");
  if (!detail.fights.length) {
    // A card announced before its bouts: note the read so it waits its turn
    // like any other, rather than being fetched again every tick.
    const stored = db.prepare("SELECT 1 FROM fights WHERE event_id = ? LIMIT 1").get(detail.id);
    if (stored) throw new Error("Incomplete event page; keeping the last good card");
    db.prepare("UPDATE events SET detail_fetched_at = ? WHERE id = ?").run(Date.now(), detail.id);
    return;
  }
  const complete =
    detail.fights.length > 0 && detail.fights.every((f) => f.f1.outcome !== null);
  // A finished card is read again every two minutes through fight day; only
  // the read that completes it, or one that changes a result, is news.
  let resultsChanged = false;

  db.exec("BEGIN IMMEDIATE");
  try {
    const wasComplete = (db.prepare("SELECT complete FROM events WHERE id = ?").get(detail.id) as { complete: number } | undefined)?.complete === 1;
    db.prepare(
      `UPDATE events SET name = COALESCE(NULLIF(?, ''), name), date = COALESCE(NULLIF(?, ''), date),
         location = COALESCE(NULLIF(?, ''), location), complete = ?, detail_fetched_at = ? WHERE id = ?`,
    ).run(detail.name, detail.date, detail.location, complete ? 1 : 0, Date.now(), detail.id);

    const currentIds = new Set(detail.fights.map((f) => f.id));
    const existing = db
      .prepare(`SELECT id, f1_id, f2_id, f1_name, f2_name, weight_class, f1_outcome, f2_outcome, detail_json,
        verdict_live_json, perf_bonus, fotn_bonus FROM fights WHERE event_id = ?`)
      .all(detail.id) as (Booked & { verdict_live_json: string | null; perf_bonus: number | null; fotn_bonus: number | null })[];
    const previous = new Map(existing.map(f => [f.id, f]));
    const blankAwards = !detail.fights.some(f => f.bonuses.perf || f.bonuses.fotn);
    if (existing.length !== currentIds.size || detail.fights.some(f => !previous.has(f.id))) {
      db.prepare("UPDATE events SET segments_fetched_at = NULL WHERE id = ?").run(detail.id);
    }
    resultsChanged = !wasComplete || detail.fights.some(f => {
      const old = previous.get(f.id);
      return !old || old.f1_outcome !== f.f1.outcome || old.f2_outcome !== f.f2.outcome;
    });
    // Pairings that fell through before they were fought, seen first hand.
    // One person is the same id or the same name (UFCStats corrects a
    // fighter's page id now and then), in either corner. A bout with a result
    // never fell through. Each drop waits for a later read to confirm it
    // (`DROP_CONFIRM_MS`), so a page that briefly omits bouts lists none.
    const now = Date.now();
    const samePerson = (id: string, name: string, side: { id: string; name: string }) => side.id === id || normName(side.name) === normName(name);
    const samePairing = (a: { f1_id: string; f1_name: string; f2_id: string; f2_name: string }, f: ScrapedEventDetail["fights"][number]) =>
      (samePerson(a.f1_id, a.f1_name, f.f1) && samePerson(a.f2_id, a.f2_name, f.f2))
      || (samePerson(a.f1_id, a.f1_name, f.f2) && samePerson(a.f2_id, a.f2_name, f.f1));
    // A bout decided or being fought is never dropped by a page that leaves it
    // out (or lists it again under a new id with no result yet): a partial
    // read, so it stays, with its result, stats and prices, unless one of its
    // fighters is in another bout on the page (`replaced`).
    const fought = (row: Booked & { verdict_live_json?: string | null }) =>
      row.f1_outcome != null || row.f2_outcome != null || fightIsUnderway(row);
    // A page that loses most of a full card's unfought pairings is usually a
    // bad read, not a wave of cancellations: its bouts are still read, but
    // nothing leaves the card until the same page has stood for
    // `SUSPECT_PAGE_MS`.
    const lost = existing.filter(row => !fought(row) && !detail.fights.some(f => samePairing(row, f)));
    let holdRemovals = false;
    const shape = detail.fights.map(f => [f.f1.id, f.f2.id].sort().join(":")).sort().join(",");
    const seen = suspectPages.get(detail.id);
    // The same page read again stays suspect until it has stood its time, even
    // though the bouts it added on the first read now make its losses a minority.
    if (lost.length && ((existing.length >= 4 && lost.length > existing.length / 2) || seen?.shape === shape)) {
      if (!seen || seen.shape !== shape) suspectPages.set(detail.id, { shape, since: now });
      holdRemovals = !seen || seen.shape !== shape || now - seen.since < SUSPECT_PAGE_MS;
      if (holdRemovals) log(`card ${detail.id}: page missing ${lost.length} of ${existing.length} pairings; keeping them until it stands for ${SUSPECT_PAGE_MS / 3_600_000} h`);
    } else suspectPages.delete(detail.id);

    // A different fighter of the same name in the same corner reads as no
    // change here (and on display): rare, and safer than a false cancellation.
    const recordDrop = (row: Booked) => {
      if (!wasComplete && !detail.fights.some(f => samePairing(row, f))) storeDrop(detail.id, row, { at: now });
    };
    /** Which way a stored booking's corners lie on a listed bout, by the same
     *  id-or-name rule: as they were, turned round, or another pairing. */
    const corners = (old: Booked, f: ScrapedEventDetail["fights"][number]) =>
      samePerson(old.f1_id, old.f1_name, f.f1) && samePerson(old.f2_id, old.f2_name, f.f2) ? "same"
        : samePerson(old.f1_id, old.f1_name, f.f2) && samePerson(old.f2_id, old.f2_name, f.f1) ? "turned" : "other";
    // UFCStats moves a bout to another card under the same id: the card it
    // left loses the booking (UFCStats' own word, so confirmed at once).
    const movedFrom = db.prepare(`SELECT f.id, f.event_id, f.f1_id, f.f2_id, f.f1_name, f.f2_name, f.weight_class, f.f1_outcome, f.f2_outcome,
      f.detail_json, e.complete, e.date FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ? AND f.event_id <> ?`);
    // No one fights twice on a card: a missing bout one of whose fighters is
    // in another bout on the page was replaced, however it was marked.
    const replaced = (row: Booked) => detail.fights.some(f => [f.f1, f.f2].some(side =>
      samePerson(row.f1_id, row.f1_name, side) || samePerson(row.f2_id, row.f2_name, side)));
    const keptFought: Booked[] = [];
    for (const row of existing) {
      if (currentIds.has(row.id)) continue;
      const relisted = detail.fights.find(f => samePairing(row, f));
      if (fought(row) && (relisted ? relisted.f1.outcome == null && relisted.f2.outcome == null : !replaced(row))) {
        keptFought.push(row);
        continue;
      }
      if (!relisted && holdRemovals) continue;
      // Re-created under a new id: a move recorded for the old id follows it.
      if (relisted) db.prepare("UPDATE dropped_bouts SET fight_id = ? WHERE fight_id = ? AND moved = 1").run(relisted.id, row.id);
      else recordDrop(row);
      deleteBout(row.id);
    }

    const upsert = db.prepare(`
      INSERT INTO fights (id, event_id, ord, weight_class, title_fight,
        f1_id, f2_id, f1_name, f2_name, f1_outcome, f2_outcome,
        method, method_details, round, time,
        f1_kd, f1_str, f1_td, f1_sub, f2_kd, f2_str, f2_td, f2_sub,
        perf_bonus, fotn_bonus)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        event_id = excluded.event_id, ord = excluded.ord, weight_class = excluded.weight_class,
        title_fight = excluded.title_fight,
        f1_id = excluded.f1_id, f2_id = excluded.f2_id,
        f1_name = excluded.f1_name, f2_name = excluded.f2_name,
        f1_outcome = excluded.f1_outcome, f2_outcome = excluded.f2_outcome,
        method = excluded.method, method_details = excluded.method_details,
        round = excluded.round, time = excluded.time,
        f1_kd = excluded.f1_kd, f1_str = excluded.f1_str, f1_td = excluded.f1_td, f1_sub = excluded.f1_sub,
        f2_kd = excluded.f2_kd, f2_str = excluded.f2_str, f2_td = excluded.f2_td, f2_sub = excluded.f2_sub,
        perf_bonus = excluded.perf_bonus, fotn_bonus = excluded.fotn_bonus
    `);

    // A pairing back on the card, under any bout id, is no longer dropped.
    for (const row of db.prepare("SELECT f1_id, f2_id, f1_name, f2_name FROM dropped_bouts WHERE event_id = ?").all(detail.id) as
      { f1_id: string; f2_id: string; f1_name: string; f2_name: string }[]) {
      if (detail.fights.some(f => samePairing(row, f))) {
        db.prepare("DELETE FROM dropped_bouts WHERE event_id = ? AND f1_id = ? AND f2_id = ?").run(detail.id, row.f1_id, row.f2_id);
      }
    }
    for (const f of detail.fights) {
      // The new id waits until it has the result the kept one already holds.
      if (f.f1.outcome == null && f.f2.outcome == null && keptFought.some(row => row.id !== f.id && samePairing(row, f))) continue;
      // A bout UFCStats moved here from another card under the same id is
      // reconciled like one already on this card: corners, stats and prices.
      const moved = previous.has(f.id) ? undefined
        : movedFrom.get(f.id, detail.id) as (Booked & { event_id: string; complete: number; date: string }) | undefined;
      const old: Booked | undefined = previous.get(f.id) ?? moved;
      // A briefly stale source page must not erase a result already published.
      if (old && fightIsComplete(old) && f.f1.outcome == null && f.f2.outcome == null) continue;
      const way = old ? corners(old, f) : "same";
      if (moved) {
        // A card filed again under a new id (within a day) is the same card,
        // not a move. Elsewhere the card it left loses the booking: moved,
        // when this is the same pairing; cancelled, when a corner changed.
        // Its place, length and referee were that card's.
        const refiled = Math.abs(daysBetween(moved.date, detail.date)) <= 1;
        if (!refiled && !moved.complete) storeDrop(moved.event_id, moved, { confirmed: true, moved: way !== "other", at: now });
        if (refiled && way === "other") recordDrop(moved);
        if (!refiled) db.prepare("UPDATE fights SET segment = NULL, card_pos = NULL, scheduled_rounds = NULL, referee_assigned = NULL WHERE id = ?").run(f.id);
      } else if (old && way === "other") {
        // A corner given a new opponent breaks up the old pairing.
        recordDrop(old);
      }
      if (way === "other") {
        // Same id, different pairing. Reinsert in this transaction to drop
        // the old tape, weigh-ins, live scores and all pairing-specific data.
        deleteBout(f.id);
        db.prepare("UPDATE events SET segments_fetched_at = NULL, bfo_checked_at = NULL, wiki_checked_at = NULL, wiki_info_checked_at = NULL WHERE id = ?").run(detail.id);
      } else if (old && (old.f1_id !== f.f1.id || old.f2_id !== f.f2.id)) {
        const row = db.prepare("SELECT markets_json FROM method_odds WHERE fight_id = ?").get(f.id) as { markets_json: string } | undefined;
        if (row) {
          try {
            const markets = JSON.parse(row.markets_json);
            if (markets.f1_id !== old.f1_id || markets.f2_id !== old.f2_id) throw new Error("changed identity");
            db.prepare("UPDATE method_odds SET markets_json = ? WHERE fight_id = ?").run(JSON.stringify(way === "turned"
              ? { ...markets, f1: markets.f2, f2: markets.f1, f1_id: f.f1.id, f2_id: f.f2.id } : { ...markets, f1_id: f.f1.id, f2_id: f.f2.id }), f.id);
          } catch {
            db.prepare("DELETE FROM method_odds WHERE fight_id = ?").run(f.id);
          }
        }
        db.prepare("UPDATE events SET bfo_checked_at = NULL WHERE id = ?").run(detail.id);
      }
      if (old && way === "turned" && old.f1_id !== old.f2_id) {
        // The stored stats are turned round rather than dropped, so a bout that
        // just ended keeps its numbers while the source is still settling them.
        // A cleared fetch time has them read again straight away.
        let swapped: string | null = null;
        try { swapped = old.detail_json ? JSON.stringify(swapDetailCorners(JSON.parse(old.detail_json))) : null; } catch { /* refetch */ }
        db.prepare(`UPDATE fights SET detail_json = ?, detail_fetched_at = NULL,
          f1_weight_miss = f2_weight_miss, f2_weight_miss = f1_weight_miss,
          f1_replaced = f2_replaced, f2_replaced = f1_replaced, f1_replaced_id = f2_replaced_id, f2_replaced_id = f1_replaced_id,
          f1_short_notice = f2_short_notice, f2_short_notice = f1_short_notice, f1_notice = f2_notice, f2_notice = f1_notice WHERE id = ?`).run(swapped, f.id);
        db.prepare(`UPDATE odds SET f1_open = f2_open, f2_open = f1_open,
          f1_close = f2_close, f2_close = f1_close, f1_history = f2_history, f2_history = f1_history
          WHERE fight_id = ?`).run(f.id);
      }
      // A cached page from before the awards were announced must not
      // erase them. Never carry them across a replacement or changed result.
      const saved = blankAwards && way !== "other" ? previous.get(f.id) : undefined;
      const keep = saved && saved.f1_outcome === (way === "turned" ? f.f2 : f.f1).outcome
        && saved.f2_outcome === (way === "turned" ? f.f1 : f.f2).outcome;
      upsertFighterStub(f.f1.id, f.f1.name);
      upsertFighterStub(f.f2.id, f.f2.name);
      upsert.run(
        f.id, detail.id, f.ord, f.weightClass, f.titleFight ? 1 : 0,
        f.f1.id, f.f2.id, f.f1.name, f.f2.name, f.f1.outcome, f.f2.outcome,
        decisionFromCards(f.method, f.f1.outcome, storedJudges(way === "other" ? null : old?.detail_json)), f.methodDetails, f.round, f.time,
        f.f1.kd, f.f1.str, f.f1.td, f.f1.sub, f.f2.kd, f.f2.str, f.f2.td, f.f2.sub,
        f.bonuses.perf ? PERF_BONUS_CODE[f.bonuses.perfKind ?? "perf"] : keep ? saved.perf_bonus ?? 0 : 0,
        f.bonuses.fotn ? 1 : keep ? saved.fotn_bonus ?? 0 : 0,
      );
      // A finished fight's ufcstats page never changes again, but our cached copy
      // may predate the result — drop it so the detail refetch picks up final stats.
      if (f.f1.outcome !== null) {
        db.prepare(
          "UPDATE fights SET detail_json = NULL, detail_fetched_at = NULL WHERE id = ? AND detail_json LIKE '%\"future\"%'",
        ).run(f.id);
      }
    }
    db.prepare(`UPDATE events SET complete = NOT EXISTS (
      SELECT 1 FROM fights WHERE event_id = ? AND f1_outcome IS NULL AND f2_outcome IS NULL
    ) WHERE id = ?`).run(detail.id, detail.id);
    if (complete) applyVerifiedBonuses(detail.date);
    // A drop still missing from a later read is a cancellation.
    db.prepare("UPDATE dropped_bouts SET confirmed = 1 WHERE event_id = ? AND confirmed = 0 AND dropped_at <= ?").run(detail.id, now - DROP_CONFIRM_MS);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  if (complete && resultsChanged) {
    setMeta("roster_stale", "1"); // records changed -> refresh roster soon
    staleCareerRecords(detail.fights.flatMap((fight) => [fight.f1.id, fight.f2.id]));
  }
}

const eventSyncs = new Map<string, Promise<void>>();
export async function syncEventDetail(eventId: string): Promise<void> {
  const running = eventSyncs.get(eventId);
  if (running) return running;
  const date = (db.prepare("SELECT date FROM events WHERE id = ?").get(eventId) as { date: string } | undefined)?.date;
  const work = scrapeEventDetail(eventId, date && isFightDay(date) ? { timeoutMs: 10_000, retries: 0 } : undefined).then(storeEventDetail).finally(() => eventSyncs.delete(eventId));
  eventSyncs.set(eventId, work);
  return work;
}

// ---------------------------------------------------------------------------
// card schedule. UFCStats dates a card but never times it, and never says
// which bouts are on the main card. ufc.com carries both: one index page holds
// every announced card's segment start times, and an event page groups its
// bouts into those segments.

/**
 * Times and slugs for the cards still ahead of us, from the first page of the
 * index. Cheap enough to run often, which is what a card being fought needs.
 */
export async function syncEventSchedules(): Promise<void> {
  const schedules = await scrapeEventSchedules();
  if (!schedules.length) throw new Error("ufc.com events index carried no schedules; keeping the last good times");
  const events = db.prepare("SELECT id, name, date FROM events WHERE complete = 0 AND date >= date('now', '-2 day')")
    .all() as { id: string; name: string; date: string }[];
  const timed = storeSchedules(events, schedules);
  touchMeta("event_schedules_synced_at");
  log(`event schedules synced (${timed}/${events.length} announced cards timed)`);
}

function storeSchedules(events: { id: string; name: string; date: string }[], schedules: Awaited<ReturnType<typeof scrapeEventSchedules>>): number {
  const update = db.prepare(`UPDATE events SET ufc_slug = ?, main_card_at = ?, prelims_at = ?,
    early_prelims_at = ?, schedule_fetched_at = ? WHERE id = ?`);
  let timed = 0;
  // A page belongs to one card; one already taken can't be another's.
  const taken = db.prepare("SELECT 1 FROM events WHERE ufc_slug = ? AND id != ?");
  for (const event of events) {
    const schedule = matchEventSchedule(event, schedules);
    if (!schedule || taken.get(schedule.slug, event.id)) continue;
    update.run(schedule.slug, schedule.mainCardAt, schedule.prelimsAt, schedule.earlyPrelimsAt, Date.now(), event.id);
    timed++;
  }
  return timed;
}

/** Apply newly checked identities and notice without waiting for an unchanged
 * archive article to be read again. Only already flagged replacement slots
 * qualify; a report must not create a replacement on an unrelated bout. */
export function applyVerifiedReplacementNotices(): number {
  const rows = db.prepare(`SELECT f.id, e.date, f.weight_class,
    f.f1_name, f.f1_replaced, f.f1_replaced_id, f.f1_notice, f.f1_short_notice,
    f.f2_name, f.f2_replaced, f.f2_replaced_id, f.f2_notice, f.f2_short_notice
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE f.f1_replaced IS NOT NULL OR f.f2_replaced IS NOT NULL`).all() as
    { id: string; date: string; weight_class: string;
      f1_name: string; f1_replaced: string | null; f1_replaced_id: string | null; f1_notice: string | null; f1_short_notice: number | null;
      f2_name: string; f2_replaced: string | null; f2_replaced_id: string | null; f2_notice: string | null; f2_short_notice: number | null }[];
  let applied = 0;
  for (const row of rows) for (const side of ["f1", "f2"] as const) {
    const previous = row[`${side}_replaced`];
    if (previous == null) continue;
    const identity = verifiedReplacementIdentity(row[`${side}_name`], row.date);
    const replaced = identity ?? previous;
    if (!replaced || [row.f1_name, row.f2_name].some(name => normName(name) === normName(replaced))) continue;
    const corrected = identity != null && normName(previous) !== normName(identity);
    const checkedNotice = verifiedReplacementAnnouncement(row[`${side}_name`], replaced, row.date);
    // Notice from a different, incorrect pairing must never follow the correction.
    const notice = corrected ? checkedNotice : row[`${side}_notice`] ?? checkedNotice;
    const replacedId = identity && (corrected || !row[`${side}_replaced_id`])
      ? fighterNamed(identity, row.weight_class, row.date) || null : row[`${side}_replaced_id`];
    const shortNotice = corrected && previous ? null : row[`${side}_short_notice`];
    if (replaced === previous && replacedId === row[`${side}_replaced_id`]
      && notice === row[`${side}_notice`] && shortNotice === row[`${side}_short_notice`]) continue;
    db.prepare(`UPDATE fights SET ${side}_replaced = ?, ${side}_replaced_id = ?,
      ${side}_notice = ?, ${side}_short_notice = ? WHERE id = ?`).run(replaced, replacedId, notice, shortNotice, row.id);
    applied++;
  }
  if (applied) log(`replacement evidence: ${applied} updated from checked reports`);
  return applied;
}

/**
 * The same, for the archive. A past card's segments never change once it has
 * been fought, so this walks the index backwards a few pages per tick until
 * every event we hold has been offered a slug, and then stops asking. A few
 * cards have no ufc.com page at all: a full lap that times nothing rests the
 * walk for 30 days instead of circling the index forever.
 */
const ARCHIVE_PAGES_PER_TICK = 8;
export async function syncScheduleArchive(): Promise<void> {
  const remaining = db.prepare(`SELECT COUNT(*) AS c FROM events
    WHERE ufc_slug IS NULL AND date < date('now') AND date >= '2011-01-01'`).get() as { c: number };
  if (!remaining.c) { setMeta("schedule_archive_done", "1"); return; }
  if (metaAgeMs("schedule_archive_rested_at") < 30 * 86_400_000) return;
  const start = Number(getMeta("schedule_archive_page") ?? "1");
  const events = db.prepare("SELECT id, name, date FROM events WHERE ufc_slug IS NULL AND date >= '2011-01-01'")
    .all() as { id: string; name: string; date: string }[];
  let timed = 0;
  let page = start;
  for (; page < start + ARCHIVE_PAGES_PER_TICK; page++) {
    const schedules = await scrapeEventSchedules(page);
    // The listing has run out: start again from the front next time, so a
    // newly added old event still finds its page.
    if (!schedules.length) { page = 0; break; }
    timed += storeSchedules(events, schedules);
  }
  const lap = Number(getMeta("schedule_archive_lap_timed") ?? "0") + timed;
  if (page === 0) {
    if (!lap) { touchMeta("schedule_archive_rested_at"); log(`schedule archive: a full lap timed nothing; resting 30 days (${remaining.c} cards have no ufc.com page)`); }
    setMeta("schedule_archive_lap_timed", "0");
  } else setMeta("schedule_archive_lap_timed", String(lap));
  setMeta("schedule_archive_page", String(page));
  log(`schedule archive: ${timed} cards timed from pages ${start}-${page}, ${remaining.c - timed} still without one`);
}

/** A coming card is normally read from UFCStats every ten minutes. Unread for
 *  this long (it refuses us, or is down), its cancellations come from
 *  ufc.com's feed, until UFCStats answers: a bout it still lists comes back. */
const CARD_UNREAD_MS = 6 * HOUR;
/** When each bout was first missing from its card's feed, by fight id. */
const offFeed = new Map<string, number>();

function dropBoutsOffFeed(eventId: string, slug: string, feed: { f1: string; f2: string }[] | null, now: number): void {
  const event = db.prepare("SELECT date, complete, detail_fetched_at FROM events WHERE id = ?").get(eventId) as
    { date: string; complete: number; detail_fetched_at: number | null };
  const fights = db.prepare(`SELECT id, f1_id, f2_id, f1_name, f2_name, weight_class, f1_outcome, f2_outcome, detail_json, verdict_live_json
    FROM fights WHERE event_id = ?`).all(eventId) as (Booked & { verdict_live_json: string | null })[];
  const unread = !event.complete && event.date >= todayIso() && event.detail_fetched_at != null && now - event.detail_fetched_at >= CARD_UNREAD_MS;
  const missing = new Set(feed && unread ? boutsOffFeed(fights, feed)
    .filter(row => row.f1_outcome == null && row.f2_outcome == null && !fightIsUnderway(row)) : []);
  for (const row of fights) {
    if (!missing.has(row)) { offFeed.delete(row.id); continue; }
    const since = offFeed.get(row.id);
    if (since == null) { offFeed.set(row.id, now); continue; }
    if (now - since < DROP_CONFIRM_MS) continue;
    db.exec("SAVEPOINT off_feed");
    try {
      storeDrop(eventId, row, { confirmed: true, at: since, source: `https://www.ufc.com/event/${slug}` });
      deleteBout(row.id);
      db.exec("RELEASE off_feed");
    } catch (err) {
      db.exec("ROLLBACK TO off_feed; RELEASE off_feed");
      throw err;
    }
    offFeed.delete(row.id);
    log(`card ${eventId}: ${row.f1_name} vs. ${row.f2_name} is off ufc.com's card, and UFCStats can't be read; removed`);
  }
}

export async function syncEventSegments(eventId: string, now = Date.now()): Promise<void> {
  const event = db.prepare("SELECT ufc_slug, location FROM events WHERE id = ?").get(eventId) as { ufc_slug: string | null; location: string } | undefined;
  if (!event?.ufc_slug) return;
  const card = await scrapeEventCard(event.ufc_slug);
  const feedJob = `card_feed ${event.ufc_slug}`;
  if (card.feedError) {
    if (outageReport(feedJob, card.feedError)) recordSyncError(feedJob, card.feedError);
    log(`card feed unavailable for ${event.ufc_slug}; using its event page: ${card.feedError}`);
  } else if (card.info) outageReport(feedJob, null, Date.now(), true);
  const fights = db.prepare("SELECT id, ord, f1_name, f2_name, segment, card_pos FROM fights WHERE event_id = ?")
    .all(eventId) as { id: string; ord: number; f1_name: string; f2_name: string; segment: string | null; card_pos: number | null }[];
  // The archive index has paired pages with the wrong dates before. A page
  // whose card shares no bout with ours is another event's: forget it and
  // everything read from it, so the next archive pass offers the right one.
  if (fights.length && card.segments.length && !sharesBout(fights, card.segments) && !sharesBout(fights, card.feedSegments)) {
    forgetUfcPage(eventId);
    log(`card segments: ${event.ufc_slug} is another event's page; forgotten`);
    return;
  }
  // ufc.com has linked pages to another event's feed (UFC 239's under the
  // Minneapolis card). A feed that shares no bout with ours says nothing
  // about this card.
  const foreign = Boolean(card.info && (!samePlace(card.info.city, event.location.split(",")[0])
    || (card.info.bouts.length && fights.length && !sharesBout(fights, card.info.bouts))));
  // The feed places a late addition days before the cached page lists it.
  const bouts = !foreign && card.feedSegments.length ? card.feedSegments : card.segments;
  // ufc.com lists a card's bouts weeks before it splits them: the feed answers
  // for the card with no section on any bout, and the page has no section
  // blocks. That is a good read with nothing to place, not a failure, and the
  // feed's rounds, venue and officials still count. Unplaced bouts stay in
  // Admin → Bugs. A page with no feed at all is a read that failed, unless
  // nothing on the card was ever placed: a newly announced card's page lists
  // no bouts for a while after other sources do, and there is nothing to keep.
  const unsplit = fights.length > 0 && !bouts.length;
  const placed = fights.some(fight => fight.segment !== null || fight.card_pos !== null);
  if (unsplit && !card.info && placed) throw new Error(`ufc.com ${event.ufc_slug} carried no card sections; keeping the last good placements`);
  const segments = assignSegments(fights, bouts);
  if (!unsplit) {
    const update = db.prepare("UPDATE fights SET segment = ? WHERE id = ?");
    // A bout no longer identified by the source has no confirmed section.
    // Clear old positional guesses and assignments from a changed booking.
    for (const fight of fights) update.run(segments.get(fight.id) ?? null, fight.id);
    // A bout ufc.com no longer names loses its place, as a moved bout must.
    const positions = assignPositions(fights, bouts);
    const setPosition = db.prepare("UPDATE fights SET card_pos = ? WHERE id = ?");
    for (const fight of fights) setPosition.run(positions.get(fight.id) ?? null, fight.id);
  }
  // A bout the feed no longer identifies loses its length: a booking that
  // changed or a bout that moved must not keep a stale number.
  let booked = 0;
  if (card.rounds && !foreign) {
    const rounds = assignRounds(fights, card.rounds);
    const setRounds = db.prepare("UPDATE fights SET scheduled_rounds = ? WHERE id = ?");
    for (const fight of fights) setRounds.run(rounds.get(fight.id) ?? null, fight.id);
    booked = rounds.size;
  }
  if (foreign) {
    db.prepare(`UPDATE events SET ufc_event_id = NULL, venue_id = NULL, venue_name = NULL, venue_city = NULL,
      venue_state = NULL, venue_country = NULL, venue_tz = NULL, broadcast_json = NULL WHERE id = ?`).run(eventId);
    db.prepare("UPDATE fights SET referee_assigned = NULL, scheduled_rounds = NULL WHERE event_id = ?").run(eventId);
    log(`card segments: ${event.ufc_slug} links to another event's feed; its venue and officials are ignored`);
  } else if (card.info) {
    const info = card.info;
    db.prepare(`UPDATE events SET ufc_event_id = ?, venue_id = ?, venue_name = ?, venue_city = ?, venue_state = ?,
      venue_country = ?, venue_tz = ?, broadcast_json = ? WHERE id = ?`)
      .run(info.eventId, info.venueId, info.venue, info.city, info.state, info.country, info.timeZone,
        Object.keys(info.broadcasters).length ? JSON.stringify(info.broadcasters) : null, eventId);
    // Only a bout still to be fought takes the feed's referee: once it has
    // happened, the official result page is the record of who was in there.
    const referees = assignPerBout(fights, info.referees.map((entry) => ({ ...entry, value: entry.referee })));
    const setReferee = db.prepare("UPDATE fights SET referee_assigned = ? WHERE id = ?");
    for (const fight of fights) setReferee.run(referees.get(fight.id) ?? null, fight.id);
  }
  // A page read can succeed while its optional feed fails. Keep the feed's
  // previous check time so archive metadata backfill can still retry it.
  db.prepare(`UPDATE events SET segments_fetched_at = ?,
    venue_checked_at = CASE WHEN ? THEN venue_checked_at ELSE ? END WHERE id = ?`)
    .run(Date.now(), card.feedError ? 1 : 0, Date.now(), eventId);
  dropBoutsOffFeed(eventId, event.ufc_slug, card.feedWhole && !foreign ? card.feedSegments : null, now);
  log(`card segments synced for ${event.ufc_slug} (${segments.size}/${fights.length} bouts placed, ${booked} with booked rounds${card.info?.venue ? `, ${card.info.venue}` : ""})`);
}

/** Upcoming cards are independent of the archive budget and run before slow
 * roster/archive backfills. Re-read after detail imports invalidate a booking. */
export async function syncUpcomingCardSections(now = Date.now()): Promise<void> {
  const events = db.prepare(`SELECT id, name, date, complete, segments_fetched_at FROM events
    WHERE complete = 0 AND ufc_slug IS NOT NULL`).all() as
    { id: string; name: string; date: string; complete: number; segments_fetched_at: number | null }[];
  for (const event of upcomingSegmentTargets(events, now)) {
    await guarded(`card_segments ${event.name}`, () => syncEventSegments(event.id));
  }
}

export function forgetUfcPage(eventId: string): void {
  db.prepare(`UPDATE events SET ufc_slug = NULL, main_card_at = NULL, prelims_at = NULL, early_prelims_at = NULL,
    schedule_fetched_at = NULL, segments_fetched_at = NULL, ufc_event_id = NULL, venue_id = NULL, venue_name = NULL,
    venue_city = NULL, venue_state = NULL, venue_country = NULL, venue_tz = NULL, broadcast_json = NULL,
    venue_checked_at = NULL WHERE id = ?`).run(eventId);
  db.prepare("UPDATE fights SET segment = NULL, card_pos = NULL, scheduled_rounds = NULL, referee_assigned = NULL WHERE event_id = ?").run(eventId);
  setMeta("schedule_archive_done", "0");
}

let venueArchiveRunning = false;

/** Venue, broadcasters and referees for cards read before the feed was, a
 * few per pass, newest first. Each costs the same requests as a segment read. */
export async function syncVenueArchive(limit = 8): Promise<void> {
  if (venueArchiveRunning) return;
  venueArchiveRunning = true;
  try {
    const events = db.prepare(`SELECT id, name FROM events WHERE ufc_slug IS NOT NULL AND venue_checked_at IS NULL
      AND segments_fetched_at IS NOT NULL ORDER BY date DESC LIMIT ?`).all(limit) as { id: string; name: string }[];
    for (const event of events) {
      try { await syncEventSegments(event.id); }
      catch (err) {
        // A page that no longer lists its bouts is marked read so the pass moves on.
        log(`venue archive failed [${event.name}]:`, String(err));
        db.prepare("UPDATE events SET venue_checked_at = ? WHERE id = ?").run(Date.now(), event.id);
      }
    }
  } finally { venueArchiveRunning = false; }
}

let wikiInfoRunning = false;

/** The venue name as it was that night, attendance, gate, replacements and
 * short notice from each card's Wikipedia article. Completed cards are read
 * once; cards in the next six weeks are re-read twice a day while the article
 * is still being written, and every two hours in fight week, when late
 * replacements happen. */
export async function syncEventWikiInfo(limit = 20): Promise<void> {
  if (wikiInfoRunning) return;
  wikiInfoRunning = true;
  try {
    const store = db.prepare(`UPDATE events SET wiki_title = ?, wiki_venue = ?, wiki_city = ?,
      attendance = ?, gate = ?, wiki_info_checked_at = ? WHERE id = ?`);
    const upcoming = db.prepare(`SELECT id, name, date, location, wiki_title FROM events WHERE complete = 0
      AND date >= date('now', '-1 day') AND date <= date('now', '+42 days')
      AND (wiki_info_checked_at IS NULL OR wiki_info_checked_at < CASE WHEN date <= date('now', '+7 days') THEN ?2 ELSE ?1 END)
      ORDER BY date ASC LIMIT 6`)
      .all(Date.now() - 12 * HOUR, Date.now() - 2 * HOUR) as { id: string; name: string; date: string; location: string; wiki_title: string | null }[];
    const archive = db.prepare(`SELECT id, name, date, location, wiki_title FROM events WHERE complete = 1 AND wiki_title IS NOT NULL
      AND wiki_info_checked_at IS NULL ORDER BY date DESC LIMIT ?`).all(limit) as typeof upcoming;
    const fightsOf = db.prepare("SELECT id, f1_name, f2_name, weight_class FROM fights WHERE event_id = ? ORDER BY ord");
    const storeChanges = db.prepare(`UPDATE fights SET f1_replaced = ?, f2_replaced = ?, f1_replaced_id = ?, f2_replaced_id = ?,
      f1_short_notice = ?, f2_short_notice = ?, f1_notice = ?, f2_notice = ? WHERE id = ?`);
    const storeCancelled = db.prepare("UPDATE events SET cancelled_json = ? WHERE id = ?");
    let read = 0;
    for (const event of [...upcoming, ...archive]) {
      try {
        let title = event.wiki_title;
        let wikitext: string | null = null;
        // A season page holds several cards; only this card's section counts.
        if (title) {
          const article = await fetchArticleByTitle(title);
          wikitext = article && eventSection(article, event.date);
          // A stored title from before the place check may be a same-day card elsewhere.
          if (wikitext && !samePlace(eventInfobox(wikitext).city, event.location)) wikitext = null;
        }
        const fights = fightsOf.all(event.id) as { id: string; f1_name: string; f2_name: string; weight_class: string }[];
        if (!wikitext) {
          const names = fights.flatMap((f) => [f.f1_name, f.f2_name]);
          const article = await fetchEventArticle(event.name, event.date, names, event.location);
          title = article?.title ?? null;
          wikitext = article?.wikitext ?? null;
        }
        const infobox = wikitext ? eventInfobox(wikitext) : { venue: null, city: null, attendance: null, gate: null };
        const { changes, cancelled } = wikitext ? cardChanges(wikitext, fights.map((f) => [f.f1_name, f.f2_name])) : { changes: [], cancelled: [] };
        const change = (name: string) => changes.find((entry) => entry.name === name);
        const division = (written: string | null) => written ? written.replace(/\b\w/g, (c) => c.toUpperCase()).replace("'S", "'s") : "";
        const linkedCancelled = cancelled.map((bout) => ({
          ...bout,
          division: division(bout.division) || null,
          f1_id: fighterNamed(bout.f1, division(bout.division), event.date) || null,
          f2_id: fighterNamed(bout.f2, division(bout.division), event.date) || null,
        }));
        db.exec("BEGIN IMMEDIATE");
        try {
          store.run(title, infobox.venue, infobox.city, infobox.attendance, infobox.gate, Date.now(), event.id);
          for (const fight of fights) {
            const [a, b] = [change(fight.f1_name), change(fight.f2_name)];
            const replacedId = (entry: typeof a) => entry?.replaced ? fighterNamed(entry.replaced, fight.weight_class, event.date) || null : null;
            storeChanges.run(a?.replaced ?? null, b?.replaced ?? null, replacedId(a), replacedId(b),
              a?.shortNotice ? 1 : null, b?.shortNotice ? 1 : null, a?.notice ?? null, b?.notice ?? null, fight.id);
          }
          storeCancelled.run(linkedCancelled.length ? JSON.stringify(linkedCancelled) : null, event.id);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        read++;
      } catch (err) {
        log(`event article failed [${event.name}]:`, String(err));
      }
    }
    if (read) log(`event articles: ${read} read`);
  } finally { wikiInfoRunning = false; }
}

// ---------------------------------------------------------------------------
// roster

export async function syncRoster(): Promise<void> {
  const upsert = db.prepare(`
    INSERT INTO fighters (id, name, norm_name, nickname, height, weight, reach, stance, wins, losses, draws, belt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name, norm_name = excluded.norm_name, nickname = excluded.nickname,
      -- A blank on UFCStats keeps the height or reach ufc.com gave (roster-moves.ts).
      height = CASE WHEN excluded.height IN ('', '--') THEN fighters.height ELSE excluded.height END,
      weight = excluded.weight,
      reach = CASE WHEN excluded.reach IN ('', '--') THEN fighters.reach ELSE excluded.reach END,
      stance = excluded.stance, wins = excluded.wins, losses = excluded.losses,
      draws = excluded.draws, belt = excluded.belt
  `);
  let total = 0;
  for (const char of "abcdefghijklmnopqrstuvwxyz") {
    const fighters = await scrapeRosterPage(char);
    for (const f of fighters) {
      upsert.run(
        f.id, f.name, normName(f.name), f.nickname, f.height, f.weight, f.reach,
        f.stance, f.wins, f.losses, f.draws, f.belt ? 1 : 0,
      );
    }
    total += fighters.length;
  }
  if (!total) throw new Error("roster scrape returned nothing");
  touchMeta("roster_synced_at");
  setMeta("roster_stale", "0");
  log(`roster synced (${total} fighters)`);
}

export async function syncFighterBirthDate(fighterId: string): Promise<void> {
  const birthDate = await scrapeFighterBirthDate(fighterId);
  db.prepare("UPDATE fighters SET birth_date = COALESCE(NULLIF(?, ''), birth_date), birth_fetched_at = ? WHERE id = ?")
    .run(birthDate, Date.now(), fighterId);
}

let birthDatesRunning = false;

/** Birth dates, harvested in the background from UFCStats fighter pages:
 * ranked and booked fighters first, then by UFC bout count. A page with no DOB
 * is retried after 90 days. */
export async function syncBirthDates(limit: number): Promise<void> {
  if (birthDatesRunning) return;
  birthDatesRunning = true;
  try {
    const targets = db.prepare(`
      SELECT fr.id, fr.name, MIN(p.pri) AS pri, COUNT(*) AS bouts
      FROM fighters fr
      JOIN (
        SELECT fighter_id AS id, 0 AS pri FROM rankings WHERE fighter_id != ''
        UNION ALL
        SELECT f.f1_id, 1 FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now')
        UNION ALL
        SELECT f.f2_id, 1 FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now')
        UNION ALL
        SELECT f1_id, 2 FROM fights
        UNION ALL
        SELECT f2_id, 2 FROM fights
      ) p ON p.id = fr.id
      WHERE fr.birth_fetched_at IS NULL
         OR (fr.birth_date = '' AND fr.birth_fetched_at < ?)
      GROUP BY fr.id
      ORDER BY pri ASC, bouts DESC
      LIMIT ?
    `).all(Date.now() - 90 * DAY, limit) as { id: string; name: string }[];
    if (!targets.length) return;
    let stored = 0;
    for (const fighter of targets) {
      try {
        await syncFighterBirthDate(fighter.id);
        stored += 1;
      } catch (err) {
        if (err instanceof HttpRateLimitError) throw err;
        log(`birth date for ${fighter.name} failed:`, String(err));
      }
    }
    const remaining = (db.prepare("SELECT COUNT(*) AS c FROM fighters WHERE birth_fetched_at IS NULL").get() as { c: number }).c;
    log(`birth dates: ${stored}/${targets.length} fetched, ${remaining} fighters still unchecked`);
  } finally {
    birthDatesRunning = false;
  }
}

// ---------------------------------------------------------------------------
// rankings

function resolveFighterId(name: string): string {
  let rows = db
    .prepare("SELECT id FROM fighters WHERE norm_name = ?")
    .all(normName(name)) as { id: string }[];

  // ufc.com sometimes embeds a nickname ("Michael Venom Page"); fall back to
  // first + last name, but only when that resolves to a single fighter.
  if (rows.length === 0) {
    const short = firstLastName(name);
    const [first, last] = short.split(" ");
    if (first && last) {
      const candidates = (
        db
          .prepare("SELECT id, norm_name FROM fighters WHERE norm_name LIKE ? AND norm_name LIKE ?")
          .all(`${first}%`, `%${last}`) as { id: string; norm_name: string }[]
      ).filter((c) => firstLastName(c.norm_name) === short);
      if (candidates.length === 1) return candidates[0].id;
    }
    return "";
  }

  if (rows.length === 1) return rows[0].id;
  // Same name shared by multiple fighters — pick the one who fought most recently.
  const best = db
    .prepare(
      `SELECT fr.id, MAX(e.date) AS last FROM fighters fr
       LEFT JOIN fights f ON f.f1_id = fr.id OR f.f2_id = fr.id
       LEFT JOIN events e ON e.id = f.event_id
       WHERE fr.norm_name = ? GROUP BY fr.id ORDER BY last DESC NULLS LAST LIMIT 1`,
    )
    .get(normName(name)) as { id: string } | undefined;
  return best?.id ?? rows[0].id;
}

export async function syncRankings(): Promise<void> {
  const rankings = await scrapeRankings();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DELETE FROM rankings");
    const insert = db.prepare(
      `INSERT INTO rankings
        (ranking_type, division, weight_limit, div_pos, rank, fighter_name, fighter_id, rank_change)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const rankingType of ["meta", "media"] as const) {
      for (const division of rankings[rankingType]) {
        division.entries.forEach((entry, i) => {
          insert.run(
            rankingType,
            division.division,
            division.weightLimit,
            i,
            entry.rank,
            entry.name,
            resolveFighterId(entry.name),
            entry.rankChange,
          );
        });
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  recordScrapedRankings(rankings);
  touchMeta("rankings_synced_at");
  setMeta("last_sync_error", "");
  log(`rankings synced (Meta ${rankings.meta.length} divisions, Media ${rankings.media.length})`);
}

// ---------------------------------------------------------------------------
// fight details

const fightSyncs = new Map<string, Promise<void>>();
export async function syncFightDetail(fightId: string): Promise<void> {
  const running = fightSyncs.get(fightId);
  if (running) return running;
  const work = storeFightDetail(fightId).finally(() => fightSyncs.delete(fightId));
  fightSyncs.set(fightId, work);
  return work;
}

/** A card read this recently is already as current as another read would make it. */
const SUMMARY_RECHECK_GAP_MS = 60_000;

/**
 * Re-read the card a bout sits on so its summary row is no older than the fight
 * page just scraped. Returns the bout's refreshed row, or null when the card
 * came back with the corners the other way round — the scraped detail was
 * mapped onto the old order, so it must be dropped rather than stored.
 */
async function refreshEventSummary(fightId: string, row: Record<string, string>): Promise<Record<string, string> | null> {
  const event = db.prepare(`SELECT e.id, e.detail_fetched_at FROM events e JOIN fights f ON f.event_id = e.id WHERE f.id = ?`)
    .get(fightId) as { id: string; detail_fetched_at: number | null } | undefined;
  if (!event) return row;
  if (event.detail_fetched_at && Date.now() - event.detail_fetched_at < SUMMARY_RECHECK_GAP_MS) return row;
  try {
    await syncEventDetail(event.id);
  } catch (err) {
    // The card is unreadable right now; judge the detail against what we have.
    log(`event summary recheck for ${fightId} failed:`, String(err));
    return row;
  }
  const refreshed = db
    .prepare("SELECT f1_id, f2_id, f1_str, f2_str, f1_td, f2_td, f1_kd, f2_kd, f1_sub, f2_sub, f1_outcome, f2_outcome, round FROM fights WHERE id = ?")
    .get(fightId) as Record<string, string> | undefined;
  if (!refreshed) return null;
  return refreshed.f1_id === row.f1_id && refreshed.f2_id === row.f2_id ? refreshed : null;
}

/** A source that is mid-update or briefly unreachable rather than wrong.
 *  Logged, retried by the next pass, and kept out of the sync errors. */
export class SourceCatchingUp extends Error {}

/** A transient failure from a source that answered within `graceMs` (its
 *  success stamp `readKey`) is waited out; one that outlasts it is news. */
function waitOut(name: string, readKey: string, graceMs: number, err: unknown): never {
  if (isTransientUpstream(err) && metaAgeMs(readKey) < graceMs) throw new SourceCatchingUp(`${name}: ${String(err)}`);
  throw err;
}

const fightOnFightDay = (fightId: string) =>
  isFightDay((db.prepare("SELECT e.date FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id = ?").get(fightId) as { date: string } | undefined)?.date ?? "");

async function storeFightDetail(fightId: string): Promise<void> {
  // The detail page has its own fighter order; pass ours so the scraper can map
  // every stat table onto our f1/f2 by identity instead of by column position.
  const row = db
    .prepare("SELECT f1_id, f2_id, f1_name, f2_name, f1_str, f2_str, f1_td, f2_td, f1_kd, f2_kd, f1_sub, f2_sub, f1_outcome, f2_outcome, round FROM fights WHERE id = ?")
    .get(fightId) as Record<string, string> | undefined;
  const detail = await scrapeFightDetail(
    fightId,
    row ? { f1Id: row.f1_id, f2Id: row.f2_id, f1Name: row.f1_name, f2Name: row.f2_name } : undefined,
    fightOnFightDay(fightId) ? { timeoutMs: 10_000, retries: 0 } : undefined,
  );
  const latest = db.prepare("SELECT f1_id, f2_id FROM fights WHERE id = ?").get(fightId) as { f1_id: string; f2_id: string } | undefined;
  if (row && latest && (row.f1_id !== latest.f1_id || row.f2_id !== latest.f2_id)) {
    // A result can reorder the event's corners while this request is in flight.
    // Leave the invalidated detail missing; the next refresh uses the new order.
    return;
  }
  const detailJson = JSON.stringify(correctOfficialJudges(fightId, detail));
  // The cross-check is between two pages of the same source, and it only holds
  // once both have stopped moving. While a bout is being fought the event page
  // still shows the totals from the last time it was written and the fight page
  // is seconds old, so they disagree by design — validating there would throw
  // away the only live numbers we have.
  const settled = row?.f1_outcome != null || row?.f2_outcome != null;
  if (detail.type === "past" && row && settled) {
    let issues = validateFightActions({ ...row, detail_json: detailJson });
    // A summary that disagrees is almost always the older of the two pages:
    // UFCStats finishes a card's totals well after its last verdict, and our
    // copy of that row may have been written mid-bout. Re-read the card before
    // rejecting the fresher page — otherwise the stale row rejects every future
    // fetch of the final stats, and the bout keeps the numbers it had mid-fight
    // for good.
    if (issues.length && issues.every(isSummaryAgeDisagreement)) {
      const refreshed = await refreshEventSummary(fightId, row);
      if (!refreshed) return;
      issues = validateFightActions({ ...refreshed, detail_json: detailJson });
    }
    if (issues.length) {
      const message = `fight detail ${fightId} failed validation: ${issues.join("; ")}`;
      // On fight day a bout that has just ended is still being written; the
      // live loop reads it again within minutes. A page still wrong after
      // fight day is a real failure, and Admin → Bugs lists what was stored.
      if (issues.every(isUnsettledSourceIssue) && fightOnFightDay(fightId)) throw new SourceCatchingUp(message);
      throw new Error(message);
    }
  }
  db.prepare("UPDATE fights SET detail_json = ?, detail_fetched_at = ?, title_type = ? WHERE id = ?").run(
    detailJson,
    Date.now(),
    detail.titleBout ?? "",
    fightId,
  );
  correctDecision(fightId);
}

const storedJudges = (detailJson: string | null | undefined): unknown => {
  try { return detailJson ? JSON.parse(detailJson).judges : null; } catch { return null; }
};

/** Brings a stored decision's kind in line with its stored cards. */
export function correctDecision(fightId: string): void {
  const row = db.prepare("SELECT method, f1_outcome, detail_json FROM fights WHERE id = ?").get(fightId) as
    { method: string | null; f1_outcome: string | null; detail_json: string | null } | undefined;
  if (!row) return;
  const method = decisionFromCards(row.method, row.f1_outcome, storedJudges(row.detail_json));
  if (method !== row.method) db.prepare("UPDATE fights SET method = ? WHERE id = ?").run(method, fightId);
}

/** Completed bouts whose stored page contradicts its card (captured
 * mid-fight), newest first. */
export function contradictedFightStats(limit: number): string[] {
  const rows = db.prepare(`
    SELECT f.id, f.round, f.f1_str, f.f2_str, f.f1_td, f.f2_td, f.f1_kd, f.f2_kd, f.f1_sub, f.f2_sub, f.detail_json
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.detail_json IS NOT NULL
      AND (f.f1_outcome IS NOT NULL OR f.f2_outcome IS NOT NULL)
    ORDER BY e.date DESC
  `).iterate() as Iterable<{ id: string }>;
  const broken: string[] = [];
  for (const row of rows) {
    if (validateFightActions(row).length) broken.push(row.id);
    if (broken.length >= limit) break;
  }
  return broken;
}

/** Re-reads those bouts, which neither the 30-day refresh nor the backfill
 * would revisit. */
export async function repairContradictedFightStats(limit = 20): Promise<void> {
  const broken = contradictedFightStats(limit);
  if (!broken.length) return;
  let repaired = 0;
  for (const id of broken) {
    try {
      await syncFightDetail(id);
      repaired += 1;
    } catch (err) {
      // Refused, the pass read nothing: it must not count as one that succeeded.
      if (err instanceof HttpRateLimitError) throw err;
      // Genuinely inconsistent at the source: /bugs lists it for a human.
      log(`stats repair ${id} still contradicts the source:`, String(err));
    }
  }
  log(`stats repair: ${repaired}/${broken.length} contradicted fight pages re-read`);
}

let historicalFightDetailsRunning = false;

/**
 * Fill every immutable completed-fight detail page. This is resume-safe: a
 * successful page is timestamped in the fight row and never downloaded again.
 * New events remain higher priority because they share the throttled host queue
 * with this one-at-a-time historical worker.
 */
export async function backfillHistoricalFightDetails(): Promise<void> {
  if (historicalFightDetailsRunning) return;
  historicalFightDetailsRunning = true;
  try {
    const targets = db.prepare(`
      SELECT f.id FROM fights f
      JOIN events e ON e.id = f.event_id
      WHERE e.complete = 1
        AND (f.f1_outcome IS NOT NULL OR f.f2_outcome IS NOT NULL)
        AND f.detail_fetched_at IS NULL
      ORDER BY e.date DESC, f.ord ASC
    `).all() as { id: string }[];
    if (!targets.length) return;
    let completed = 0;
    let failed = 0;
    for (const { id } of targets) {
      try {
        await syncFightDetail(id);
        completed += 1;
      } catch (err) {
        if (err instanceof HttpRateLimitError) throw err;
        failed += 1;
        log(`historical fight detail ${id} failed:`, String(err));
      }
      if ((completed + failed) % 100 === 0) {
        log(`fight stats backfill: ${completed + failed}/${targets.length} checked, ${failed} failed`);
      }
    }
    log(`fight stats backfill done: ${completed}/${targets.length} stored, ${failed} failed`);
  } finally {
    historicalFightDetailsRunning = false;
  }
}

/** A broken icon selector stored zeros, not NULLs. A whole modern card
 * without a single award warrants another look, even after the usual
 * three days of result checks. Early events predate post-fight bonuses. */
export function missingBonuses() {
  return db.prepare(`SELECT e.id, e.date, e.name, e.detail_fetched_at FROM events e
    JOIN fights f ON f.event_id = e.id WHERE e.complete = 1
    GROUP BY e.id
    HAVING COUNT(f.perf_bonus) < COUNT(*) OR COUNT(f.fotn_bonus) < COUNT(*)
      OR (e.date >= '2007-01-01' AND MAX(f.perf_bonus) = 0 AND MAX(f.fotn_bonus) = 0)
    ORDER BY e.date DESC`).all() as { id: string; date: string; name: string; detail_fetched_at: number | null }[];
}

let bonusBackfillRunning = false;
const bonusAttempts = new Map<string, number>();

/** Check once on startup, then give a still-blank card time to publish
 * its awards. A failed read must not crowd out the rest of the archive. */
export async function syncMissingBonuses(limit = 30): Promise<void> {
  if (bonusBackfillRunning) return;
  bonusBackfillRunning = true;
  try {
    applyVerifiedBonuses();
    const now = Date.now();
    const events = missingBonuses().filter(e => now - (bonusAttempts.get(e.id) ?? 0) >= 6 * HOUR).slice(0, limit);
    let failed = 0;
    for (const { id } of events) {
      bonusAttempts.set(id, now);
      try {
        await syncEventDetail(id);
      } catch (err) {
        if (err instanceof HttpRateLimitError) throw err;
        failed++;
        log(`bonus backfill failed [${id}]:`, String(err));
      }
    }
    if (events.length) log(`bonus backfill: ${events.length - failed}/${events.length} cards read`);
  } finally {
    bonusBackfillRunning = false;
  }
}

let weightMissRunning = false;

/** Weigh-in misses for completed cards, newest first, from each card's
 * Wikipedia article. A card with no matching article is still marked read.
 * A card in fight week is re-read every 20 minutes without being marked, so a
 * miss shows from the weigh-ins on and the finished card still gets its read. */
export async function syncWeightMisses(limit = 30): Promise<{ events: number; misses: number; failed: number }> {
  const total = { events: 0, misses: 0, failed: 0 };
  if (weightMissRunning) return total;
  weightMissRunning = true;
  try {
    const fightWeek = metaAgeMs("weight_misses_fight_week_at") > 20 * 60_000;
    if (fightWeek) touchMeta("weight_misses_fight_week_at");
    const events = db.prepare(`
      SELECT id, name, date, location, complete FROM events WHERE complete = 1 AND wiki_checked_at IS NULL
      UNION ALL
      SELECT id, name, date, location, complete FROM events
      WHERE ? AND complete = 0 AND date BETWEEN date('now', '-1 day') AND date('now', '+1 day')
      ORDER BY date DESC LIMIT ?
    `).all(fightWeek ? 1 : 0, limit) as { id: string; name: string; date: string; location: string; complete: number }[];
    const fightsOf = db.prepare("SELECT id, f1_name, f2_name FROM fights WHERE event_id = ? ORDER BY ord");
    const setMiss = db.prepare("UPDATE fights SET f1_weight_miss = ?, f2_weight_miss = ? WHERE id = ?");
    const markRead = db.prepare("UPDATE events SET wiki_title = ?, wiki_checked_at = ? WHERE id = ?");
    for (const event of events) {
      const fights = fightsOf.all(event.id) as { id: string; f1_name: string; f2_name: string }[];
      let article: Awaited<ReturnType<typeof fetchEventArticle>>;
      try {
        article = await fetchEventArticle(event.name, event.date, fights.flatMap((f) => [f.f1_name, f.f2_name]), event.location);
      } catch (err) {
        total.failed++;
        log(`weight misses failed [${event.name}]:`, String(err));
        continue;
      }
      const misses = article ? weightMisses(article.wikitext, fights.flatMap((f) => [f.f1_name, f.f2_name])) : [];
      const value = (name: string) => {
        const miss = misses.find((m) => m.name === name);
        return miss ? (miss.pounds != null ? String(miss.pounds) : "") : null;
      };
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const fight of fights) setMiss.run(value(fight.f1_name), value(fight.f2_name), fight.id);
        if (event.complete) markRead.run(article?.title ?? null, Date.now(), event.id);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      total.events++;
      total.misses += misses.length;
    }
    if (events.length) log(`weight misses: ${total.misses} across ${total.events} cards, ${total.failed} failed`);
    return total;
  } finally {
    weightMissRunning = false;
  }
}

let catchWeightsRunning = false;

type CatchRow = { id: string; event_id: string; f1_name: string; f2_name: string; name: string; date: string; wiki_title: string | null };

/**
 * The agreed limit of catchweight bouts, from Wikipedia: the event article's
 * results table (or its prose), then either fighter's record table for a bout
 * the event article files under a division. Unfound bouts are looked for
 * again after a month once the card is over, twice a day before it.
 */
export async function syncCatchWeights(limit = 25, ids?: string[]): Promise<{ checked: number; found: number; failed: number }> {
  const total = { checked: 0, found: 0, failed: 0 };
  if (catchWeightsRunning) return total;
  catchWeightsRunning = true;
  try {
    const now = Date.now();
    const rows = (ids?.length
      ? db.prepare(`SELECT f.id, f.event_id, f.f1_name, f.f2_name, e.name, e.date, e.wiki_title
          FROM fights f JOIN events e ON e.id = f.event_id WHERE f.id IN (${ids.map(() => "?").join(",")})`).all(...ids)
      : db.prepare(`SELECT f.id, f.event_id, f.f1_name, f.f2_name, e.name, e.date, e.wiki_title
          FROM fights f JOIN events e ON e.id = f.event_id
          WHERE f.weight_class = 'Catch Weight' AND f.catch_weight IS NULL
            AND (f.catch_weight_checked_at IS NULL OR f.catch_weight_checked_at < CASE WHEN e.complete = 1 THEN ? ELSE ? END)
          ORDER BY e.date DESC LIMIT ?`).all(now - 30 * DAY, now - 12 * HOUR, limit)) as CatchRow[];
    const store = db.prepare("UPDATE fights SET catch_weight = COALESCE(?, catch_weight), catch_weight_checked_at = ? WHERE id = ?");
    const byEvent = new Map<string, CatchRow[]>();
    for (const row of rows) byEvent.set(row.event_id, [...(byEvent.get(row.event_id) ?? []), row]);
    for (const bouts of byEvent.values()) {
      const event = bouts[0];
      const found = new Map<string, number>();
      try {
        let wikitext = event.wiki_title ? await fetchArticleByTitle(event.wiki_title) : null;
        wikitext = wikitext ? eventSection(wikitext, event.date) ?? wikitext : null;
        if (!wikitext) {
          const card = db.prepare("SELECT f1_name, f2_name FROM fights WHERE event_id = ? ORDER BY ord").all(event.event_id) as { f1_name: string; f2_name: string }[];
          wikitext = (await fetchEventArticle(event.name, event.date, card.flatMap((f) => [f.f1_name, f.f2_name])))?.wikitext ?? null;
        }
        if (wikitext) for (const [id, pounds] of catchweights(wikitext, bouts.map((b) => ({ id: b.id, f1: b.f1_name, f2: b.f2_name })))) found.set(id, pounds);
        for (const bout of bouts) {
          if (found.has(bout.id)) continue;
          for (const [fighter, opponent] of [[bout.f1_name, bout.f2_name], [bout.f2_name, bout.f1_name]]) {
            const article = await fetchFighterArticle(fighter);
            const pounds = article ? recordCatchweight(article, opponent, bout.date) : null;
            if (pounds != null) { found.set(bout.id, pounds); break; }
          }
        }
      } catch (err) {
        total.failed += bouts.length;
        log(`catch weights failed [${event.name}]:`, String(err));
        continue;
      }
      for (const bout of bouts) store.run(found.get(bout.id) ?? null, Date.now(), bout.id);
      total.checked += bouts.length;
      total.found += found.size;
    }
    if (rows.length) log(`catch weights: ${total.found}/${total.checked} found, ${total.failed} failed`);
    return total;
  } finally {
    catchWeightsRunning = false;
  }
}

let titleTypesRunning = false;

async function syncMissingTitleTypes(limit = 12): Promise<void> {
  if (titleTypesRunning) return;
  titleTypesRunning = true;
  try {
    const rows = db.prepare(`
      SELECT f.id FROM fights f JOIN events e ON e.id = f.event_id
      WHERE f.title_fight = 1 AND f.title_type = '' AND f.detail_fetched_at IS NULL
      ORDER BY e.date DESC LIMIT ?
    `).all(limit) as { id: string }[];
    for (const { id } of rows) await syncFightDetail(id);
  } finally {
    titleTypesRunning = false;
  }
}

// ---------------------------------------------------------------------------
// odds

/** A fighter's UFCStats name plus the name their verified career record is
 * filed under, which is often the one the odds source uses ("Patricio Pitbull"
 * is "Patricio Freire" there). */
/** Names a fighter competed under before UFCStats and Sherdog renamed them —
 * mostly married names — which older odds are still filed under. */
const FORMER_NAMES: Record<string, string[]> = {
  "tecia pennington": ["Tecia Torres"],
  "joanne wood": ["Joanne Calderwood"],
  "katlyn cerminara": ["Katlyn Chookagian"],
  "brianna fortino": ["Brianna Van Buren"],
  "michelle waterson gomez": ["Michelle Waterson"],
  "livinha souza": ["Livia Renata Souza"],
  "ariane da silva": ["Ariane Lipski"],
  "bharat kandare": ["Bharat Khandare"],
  "viacheslav borshchev": ["Slava Borshchev"],
  "king green": ["Bobby Green"],
};

/** Names the odds source files a fighter's bouts under that are not the
 * fighter's own. BestFightOdds put Ilia Topuria's UFC 298 title win on a
 * profile for his brother, spelled "Alexsandre Topuria", whose only other row
 * is a regional bout Ilia never had; every other source agrees who fought
 * Volkanovski that night. */
const ODDS_SOURCE_NAMES: Record<string, string[]> = {
  "ilia topuria": ["Alexsandre Topuria"],
};

export function fighterNames(id: string | null | undefined, name: string): string[] {
  const names = [name, ...(FORMER_NAMES[normName(name)] ?? [])];
  if (id) {
    const profile = db.prepare("SELECT source_name FROM career_profiles WHERE fighter_id = ? AND status = 'verified'")
      .get(id) as { source_name: string | null } | undefined;
    if (profile?.source_name) names.push(profile.source_name);
  }
  return names.filter((alias, i) => names.findIndex((other) => normName(other) === normName(alias)) === i);
}

/** fighterNames plus the odds source's own misfilings, for odds matching only. */
function oddsNames(id: string | null | undefined, name: string): string[] {
  return [...fighterNames(id, name), ...(ODDS_SOURCE_NAMES[normName(name)] ?? [])];
}

/** An open on the far side of its own close: usually the source's first quote
 * posted with the corners reversed (see meanPrices). */
function flippedOpen(open: string | null | undefined, close: string | null | undefined): boolean {
  const from = impliedProbability(americanLine(open));
  const to = impliedProbability(americanLine(close));
  return from != null && to != null && Math.abs(from - to) >= 0.4;
}

export async function syncOddsForFight(fight: { id: string; f1_id?: string | null; f2_id?: string | null; f1_name: string; f2_name: string; date: string }, fallbackSince?: number): Promise<boolean> {
  // A later board pass can overtake a long fighter-page sweep. Check before
  // spending a request and again before replacing a newer book price.
  const newerLine = () => fallbackSince != null && db.prepare(`SELECT 1 FROM odds WHERE fight_id = ? AND fetched_at >= ?
    AND f1_close IS NOT NULL AND source_url NOT LIKE 'https://kalshi.com/%'`).get(fight.id, fallbackSince);
  if (newerLine()) return false;
  const prior = db.prepare("SELECT source_url FROM odds WHERE fight_id = ?").get(fight.id) as
    { source_url: string | null } | undefined;
  const scraped = await scrapeOdds(
    oddsNames(fight.f1_id, fight.f1_name),
    oddsNames(fight.f2_id, fight.f2_name),
    fight.date,
    // The fighter page that last held the bout; a FightOdds.io line has none.
    prior?.source_url?.startsWith("https://www.bestfightodds.com/fighters/") ? prior.source_url : null,
  );
  if (newerLine()) return false;
  // Record the look either way. A row with no prices is invisible everywhere
  // else (every reader requires a closing line), so this only dates the check.
  db.prepare(`
    INSERT INTO odds (fight_id, checked_at) VALUES (?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET checked_at = excluded.checked_at
  `).run(fight.id, Date.now());
  // A missing source row is not a new price and must not make an old value look
  // freshly verified. Leave both the odds and fetched_at untouched for retry.
  if (!scraped) return false;
  // The event page can swap corners while the network request is outstanding.
  // Resolve the result against the current identities immediately before the
  // synchronous write, so a line can never follow a transient corner number.
  const current = db.prepare("SELECT f1_name, f2_name FROM fights WHERE id = ?").get(fight.id) as
    { f1_name: string; f2_name: string } | undefined;
  if (!current) return false;
  // The bell may have gone while the page loaded: the line it closed at stays.
  if (frozenNow().has(fight.id)) return false;
  const result = alignScrapedOdds(scraped, fight, current);
  if (!consistentMoneyline(result.f1.close, result.f2.close)) return false;
  // An open the board chart already corrected is not put back by a fighter
  // page still carrying the reversed first quote.
  const stored = db.prepare("SELECT f1_open FROM odds WHERE fight_id = ?").get(fight.id) as { f1_open: string | null } | undefined;
  const keepOpen = Boolean(result && stored?.f1_open && flippedOpen(result.f1.open, result.f1.close)
    && !flippedOpen(stored.f1_open, result.f1.close));
  db.prepare(`
    INSERT INTO odds (fight_id, f1_open, f1_close, f2_open, f2_close, f1_history, f2_history, source_url, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      f1_open = COALESCE(excluded.f1_open, odds.f1_open),
      f1_close = COALESCE(excluded.f1_close, odds.f1_close),
      f2_open = COALESCE(excluded.f2_open, odds.f2_open),
      f2_close = COALESCE(excluded.f2_close, odds.f2_close),
      f1_history = COALESCE(excluded.f1_history, odds.f1_history),
      f2_history = COALESCE(excluded.f2_history, odds.f2_history),
      source_url = COALESCE(excluded.source_url, odds.source_url),
      fetched_at = excluded.fetched_at
  `).run(
    fight.id,
    keepOpen ? null : result?.f1.open ?? null, result?.f1.close ?? null,
    keepOpen ? null : result?.f2.open ?? null, result?.f2.close ?? null,
    result ? JSON.stringify(result.f1.history) : null,
    result ? JSON.stringify(result.f2.history) : null,
    result?.sourceUrl ?? null,
    Date.now(),
  );
  return true;
}

export type UpcomingOddsSyncResult = { selected: number; stored: number; failed: number };

export type MethodOddsSyncResult = { events: number; fights: number; failed: number };

type MethodOddsFight = { id: string; f1_id: string; f2_id: string; f1_name: string; f2_name: string };

/** Stored rows from any other version are discarded on startup (db.ts). */
export const METHOD_ODDS_VERSION = 4;

// Opened matchups resolve their prices ahead of the historical backfill. Both
// share one throttled source queue, so the backfill waits between requests.
let openedFightSyncs = 0;
async function yieldToOpenedFights(): Promise<void> {
  while (openedFightSyncs > 0) await new Promise((resolve) => setTimeout(resolve, 500));
}

/** Read an event's boards and store props for every fight whose exact fighter
 * pair appears. A board read after the event is complete holds the last
 * pre-fight price of every bout (the source removes a fight once it starts),
 * so those rows are marked final and never requested again. */
/** When each bout's opening line was last asked of the board chart: a chart
 *  with none is asked again hourly, not on every five-minute pass. */
const openTried = new Map<string, number>();

export async function syncMethodOddsForEvent(eventId: string, onlyFightId?: string): Promise<MethodOddsSyncResult> {
  const event = db.prepare("SELECT id, date, complete, bfo_url FROM events WHERE id = ?")
    .get(eventId) as { id: string; date: string; complete: number; bfo_url: string | null } | undefined;
  if (!event) return { events: 0, fights: 0, failed: 0 };

  const fights = (db.prepare("SELECT id, f1_id, f2_id, f1_name, f2_name FROM fights WHERE event_id = ?")
    .all(eventId) as MethodOddsFight[])
    .filter((fight) => !onlyFightId || fight.id === onlyFightId);
  // Split cards and alternate names put one card on several same-day boards.
  const found = new Map<string, { fight: MethodOddsFight; odds: BoardMatchup }>();
  const boardsRead: { url: string; board: Awaited<ReturnType<typeof scrapeEventMethodOdds>> }[] = [];
  let matchedUrl: string | null = null;
  let failed = 0;
  const readBoard = async (sourceUrl: string) => {
    let board: Awaited<ReturnType<typeof scrapeEventMethodOdds>>;
    try {
      board = await scrapeEventMethodOdds(sourceUrl);
      outageReport(`bfo_board_markup ${sourceUrl}`, null, Date.now(), true);
    } catch (err) {
      // A board in a shape the parser no longer reads is a fault here, not the
      // source's moment: Admin → Errors at once, then every few hours while
      // it lasts. The other boards on the date are still read and stored.
      if (err instanceof BoardMarkupError && outageReport(`bfo_board_markup ${sourceUrl}`, err)) recordSyncError("bfo_board_markup", err);
      log(`method odds scrape failed [${sourceUrl}]:`, String(err));
      failed++;
      return;
    }
    let matched = 0;
    for (const fight of fights) {
      const odds = found.has(fight.id)
        ? null
        : methodOddsForFight(board, oddsNames(fight.f1_id, fight.f1_name), oddsNames(fight.f2_id, fight.f2_name));
      if (!odds) continue;
      found.set(fight.id, { fight, odds });
      matchedUrl ??= sourceUrl;
      matched++;
    }
    // A board that matched any of our bouts is this card's, and every priced
    // bout on it should be one of ours.
    if (matched) boardsRead.push({ url: sourceUrl, board });
  };
  // A known board usually covers the card. Only wait for the front page
  // and sitemap when there are still bouts to find.
  if (event.bfo_url && fights.length) await readBoard(event.bfo_url);
  if (found.size < fights.length) {
    let candidates: string[];
    try {
      candidates = await findOddsEventPages(event.date);
    } catch (err) {
      log(`method odds event lookup failed [${eventId}]:`, String(err));
      if (!boardsRead.length) return { events: 0, fights: 0, failed: 1 };
      failed++;
      candidates = [];
    }
    for (const sourceUrl of candidates) {
      if (found.size === fights.length) break;
      if (sourceUrl !== event.bfo_url) await readBoard(sourceUrl);
    }
  }
  if (!onlyFightId && !event.complete && (boardsRead.length || !failed)) {
    const names = fights.map((fight) => [oddsNames(fight.f1_id, fight.f1_name), oddsNames(fight.f2_id, fight.f2_name)] as const);
    const missed: UnmatchedBout[] = boardsRead.flatMap(({ url, board }) => board
      .filter((bout) => bout.moneyline && !names.some(([one, two]) => methodOddsForFight([bout], one, two)))
      .map((bout) => ({
        f1: bout.f1Name, f2: bout.f2Name, url,
        f1Line: rangeMiddle(bout.moneyline!.f1.map((price) => price.line)),
        f2Line: rangeMiddle(bout.moneyline!.f2.map((price) => price.line)),
        partner: partnerFight(fights, new Set(found.keys()), bout.f1Name, bout.f2Name),
      })));
    recordUnmatched("BestFightOdds", eventId, missed);
  }

  const alreadyFinal = db.prepare("SELECT 1 FROM method_odds WHERE fight_id = ? AND final = 1");
  // Props FightOdds.io read in the last hour (it reads them every thirty
  // minutes) are fresher than this board, and once the card is over its last
  // read before the bell is the close.
  const fightOddsProps = db.prepare("SELECT 1 FROM method_odds WHERE fight_id = ? AND source_url LIKE 'https://fightodds.io/%' AND (? = 1 OR fetched_at > ?)");
  const current = db.prepare(`SELECT f.f1_id, f.f2_id FROM fights f JOIN events e ON f.event_id = e.id
    WHERE f.id = ? AND e.id = ? AND e.complete = ${event.complete ? 1 : 0}`);
  const upsert = db.prepare(`
    INSERT INTO method_odds (fight_id, markets_json, source_url, final, fetched_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      markets_json = excluded.markets_json,
      source_url = excluded.source_url,
      final = excluded.final,
      fetched_at = excluded.fetched_at
  `);
  // A completed card's board also fills moneylines the fighter pages never
  // yielded (usually a name the source spells differently).
  const missingMoneyline = db.prepare("SELECT 1 FROM fights f LEFT JOIN odds o ON o.fight_id = f.id WHERE f.id = ? AND o.f1_close IS NULL");
  const fillMoneyline = db.prepare(`
    INSERT INTO odds (fight_id, f1_open, f1_close, f2_open, f2_close, source_url, final, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      f1_open = excluded.f1_open, f1_close = excluded.f1_close,
      f2_open = excluded.f2_open, f2_close = excluded.f2_close,
      source_url = excluded.source_url, final = 1, fetched_at = excluded.fetched_at
    WHERE odds.f1_close IS NULL
  `);
  // The board chart skips a reversed first quote (meanPrices), so its open
  // replaces a stored one that looks flipped.
  const storedLine = db.prepare("SELECT f1_open, f1_close FROM odds WHERE fight_id = ?");
  const replaceOpen = db.prepare("UPDATE odds SET f1_open = ?, f2_open = ? WHERE fight_id = ?");
  const storedOpenFlipped = (fightId: string) => {
    const row = storedLine.get(fightId) as { f1_open: string | null; f1_close: string | null } | undefined;
    return flippedOpen(row?.f1_open, row?.f1_close);
  };
  // An upcoming card's board is its freshest moneyline, every bout in one
  // request: the close is the middle of the books' prices, as on a fighter
  // page. The open stays the fighter page's or, for a bout seen here first,
  // comes from the board chart once.
  const boardLine = db.prepare(`
    INSERT INTO odds (fight_id, f1_close, f2_close, source_url, checked_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      f1_close = excluded.f1_close, f2_close = excluded.f2_close,
      -- A fighter page stays the source, so the fighter-page pass reads it first.
      source_url = CASE WHEN odds.source_url LIKE 'https://www.bestfightodds.com/fighters/%' THEN odds.source_url ELSE excluded.source_url END,
      checked_at = excluded.checked_at, fetched_at = excluded.fetched_at
  `);
  const freshFightOddsLine = db.prepare("SELECT 1 FROM odds WHERE fight_id = ? AND source_url LIKE 'https://fightodds.io/%' AND fetched_at > ?");
  const missingOpen = db.prepare("SELECT 1 FROM odds WHERE fight_id = ? AND f1_close IS NOT NULL AND (f1_open IS NULL OR f2_open IS NULL)");
  const fillOpen = db.prepare("UPDATE odds SET f1_open = ?, f2_open = ? WHERE fight_id = ? AND (f1_open IS NULL OR f2_open IS NULL)");
  // Each sportsbook's own price beside the line, for the best one on offer.
  // The prediction markets on the board are left out: Kalshi has its own read.
  const writeBooks = db.prepare("UPDATE odds SET books_json = ? WHERE fight_id = ?");
  const frozenNowIfOpen = () => event.complete ? new Set<string>() : frozenNow();
  const openings: { fight: MethodOddsFight; keys: NonNullable<BoardMatchup["moneylineKeys"]>; replace: boolean }[] = [];
  let stored = 0;
  for (const { fight, odds } of found.values()) {
    // A bout on or over keeps the line and props it had at the bell.
    if (frozenNowIfOpen().has(fight.id)) continue;
    if (!event.complete) {
      const now = current.get(fight.id, eventId) as { f1_id: string; f2_id: string } | undefined;
      const reversed = now?.f1_id === fight.f2_id && now?.f2_id === fight.f1_id && fight.f1_id !== fight.f2_id;
      if (!now || (!reversed && (now.f1_id !== fight.f1_id || now.f2_id !== fight.f2_id))) continue;
      const books = sportsbookPrices(odds.moneyline);
      const a = rangeMiddle(books.f1.map(price => price.line));
      const b = rangeMiddle(books.f2.map(price => price.line));
      const at = Date.now();
      if (a && b && consistentMoneyline(a, b) && !freshFightOddsLine.get(fight.id, at - 30 * 60_000)) {
        boardLine.run(fight.id, reversed ? b : a, reversed ? a : b, odds.sourceUrl, at, at);
        if (odds.moneylineKeys && missingOpen.get(fight.id) && at - (openTried.get(fight.id) ?? 0) > HOUR) {
          openings.push({ fight, keys: odds.moneylineKeys, replace: false });
        }
      }
      writeBooks.run(books.f1.length ? JSON.stringify({ f1_id: fight.f1_id, f2_id: fight.f2_id, at, ...books }) : null, fight.id);
    }
    if (odds.moneylineKeys && !missingOpen.get(fight.id) && storedOpenFlipped(fight.id)) {
      openings.push({ fight, keys: odds.moneylineKeys, replace: true });
    }
    if (event.complete && odds.moneylineKeys && missingMoneyline.get(fight.id)) {
      try {
        if (!onlyFightId) await yieldToOpenedFights();
        const prices = await fetchMeanMoneyline(odds.moneylineKeys);
        const now = current.get(fight.id, eventId) as { f1_id: string; f2_id: string } | undefined;
        const reversed = now?.f1_id === fight.f2_id && now?.f2_id === fight.f1_id && fight.f1_id !== fight.f2_id;
        if (prices && now && (reversed || (now.f1_id === fight.f1_id && now.f2_id === fight.f2_id))) {
          const [a, b] = reversed ? [prices.f2, prices.f1] : [prices.f1, prices.f2];
          fillMoneyline.run(fight.id, a.open, a.close, b.open, b.close, odds.sourceUrl, Date.now());
        }
      } catch (err) {
        log(`mean moneyline failed [${fight.id}]:`, String(err));
        failed++;
      }
    }
    // A final read is kept, except when an admin asks for this bout again.
    if (alreadyFinal.get(fight.id) && !onlyFightId) continue;
    if (fightOddsProps.get(fight.id, event.complete, Date.now() - HOUR)) continue;
    let resolved: ScrapedMethodOdds;
    try {
      // An empty cell can have an old chart. Only the archive uses those
      // closes. Current offers come straight from the board.
      resolved = event.complete ? await resolveMeanPrices(odds, onlyFightId ? undefined : yieldToOpenedFights) : postedProps(odds);
    } catch (err) {
      log(`method odds mean prices failed [${fight.id}]:`, String(err));
      failed++;
      continue;
    }
    if (!Object.keys(resolved.f1).length && !Object.keys(resolved.f2).length && !resolved.additional.length) continue;
    // UFCStats may reorder corners (or replace a fighter) while prices load.
    const now = current.get(fight.id, eventId) as { f1_id: string; f2_id: string } | undefined;
    if (!now) continue;
    const reversed = now.f1_id === fight.f2_id && now.f2_id === fight.f1_id && fight.f1_id !== fight.f2_id;
    if (!reversed && (now.f1_id !== fight.f1_id || now.f2_id !== fight.f2_id)) continue;
    // The prop charts may have taken it past the bell.
    if (frozenNowIfOpen().has(fight.id)) continue;
    upsert.run(
      fight.id,
      JSON.stringify({
        version: METHOD_ODDS_VERSION,
        f1_id: now.f1_id,
        f2_id: now.f2_id,
        f1: reversed ? resolved.f2 : resolved.f1,
        f2: reversed ? resolved.f1 : resolved.f2,
        additional: resolved.additional,
      }),
      resolved.sourceUrl,
      event.complete ? 1 : 0,
      Date.now(),
    );
    stored++;
  }

  // Publish the entire card before the two chart requests per missing
  // opener. Recheck the bell and both identities after each network wait.
  for (const { fight, keys, replace } of openings) {
    if (frozenNowIfOpen().has(fight.id)) continue;
    try {
      if (!onlyFightId) await yieldToOpenedFights();
      if (!replace) openTried.set(fight.id, Date.now());
      const prices = await fetchMeanMoneyline(keys);
      const now = current.get(fight.id, eventId) as { f1_id: string; f2_id: string } | undefined;
      if (!prices || !now || frozenNowIfOpen().has(fight.id)) continue;
      const reversed = now.f1_id === fight.f2_id && now.f2_id === fight.f1_id && fight.f1_id !== fight.f2_id;
      if (!reversed && (now.f1_id !== fight.f1_id || now.f2_id !== fight.f2_id)) continue;
      const [a, b] = reversed ? [prices.f2, prices.f1] : [prices.f1, prices.f2];
      if (!replace) fillOpen.run(a.open, b.open, fight.id);
      else if (storedOpenFlipped(fight.id)) replaceOpen.run(a.open, b.open, fight.id);
    } catch (err) {
      log(`mean opening line failed [${fight.id}]:`, String(err));
      if (replace) failed++;
    }
  }

  // Every board read and the card found: a bout no longer on any of them has
  // no sportsbook offer standing.
  if (!onlyFightId && !event.complete && boardsRead.length && !failed) {
    const frozen = frozenNowIfOpen();
    for (const fight of fights) if (!found.has(fight.id) && !frozen.has(fight.id)) writeBooks.run(null, fight.id);
  }
  if (!onlyFightId) {
    db.prepare("UPDATE events SET bfo_url = COALESCE(?, bfo_url), bfo_checked_at = ? WHERE id = ?")
      .run(matchedUrl, Date.now(), eventId);
    // Any failure leaves the event eligible for a later retry.
    if (event.complete && !failed) db.prepare("UPDATE events SET bfo_final_at = ? WHERE id = ?").run(Date.now(), eventId);
  }
  return { events: 1, fights: stored, failed: failed ? 1 : 0 };
}

/** An opened matchup must not wait behind years of historical backfill. */
export async function ensureFightMethodOdds(fightId: string): Promise<void> {
  const row = db.prepare(`
    SELECT f.event_id, e.complete, e.bfo_final_at, e.bfo_checked_at, m.final, m.fetched_at
    FROM fights f JOIN events e ON e.id = f.event_id LEFT JOIN method_odds m ON m.fight_id = f.id
    WHERE f.id = ?
  `).get(fightId) as {
    event_id: string; complete: number; bfo_final_at: number | null; bfo_checked_at: number | null;
    final: number | null; fetched_at: number | null;
  } | undefined;
  if (!row || row.final) return;
  // A complete event read in full has nothing more to offer this fight.
  if (row.complete && row.bfo_final_at != null) return;
  if (!row.complete && Math.max(row.fetched_at ?? 0, row.bfo_checked_at ?? 0) > Date.now() - 6 * HOUR) return;
  openedFightSyncs++;
  try {
    await syncMethodOddsForEvent(row.event_id, fightId);
  } finally {
    openedFightSyncs--;
  }
}

let methodOddsBackfillRunning = false;

/** Newest events first. Cards since 2021 cost one request per board; older
 * cards also cost one chart request per displayed market. */
export async function syncMethodOddsBackfill(limitEvents = 20): Promise<MethodOddsSyncResult> {
  const total = { events: 0, fights: 0, failed: 0 };
  if (methodOddsBackfillRunning) return total;
  methodOddsBackfillRunning = true;
  try {
    const targets = db.prepare(`
      SELECT id FROM events
      WHERE complete = 1 AND date >= '2007-01-01' AND bfo_final_at IS NULL
        AND (bfo_checked_at IS NULL OR bfo_checked_at < ?)
      ORDER BY date DESC LIMIT ?
    `).all(Date.now() - HOUR, limitEvents) as { id: string }[];
    for (const target of targets) {
      const result = await syncMethodOddsForEvent(target.id);
      total.events += result.events;
      total.fights += result.fights;
      total.failed += result.failed;
      // Nothing stored and something failed: the source is likely down. Stop
      // rather than burn through the archive; failed events retry in an hour.
      if (result.failed && !result.fights) break;
    }
    if (targets.length) log(`method odds backfill: ${total.fights} fights across ${total.events} events, ${total.failed} failed`);
    return total;
  } finally {
    methodOddsBackfillRunning = false;
  }
}

export async function syncUpcomingMethodOdds(limitEvents = 12): Promise<MethodOddsSyncResult> {
  // One board carries the whole card's moneylines and props. Further out,
  // check hourly while FightOdds.io is unavailable, otherwise every six hours.
  const now = Date.now();
  const later = metaAgeMs("fightodds_props_at") > HOUR ? HOUR : 6 * HOUR;
  const targets = db.prepare(`
    SELECT id FROM events
    WHERE complete = 0 AND date >= date('now', '-1 day')
      AND EXISTS (SELECT 1 FROM fights f WHERE f.event_id = events.id AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL)
      AND (bfo_checked_at IS NULL OR bfo_checked_at <= CASE WHEN date <= date('now', '+7 days') THEN ? ELSE ? END)
    ORDER BY date ASC LIMIT ?
  `).all(now - FIGHT_WEEK_ODDS_MS, now - later, limitEvents) as { id: string }[];
  const total = { events: 0, fights: 0, failed: 0 };
  for (const target of targets) {
    const result = await syncMethodOddsForEvent(target.id);
    total.events += result.events;
    total.fights += result.fights;
    total.failed += result.failed;
  }
  return total;
}

/** Refresh every announced upcoming fight for which the source has posted a line. */
export async function syncUpcomingOdds(
  { force = false, limit = 120 }: { force?: boolean; limit?: number } = {},
): Promise<UpcomingOddsSyncResult> {
  const now = Date.now();
  const targets = db.prepare(`
    SELECT f.id, f.f1_id, f.f2_id, f.f1_name, f.f2_name, e.date FROM fights f
    JOIN events e ON e.id = f.event_id
    LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 0 AND e.date >= date('now', '-1 day')
      AND f.f1_outcome IS NULL AND f.f2_outcome IS NULL
      AND (? = 1
        -- FightOdds.io reads its lines every five minutes; one it hasn't read
        -- in half an hour has stopped, and this source takes over.
        OR (o.source_url LIKE 'https://fightodds.io/%' AND o.fetched_at < ? AND o.checked_at < ?)
        -- A Kalshi line stands in until a book's is found: looked for like no line.
        OR (o.source_url LIKE 'https://kalshi.com/%' AND (o.checked_at IS NULL OR o.checked_at < ?))
        OR ((o.source_url IS NULL OR o.source_url NOT LIKE 'https://fightodds.io/%')
          AND (o.fetched_at IS NULL OR o.fetched_at < ?) AND (o.checked_at IS NULL OR o.checked_at < ?)))
    ORDER BY e.date ASC LIMIT ?
  `).all(force ? 1 : 0, now - 30 * 60_000, now - 30 * 60_000, now - 2 * HOUR, now - 6 * HOUR, now - 2 * HOUR, limit) as
    { id: string; f1_id: string | null; f2_id: string | null; f1_name: string; f2_name: string; date: string }[];

  let stored = 0;
  let failed = 0;
  for (const fight of targets) {
    // Read per bout: a pass of many pages can outlast a bell or a board refresh.
    if (frozenNow().has(fight.id)) continue;
    try {
      if (await syncOddsForFight(fight, force ? undefined : now)) stored++;
    } catch (err) {
      failed++;
      log(`SYNC ERROR [odds ${fight.f1_name} vs ${fight.f2_name}]:`, String(err));
    }
  }
  return { selected: targets.length, stored, failed };
}

let fightOddsRunning = false;
let kalshiRunning = false;

/** Kalshi's markets for the coming cards, a few days out: a bout's moneyline
 *  when no other source has priced it, and its method and decision props when
 *  no board has them. Every other source overwrites what this stores, and a
 *  bout on or over keeps what it had at the bell. Kalshi's own read (each
 *  side's chance and contracts traded) is kept beside whatever line the bout
 *  has. Bouts Kalshi prices that no bout on our card matches are kept for
 *  Admin → Bugs. */
export async function syncKalshiOdds(scraped?: KalshiBout[]): Promise<{ bouts: number; lines: number; props: number }> {
  const bouts = scraped ?? await scrapeKalshiBouts();
  const dates = [...new Set(bouts.map((bout) => bout.date))];
  const near = (date: string, other: string) => Math.abs(Date.parse(date) - Date.parse(other)) <= 86_400_000;
  // Read after the requests, then written without awaiting, so every price
  // lands on the corners each bout has right now.
  const events = (db.prepare("SELECT id, date FROM events WHERE complete = 0 AND date >= date('now', '-1 day')").all() as { id: string; date: string }[])
    .filter((event) => dates.some((date) => near(date, event.date)));
  const fightsOf = db.prepare("SELECT id, f1_id, f2_id, f1_name, f2_name FROM fights WHERE event_id = ?");
  const kalshiOrNone = (source: string | null | undefined) => !source || source.startsWith("https://kalshi.com/");
  const line = db.prepare("SELECT f1_close, source_url FROM odds WHERE fight_id = ?");
  const props = db.prepare("SELECT source_url FROM method_odds WHERE fight_id = ?");
  const writeLine = db.prepare(`
    INSERT INTO odds (fight_id, f1_close, f2_close, source_url, fetched_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      f1_close = excluded.f1_close, f2_close = excluded.f2_close, source_url = excluded.source_url, fetched_at = excluded.fetched_at
  `);
  const writeProps = db.prepare(`
    INSERT INTO method_odds (fight_id, markets_json, source_url, final, fetched_at) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(fight_id) DO UPDATE SET markets_json = excluded.markets_json, source_url = excluded.source_url, final = 0, fetched_at = excluded.fetched_at
  `);
  // Kalshi's own read sits beside whichever line the bout has, as a second
  // opinion; written after the line so the bout's row is there.
  const writeMarket = db.prepare(`INSERT INTO odds (fight_id, kalshi_json) VALUES (?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET kalshi_json = excluded.kalshi_json`);
  const frozen = frozenNow();
  const used = new Set<KalshiBout>();
  const charts: { fightId: string; f1Id: string; f2Id: string; ticker: string }[] = [];
  const unmatchedLater: { eventId: string; onDate: KalshiBout[]; fights: MethodOddsFight[]; matched: Set<string> }[] = [];
  let lines = 0, stored = 0;
  for (const event of events) {
    const fights = fightsOf.all(event.id) as MethodOddsFight[];
    const onDate = bouts.filter((bout) => near(bout.date, event.date));
    const matched = new Set<string>();
    for (const fight of fights) {
      const names = [oddsNames(fight.f1_id, fight.f1_name), oddsNames(fight.f2_id, fight.f2_name)] as const;
      const odds = methodOddsForFight(onDate, ...names);
      if (!odds) continue;
      matched.add(fight.id);
      // The one Kalshi bout the whole list matched (its page is its own).
      for (const bout of onDate) if (bout.sourceUrl === odds.sourceUrl) used.add(bout);
      if (frozen.has(fight.id)) continue;
      const now = Date.now();
      const current = line.get(fight.id) as { f1_close: string | null; source_url: string | null } | undefined;
      if (odds.moneyline && (!current?.f1_close || kalshiOrNone(current.source_url))) {
        const [a, b] = [odds.moneyline.f1[0].line, odds.moneyline.f2[0].line];
        if (consistentMoneyline(a, b)) { writeLine.run(fight.id, a, b, odds.sourceUrl, now); lines++; }
      }
      if (odds.market) {
        const extras = (odds as Partial<KalshiBout>).extras ?? [];
        writeMarket.run(fight.id, JSON.stringify({ f1_id: fight.f1_id, f2_id: fight.f2_id, at: now, url: odds.sourceUrl, ...odds.market, extras }));
        if (odds.market.tickers) charts.push({ fightId: fight.id, f1Id: fight.f1_id, f2Id: fight.f2_id, ticker: odds.market.tickers[0] });
      }
      const held = props.get(fight.id) as { source_url: string | null } | undefined;
      if ((Object.keys(odds.f1).length || Object.keys(odds.f2).length || odds.additional.length) && (!held || kalshiOrNone(held.source_url))) {
        writeProps.run(fight.id, JSON.stringify({ version: METHOD_ODDS_VERSION, f1_id: fight.f1_id, f2_id: fight.f2_id, f1: odds.f1, f2: odds.f2, additional: odds.additional }),
          odds.sourceUrl, now);
        stored++;
      }
    }
    unmatchedLater.push({ eventId: event.id, onDate, fights, matched });
  }
  // Once every card has taken its bouts, so a bout of a card a day away is
  // never listed as missing from this one.
  for (const { eventId, onDate, fights, matched } of unmatchedLater) {
    recordUnmatched("Kalshi", eventId, onDate.filter((bout) => bout.moneyline && !used.has(bout)).map((bout) => ({
      f1: bout.f1Name, f2: bout.f2Name, f1Line: bout.moneyline!.f1[0].line, f2Line: bout.moneyline!.f2[0].line, url: bout.sourceUrl,
      partner: partnerFight(fights, matched, bout.f1Name, bout.f2Name),
    })));
  }
  // A card Kalshi no longer lists anything near has nothing left unmatched.
  const visited = new Set(unmatchedLater.map((entry) => entry.eventId));
  for (const { source, eventId } of unmatchedBouts()) if (source === "Kalshi" && !visited.has(eventId)) recordUnmatched("Kalshi", eventId, []);
  // Each bout's chart is read again every half hour, after the prices above
  // are written: its first corner's market by the hour since it opened.
  const chartAt = db.prepare("SELECT o.kalshi_history_json, f.f1_id, f.f2_id FROM odds o JOIN fights f ON f.id = o.fight_id WHERE o.fight_id = ?");
  const writeChart = db.prepare("UPDATE odds SET kalshi_history_json = ? WHERE fight_id = ?");
  for (const chart of charts) {
    let held: { at?: number; ticker?: string } | null = null;
    try { held = JSON.parse((chartAt.get(chart.fightId) as { kalshi_history_json: string | null } | undefined)?.kalshi_history_json ?? "null"); } catch { /* read again */ }
    if (held?.ticker === chart.ticker && Date.now() - (held.at ?? 0) < 30 * 60_000) continue;
    try {
      const points = await kalshiHistory(chart.ticker, Date.now() - 30 * DAY);
      // Only onto the same two fighters it was read for, whichever corners
      // they have now: a bout re-matched meanwhile gets no one else's chart.
      const now = chartAt.get(chart.fightId) as { f1_id: string; f2_id: string } | undefined;
      if (!now || [now.f1_id, now.f2_id].sort().join() !== [chart.f1Id, chart.f2Id].sort().join()) continue;
      writeChart.run(JSON.stringify({ at: Date.now(), f1_id: chart.f1Id, f2_id: chart.f2Id, ticker: chart.ticker, points }), chart.fightId);
    } catch (err) {
      log(`kalshi history failed [${chart.fightId}]:`, String(err));
    }
  }
  return { bouts: bouts.length, lines, props: stored };
}

/** Upcoming lines from FightOdds.io's boards, matched by UFCStats id: each
 *  card's moneylines in two requests (plus one per new bout for its openers),
 *  and with `props` one more per bout. A line shows up within minutes of its first book posting it. Each
 *  write is the freshest read. The BestFightOdds passes skip whatever this read
 *  in the last half hour (props: hour), so they fill what these boards don't
 *  price and take over whatever they stop reading. */
export async function syncFightOdds({ props = false }: { props?: boolean } = {}): Promise<{ events: number; lines: number; props: number }> {
  const events = await fightOddsEvents(new Date(Date.now() - DAY).toISOString().slice(0, 10));
  const selectFights = db.prepare(`
    SELECT f.id, f.event_id, f.ord, f.segment, f.card_pos, f.f1_id, f.f2_id, f.f1_name, f.f2_name, f.f1_outcome, f.f2_outcome, f.detail_json, e.date,
      min(coalesce(e.early_prelims_at, 9e15), coalesce(e.prelims_at, 9e15), coalesce(e.main_card_at, 9e15)) AS card_start
    FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 0 AND e.date BETWEEN date(?, '-1 day') AND date(?, '+1 day')
  `);
  type Row = { id: string; event_id: string; ord: number; segment: string | null; card_pos: number | null; f1_id: string; f2_id: string; f1_name: string; f2_name: string;
    f1_outcome: string | null; f2_outcome: string | null; detail_json: string | null; date: string; card_start: number | null };
  const upsertLine = db.prepare(`
    INSERT INTO odds (fight_id, f1_open, f1_close, f2_open, f2_close, source_url, checked_at, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      f1_open = COALESCE(odds.f1_open, excluded.f1_open),
      f2_open = COALESCE(odds.f2_open, excluded.f2_open),
      f1_close = excluded.f1_close, f2_close = excluded.f2_close,
      source_url = excluded.source_url, checked_at = excluded.checked_at, fetched_at = excluded.fetched_at
  `);
  const upsertProps = db.prepare(`
    INSERT INTO method_odds (fight_id, markets_json, source_url, final, fetched_at) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      markets_json = excluded.markets_json, source_url = excluded.source_url, final = 0, fetched_at = excluded.fetched_at
  `);
  const storedOpen = db.prepare("SELECT f1_open, f2_open FROM odds WHERE fight_id = ? AND f1_open IS NOT NULL AND f2_open IS NOT NULL");
  const replaceOpen = db.prepare("UPDATE odds SET f1_open = ?, f2_open = ? WHERE fight_id = ?");
  // Read the card after each request, then write without awaiting, so a price
  // always lands on the corners the fight has right now.
  const card = (date: string) => {
    const fights = (selectFights.all(date, date) as Row[])
      .map((row) => ({ ...row, names1: oddsNames(row.f1_id, row.f1_name), names2: oddsNames(row.f2_id, row.f2_name) }));
    return { fights, frozen: frozenAtBell(fights) };
  };
  const inTransaction = (write: () => void) => {
    db.exec("BEGIN IMMEDIATE");
    try { write(); db.exec("COMMIT"); } catch (err) { db.exec("ROLLBACK"); throw err; }
  };

  const total = { events: 0, lines: 0, props: 0 };
  for (const event of events) {
    if (event.slug === "future-fights") continue;
    // Only cards we list, so a far-off or unannounced board costs nothing.
    if (!(selectFights.all(event.date, event.date) as unknown[]).length) continue;
    const bouts = await fightOddsBoard(event.pk);
    total.events++;
    // A priced bout we hold no opener for reads its books' openers first. So
    // does one whose opener sits on the far side of today's line: it was read
    // when the only book posting had the corners swapped, and is replaced.
    const first = card(event.date);
    const reread = new Set<string>();
    for (const [i, bout] of bouts.entries()) {
      const match = matchBout(bout, first.fights);
      const lines = match && !first.frozen.has(match.fight.id) ? boutLines(bout) : null;
      if (!match || !lines) continue;
      const stored = storedOpen.get(match.fight.id) as { f1_open: string; f2_open: string } | undefined;
      const flipped = stored && flippedOpen(stored.f1_open, lines.close[match.reversed ? 1 : 0]);
      if (stored && !flipped) continue;
      bouts[i] = await fightOddsOpeners(bout);
      if (flipped) reread.add(match.fight.id);
    }
    const now = Date.now();
    let { fights, frozen } = card(event.date);
    inTransaction(() => {
      for (const bout of bouts) {
        const match = matchBout(bout, fights);
        const lines = match && !frozen.has(match.fight.id) ? boutLines(bout) : null;
        if (!match || !lines) continue;
        const [open1, open2] = match.reversed ? [lines.open[1], lines.open[0]] : lines.open;
        const [close1, close2] = match.reversed ? [lines.close[1], lines.close[0]] : lines.close;
        upsertLine.run(match.fight.id, open1, close1, open2, close2, bout.url, now, now);
        if (reread.has(match.fight.id)) replaceOpen.run(open1, open2, match.fight.id);
        total.lines++;
      }
    });
    if (!props) continue;
    const priced = bouts.filter((bout) => bout.propCount > 0 && matchBout(bout, fights));
    const boards = await fightOddsProps(priced.map((bout) => bout.slug));
    ({ fights, frozen } = card(event.date));
    inTransaction(() => {
      for (const bout of priced) {
        const match = matchBout(bout, fights);
        if (!match || frozen.has(match.fight.id)) continue;
        const { fight, reversed } = match;
        const odds = boutProps(boards.get(bout.slug) ?? [], bout, reversed, [fight.f1_name, fight.f2_name]);
        // A board with no book prices leaves the bout to BestFightOdds.
        if (!Object.keys(odds.f1).length && !Object.keys(odds.f2).length && !odds.additional.length) continue;
        upsertProps.run(fight.id, JSON.stringify({
          version: METHOD_ODDS_VERSION, f1_id: fight.f1_id, f2_id: fight.f2_id, f1: odds.f1, f2: odds.f2, additional: odds.additional,
        }), bout.url, Date.now());
        total.props++;
      }
    });
  }
  return total;
}

/** Closing lines for completed bouts BestFightOdds never priced (a missing
 *  undercard, a board filed under another card), from FightOdds.io's board for
 *  the same date. A completed board holds each bout's last pre-fight quote.
 *  Existing prices are never replaced. */
export async function syncPastFightOdds(eventId?: string): Promise<number> {
  const dates = (db.prepare(`
    SELECT DISTINCT e.date FROM fights f JOIN events e ON e.id = f.event_id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 1 AND e.date >= '2008-01-01' AND o.f1_close IS NULL AND (? IS NULL OR e.id = ?)
    ORDER BY e.date DESC
  `).all(eventId ?? null, eventId ?? null) as { date: string }[]).map((row) => row.date);
  const selectFights = db.prepare(`
    SELECT f.id, f.f1_id, f.f2_id, f.f1_name, f.f2_name FROM fights f
    JOIN events e ON e.id = f.event_id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 1 AND e.date = ? AND o.f1_close IS NULL
  `);
  const upsert = db.prepare(`
    INSERT INTO odds (fight_id, f1_open, f1_close, f2_open, f2_close, source_url, final, checked_at, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(fight_id) DO UPDATE SET
      f1_open = excluded.f1_open, f1_close = excluded.f1_close, f2_open = excluded.f2_open, f2_close = excluded.f2_close,
      source_url = excluded.source_url, final = 1, checked_at = excluded.checked_at, fetched_at = excluded.fetched_at
    WHERE odds.f1_close IS NULL
  `);
  let stored = 0;
  for (const date of dates) {
    const boards = (await fightOddsEvents(date)).filter((event) => event.date === date);
    for (const board of boards) {
      const bouts = await fightOddsBoard(board.pk);
      const fights = (selectFights.all(date) as { id: string; f1_id: string; f2_id: string; f1_name: string; f2_name: string }[])
        .map((row) => ({ ...row, names1: oddsNames(row.f1_id, row.f1_name), names2: oddsNames(row.f2_id, row.f2_name) }));
      for (const bout of bouts) {
        const match = matchBout(bout, fights);
        if (!match || !boutLines(bout)) continue;
        const lines = boutLines(await fightOddsOpeners(bout)) ?? boutLines(bout)!;
        const [open1, open2] = match.reversed ? [lines.open[1], lines.open[0]] : lines.open;
        const [close1, close2] = match.reversed ? [lines.close[1], lines.close[0]] : lines.close;
        const now = Date.now();
        stored += Number(upsert.run(match.fight.id, open1, close1, open2, close2, bout.url, now, now).changes);
      }
    }
  }
  return stored;
}

/**
 * Odds backfill. BestFightOdds keeps a fighter's whole career on one page, so
 * we harvest per fighter (2 requests) instead of per fight (3+), and match each
 * row back to our fights by opponent and date. Fighters with the most bouts go
 * first, so early passes cover the most fights per request.
 */
let oddsBackfillRunning = false;

export type OddsBackfillResult = { selected: number; scanned: number; filled: number; failed: number };

export async function syncOddsBackfill(limit: number): Promise<OddsBackfillResult> {
  if (oddsBackfillRunning) return { selected: 0, scanned: 0, filled: 0, failed: 0 };
  oddsBackfillRunning = true;
  try {
    const targets = db.prepare(`
      SELECT fr.id, fr.name, fr.bfo_url, COUNT(*) AS missing
      FROM fighters fr
      JOIN fights f ON f.f1_id = fr.id OR f.f2_id = fr.id
      JOIN events e ON e.id = f.event_id
      LEFT JOIN odds o ON o.fight_id = f.id
      WHERE e.complete = 1 AND o.f1_close IS NULL
        AND (fr.bfo_checked_at IS NULL OR fr.bfo_checked_at < ?)
      GROUP BY fr.id
      ORDER BY missing DESC
      LIMIT ?
    `).all(Date.now() - 30 * DAY, limit) as
      { id: string; name: string; bfo_url: string | null; missing: number }[];

    if (!targets.length) return { selected: 0, scanned: 0, filled: 0, failed: 0 };

    const markChecked = db.prepare("UPDATE fighters SET bfo_url = ?, bfo_checked_at = ? WHERE id = ?");
    const fightsOf = db.prepare(`
      SELECT f.id, f.f1_id, f.f2_id, f.f1_name, f.f2_name, e.date
      FROM fights f JOIN events e ON e.id = f.event_id
      WHERE (f.f1_id = ? OR f.f2_id = ?) AND e.complete = 1
    `);
    const upsert = db.prepare(`
      INSERT INTO odds (fight_id, f1_open, f1_close, f2_open, f2_close, source_url, final, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(fight_id) DO UPDATE SET
        f1_open = COALESCE(odds.f1_open, excluded.f1_open),
        f1_close = COALESCE(odds.f1_close, excluded.f1_close),
        f2_open = COALESCE(odds.f2_open, excluded.f2_open),
        f2_close = COALESCE(odds.f2_close, excluded.f2_close),
        source_url = COALESCE(odds.source_url, excluded.source_url),
        final = 1, fetched_at = excluded.fetched_at
    `);

    let filled = 0;
    let scanned = 0;
    let failed = 0;
    for (const fighter of targets) {
      let history: Awaited<ReturnType<typeof scrapeFighterOddsHistory>> = null;
      try {
        history = await scrapeFighterOddsHistory(oddsNames(fighter.id, fighter.name), fighter.bfo_url);
      } catch (err) {
        // Transient source/network failures must remain immediately retryable.
        failed++;
        log(`odds backfill failed for ${fighter.name}:`, String(err));
        continue;
      }
      scanned++;
      markChecked.run(history?.url ?? fighter.bfo_url, Date.now(), fighter.id);
      if (!history) continue;

      const ourFights = fightsOf.all(fighter.id, fighter.id) as {
        id: string; f1_id: string; f2_id: string; f1_name: string; f2_name: string; date: string;
      }[];

      const oppOfFight = (f: (typeof ourFights)[number]) => normName(f.f1_id === fighter.id ? f.f2_name : f.f1_name);
      for (const row of history.rows) {
        if (!consistentMoneyline(row.self.close, row.opp.close)) continue;
        const oppKey = normName(row.opponent);
        if (!row.date) {
          // An undated row identifies a bout only when it is the source's one
          // listing of this exact pairing and the pair fought exactly once.
          // Cancelled bookings stay listed too, so anything else is skipped.
          const listings = history.rows.filter((other) => normName(other.opponent) === oppKey);
          const bouts = ourFights.filter((f) => oppOfFight(f) === oppKey);
          if (listings.length !== 1 || bouts.length !== 1 || !row.self.close || !row.opp.close) continue;
          const [bout] = bouts;
          const selfIsF1 = bout.f1_id === fighter.id;
          upsert.run(bout.id, selfIsF1 ? row.self.open : row.opp.open, selfIsF1 ? row.self.close : row.opp.close,
            selfIsF1 ? row.opp.open : row.self.open, selfIsF1 ? row.opp.close : row.self.close, history.url, Date.now());
          filled++;
          continue;
        }
        const oppShort = firstLastName(row.opponent);

        // Same fighter + same date is already near-unique; the opponent check
        // guards the tournament era, when one fighter fought twice in a night.
        const sameDate = ourFights.filter((f) => Math.abs(daysBetween(f.date, row.date)) <= 2);
        const match =
          sameDate.find((f) => oppOfFight(f) === oppKey) ??
          sameDate.find((f) => firstLastName(oppOfFight(f)) === oppShort) ??
          (sameDate.length === 1 ? sameDate[0] : undefined);
        if (!match) continue;

        const selfIsF1 = match.f1_id === fighter.id;
        upsert.run(
          match.id,
          selfIsF1 ? row.self.open : row.opp.open,
          selfIsF1 ? row.self.close : row.opp.close,
          selfIsF1 ? row.opp.open : row.self.open,
          selfIsF1 ? row.opp.close : row.self.close,
          history.url,
          Date.now(),
        );
        filled++;
      }
    }
    log(`odds backfill: ${scanned}/${targets.length} fighters scanned, ${filled} fight lines stored, ${failed} failed`);
    return { selected: targets.length, scanned, filled, failed };
  } finally {
    oddsBackfillRunning = false;
  }
}

// ---------------------------------------------------------------------------
// images

let imagesRunning = false;

async function syncImages(limit: number): Promise<void> {
  if (imagesRunning) return;
  imagesRunning = true;
  try {
    await syncImagesInner(limit);
  } finally {
    imagesRunning = false;
  }
}

async function syncImagesInner(limit: number): Promise<void> {
  const now = Date.now();
  // Fighters we actually show, most visible first: ranked (division order),
  // then upcoming cards, then anyone who fought in the last 60 days.
  const rows = db.prepare(`
    SELECT fr.id, fr.name, fr.photo_url, fr.photo_full_url, fr.photo_checked_at, MIN(p.pri) AS pri
    FROM fighters fr
    JOIN (
      SELECT fighter_id AS id, -1 AS pri FROM image_queue
      UNION ALL
      SELECT fighter_id AS id, div_pos AS pri FROM rankings WHERE fighter_id != ''
      UNION ALL
      SELECT f.f1_id, 100 FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now')
      UNION ALL
      SELECT f.f2_id, 100 FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now')
      UNION ALL
      SELECT f.f1_id, 200 FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now', '-60 days') AND e.date < date('now')
      UNION ALL
      SELECT f.f2_id, 200 FROM fights f JOIN events e ON e.id = f.event_id WHERE e.date >= date('now', '-60 days') AND e.date < date('now')
      UNION ALL
      -- everyone else who has ever fought, so historical cards fill in over time
      SELECT f1_id, 300 FROM fights
      UNION ALL
      SELECT f2_id, 300 FROM fights
    ) p ON p.id = fr.id
    GROUP BY fr.id
    ORDER BY pri ASC
  `).all() as {
    id: string; name: string; photo_url: string | null; photo_full_url: string | null;
    photo_checked_at: number | null; pri: number;
  }[];

  const due = rows.filter((r) => {
    if (r.photo_checked_at == null) return true;
    const age = now - r.photo_checked_at;
    // A fighter still missing either picture is retried on the shorter cycle:
    // ufc.com adds full-body art when someone becomes worth photographing.
    // Anyone booked or ranked is retried every two hours: a debutant's photos
    // go up during fight week, and a daily retry could leave them faceless
    // until the card is over.
    if (!r.photo_url || !r.photo_full_url) return age > (r.pri <= 100 ? 2 * HOUR : DAY);
    // ufc.com re-shoots an athlete for the card they are on, so anyone ranked,
    // booked, or freshly off a card is looked at again within days rather than
    // carrying last year's face into fight week. A month is the right cycle for
    // the rest of the roster, whose pictures only change when they fight again.
    return age > (r.pri <= 200 ? 3 * DAY : 30 * DAY);
  });

  const update = db.prepare("UPDATE fighters SET photo_url = ?, photo_full_url = ?, photo_checked_at = ? WHERE id = ?");
  for (const fighter of due.slice(0, limit)) {
    const images = await scrapeFighterImages(fighter.name);
    // A scrape that comes back empty never erases a picture we already have.
    update.run(
      images.headshot ?? fighter.photo_url,
      images.fullBody ?? fighter.photo_full_url,
      Date.now(),
      fighter.id,
    );
    db.prepare("DELETE FROM image_queue WHERE fighter_id = ?").run(fighter.id);
  }
  if (due.length) log(`images: refreshed ${Math.min(due.length, limit)}, ${Math.max(0, due.length - limit)} still due`);
}

/**
 * Bulk photo harvest from ufc.com's athlete directory (~420 pages). Fills every
 * fighter whose name matches exactly one roster entry and who has no photo yet.
 * Long-running; kicked off in parallel with the tick and resumable via meta
 * "athlete_dir_page" so a restart continues where it stopped.
 */
let directoryRunning = false;

async function syncAthleteDirectory(): Promise<void> {
  if (directoryRunning) return;
  directoryRunning = true;
  try {
    const nameToIds = new Map<string, string[]>();
    for (const row of db.prepare("SELECT id, norm_name FROM fighters").all() as { id: string; norm_name: string }[]) {
      const list = nameToIds.get(row.norm_name) ?? [];
      list.push(row.id);
      nameToIds.set(row.norm_name, list);
    }

    // A directory headshot is not a completed athlete-page image check.
    // Leave photo_checked_at alone so the full-body pass can run immediately.
    const update = db.prepare(
      "UPDATE fighters SET photo_url = ? WHERE id = ? AND photo_url IS NULL",
    );
    let page = Number(getMeta("athlete_dir_page") ?? "0");
    let matched = 0;

    for (; page < 600; page++) {
      const athletes = await scrapeAthleteDirectoryPage(page);
      if (athletes === null) break;
      for (const a of athletes) {
        const ids = nameToIds.get(normName(a.name));
        if (ids?.length === 1) {
          matched += (update.run(a.img, ids[0]).changes as number) > 0 ? 1 : 0;
        }
      }
      setMeta("athlete_dir_page", String(page + 1));
      if (page % 50 === 0) log(`athlete directory: page ${page}, ${matched} photos added this run`);
    }

    setMeta("athlete_dir_page", "0");
    touchMeta("athlete_dir_synced_at");
    log(`athlete directory sync done (${matched} photos added)`);
  } finally {
    directoryRunning = false;
  }
}

// ---------------------------------------------------------------------------
// scheduler

type EventRow = { id: string; name: string; date: string; complete: number; detail_fetched_at: number | null };

/** A job that resolves to this read nothing (it was not due), which says nothing of its source. */
const NOT_DUE = Symbol("not due");
function guarded(name: string, fn: () => Promise<unknown>): Promise<void> {
  return fn().then((read) => { if (read !== NOT_DUE) outageReport(name, null, Date.now(), true); }, (err) => {
    if (err instanceof SourceCatchingUp) { outageReport(name, err, Date.now(), true); log(`sync retry later [${name}]:`, err.message); return; }
    if (!outageReport(name, err)) {
      // While a host refuses us every job that needs it fails at once, some
      // every few seconds: the day's report covers them.
      if (!(err instanceof HttpRateLimitError && err.blocked)) log(`sync retry later [${name}]:`, String(err));
      return;
    }
    log(`SYNC ERROR [${name}]:`, String(err));
    recordSyncError(name, err);
  });
}

// An outage can outlast the live window. Space failures too, and give
// other cards a turn if one is persistently unreadable.
const recoveryAttempts = new Map<string, number>();
export function overdueCards(events: EventRow[], now: number): EventRow[] {
  const last = (e: EventRow) => Math.max(e.detail_fetched_at ?? 0, recoveryAttempts.get(e.id) ?? 0);
  return events.filter(e => !e.complete && e.detail_fetched_at != null && resultOverdue(e.date, now)
    && now - last(e) >= 15 * 60_000).sort((a, b) => last(a) - last(b)).slice(0, 3);
}

const liveRefreshes = new Map<string, Promise<void>>();
const liveAttempts = new Map<string, number>();
/** False when the card was not due a read. */
export async function refreshLiveEvent(eventId: string): Promise<boolean> {
  const running = liveRefreshes.get(eventId);
  if (running) return running.then(() => true);
  const event = db.prepare("SELECT date, complete, detail_fetched_at FROM events WHERE id = ?").get(eventId) as EventRow | undefined;
  if (!event || !isFightDay(event.date)) return false;
  const now = Date.now();
  const interval = event.complete ? 120_000 : LIVE_EVENT_INTERVAL;
  if (now - Math.max(event.detail_fetched_at ?? 0, liveAttempts.get(eventId) ?? 0) < interval) return false;
  liveAttempts.set(eventId, now);
  const work = syncEventDetail(eventId).finally(() => liveRefreshes.delete(eventId));
  liveRefreshes.set(eventId, work);
  await work;
  return true;
}

let liveTicking = false;
export async function syncLiveEvents(): Promise<void> {
  if (liveTicking) return;
  liveTicking = true;
  try {
    const events = db.prepare(`SELECT id, date, main_card_at, prelims_at, early_prelims_at FROM events
      WHERE date >= date('now', '-1 day') AND date <= date('now') ORDER BY date DESC`)
      .all() as { id: string; date: string; main_card_at: number | null; prelims_at: number | null; early_prelims_at: number | null }[];
    for (const event of events) {
      await guarded(`live_event ${event.id}`, async () => await refreshLiveEvent(event.id) || NOT_DUE);
      // Pick up results during the card, without waiting for the main event.
      // Missing stats go first; completed stats keep receiving corrections.
      const fights = db.prepare(`SELECT id, f1_outcome, f2_outcome, detail_json, detail_fetched_at FROM fights
        WHERE event_id = ? AND (f1_outcome IS NOT NULL OR f2_outcome IS NOT NULL)
        ORDER BY detail_fetched_at ASC`).all(event.id) as { id: string; f1_outcome: string | null; f2_outcome: string | null; detail_json: string | null; detail_fetched_at: number | null }[];
      for (const fight of fights) if (liveDetailDue(fight)) await guarded(`live_stats ${fight.id}`, () => syncFightDetail(fight.id));
      // The bout being fought now has no result yet, so the query above never
      // reaches it — and it is the one whose numbers are moving. UFCStats
      // publishes its round totals as they happen, so keep it warm rather than
      // waiting for a reader to ask for it. A card fills in from the bottom up,
      // so that bout is the lowest on the card still without an outcome.
      // Before the first result, the opener is watched from the announced
      // start: its page turning into statistics is what confirms it is live.
      const announced = [event.main_card_at, event.prelims_at, event.early_prelims_at].filter((at): at is number => at != null);
      if (fights.length || announced.some((at) => at <= Date.now())) {
        const underway = cardOrder(db.prepare(`SELECT id, ord, segment, card_pos, f1_outcome, f2_outcome, detail_json, detail_fetched_at FROM fights
          WHERE event_id = ? ORDER BY ord`)
          .all(event.id) as { id: string; ord: number; segment: string | null; card_pos: number | null; f1_outcome: string | null; f2_outcome: string | null; detail_json: string | null; detail_fetched_at: number | null }[])
          .findLast((fight) => fight.f1_outcome == null && fight.f2_outcome == null);
        if (underway && liveDetailDue(underway)) await guarded(`live_stats ${underway.id}`, () => syncFightDetail(underway.id));
      }
    }
  } finally { liveTicking = false; }
}

let ticking = false;

let mmaDecisionsReading: Promise<void> | null = null;
let wikiDeductionsReading: Promise<void> | null = null;

export async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const today = todayIso();

    await syncLiveEvents();

    // 1. Events list: every 10 minutes, so a new card appears almost at once.
    if (metaAgeMs("events_list_synced_at") > CARD_INTERVAL) await guarded("events_list", syncEventsList);

    // 1b. Discover newly announced pages as often as their card sections.
    if (metaAgeMs("event_schedules_synced_at") >= CARD_INTERVAL) {
      await guarded("event_schedules", syncEventSchedules);
    }

    const events = db.prepare("SELECT id, name, date, complete, detail_fetched_at FROM events ORDER BY date DESC").all() as EventRow[];
    const now = Date.now();
    // Upcoming bookings and sections take priority over daily backfills.
    const upcoming = events.filter((e) => e.date > today).sort((a, b) => a.date.localeCompare(b.date));
    for (const e of upcoming) {
      if (!e.detail_fetched_at || now - e.detail_fetched_at >= CARD_INTERVAL) {
        await guarded(`upcoming_event ${e.name}`, () => syncEventDetail(e.id));
      }
    }
    await syncUpcomingCardSections(Date.now());
    for (const e of overdueCards(events, now)) {
      recoveryAttempts.set(e.id, now);
      await guarded("overdue_event " + e.name, async () => {
        await syncEventDetail(e.id);
        recoveryAttempts.delete(e.id);
      });
    }

    // 2. Roster: daily, or right after an event completes.
    if (metaAgeMs("roster_synced_at") > DAY || getMeta("roster_stale") === "1") {
      await guarded("roster", syncRoster);
    }

    // 2b. Signings and releases: Wikipedia's list is edited through the day,
    //     so its revision is checked often and the page read only on a change;
    //     ufc.com's athlete pages show departures before anyone reports them.
    //     Wikipedia answers 503 to part of its API traffic for an hour or two
    //     at a time, and a release reported a little later loses nothing.
    if (metaAgeMs("roster_moves_checked_at") > 10 * 60_000) {
      await guarded("roster_moves", () => syncRosterMoves().catch((err) => waitOut("roster_moves", "roster_moves_synced_at", 2 * HOUR, err)));
    }
    //     ufc.com lists its newest athlete profiles first: one page every 5
    //     minutes sees a signing as soon as its profile exists.
    if (metaAgeMs("ufc_signings_checked_at") > 5 * 60_000) await guarded("ufc_signings", syncUfcSignings);
    //     News: every outlet's feed at once, every ten minutes.
    if (metaAgeMs("news_checked_at") > 10 * 60_000) await guarded("news", () => syncNews());
    await guarded("ufc_statuses", () => syncUfcStatuses());

    // 4. Archive discovery and placement follow upcoming cards. A completed
    //    card is read once, in bounded batches; it cannot block a future card.
    if (getMeta("schedule_archive_done") !== "1" && metaAgeMs("schedule_archive_at") > 60_000) {
      await guarded("schedule_archive", syncScheduleArchive);
      touchMeta("schedule_archive_at");
    }
    const segmentTargets = db.prepare(`SELECT id, name, date, complete, segments_fetched_at FROM events
      WHERE ufc_slug IS NOT NULL AND segments_fetched_at IS NULL AND complete = 1
      ORDER BY date DESC LIMIT 25`).all() as { id: string; name: string }[];
    for (const e of segmentTargets) {
      await guarded(`card_segments ${e.name}`, () => syncEventSegments(e.id));
    }

    // 5. Backfill: past events never fetched, newest first, a batch per tick.
    const missing = events.filter((e) => e.detail_fetched_at == null && e.date <= today);
    for (const e of missing.slice(0, 150)) {
      await guarded(`backfill ${e.name}`, () => syncEventDetail(e.id));
    }
    if (missing.length > 150) log(`backfill: ${missing.length - 150} events remaining`);

    // 5b. Just-finished cards: UFCStats keeps rewriting summary numbers after
    //     the last result, and fight details are checked against them.
    const settling = events.filter((e) => e.complete === 1 && e.date <= today && daysBetween(e.date, today) <= 3);
    for (const e of settling) {
      if (!e.detail_fetched_at || now - e.detail_fetched_at > 15 * 60_000) {
        await guarded(`settled_event ${e.name}`, () => syncEventDetail(e.id));
      }
    }

    // 6. Rankings: every 6h (UFC updates weekly).
    if (metaAgeMs("rankings_synced_at") > 6 * HOUR) await guarded("rankings", syncRankings);
    // Past lists, once, in the background: Wayback is slow.
    void guarded("ranking_history", backfillRankingHistory);
    // Points taken by the referee and media scores in recent decisions, from
    // MMA Decisions. A few minutes of page reads while the archive fills in,
    // so it runs beside the tick rather than holding it up.
    if (!mmaDecisionsReading && metaAgeMs("point_deductions_checked_at") > HOUR) {
      touchMeta("point_deductions_checked_at");
      mmaDecisionsReading = guarded("point_deductions", () => syncRecentPointDeductions())
        .finally(() => { mmaDecisionsReading = null; });
    }
    // Until MMA Decisions has them, the penalties each recent card's Wikipedia
    // results notes state: one small read per card.
    // Beside the tick, like MMA Decisions: a slow Wikipedia must not hold up odds.
    if (!wikiDeductionsReading && metaAgeMs("wiki_deductions_checked_at") > HOUR) {
      touchMeta("wiki_deductions_checked_at");
      wikiDeductionsReading = guarded("wiki_deductions", () => syncWikiPointDeductions())
        .finally(() => { wikiDeductionsReading = null; });
    }

    // 7. Fight-detail pages: upcoming events within 14 days (tale of the tape)
    //    and recent past events. Recently completed stats are refreshed because
    //    UFCStats can publish corrections after the first result goes live.
    const detailTargets = db.prepare(`
      SELECT f.id, f.detail_fetched_at, e.complete, e.date FROM fights f
      JOIN events e ON e.id = f.event_id
      WHERE (e.date > date('now') AND e.date <= date('now', '+14 days'))
         OR (e.complete = 1 AND e.date >= date('now', '-30 days'))
      ORDER BY e.date ASC
    `).all() as { id: string; detail_fetched_at: number | null; complete: number; date: string }[];
    for (const f of detailTargets) {
      const stale = f.complete
        ? f.detail_fetched_at == null || now - f.detail_fetched_at > (daysBetween(f.date, today) <= 2 ? 15 * 60_000 : DAY)
        : f.detail_fetched_at == null || now - f.detail_fetched_at > 3 * DAY;
      if (stale) await guarded(`fight_detail ${f.id}`, () => syncFightDetail(f.id));
    }

    // 7b. Stored stats that contradict their card, anywhere in the archive.
    //     Six-hourly, a handful at a time: this is the backstop for a bout
    //     whose page was captured mid-fight and then aged out of every window
    //     above, which is exactly how a round goes missing and stays missing.
    if (metaAgeMs("stats_repair_at") > 6 * HOUR) {
      // `stats_repair_at` spaces the passes; `stats_repair_ok_at` is Admin's "last succeeded".
      await guarded("stats_repair", async () => { await repairContradictedFightStats(); touchMeta("stats_repair_ok_at"); });
      touchMeta("stats_repair_at");
    }

    // Resume any failed/interrupted historical stats import without delaying
    // the live-event and recent-correction work above.
    if (!historicalFightDetailsRunning) void guarded("fight_stats_backfill", backfillHistoricalFightDetails);

    // Persist the interim/undisputed distinction for historical title bouts.
    // This gradually eliminates first-view work on fighter championship trails.
    if (!titleTypesRunning) void guarded("title_type_backfill", () => syncMissingTitleTypes());
    if (!bonusBackfillRunning) void guarded("bonus_backfill", () => syncMissingBonuses());
    if (!weightMissRunning) void guarded("weight_misses", async () => { await syncWeightMisses(); });
    if (!catchWeightsRunning) void guarded("catch_weights", async () => { await syncCatchWeights(); });
    if (!venueArchiveRunning) void guarded("venue_archive", () => syncVenueArchive());
    if (!wikiInfoRunning) void guarded("event_articles", () => syncEventWikiInfo());
    void guarded("fight_pay", async () => { await syncFightPay(); });
    await guarded("replacement_notices", async () => { applyVerifiedReplacementNotices(); });
    // Broadcast crews come from a short-lived feed, read alongside the tick.
    void guarded("event_crew", () => syncCrew());

    // 8. FightOdds.io's boards every five minutes (props every thirty).
    if (!fightOddsRunning && metaAgeMs("fightodds_tried_at") > 5 * 60_000) {
      fightOddsRunning = true;
      touchMeta("fightodds_tried_at");
      const props = metaAgeMs("fightodds_props_at") > 30 * 60_000;
      void guarded("fightodds", async () => {
        try {
          await syncFightOdds({ props });
          touchMeta("fightodds_read_at");
          if (props) touchMeta("fightodds_props_at");
          setMeta("fightodds_error", "");
        } catch (err) {
          setMeta("fightodds_error", String(err));
          // FightOdds.io drops out for minutes at a time (Cloudflare 502s, rate
          // limits, its database closing connections); the next pass five
          // minutes on reads it again. Only an outage past half an hour is news.
          waitOut("fightodds", "fightodds_read_at", 30 * 60_000, err);
        }
      }).finally(() => { fightOddsRunning = false; });
    }
    if (metaAgeMs("kalshi_odds_at") > 5 * 60_000) {
      touchMeta("kalshi_odds_at");
      if (!kalshiRunning) {
        kalshiRunning = true;
        void guarded("kalshi_odds", async () => { await syncKalshiOdds(); touchMeta("kalshi_odds_read_at"); }).finally(() => { kalshiRunning = false; });
      }
    }
    db.prepare(
      "UPDATE odds SET final = 1 WHERE final = 0 AND fight_id IN (SELECT f.id FROM fights f JOIN events e ON e.id = f.event_id WHERE e.complete = 1)",
    ).run();
    db.prepare(`UPDATE method_odds SET final = 1 WHERE final = 0 AND (source_url LIKE 'https://fightodds.io/%' OR source_url LIKE 'https://kalshi.com/%')
      AND fight_id IN (SELECT f.id FROM fights f JOIN events e ON e.id = f.event_id WHERE e.complete = 1)`).run();

    // 9. Images: ufc.com is slow (~8s/page), so run this alongside the tick
    //    rather than inside it — fight results must never wait on headshots.
    if (!imagesRunning) void guarded("images", () => syncImages(60));

    // 10. Bulk directory harvest: weekly, in parallel (per-host throttling in
    //     http.ts keeps ufc.com requests serialized and polite regardless).
    if (metaAgeMs("athlete_dir_synced_at") > 7 * DAY && !directoryRunning) {
      void guarded("athlete_directory", syncAthleteDirectory);
    }

    // 11. Historical odds, also in parallel — a long tail that must never
    //     hold up results or rankings.
    if (!oddsBackfillRunning) {
      void guarded("odds_backfill", async () => { await syncOddsBackfill(200); });
    }
    if (metaAgeMs("fightodds_past_at") > DAY) {
      touchMeta("fightodds_past_at");
      void guarded("fightodds_past", async () => { await syncPastFightOdds(); });
    }
    if (!methodOddsBackfillRunning) {
      void guarded("method_odds_backfill", async () => { await syncMethodOddsBackfill(20); });
    }
    // 11b. Cancelled bouts from FightOdds.io's boards: the archive once, a
    //      batch a pass, and every coming card each six hours.
    if (metaAgeMs("cancelled_bouts_at") > 10 * 60_000) {
      touchMeta("cancelled_bouts_at");
      void guarded("cancelled_bouts", async () => { await syncCancelledBouts(); });
    }

    // 12. Birth dates, in parallel on the ufcstats queue. Live results share
    //     that queue, but each page is one request so nothing waits long.
    if (!birthDatesRunning) void guarded("birth_dates", () => syncBirthDates(80));

    // 13. Complete professional records. This has its own politely throttled
    //     host queue, so it cannot delay UFCStats results or rankings.
    void guarded("career_records", () => syncCareerRecords(40));

    // 14. Anti-doping test counts: the source posts weekly, so read it daily
    //     (a failed read retried every three hours) and tie names again.
    if (metaAgeMs("antidoping_synced_at") > DAY && metaAgeMs("antidoping_tried_at") > 3 * HOUR) {
      touchMeta("antidoping_tried_at");
      void guarded("antidoping", async () => {
        try {
          await syncAntidopingTests();
          touchMeta("antidoping_synced_at");
          setMeta("antidoping_error", "");
        } catch (err) {
          setMeta("antidoping_error", String(err));
          throw err;
        }
      });
    }

    setMeta("last_tick_at", String(Date.now()));
  } finally {
    ticking = false;
  }
}

// The full tick and a pass over individual fighter pages can each take
// minutes. Keep the boards on their own clock with one pass of each kind
// at a time. Select fallback pages only after storing the board prices.
let boardsRunning = false;
let fighterPagesRunning = false;
async function refreshUpcomingBooks(): Promise<void> {
  if (boardsRunning) return;
  boardsRunning = true;
  try {
    await guarded("upcoming_method_odds", () => syncUpcomingMethodOdds());
    if (!fighterPagesRunning) {
      fighterPagesRunning = true;
      void guarded("upcoming_odds", () => syncUpcomingOdds()).finally(() => { fighterPagesRunning = false; });
    }
  } finally {
    boardsRunning = false;
  }
}

export function startScheduler(): void {
  startPotentialMatchupSync();
  void refreshUpcomingBooks();
  setInterval(() => void refreshUpcomingBooks(), 60_000);
  void syncLiveEvents();
  setInterval(() => void syncLiveEvents().catch(err => log("live refresh failed:", String(err))), 10_000);
  // Verdict MMA round cards and community scorecards, on their own clock so a
  // long tick can't hold back a fight-night tally. The pass decides what is due.
  setInterval(() => void guarded("verdict_scorecards", async () => { await syncVerdictScorecards(); }), 30_000);
  // The promotion's own round cards for each decision (ufc-judge-rounds.ts);
  // the pass decides what is due.
  setInterval(() => void guarded("ufc_judge_rounds", async () => { await syncUfcJudgeRounds(); }), 60_000);
  // Verdict MMA's fans' picks: cards still taking them, and a walk through
  // the archive one card at a time (verdict-picks.ts).
  setInterval(() => void guarded("verdict_picks", async () => await syncVerdictPicks() || NOT_DUE), 30_000);
  // The bout being fought on Verdict: its rounds open ours, its fans' average
  // joins the Score tab (verdict-live.ts). Idle unless a card is on today.
  setInterval(() => void guarded("verdict_live", () => syncVerdictLive()), VERDICT_LIVE_MS);
  void tick();
  // Full historical totals power Actions attempts, accuracy, targets, position,
  // and control. Run continuously in the background and resume after restarts.
  void guarded("fight_stats_backfill", backfillHistoricalFightDetails);
  void guarded("career_records", () => syncCareerRecords(40));
  setInterval(() => void tick(), 60_000);
}
