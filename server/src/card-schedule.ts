import type { CardSegment, ScrapedEventSchedule, ScrapedFeedBout, ScrapedSegmentBout } from "./scrape/ufccom.ts";
import { firstLastName, normName } from "./util.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
export const CARD_REFRESH_INTERVAL = 10 * 60_000;

/** Every due upcoming card, nearest first. Archive work must not consume this
 * budget, and an announcement beyond the first 25 cards still gets checked. */
export function upcomingSegmentTargets<T extends { date: string; complete: number; segments_fetched_at: number | null }>(events: T[], now: number): T[] {
  const oldest = new Date(now - 2 * DAY).toISOString().slice(0, 10);
  return events.filter(event => !event.complete && event.date >= oldest
    && (event.segments_fetched_at == null || now - event.segments_fetched_at >= CARD_REFRESH_INTERVAL))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const startOfDay = (at: number) => Math.floor(at / DAY) * DAY;

/** The words a card is actually known by: the two names in its headline bout.
 *  "UFC Fight Night: Hooker vs. Parnasse" and "Hooker vs Parnasse" share them;
 *  the promotion, the number and the joining words are what differ. */
const STOP = new Set(["ufc", "fight", "night", "vs", "the", "and", "on", "espn", "abc", "fox", "live", "card"]);
function nameTokens(text: string): Set<string> {
  return new Set(
    firstLastName(text.replace(/[:.]/g, " ")).split(" ")
      .concat(text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" "))
      .filter((token) => token.length > 2 && !STOP.has(token)),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared;
}

/** Finds ufc.com's schedule for one of our events: starting within a day
 * (ufc.com is UTC), confirmed by the headline bout. */
export function matchEventSchedule(
  event: { name: string; date: string },
  schedules: ScrapedEventSchedule[],
): ScrapedEventSchedule | null {
  const eventDay = Date.parse(`${event.date}T00:00:00Z`);
  if (!Number.isFinite(eventDay)) return null;
  const wanted = nameTokens(event.name);
  let best: { schedule: ScrapedEventSchedule; score: number; distance: number } | null = null;
  let ambiguous = false;
  for (const schedule of schedules) {
    const start = schedule.earlyPrelimsAt ?? schedule.prelimsAt ?? schedule.mainCardAt;
    if (start == null) continue;
    // A card that starts at 22:00 in the Americas is already tomorrow in UTC.
    const distance = Math.min(
      Math.abs(startOfDay(start) - eventDay),
      Math.abs(startOfDay(start - 6 * HOUR) - eventDay),
    );
    if (distance > DAY) continue;
    const score = overlap(wanted, nameTokens(schedule.headline));
    const number = /\bUFC\s+(\d+)\b/i.exec(event.name)?.[1];
    const sourceNumber = /(?:^|-)ufc-(\d+)(?:-|$)/i.exec(schedule.slug)?.[1];
    if (number && sourceNumber && number !== sourceNumber) continue;
    // Two cards can share a day; nothing but the names can separate them.
    if (!score && distance > 0) continue;
    if (!best || score > best.score || (score === best.score && distance < best.distance)) {
      best = { schedule, score, distance };
      ambiguous = false;
    } else if (score === best.score && distance === best.distance && schedule.slug !== best.schedule.slug) {
      ambiguous = true;
    }
  }
  return !ambiguous ? best?.schedule ?? null : null;
}

const pairKey = (f1: string, f2: string) => [firstLastName(f1), firstLastName(f2)].sort().join("|");

/** Whether a page's card and ours share at least one pairing by name. One that
 *  shares none is another event's page. */
export function sharesBout(
  fights: { f1_name: string; f2_name: string }[],
  bouts: { f1: string; f2: string }[],
): boolean {
  const pairs = new Set(bouts.map((bout) => pairKey(bout.f1, bout.f2)));
  return fights.some((fight) => pairs.has(pairKey(fight.f1_name, fight.f2_name)));
}

/** Our bouts a whole ufc.com feed no longer lists. A feed bout we can't pair
 *  that shares any name with one of ours may be that bout, spelled another way
 *  or with a new opponent, so ours stays. A feed without most of our card is
 *  no evidence about the rest. */
export function boutsOffFeed<T extends { f1_name: string; f2_name: string }>(fights: T[], feed: { f1: string; f2: string }[]): T[] {
  const ours = new Set(fights.map(fight => pairKey(fight.f1_name, fight.f2_name)));
  const listed = new Set(feed.map(bout => pairKey(bout.f1, bout.f2)));
  if (listed.size !== feed.length) return []; // Duplicate pairings cannot confirm a cancellation.
  const missing = fights.filter(fight => !listed.has(pairKey(fight.f1_name, fight.f2_name)));
  if (missing.length * 2 >= fights.length) return [];
  const words = (f1: string, f2: string) => normName(`${f1} ${f2}`).split(" ").filter(Boolean);
  const unpaired = new Set(feed.filter(bout => !ours.has(pairKey(bout.f1, bout.f2))).flatMap(bout => words(bout.f1, bout.f2)));
  return missing.filter(fight => !words(fight.f1_name, fight.f2_name).some(word => unpaired.has(word)));
}

type Placement = { segment: CardSegment; position: number };

/** A repeated pairing has no unique position, even if its sections agree. */
function placementsByPair(bouts: ScrapedFeedBout[], page?: Map<string, Placement | null>) {
  const indexed = new Map<string, Placement | null>();
  bouts.forEach((bout, position) => {
    const key = pairKey(bout.f1, bout.f2);
    // A tied position needs a verified page order, not just a section.
    const segment = bout.ambiguousOrder ? null : bout.segment ?? page?.get(key)?.segment;
    indexed.set(key, segment && !indexed.has(key) ? { segment, position } : null);
  });
  return indexed;
}

/** A partial feed can still be in booking order after the page publishes
 * the running order. Trust that order only for the same unique pairings
 * with no conflicting sections. Otherwise fill gaps by pair in feed order,
 * so the cached page cannot restore a cancelled bout. */
export function assignPlacements(
  fights: { id: string; f1_name: string; f2_name: string }[],
  page: ScrapedSegmentBout[],
  feed: ScrapedFeedBout[] = [],
): Map<string, Placement> {
  const published = placementsByPair(page);
  const listed = placementsByPair(feed, published);
  const pageCompletesFeed = feed.some(bout => !bout.segment || bout.ambiguousOrder)
    && page.length === feed.length && listed.size === feed.length
    && feed.every(({ f1, f2, segment }) => {
      const placement = published.get(pairKey(f1, f2));
      return placement && (!segment || segment === placement.segment);
    });
  const ordered = !feed.length || pageCompletesFeed ? published : listed;
  const assigned = new Map<string, Placement>();
  for (const fight of fights) {
    const placement = ordered.get(pairKey(fight.f1_name, fight.f2_name));
    if (placement) assigned.set(fight.id, placement);
  }
  return assigned;
}

/** Booked length per bout, matched by both names, or by card position plus
 * one identical name. An unidentified bout gets no length. */
export function assignRounds(
  fights: { id: string; ord: number; f1_name: string; f2_name: string }[],
  bouts: { order: number; f1: string; f2: string; rounds: number }[],
): Map<string, number> {
  return assignPerBout(fights, bouts.map((bout) => ({ ...bout, value: bout.rounds })));
}

/** Any per-bout fact from ufc.com's feed (a length, a referee), attached by
 * the same rule: both names, or card position plus one identical name. A
 * pairing listed twice with different values is not an answer. */
export function assignPerBout<T>(
  fights: { id: string; ord: number; f1_name: string; f2_name: string }[],
  bouts: { order: number; f1: string; f2: string; value: T }[],
): Map<string, T> {
  const byPair = new Map<string, T | null>();
  for (const bout of bouts) {
    const key = pairKey(bout.f1, bout.f2);
    byPair.set(key, byPair.has(key) && byPair.get(key) !== bout.value ? null : bout.value);
  }
  const assigned = new Map<string, T>();
  for (const fight of fights) {
    const paired = byPair.get(pairKey(fight.f1_name, fight.f2_name));
    if (paired !== undefined) {
      if (paired != null) assigned.set(fight.id, paired);
      continue;
    }
    // ufc.com numbers its card from 1 at the main event; ours counts from 0.
    const names = new Set([firstLastName(fight.f1_name), firstLastName(fight.f2_name)]);
    const placed = bouts.filter((bout) => bout.order === Number(fight.ord) + 1
      && (names.has(firstLastName(bout.f1)) || names.has(firstLastName(bout.f2))));
    if (placed.length === 1) assigned.set(fight.id, placed[0].value);
  }
  return assigned;
}

export type SegmentTimes = { main: number | null; prelims: number | null; early: number | null };

/** Estimated start of the bout at `ord`: its segment's announced start plus
 * the bouts before it, sharing the broadcast window proportionally. A heuristic,
 * not a prediction of fight duration. Five-round bouts get ~40 minutes. */
export const BOUT_MINUTES = 30;
export const FIVE_ROUND_BOUT_MINUTES = 40;

/** One bout as the schedule reads it: where it sits, and how long it can run. */
export type ScheduledBout = { ord: number; segment: CardSegment | null; card_pos?: number | null; fiveRound?: boolean };

/** A bout as the running order reads it. A five-round bout takes longer, so
 *  the estimate for the bouts after it has to know. The booked length is used
 *  when ufc.com has published it; until then this timing estimate (and only
 *  it) assumes the usual booking of five for a main event or a belt. */
export const scheduledBout = (f: { ord: number | string | null; segment?: string | null; card_pos?: number | null; scheduled_rounds?: number | string | null; title_type?: string | null }): ScheduledBout => ({
  ord: Number(f.ord) || 0,
  segment: (f.segment || null) as CardSegment | null,
  card_pos: f.card_pos ?? null,
  fiveRound: Number(f.scheduled_rounds) > 0 ? Number(f.scheduled_rounds) === 5 : ["title", "interim"].includes(f.title_type ?? "") || Number(f.ord) === 0,
});

export const boutMinutes = (bout: ScheduledBout): number =>
  bout.fiveRound ? FIVE_ROUND_BOUT_MINUTES : BOUT_MINUTES;

export function estimatedStart(
  fights: ScheduledBout[],
  ord: number,
  times: SegmentTimes,
): number | null {
  const card = cardOrder(fights);
  const index = card.findIndex((fight) => fight.ord === ord);
  const bout = card[index];
  if (!bout) return null;
  const segment = bout.segment;
  const segmentStart = segment ? times[segment] : (times.early ?? times.prelims ?? times.main);
  if (segmentStart == null) return null;
  // A card is fought bottom-up, so the bouts before this one in its segment are
  // the ones below it, each taking as long as its own length allows.
  const segmentBouts = fights.filter((fight) => fight.segment === segment);
  const minutes = card.slice(index + 1)
    .filter((fight) => fight.segment === segment)
    .reduce((total, fight) => total + boutMinutes(fight), 0);
  const nextSegments: CardSegment[] = segment === "early" ? ["prelims", "main"]
    : segment === "prelims" ? ["main"] : [];
  const nextStart = nextSegments.map((next) => times[next])
    .find((at) => at != null);
  let pace = 1;
  if (nextStart != null) {
    const available = (nextStart - segmentStart) / 60_000 - 10;
    // Conflicting announcements cannot support a useful estimate.
    if (available <= 0) return null;
    const total = segmentBouts.reduce((sum, fight) => sum + boutMinutes(fight), 0);
    pace = Math.min(1, available / total);
  }
  // Round offsets down so the estimate never consumes the transition buffer.
  const offset = Math.floor(minutes * pace / 5) * 5;
  return segmentStart + offset * 60_000;
}

const SEGMENT_RANK: Record<CardSegment, number> = { main: 0, prelims: 1, early: 2 };

/** A bout as a profile lists it: its card's date and id, and its place on that
 *  card from the top (main event 0), as `cardOrder` reads it. */
export type BoutPlace = { event_date: string; event_id: string; card_place?: number | null };
/** How a profile orders bouts, whatever the list: the newest card first, and on
 *  each card the order it is billed, main event first — the order they were
 *  fought, latest first. A bout no longer in the fight database goes last. */
export function byBoutPlace(a: BoutPlace | undefined, b: BoutPlace | undefined): number {
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  return b.event_date.localeCompare(a.event_date) || b.event_id.localeCompare(a.event_id)
    || (a.card_place ?? Infinity) - (b.card_place ?? Infinity);
}

/** A card top to bottom, as it is fought in reverse: main card, prelims, then
 *  early prelims, each in ufc.com's order. UFCStats appends a late addition to
 *  the bottom of its list (`ord`) wherever ufc.com books it, so `ord` alone is
 *  never the running order; anything that needs one reads it here. A bout
 *  ufc.com has not placed stays with the bout above it in UFCStats' list. */
export function cardOrder<T extends { ord: number | string | null; segment?: string | null; card_pos?: number | null }>(fights: T[]): T[] {
  let rank = 0;
  let pos = -1;
  return fights
    .map((fight) => ({ fight, ord: Number(fight.ord) || 0 }))
    .sort((a, b) => a.ord - b.ord)
    .map(({ fight, ord }) => {
      rank = SEGMENT_RANK[fight.segment as CardSegment] ?? rank;
      pos = fight.card_pos ?? pos;
      return { fight, ord, rank, pos };
    })
    .sort((a, b) => a.rank - b.rank || a.pos - b.pos || a.ord - b.ord)
    .map(({ fight }) => fight);
}
