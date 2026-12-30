import test from "node:test";
import { mockFetch } from "./mock-fetch.ts";
import assert from "node:assert/strict";
import { db } from "./db.ts";
import { predictionContext } from "./predictions-data.ts";
import { predictionWindow } from "./predictions.ts";
import { resolvePublicApi } from "./api.ts";
import { cancelledBoutsOf } from "./cancelled-bouts.ts";
import { storeEventDetail, syncEventSegments } from "./sync.ts";

// Announced broadcast times do not establish which bouts occupy each window.
test("a card with unknown sections keeps broadcast times but has no bout estimates", async () => {
  db.exec("SAVEPOINT card_sections");
  try {
    const id = "cafc000000000001";
    const main = Date.parse("2099-01-01T20:00:00Z");
    const prelims = Date.parse("2099-01-01T17:00:00Z");
    db.prepare(`INSERT INTO events (id, name, date, main_card_at, prelims_at, detail_fetched_at)
      VALUES (?, 'Unsplit fixture', '2099-01-01', ?, ?, ?)`)
      .run(id, main, prelims, Date.now());
    for (let ord = 0; ord < 4; ord++) {
      db.prepare(`INSERT INTO fights (id, event_id, ord, f1_name, f2_name, perf_bonus, fotn_bonus)
        VALUES (?, ?, ?, 'Fighter A', 'Fighter B', 0, 0)`)
        .run(`cafe00000000000${ord}`, id, ord);
    }
    const event = () => resolvePublicApi(new URL(`http://localhost/api/events/${id}`)) as Promise<any>;
    const unsplit = await event();
    assert.equal(unsplit.fights.length, 4);
    assert.equal(unsplit.schedule.main_card_at, main);
    assert.equal(unsplit.schedule.prelims_at, prelims);
    assert.ok(unsplit.fights.every((fight: any) => fight.starts_at === null));

    // Bonfim–Brady: an isolated main-event tag cannot put every other bout
    // in the prelims, nor mean the main event opens the main card at 8 PM.
    db.prepare("UPDATE fights SET segment = 'main' WHERE event_id = ? AND ord = 0").run(id);
    const partial = await event();
    assert.equal(partial.fights[0].segment, "main");
    assert.ok(partial.fights.every((fight: any) => fight.starts_at === null));

    // Once all bouts are placed, the normal segment estimates return.
    db.prepare("UPDATE fights SET segment = CASE WHEN ord < 2 THEN 'main' ELSE 'prelims' END WHERE event_id = ?").run(id);
    const confirmed = await event();
    assert.deepEqual(confirmed.fights.map((fight: any) => fight.starts_at), [
      main + 30 * 60_000, main, prelims + 30 * 60_000, prelims,
    ]);
  } finally {
    db.exec("ROLLBACK TO card_sections; RELEASE card_sections");
  }
});

test("a failed optional feed does not block a page's sections or erase booked rounds and officials", async t => {
  db.exec("SAVEPOINT feed_fallback");
  t.after(() => db.exec("ROLLBACK TO feed_fallback; RELEASE feed_fallback"));
  const id = "cafc000000000003";
  db.prepare(`INSERT INTO events (id, name, date, ufc_slug, venue_name) VALUES (?, 'Fallback fixture', '2099-03-01', 'fallback-fixture', 'Known venue')`).run(id);
  db.prepare(`INSERT INTO fights (id, event_id, ord, f1_name, f2_name, segment, scheduled_rounds, referee_assigned)
    VALUES ('cafc000000000030', ?, 0, 'Fighter One', 'Fighter Two', 'prelims', 5, 'Known referee')`).run(id);
  const page = `<div class="fight-card"><div class="c-listing-fight" data-fmid="100"><div class="c-listing-fight__names-row"><span class="c-listing-fight__corner-name">Fighter One</span><span class="c-listing-fight__corner-name">Fighter Two</span></div></div></div><script data-drupal-selector="drupal-settings-json">{"eventLiveStats":{"event_fmid":100}}</script>`;
  mockFetch(t, async (url: string) => url.includes("www.ufc.com") ? new Response(page) : Response.json({ LiveEventDetail: { EventId: 100 } }));
  await syncEventSegments(id);
  const row = db.prepare("SELECT segment, card_pos, scheduled_rounds, referee_assigned FROM fights WHERE event_id = ?").get(id)!;
  assert.deepEqual(Object.values(row), ["main", 0, 5, "Known referee"]);
  assert.equal(db.prepare("SELECT venue_name FROM events WHERE id = ?").get(id)?.venue_name, "Known venue");
  assert.equal(db.prepare("SELECT venue_checked_at FROM events WHERE id = ?").get(id)?.venue_checked_at, null, "a failed feed remains eligible for metadata backfill");
});

