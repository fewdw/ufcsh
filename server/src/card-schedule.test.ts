import test from "node:test";
import assert from "node:assert/strict";
import { assignPlacements, assignRounds, byBoutPlace, cardOrder, CARD_REFRESH_INTERVAL, estimatedStart, matchEventSchedule, sharesBout, upcomingSegmentTargets } from "./card-schedule.ts";
import type { ScrapedEventSchedule, ScrapedSegmentBout } from "./scrape/ufccom.ts";

const schedule = (slug: string, headline: string, prelims: string, main: string, early?: string): ScrapedEventSchedule => ({
  slug,
  headline,
  mainCardAt: Date.parse(main),
  prelimsAt: Date.parse(prelims),
  earlyPrelimsAt: early ? Date.parse(early) : null,
});

const PARIS = schedule("ufc-fight-night-september-05-2026", "Hooker vs Parnasse", "2026-09-05T16:00:00Z", "2026-09-05T19:00:00Z");
// A Las Vegas card: the prelims start on the 19th locally but the main card is
// already the 20th in UTC.
const VEGAS = schedule("cryptocom-ufc-331", "Van vs Pantoja 2", "2026-09-19T23:00:00Z", "2026-09-20T01:00:00Z", "2026-09-19T21:00:00Z");

test("a card is matched to its schedule by the bout it is named after", () => {
  const all = [PARIS, VEGAS];
  assert.equal(matchEventSchedule({ name: "UFC Fight Night: Hooker vs. Parnasse", date: "2026-09-05" }, all)?.slug, PARIS.slug);
  assert.equal(matchEventSchedule({ name: "UFC 331: Van vs. Pantoja 2", date: "2026-09-19" }, all)?.slug, VEGAS.slug);
});

test("a card whose bouts run past midnight UTC still belongs to its own day", () => {
  const lateOnly = [schedule("ufc-fight-night-may-02-2026", "Smith vs Jones", "2026-05-03T00:00:00Z", "2026-05-03T02:00:00Z")];
  assert.equal(matchEventSchedule({ name: "UFC Fight Night: Smith vs. Jones", date: "2026-05-02" }, lateOnly)?.slug, "ufc-fight-night-may-02-2026");
});

test("an event with no schedule of its own takes nobody else's", () => {
  assert.equal(matchEventSchedule({ name: "UFC Fight Night: Ito vs. Nakamura", date: "2026-11-14" }, [PARIS, VEGAS]), null);
  assert.equal(matchEventSchedule({ name: "UFC 300", date: "not-a-date" }, [PARIS]), null);
});

test("ambiguous same-day pages and conflicting event numbers are left unmatched", () => {
  const other = { ...PARIS, slug: "other-card", headline: "Jones vs Smith" };
  assert.equal(matchEventSchedule({ name: "UFC Fight Night", date: "2026-09-05" }, [PARIS, other]), null);
  assert.equal(matchEventSchedule({ name: "UFC Fight Night", date: "2026-09-05" }, [other, PARIS]), null);
  assert.equal(matchEventSchedule({ name: "UFC Fight Night: Hooker vs Parnasse", date: "2026-09-05" }, [other, PARIS]), PARIS);
  assert.equal(matchEventSchedule({ name: "UFC 332: Van vs Pantoja 2", date: "2026-09-19" }, [VEGAS]), null);
});

test("every due upcoming card is refreshed, independently of archive size and beyond 25 events", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const upcoming = Array.from({ length: 31 }, (_, id) => ({ id, date: new Date(now + id * 86_400_000).toISOString().slice(0, 10), complete: 0, segments_fetched_at: null }));
  const archive = Array.from({ length: 40 }, (_, id) => ({ id: 100 + id, date: "2020-01-01", complete: 1, segments_fetched_at: null }));
  const fresh = { id: 200, date: "2027-01-01", complete: 0, segments_fetched_at: now - 5 * 60_000 };
  const due = { id: 201, date: "2027-01-01", complete: 0, segments_fetched_at: now - CARD_REFRESH_INTERVAL };
  const staleIncomplete = { id: 202, date: "2020-01-01", complete: 0, segments_fetched_at: null };
  const result = upcomingSegmentTargets([...archive, staleIncomplete, ...upcoming.toReversed(), fresh, due], now);
  assert.deepEqual(result.map(event => event.id), [0, 201, ...upcoming.slice(1).map(event => event.id)]);
  assert.equal(upcomingSegmentTargets([{ ...fresh, segments_fetched_at: null }], now).length, 1, "a new booking invalidates the otherwise fresh card");
});

