import test from "node:test";
import assert from "node:assert/strict";
import { db, getMeta, setMeta } from "./db.ts";
import { HttpRateLimitError } from "./http.ts";
import { UFCSTATS_REFUSED } from "./scrape/ufcstats.ts";
import {
  backfillHistoricalFightDetails, contradictedFightStats, repairContradictedFightStats, syncBirthDates, syncEventDetail, syncEventsList,
  syncFightDetail, syncFighterBirthDate, syncLiveEvents, syncRoster,
} from "./sync.ts";
import { recentSyncError, syncStatus } from "./sync-status.ts";

// An invented page, not UFCStats' own.
const CHECK = '<title>Checking your browser</title><script nonce="abc">/* unknown */</script><noscript>This site requires JavaScript.</noscript>';
const DAY = 86_400_000;
const STAMPS = ["events_list_synced_at", "roster_synced_at", "roster_stale", "stats_repair_ok_at"];
const KEYS = [...STAMPS, UFCSTATS_REFUSED, "sync_errors", "last_sync_error"];

test("while UFCStats refuses us nothing stored changes, one request is made, and Admin says so until it answers", async t => {
  const tonight = "face0000000000e1", past = "face0000000000e2", listed = "face0000000000e3";
  const decided = "face0000000000f1", underway = "face0000000000f2", contradicted = "face0000000000f3", unread = "face0000000000f4";
  const fighter = "face0000000000a1";
  const saved = new Map(KEYS.map(key => [key, getMeta(key)]));
  t.after(() => {
    db.prepare("DELETE FROM odds WHERE fight_id = ?").run(decided);
    db.prepare("DELETE FROM fights WHERE event_id IN (?, ?)").run(tonight, past);
    db.prepare("DELETE FROM events WHERE id IN (?, ?, ?)").run(tonight, past, listed);
    db.prepare("DELETE FROM fighters WHERE id = ?").run(fighter);
    for (const [key, value] of saved) setMeta(key, value ?? "");
  });

  const started = Date.now();
  let now = started;
  t.mock.method(Date, "now", () => now);
  const request = t.mock.method(globalThis, "fetch", async () => new Response(CHECK));
  t.mock.method(console, "log", () => {});

  const addEvent = db.prepare("INSERT INTO events (id, name, date, location, complete, detail_fetched_at) VALUES (?, 'UFC Refusal fixture', ?, 'Las Vegas', ?, 1)");
  addEvent.run(tonight, new Date(started).toISOString().slice(0, 10), 0);
  addEvent.run(past, "2198-01-01", 1);
  const addFight = db.prepare(`INSERT INTO fights (id, event_id, ord, weight_class, f1_id, f2_id, f1_name, f2_name, f1_outcome, f2_outcome, method, round, time,
    f1_kd, f1_str, f1_td, f1_sub, f2_kd, f2_str, f2_td, f2_sub, detail_json, detail_fetched_at)
    VALUES (?, ?, ?, 'Lightweight', ?, 'face0000000000a2', 'A One', 'A Two', ?, ?, ?, '3', '5:00', '0', '10', '0', '0', '0', '9', '0', '0', ?, ?)`);
  addFight.run(decided, tonight, 1, fighter, "win", "loss", "U-DEC", '{"type":"past"}', 1);
  addFight.run(underway, tonight, 0, fighter, null, null, null, '{"type":"past"}', 1);
  addFight.run(contradicted, past, 1, fighter, "win", "loss", "U-DEC", '{"type":"past"}', 1);
  addFight.run(unread, past, 0, fighter, "win", "loss", "U-DEC", null, null);
  db.prepare("INSERT INTO odds (fight_id, f1_close, f2_close, fetched_at) VALUES (?, '-150', '+130', 1)").run(decided);
  db.prepare("INSERT INTO fighters (id, name, norm_name, wins, birth_date) VALUES (?, 'A One', 'a one', 5, '1990-01-02')").run(fighter);
  db.prepare("INSERT INTO rankings (ranking_type, division, weight_limit, div_pos, rank, fighter_name, fighter_id) VALUES ('meta', 'Refusal fixture', '', 99, '99', 'A One', ?)").run(fighter);
  t.after(() => { db.prepare("DELETE FROM rankings WHERE fighter_id = ?").run(fighter); });
  assert.ok(contradictedFightStats(20).includes(contradicted));

  setMeta("events_list_synced_at", String(started - 5 * 60_000));
  setMeta("roster_synced_at", String(started - 4 * DAY));
  setMeta("roster_stale", "1");
  setMeta("stats_repair_ok_at", "123");
  setMeta("sync_errors", "[]");
  setMeta(UFCSTATS_REFUSED, "");
  const counts = () => ["events", "fights", "fighters", "odds", "dropped_bouts"].map(table => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  const stored = () => JSON.stringify([
    counts(), STAMPS.map(key => getMeta(key)),
    db.prepare("SELECT * FROM events WHERE id IN (?, ?) ORDER BY id").all(tonight, past),
    db.prepare("SELECT * FROM fights WHERE event_id IN (?, ?) ORDER BY id").all(tonight, past),
    db.prepare("SELECT * FROM fighters WHERE id = ?").all(fighter),
    db.prepare("SELECT * FROM odds WHERE fight_id = ?").all(decided),
    db.prepare("SELECT SUM(birth_fetched_at IS NULL) AS unread FROM fighters").get(),
  ]);
  const source = (name: string) => syncStatus(now).sources.find(entry => entry.name.startsWith(name));
  const before = stored();
  assert.equal(recentSyncError(now), false);

  // The live loop, which comes round every ten seconds, then every other read.
  for (let i = 0; i < 30; i++) {
    await syncLiveEvents();
    now += 10_000;
  }
  const errors = () => syncStatus(now).errors;
  assert.deepEqual(errors().map(entry => [entry.at, /browser check/.test(entry.error)]), [[started, true]], "one report, not one per bout and pass");
  for (const read of [
    syncEventsList, syncRoster, () => syncEventDetail(past), () => syncFightDetail(decided), () => syncFighterBirthDate(fighter),
    // These carry on past one page's failure, but not past a refusal.
    () => syncBirthDates(5), backfillHistoricalFightDetails, repairContradictedFightStats,
  ]) await assert.rejects(read(), HttpRateLimitError);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(stored(), before);

  // Admin: both rows say why, with their true last reads, and warn.
  const refused = (name: string) => { const row = source(name); return [row?.name, row?.at, row?.late, row?.down]; };
  assert.deepEqual(refused("Events list"), ["Events list (UFCStats) · site refuses every request", started - 5 * 60_000, true, undefined]);
  assert.deepEqual(refused("Roster ("), ["Roster (UFCStats) · site refuses every request", started - 4 * DAY, true, undefined]);
  assert.equal(getMeta(UFCSTATS_REFUSED), String(started), "kept for a restart");
  assert.equal(recentSyncError(now), true, "monitoring still hears of it between the day's reports");

  // Refused again when next tried; neither an outage nor some other page is a good read.
  now = started + 3_600_000;
  await assert.rejects(syncEventsList(), HttpRateLimitError);
  now += 2 * 3_600_000;
  request.mock.mockImplementationOnce(async () => new Response("Unavailable", { status: 503 }));
  await assert.rejects(syncEventDetail(tonight), /HTTP 503/);
  request.mock.mockImplementation(async () => new Response("<h1>Something else</h1>"));
  await assert.rejects(syncEventsList(), /returned nothing/);
  await assert.rejects(syncEventDetail(tonight), /Incomplete event page/);
  await assert.rejects(syncFightDetail(decided), /Incomplete fight page/);
  assert.equal(stored(), before);
  assert.equal(getMeta(UFCSTATS_REFUSED), String(started));
  assert.deepEqual(refused("Events list"), ["Events list (UFCStats) · site refuses every request", started - 5 * 60_000, true, undefined]);

  // A real read clears it. The roster has not been read: still late, and says when.
  request.mock.mockImplementation(async () => new Response(`<table><tr><td><a href="http://ufcstats.com/event-details/${listed}">UFC Refusal fixture</a>
    <span class="b-statistics__date">January 02, 2199</span></td><td>Las Vegas</td></tr></table>`));
  await syncEventsList();
  assert.equal(recentSyncError(now), false);
  assert.deepEqual(refused("Events list"), ["Events list (UFCStats)", now, false, undefined]);
  assert.deepEqual(refused("Roster ("), ["Roster (UFCStats)", started - 4 * DAY, true, undefined]);
  assert.equal(errors().length, 1);
});

test("a page that is neither a roster nor a fighter is no read of one", async t => {
  const fighter = "face0000000000a3";
  const saved = ["roster_synced_at", "roster_stale"].map(key => [key, getMeta(key)] as const);
  t.after(() => {
    db.prepare("DELETE FROM fighters WHERE id = ?").run(fighter);
    for (const [key, value] of saved) setMeta(key, value ?? "");
  });
  // Skips the polite gap between the roster's 26 pages, and the first test's cooldown.
  let now = Date.now() + 30 * DAY;
  t.mock.method(Date, "now", () => now += 1000);
  t.mock.method(globalThis, "fetch", async () => new Response("<h1>Something else</h1>"));
  db.prepare("INSERT INTO fighters (id, name, norm_name) VALUES (?, 'A Three', 'a three')").run(fighter);
  setMeta("roster_synced_at", "123");
  setMeta("roster_stale", "1");
  await assert.rejects(syncRoster(), /roster scrape returned nothing/);
  assert.deepEqual([getMeta("roster_synced_at"), getMeta("roster_stale")], ["123", "1"]);
  await assert.rejects(syncFighterBirthDate(fighter), /Incomplete fighter page/);
  assert.equal((db.prepare("SELECT birth_fetched_at AS at FROM fighters WHERE id = ?").get(fighter) as { at: number | null }).at, null);
});