test("early page sections are stored without a live feed; stale and unmatched placements are cleared", async t => {
  db.exec("SAVEPOINT early_sections");
  t.after(() => db.exec("ROLLBACK TO early_sections; RELEASE early_sections"));
  const eventId = "cafc000000000002";
  db.prepare(`INSERT INTO events (id, name, date, ufc_slug) VALUES (?, 'Early fixture', '2099-02-01', 'early-fixture')`).run(eventId);
  const pairings: [string, string][] = [["Main One", "Main Two"], ["Prelim One", "Prelim Two"], ["Unknown One", "Unknown Two"]];
  for (const [ord, [f1, f2]] of pairings.entries()) {
    db.prepare(`INSERT INTO fights (id, event_id, ord, f1_name, f2_name, segment, card_pos) VALUES (?, ?, ?, ?, ?, 'main', ?)`)
      .run(`cafc00000000001${ord}`, eventId, ord, f1, f2, ord);
  }
  // Equal-size card, but the third pairing was replaced. Its old positional
  // assignment must not survive or be guessed again from the three rows.
  const row = (f1: string, f2: string) => `<div class="c-listing-fight__names-row"><span class="c-listing-fight__corner-name">${f1}</span><span class="c-listing-fight__corner-name">${f2}</span></div>`;
  let html = `<div class="fight-card">${row(...pairings[0])}<div class="fight-card-prelims">${row(...pairings[1])}${row("Different One", "Different Two")}</div></div>`;
  mockFetch(t, async (url: string) => {
    assert.equal(url, "https://www.ufc.com/event/early-fixture");
    return new Response(html);
  });
  await syncEventSegments(eventId);
  const placed = db.prepare("SELECT segment, card_pos FROM fights WHERE event_id = ? ORDER BY ord").all(eventId);
  assert.deepEqual(placed.map(row => [row.segment, row.card_pos]), [["main", 0], ["prelims", 1], [null, null]]);
  html = "<html>Temporarily unavailable</html>";
  await assert.rejects(syncEventSegments(eventId), /keeping the last good placements/);
  assert.deepEqual(db.prepare("SELECT segment, card_pos FROM fights WHERE event_id = ? ORDER BY ord").all(eventId), placed);
});

const pageRow = (n: number) => `<div class="c-listing-fight__names-row"><span class="c-listing-fight__corner-name">Red ${n}</span>
  <span class="c-listing-fight__corner-name">Blue ${n}</span></div>`;
const feedBout = (n: number, order: number, segment: string | null, red = "Red") => ({
  FightId: n, FightOrder: order, CardSegment: segment,
  Fighters: ["Blue", red].map(first => ({ Name: { FirstName: first, LastName: String(n) } })),
});