const bouts: ScrapedSegmentBout[] = [
  { segment: "main", f1: "Dan Hooker", f2: "Salahdine Parnasse" },
  { segment: "main", f1: "Michael Venom Page", f2: "Nursulton Ruziboev" },
  { segment: "prelims", f1: "Nora Cornolle", f2: "Klaudia Sygula" },
  { segment: "prelims", f1: "Delphine Benouaich", f2: "Sofia Montenegro" },
];
const fights = [
  { id: "a", ord: 0, f1_name: "Dan Hooker", f2_name: "Salahdine Parnasse" },
  { id: "b", ord: 1, f1_name: "Michael Page", f2_name: "Nursulton Ruziboev" },
  { id: "c", ord: 2, f1_name: "Nora Cornolle", f2_name: "Klaudia Sygula" },
  { id: "d", ord: 3, f1_name: "Delphine Benouaich", f2_name: "Sofia Montenegro" },
];

test("bouts are placed on the card by name, nickname and corner order aside", () => {
  const segments = assignPlacements(fights, bouts);
  assert.deepEqual([...segments.values()].map(p => p.segment), ["main", "main", "prelims", "prelims"]);
  assert.equal(segments.get("b")?.segment, "main", "a nickname on one source only must not lose the bout");
});

test("a published split supplies the running order until the feed finishes placing the same card", () => {
  // Rodriguez–Garcia: the feed still listed the unplaced bouts in booking
  // order, even after ufc.com published both sections in fighting order.
  const feed = [bouts[0], bouts[3], bouts[1], bouts[2]];
  const partial = feed.map((bout, i) => i === 0 ? bout : { ...bout, segment: null });
  const placed = assignPlacements(fights, bouts, partial);
  assert.deepEqual([...placed.values()], [
    { segment: "main", position: 0 }, { segment: "main", position: 1 },
    { segment: "prelims", position: 2 }, { segment: "prelims", position: 3 },
  ]);

  const moved = [bouts[0], bouts[1], bouts[3], bouts[2]];
  assert.equal(assignPlacements(fights, bouts, moved).get("d")?.position, 2, "a complete feed takes priority");
  const changed = [bouts[0], { ...bouts[3], segment: "main" as const }, ...partial.slice(2)];
  assert.deepEqual(assignPlacements(fights, bouts, changed).get("d"), { segment: "main", position: 1 },
    "a conflicting section makes the page unreliable for order");
});

test("an unmatched replacement is not placed by position, even with equal card sizes", () => {
  const renamed = [{ ...fights[3], f1_name: "Late Replacement", f2_name: "Sofia Montenegro" }];
  const segments = assignPlacements([...fights.slice(0, 3), ...renamed], bouts);
  assert.equal(segments.has("d"), false);
  assert.equal(segments.get("a")?.segment, "main", "the bouts that did match keep their own answer");
});

test("conflicting assignments and reordered unknown bouts are never guessed", () => {
  assert.equal(assignPlacements(fights, [...bouts, { ...bouts[0], segment: "early" }]).has("a"), false);
  assert.equal(assignPlacements(fights, bouts, [...bouts, bouts[0]]).has("a"), false, "a duplicate has no unique position");
  const changed = [...fights.slice(1), { ...fights[0], ord: 4, f2_name: "New Opponent" }];
  const assigned = assignPlacements(changed, bouts);
  assert.equal(assigned.has("a"), false);
  assert.equal(assigned.get("b")?.segment, "main");
});

test("segments are left unassigned rather than guessed from a card of a different size", () => {
  const segments = assignPlacements(fights, bouts.slice(0, 3));
  assert.equal(segments.size, 3);
  assert.equal(segments.has("d"), false);
});

const card = [
  { ord: 0, segment: "main" as const, fiveRound: true },
  { ord: 1, segment: "main" as const },
  { ord: 2, segment: "prelims" as const },
  { ord: 3, segment: "prelims" as const },
];
const times = { main: Date.parse("2026-09-05T19:00:00Z"), prelims: Date.parse("2026-09-05T16:00:00Z"), early: null };

test("a bout is estimated from its own segment's start, not the card's", () => {
  assert.equal(estimatedStart(card, 3, times), times.prelims, "the opening bout starts when its segment does");
  assert.equal(estimatedStart(card, 2, times), times.prelims + 30 * 60_000);
  assert.equal(estimatedStart(card, 1, times), times.main, "the main card restarts the clock");
  assert.equal(estimatedStart(card, 0, times), times.main + 30 * 60_000);
});

test("a five-round bout pushes what follows it further out than a three-round one", () => {
  // Read from the bottom of the main card up: the co-main is a title bout, so
  // the main event that follows it is given forty minutes rather than thirty.
  const withTitleCoMain = [
    { ord: 0, segment: "main" as const, fiveRound: true },
    { ord: 1, segment: "main" as const, fiveRound: true },
    { ord: 2, segment: "main" as const },
  ];
  assert.equal(estimatedStart(withTitleCoMain, 2, times), times.main);
  assert.equal(estimatedStart(withTitleCoMain, 1, times), times.main + 30 * 60_000);
  assert.equal(estimatedStart(withTitleCoMain, 0, times), times.main + 70 * 60_000);
});

test("no announced time means no estimate rather than a made-up one", () => {
  assert.equal(estimatedStart(card, 0, { main: null, prelims: null, early: null }), null);
  assert.equal(estimatedStart(card, 9, times), null);
});

test("seven Noche prelims fit before the main card with a transition", () => {
  const prelims = Array.from({ length: 7 }, (_, ord) => ({ ord, segment: "prelims" as const }));
  const offsets = [...prelims].reverse().map((bout) =>
    (estimatedStart(prelims, bout.ord, times)! - times.prelims) / 60_000);
  assert.deepEqual(offsets, [0, 20, 45, 70, 95, 120, 145]);
  assert.ok(estimatedStart(prelims, 0, times)! < times.main - 30 * 60_000);
});

test("early prelims respect the next announced segment, even without prelim timing", () => {
  const early = Array.from({ length: 4 }, (_, ord) => ({ ord, segment: "early" as const }));
  const schedule = { early: times.prelims, prelims: times.prelims + 90 * 60_000, main: times.main };
  assert.equal(estimatedStart(early, 0, schedule), times.prelims + 60 * 60_000);
  assert.equal(estimatedStart(early, 0, { ...schedule, prelims: null, main: schedule.prelims }), times.prelims + 60 * 60_000);
});

test("crowded segments preserve the extra allowance for five-round bouts", () => {
  const mixed = [
    { ord: 0, segment: "prelims" as const },
    { ord: 1, segment: "prelims" as const, fiveRound: true },
    { ord: 2, segment: "prelims" as const },
  ];
  const schedule = { ...times, main: times.prelims + 90 * 60_000 };
  assert.equal(estimatedStart(mixed, 1, schedule), times.prelims + 20 * 60_000);
  assert.equal(estimatedStart(mixed, 0, schedule), times.prelims + 55 * 60_000);
});

test("conflicting segment times suppress estimates", () => {
  assert.equal(estimatedStart(card, 2, { ...times, main: times.prelims }), null);
});

test("booked rounds come from the fighters' names, never from a bout's place on the card", () => {
  const fights = [
    { id: "main", ord: 0, f1_name: "Joshua Van", f2_name: "Alexandre Pantoja" },
    { id: "co-main", ord: 1, f1_name: "Arman Tsarukyan", f2_name: "Mauricio Ruffy" },
    { id: "spelled", ord: 2, f1_name: "Patricio Freire", f2_name: "Yoo Joo Sang" },
    { id: "unknown", ord: 3, f1_name: "Renato Moicano", f2_name: "Brian Ortega" },
  ];
  const rounds = assignRounds(fights, [
    // A non-title co-main event booked for five: position must not decide it.
    { order: 2, f1: "Mauricio Ruffy", f2: "Arman Tsarukyan", rounds: 5 },
    { order: 1, f1: "Joshua Van", f2: "Alexandre Pantoja", rounds: 5 },
    // One fighter spelled differently, same place on the card.
    { order: 3, f1: "Patricio Pitbull", f2: "Joo Sang Yoo", rounds: 3 },
    // Right place, but neither fighter matches: not this bout.
    { order: 4, f1: "Someone Else", f2: "Another Fighter", rounds: 5 },
  ]);
  assert.equal(rounds.get("main"), 5);
  assert.equal(rounds.get("co-main"), 5);
  assert.equal(rounds.get("unknown"), undefined);
  assert.equal(rounds.has("spelled"), false, "neither name matches exactly, so the spelling fallback cannot place it");
});

test("a pairing listed with two different lengths has no length", () => {
  const rounds = assignRounds([{ id: "a", ord: 0, f1_name: "Jon Jones", f2_name: "Tom Aspinall" }], [
    { order: 1, f1: "Jon Jones", f2: "Tom Aspinall", rounds: 5 },
    { order: 1, f1: "Tom Aspinall", f2: "Jon Jones", rounds: 3 },
  ]);
  assert.equal(rounds.has("a"), false);
});

test("one fighter named identically in the same card slot identifies the bout", () => {
  const rounds = assignRounds([{ id: "a", ord: 2, f1_name: "Patricio Freire", f2_name: "Choi Doo Ho" }], [
    { order: 3, f1: "Patricio Pitbull", f2: "Choi Doo Ho", rounds: 3 },
  ]);
  assert.equal(rounds.get("a"), 3);
});