test("a partial feed keeps its order and uses page sections only for pairs still on the feed", async t => {
  db.exec("SAVEPOINT partial_feed");
  t.after(() => db.exec("ROLLBACK TO partial_feed; RELEASE partial_feed"));
  const id = "cafc000000000008";
  db.prepare(`INSERT INTO events (id, name, date, ufc_slug) VALUES (?, 'Partial feed', '2099-08-01', 'partial-feed')`).run(id);
  const insert = db.prepare(`INSERT INTO fights (id, event_id, ord, f1_name, f2_name, segment, card_pos)
    VALUES (?, ?, ?, ?, ?, 'main', ?)`);
  for (const n of [1, 2, 3, 4, 5]) insert.run(`cafc00000000008${n}`, id, n - 1, `Red ${n}`, `Blue ${n}`, n - 1);
  const page = `<div class="fight-card">${pageRow(1)}${pageRow(2)}<div class="fight-card-prelims">${pageRow(3)}${pageRow(4)}</div></div>
    <script data-drupal-selector="drupal-settings-json">{"eventLiveStats":{"event_fmid":88}}</script>`;
  const feed = { LiveEventDetail: { EventId: 88, FightCard: [
    feedBout(1, 2, null), feedBout(2, 3, "Prelims1"), feedBout(3, 4, null, "Replacement"), feedBout(5, 1, "Main"),
  ] } };
  mockFetch(t, async (url: string) => url.includes("www.ufc.com") ? new Response(page) : Response.json(feed));
  await syncEventSegments(id);
  const rows = db.prepare("SELECT segment, card_pos FROM fights WHERE event_id = ? ORDER BY ord").all(id);
  assert.deepEqual(rows.map(row => [row.segment, row.card_pos]), [
    ["main", 1], ["prelims", 2], [null, null], [null, null], ["main", 0],
  ]);
});