test("a page that shares no bout with our card is another event's", () => {
  const fights = [{ f1_name: "Paddy Holohan", f2_name: "Louis Smolka" }, { f1_name: "Norman Parke", f2_name: "Reza Madadi" }];
  assert.equal(sharesBout(fights, [{ f1: "Louis Smolka", f2: "Paddy Holohan" }]), true);
  assert.equal(sharesBout(fights, [{ f1: "Neil Magny", f2: "Kelvin Gastelum" }, { f1: "Ricardo Lamas", f2: "Diego Sanchez" }]), false);
});

test("profiles list the newest card first, each card from its main event down", () => {
  const bout = (id: string, event_date: string, event_id: string, card_place: number | null) => ({ id, event_date, event_id, card_place });
  const bouts = [
    bout("old-main", "2024-06-01", "e1", 0), bout("next-opener", "2026-11-01", "e3", 9), bout("new-co-main", "2026-10-04", "e2", 1),
    bout("new-main", "2026-10-04", "e2", 0), bout("next-main", "2026-11-01", "e3", 0), bout("new-unplaced", "2026-10-04", "e2", null),
  ];
  assert.deepEqual([...bouts, undefined].sort(byBoutPlace).map(entry => entry?.id),
    ["next-main", "next-opener", "new-main", "new-co-main", "new-unplaced", "old-main", undefined]);
});

test("cardOrder keeps a late main-card addition with the main card", () => {
  const bout = (ord: number, segment: string | null) => ({ ord, segment });
  // UFC 333: UFCStats lists Pico vs Keita last, ufc.com books it on the main card.
  const card = [bout(0, "main"), bout(1, "main"), bout(2, "prelims"), bout(3, "prelims"), bout(4, "main")];
  assert.deepEqual(cardOrder(card).map((f) => f.ord), [0, 1, 4, 2, 3]);
  assert.deepEqual(cardOrder([bout(0, "main"), bout(1, null), bout(2, "early"), bout(3, "prelims")]).map((f) => f.ord), [0, 1, 3, 2],
    "an unplaced bout stays with the bout above it");
  assert.deepEqual(cardOrder([bout(1, null), bout(0, null)]).map((f) => f.ord), [0, 1], "an unplaced card keeps source order");
});

test("cardOrder follows ufc.com's place for a late addition booked mid-card", () => {
  const bout = (ord: number, segment: string, card_pos: number | null) => ({ ord, segment, card_pos });
  // UFCStats appends the new co-main to the bottom; ufc.com books it second.
  const card = [bout(0, "main", 0), bout(1, "main", 2), bout(2, "prelims", 3), bout(3, "prelims", 4), bout(4, "main", 1)];
  assert.deepEqual(cardOrder(card).map((f) => f.ord), [0, 4, 1, 2, 3]);
  assert.deepEqual(cardOrder([bout(0, "main", 0), bout(1, "main", null), bout(2, "prelims", 2), bout(3, "main", 1)]).map((f) => f.ord), [0, 1, 3, 2],
    "a bout ufc.com does not name stays just below the bout above it in UFCStats' list");
});

test("positions come from names on ufc.com's page, never guessed", () => {
  const page: ScrapedSegmentBout[] = [
    { segment: "main", f1: "Alexander Volkanovski", f2: "Movsar Evloev" },
    { segment: "main", f1: "Aaron Pico", f2: "Losene Keita" },
    { segment: "prelims", f1: "Grant Dawson", f2: "Nurullo Aliev" },
  ];
  const ours = [
    { id: "a", f1_name: "Movsar Evloev", f2_name: "Alexander Volkanovski" },
    { id: "b", f1_name: "Grant Dawson", f2_name: "Nurullo Aliev" },
    { id: "c", f1_name: "Aaron Pico", f2_name: "Losene Keita" },
    { id: "d", f1_name: "Someone Else", f2_name: "Another Fighter" },
  ];
  assert.deepEqual([...assignPlacements(ours, page)].map(([id, p]) => [id, p.position]).sort(), [["a", 0], ["b", 2], ["c", 1]]);
});

test("a late addition's start counts the bouts below it on ufc.com's card", () => {
  const late = [
    { ord: 0, segment: "main" as const, card_pos: 0, fiveRound: true },
    { ord: 1, segment: "main" as const, card_pos: 2 },
    { ord: 2, segment: "main" as const, card_pos: 1 },
  ];
  assert.equal(estimatedStart(late, 1, times), times.main, "the bout ufc.com lists last opens the main card");
  assert.equal(estimatedStart(late, 2, times), times.main + 30 * 60_000);
});