test("a repeated feed position on an unplaced bout cannot move the opener's prediction cutoff", async t => {
  db.exec("SAVEPOINT opener_order");
  t.after(() => db.exec("ROLLBACK TO opener_order; RELEASE opener_order"));
  const id = "cafc000000000009";
  const prelims = Date.parse("2099-09-01T18:00:00Z");
  db.prepare(`INSERT INTO events (id, name, date, ufc_slug, prelims_at, main_card_at)
    VALUES (?, 'Opener', '2099-09-01', 'opener', ?, ?)`).run(id, prelims, prelims + 2 * 3_600_000);
  const insert = db.prepare(`INSERT INTO fights (id, event_id, ord, f1_id, f2_id, f1_name, f2_name)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const fightId = (n: number) => `cafc00000000009${n}`;
  for (const n of [1, 2, 3, 4]) insert.run(fightId(n), id, n - 1, `r${n}`, `b${n}`, `Red ${n}`, `Blue ${n}`);
  const page = `<div class="fight-card">${pageRow(1)}${pageRow(2)}${pageRow(3)}<div class="fight-card-prelims">${pageRow(4)}</div></div>
    <script data-drupal-selector="drupal-settings-json">{"eventLiveStats":{"event_fmid":99}}</script>`;
  // The page still has #3 on the main card. The feed moved it to the opener.
  const feed = { LiveEventDetail: { EventId: 99, FightCard: [
    feedBout(2, 1, null), feedBout(1, 1, "Main"), feedBout(3, 4, "Prelims1"), feedBout(4, 3, "Prelims1"),
  ] } };
  mockFetch(t, async (url: string) => url.includes("www.ufc.com") ? new Response(page) : Response.json(feed));
  await syncEventSegments(id);
  const window = (n: number, now: number) => {
    const { fight, bouts } = predictionContext(fightId(n))!;
    return predictionWindow({ fight, bouts }, now);
  };
  const deadline = prelims - 15 * 60_000;
  assert.equal(window(3, deadline - 1).open, true);
  assert.equal(window(3, deadline).open, false);
  assert.equal(window(4, deadline).open, true);
  assert.equal(predictionContext(fightId(1))!.fight.card_pos, 0, "the confirmed headliner keeps first place");
  assert.equal(predictionContext(fightId(2))!.fight.segment, null, "the tied bout has no confirmed slot");
  // Even if both tied bouts have explicit sections, the opener is unambiguous.
  feed.LiveEventDetail.FightCard[0].CardSegment = "Main";
  await syncEventSegments(id);
  assert.equal(window(3, deadline).open, false);
  assert.equal(window(4, deadline).open, true);
  assert.equal(predictionContext(fightId(1))!.fight.card_pos, null, "two explicit assignments have no unique position");
  // Once both sources agree on every section the page can resolve the tie.
  feed.LiveEventDetail.FightCard[2].CardSegment = "Main";
  await syncEventSegments(id);
  assert.equal(window(4, deadline).open, false);
  assert.equal(predictionContext(fightId(2))!.fight.card_pos, 1);
});

test("a new card whose ufc.com page lists no bouts yet is not a failed read", async t => {
  db.exec("SAVEPOINT fresh_card");
  t.after(() => db.exec("ROLLBACK TO fresh_card; RELEASE fresh_card"));
  const id = "cafc000000000006";
  db.prepare(`INSERT INTO events (id, name, date, ufc_slug) VALUES (?, 'Fresh card', '2099-06-01', 'fresh-card')`).run(id);
  db.prepare(`INSERT INTO fights (id, event_id, ord, f1_name, f2_name) VALUES ('cafc000000000060', ?, 0, 'Fighter One', 'Fighter Two')`).run(id);
  mockFetch(t, async () => new Response("<html>UFC Fight Night</html>"));
  await syncEventSegments(id);
  assert.deepEqual(Object.values(db.prepare("SELECT segment, card_pos FROM fights WHERE event_id = ?").get(id)!), [null, null]);
  assert.ok(db.prepare("SELECT segments_fetched_at FROM events WHERE id = ?").get(id)?.segments_fetched_at);
});

test("an unsplit feed identifies the card even when its cached page lists old opponents", async t => {
  db.exec("SAVEPOINT unsplit_card");
  t.after(() => db.exec("ROLLBACK TO unsplit_card; RELEASE unsplit_card"));
  const id = "cafc000000000005";
  db.prepare(`INSERT INTO events (id, name, date, location, ufc_slug) VALUES (?, 'Unsplit read', '2099-05-01', 'Doha, Qatar', 'unsplit-read')`).run(id);
  db.prepare(`INSERT INTO fights (id, event_id, ord, f1_name, f2_name, segment, card_pos) VALUES ('cafc000000000050', ?, 0, 'Fighter One', 'Fighter Two', 'main', 3)`).run(id);
  const page = `<div class="fight-card"><div class="c-listing-fight__names-row">
    <span class="c-listing-fight__corner-name">Old One</span><span class="c-listing-fight__corner-name">Old Two</span></div></div>
    <script type="application/json" data-drupal-selector="drupal-settings-json">{"eventLiveStats":{"event_fmid":"55"}}</script>
    <div class="c-listing-fight" data-fmid="1"><div class="c-listing-fight__names-row"><span class="c-listing-fight__corner-name">Fighter One</span><span class="c-listing-fight__corner-name">Fighter Two</span></div></div>`;
  const feed = { LiveEventDetail: { EventId: 55, Location: { City: "Doha", Venue: "ABHA Arena" }, FightCard: [{ FightId: 1, FightOrder: 1, CardSegment: null,
    RuleSet: { PossibleRounds: 5, Description: "5 Rnd (5-5-5-5-5)" }, Fighters: [{ Name: { FirstName: "Fighter", LastName: "One" } }, { Name: { FirstName: "Fighter", LastName: "Two" } }],
  }] } };
  mockFetch(t, async (url: string) => url.includes("www.ufc.com") ? new Response(page) : Response.json(feed));
  await syncEventSegments(id);
  const row = db.prepare("SELECT segment, card_pos, scheduled_rounds FROM fights WHERE event_id = ?").get(id)!;
  assert.deepEqual(Object.values(row), ["main", 3, 5], "the last good placement stays and the feed's rounds are read");
  const event = db.prepare("SELECT ufc_event_id, venue_name, segments_fetched_at FROM events WHERE id = ?").get(id)!;
  assert.equal(event.ufc_event_id, 55);
  assert.equal(event.venue_name, "ABHA Arena");
  assert.ok(event.segments_fetched_at, "the read counts as done, so Admin → Bugs does not call it stale");
});

for (const fixture of [
  { label: "a stale page defers to the matching feed", pageMatches: false, feedMatches: true, segment: "early", slug: "identity-fixture" },
  { label: "a foreign feed cannot override the matching page", pageMatches: true, feedMatches: false, segment: "main", slug: "identity-fixture" },
  { label: "a page and feed naming another card are forgotten", pageMatches: false, feedMatches: false, segment: null, slug: null },
]) test(fixture.label, async t => {
  db.exec("SAVEPOINT section_identity");
  t.after(() => db.exec("ROLLBACK TO section_identity; RELEASE section_identity"));
  const id = "cafc000000000004";
  db.prepare(`INSERT INTO events (id, name, date, location, ufc_slug) VALUES (?, 'Identity fixture', '2099-04-01', 'Las Vegas', 'identity-fixture')`).run(id);
  db.prepare(`INSERT INTO fights (id, event_id, ord, f1_name, f2_name, segment) VALUES ('cafc000000000040', ?, 0, 'Fighter One', 'Fighter Two', 'prelims')`).run(id);
  const pair = (matches: boolean) => matches ? ["Fighter One", "Fighter Two"] : ["Other One", "Other Two"];
  const page = `<div class="fight-card"><div class="c-listing-fight" data-fmid="999"><div class="c-listing-fight__names-row">${pair(fixture.pageMatches).map(name => `<span class="c-listing-fight__corner-name">${name}</span>`).join("")}</div></div></div><script data-drupal-selector="drupal-settings-json">{"eventLiveStats":{"event_fmid":77}}</script>`;
  const feed = { LiveEventDetail: { EventId: 77, Location: { City: "Las Vegas" }, FightCard: [{ FightId: 1, FightOrder: 1, CardSegment: "Prelims2",
    Fighters: pair(fixture.feedMatches).map(name => ({ Name: { FirstName: name.split(" ")[0], LastName: name.split(" ")[1] } })),
  }] } };
  mockFetch(t, async (url: string) => url.includes("www.ufc.com") ? new Response(page) : Response.json(feed));
  await syncEventSegments(id);
  assert.equal(db.prepare("SELECT segment FROM fights WHERE event_id = ?").get(id)?.segment, fixture.segment);
  assert.equal(db.prepare("SELECT ufc_slug FROM events WHERE id = ?").get(id)?.ufc_slug, fixture.slug);
});

// Spivac–Pinto: cancelled while UFCStats refused us. ufc.com's feed had
// dropped it; its cached page still had it on the main card.
for (const fixture of [
  { label: "a bout off ufc.com's whole feed on two reads is dropped while UFCStats is unread", dropped: true },
  { label: "a recent UFCStats read outranks the feed", unreadHours: 1 },
  { label: "a past card loses nothing to the feed", date: "2020-01-01" },
  { label: "a fought bout is never dropped", outcome: "win" },
  { label: "a feed that has not placed every bout drops nothing", unplaced: true },
  { label: "a feed with a repeated fight position drops nothing", tied: true },
  { label: "a feed listing a pairing twice drops nothing", added: ["Main Two", "Main One"] },
  { label: "a feed with a new opponent or another spelling drops nothing", added: ["Serhiy Spivac", "New Opponent"] },
  { label: "a feed without most of the card drops nothing", shared: 1 },
  { label: "a bout back on the feed starts over", returns: true },
] as { label: string; dropped?: boolean; unreadHours?: number; date?: string; outcome?: string; unplaced?: boolean; tied?: boolean; added?: string[]; shared?: number; returns?: boolean }[]) test(fixture.label, async t => {
  const id = "cafc000000000007", gone = "cafc000000000079";
  // `storeEventDetail` opens its own transaction, so no savepoint here.
  t.after(() => {
    db.prepare("DELETE FROM odds WHERE fight_id = ?").run(gone);
    for (const table of ["fights", "dropped_bouts"]) db.prepare(`DELETE FROM ${table} WHERE event_id = ?`).run(id);
    db.prepare("DELETE FROM events WHERE id = ?").run(id);
    db.prepare("DELETE FROM fighters WHERE id IN ('a0', 'b0', 'a1', 'b1', 'a2', 'b2', 'spivac', 'pinto')").run();
  });
  // Passed in, not mocked: the HTTP queue's spacing reads the real clock.
  const start = Date.now();
  db.prepare(`INSERT INTO events (id, name, date, location, ufc_slug, detail_fetched_at) VALUES (?, 'Off feed', ?, 'Riyadh', 'off-feed', ?)`)
    .run(id, fixture.date ?? "2099-07-01", start - (fixture.unreadHours ?? 7) * 3_600_000);
  const shared = [["Main One", "Main Two"], ["Third Alpha", "Third Beta"], ["Fourth Alpha", "Fourth Beta"]];
  const insert = db.prepare("INSERT INTO fights (id, event_id, ord, f1_id, f2_id, f1_name, f2_name, f1_outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  shared.forEach(([f1, f2], ord) => insert.run(`cafc00000000007${ord}`, id, ord, `a${ord}`, `b${ord}`, f1, f2, null));
  insert.run(gone, id, 3, "spivac", "pinto", "Serghei Spivac", "Mario Pinto", fixture.outcome ?? null);
  db.prepare("INSERT INTO odds (fight_id) VALUES (?)").run(gone);
  const cancelled = ["Serghei Spivac", "Mario Pinto"];
  const row = ([f1, f2]: string[]) => `<div class="c-listing-fight__names-row"><span class="c-listing-fight__corner-name">${f1}</span><span class="c-listing-fight__corner-name">${f2}</span></div>`;
  const page = `<div class="fight-card">${[...shared, cancelled].map(row).join("")}</div><script data-drupal-selector="drupal-settings-json">{"eventLiveStats":{"event_fmid":88}}</script>`;
  let listed = [...shared.slice(0, fixture.shared ?? 3), fixture.added ?? ["Late Addition", "Short Notice"]];
  const feed = () => ({ LiveEventDetail: { EventId: 88, Location: { City: "Riyadh" }, FightCard: listed.map((names, index) => ({
    FightId: index + 1, FightOrder: fixture.tied && index === 1 ? 1 : index + 1, CardSegment: fixture.unplaced && index === 2 ? null : "Main",
    Fighters: names.map(name => ({ Name: { FirstName: name.split(" ")[0], LastName: name.split(" ")[1] } })),
  })) } });
  mockFetch(t, async (url: string) => url.includes("www.ufc.com") ? new Response(page) : Response.json(feed()));
  const exists = () => !!db.prepare("SELECT 1 FROM fights WHERE id = ?").get(gone);
  await syncEventSegments(id, start);
  assert.ok(exists(), "one read is never enough");
  await syncEventSegments(id, start + 60_000);
  assert.ok(exists(), "nor is another straight after it");
  if (fixture.returns) {
    const without = listed;
    listed = [...listed, cancelled];
    await syncEventSegments(id, start + 11 * 60_000);
    listed = without;
  }
  await syncEventSegments(id, start + 21 * 60_000);
  assert.equal(exists(), !fixture.dropped);
  const drop = db.prepare("SELECT confirmed, source_url FROM dropped_bouts WHERE event_id = ?").get(id);
  assert.deepEqual(drop && { ...drop }, fixture.dropped ? { confirmed: 1, source_url: "https://www.ufc.com/event/off-feed" } : undefined);
  assert.equal(!!db.prepare("SELECT 1 FROM odds WHERE fight_id = ?").get(gone), !fixture.dropped);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fights WHERE event_id = ?").get(id)!.n, fixture.dropped ? 3 : 4);
  if (!fixture.dropped) return;
  assert.ok(db.prepare("SELECT 1 FROM fights WHERE event_id = ? AND segment IS NULL").get(id) === undefined, "no bout is left unplaced");
  const event = await resolvePublicApi(new URL(`http://localhost/api/events/${id}`)) as any;
  assert.equal(event.cancelled.length, 1, "the event page lists it as cancelled");
  assert.equal(cancelledBoutsOf("spivac", [])[0]?.source_url, "https://www.ufc.com/event/off-feed");

  // UFCStats answers again and still lists it: its word stands.
  const side = (id: string, name: string) => ({ id, name, outcome: null, kd: null, str: null, td: null, sub: null });
  storeEventDetail({ id, name: "Off feed", date: "2099-07-01", location: "Riyadh", fights: [
    ...shared.map(([f1, f2], ord) => ({ id: `cafc00000000007${ord}`, ord, f1: side(`a${ord}`, f1), f2: side(`b${ord}`, f2) })),
    { id: gone, ord: 3, f1: side("spivac", "Serghei Spivac"), f2: side("pinto", "Mario Pinto") },
  ].map(bout => ({ ...bout, weightClass: "Heavyweight", titleFight: false, method: null, methodDetails: null, round: null, time: null,
    bonuses: { perf: false, fotn: false } })) } as any);
  assert.ok(exists());
  assert.equal(db.prepare("SELECT 1 FROM dropped_bouts WHERE event_id = ?").get(id), undefined);
});
