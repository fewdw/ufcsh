import test from "node:test";
import assert from "node:assert/strict";
import { dataRevision, db } from "./db.ts";
import { resolvePublicApi } from "./api.ts";
import { syncCareerRecord } from "./career-records.ts";

test("a career refresh that finds the history unchanged leaves it, and the data revision, alone", async t => {
  const fighterId = "face000000000011", eventId = "face000000000012", fightId = "face000000000013";
  assert.equal(db.prepare("SELECT id FROM fighters WHERE id = ?").get(fighterId), undefined);
  t.after(() => {
    db.prepare("DELETE FROM career_bouts WHERE fighter_id = ?").run(fighterId);
    db.prepare("DELETE FROM career_profiles WHERE fighter_id = ?").run(fighterId);
    db.prepare("DELETE FROM fights WHERE id = ?").run(fightId);
    db.prepare("DELETE FROM events WHERE id = ?").run(eventId);
    db.prepare("DELETE FROM fighters WHERE id = ?").run(fighterId);
  });
  db.prepare("INSERT INTO fighters (id, name, norm_name, wins) VALUES (?, 'Example Fighter', 'example fighter', 2)").run(fighterId);
  db.prepare("INSERT INTO events (id, name, date, complete) VALUES (?, 'UFC Test', '2020-01-01', 1)").run(eventId);
  db.prepare(`INSERT INTO fights (id, event_id, f1_id, f1_name, f2_name, f1_outcome, f2_outcome, method, round, time)
    VALUES (?, ?, ?, 'Example Fighter', 'Example Opponent', 'win', 'loss', 'U-DEC', '3', '5:00')`).run(fightId, eventId, fighterId);
  db.prepare(`INSERT INTO career_profiles (fighter_id, source, status, source_url)
    VALUES (?, 'sherdog', 'verified', 'https://www.sherdog.com/fighter/Example-Fighter-987654321')`).run(fighterId);
  const row = (result: string, opponent: string, event: string, date: string) => `<tr>
    <td>${result}</td><td><a href="/fighter/${opponent}-123">${opponent.replace("-", " ")}</a></td>
    <td><a href="/events/${event}-123">${event.replace("-", " ")}</a><span class="sub_line">${date}</span></td>
    <td><b>Decision (Unanimous)</b></td><td>3</td><td>5:00</td></tr>`;
  let history = row("win", "Example-Opponent", "UFC-Test", "Jan / 01 / 2020") + row("win", "Regional-Foe", "Cage-Show", "Jan / 01 / 2019");
  t.mock.method(globalThis, "fetch", async () => new Response(`
    <div class="fighter-title"><span class="fn">Example Fighter</span></div>
    <div class="module fight_history"><table class="fighter">${history}</table></div>`, { status: 200 }));
  const bouts = () => db.prepare("SELECT rowid, opponent_name FROM career_bouts WHERE fighter_id = ? ORDER BY source_order").all(fighterId);

  assert.equal(await syncCareerRecord(fighterId), true);
  const first = bouts();
  assert.equal(first.length, 2);
  const revision = dataRevision("analytics");
  assert.equal(await syncCareerRecord(fighterId), true);
  assert.deepEqual(bouts(), first, "the same rows, not deleted and inserted again");
  assert.equal(dataRevision("analytics"), revision);

  history = row("win", "Newer-Opponent", "Cage-Show", "Jan / 01 / 2021") + history;
  assert.equal(await syncCareerRecord(fighterId), true);
  assert.equal(bouts().length, 3, "a changed history is stored");
  assert.notEqual(dataRevision("analytics"), revision);
});

test("an opponent matched to a directory entry with no profile links out to Sherdog, not to a page that 404s", async t => {
  const fighterId = "face000000000021", eventId = "face000000000022", fightId = "face000000000023", directoryId = "face000000000024";
  t.after(() => {
    db.prepare("DELETE FROM career_bouts WHERE fighter_id = ?").run(fighterId);
    db.prepare("DELETE FROM career_profiles WHERE fighter_id IN (?, ?)").run(fighterId, directoryId);
    db.prepare("DELETE FROM fights WHERE id = ?").run(fightId);
    db.prepare("DELETE FROM events WHERE id = ?").run(eventId);
    db.prepare("DELETE FROM fighters WHERE id IN (?, ?)").run(fighterId, directoryId);
  });
  db.prepare("INSERT INTO fighters (id, name, norm_name, wins) VALUES (?, 'Linked Fighter', 'linked fighter', 2), (?, 'Regional Foe', 'regional foe', 0)").run(fighterId, directoryId);
  db.prepare("INSERT INTO events (id, name, date, complete) VALUES (?, 'UFC Link Test', '2020-01-01', 1)").run(eventId);
  db.prepare(`INSERT INTO fights (id, event_id, f1_id, f1_name, f2_name, f1_outcome, f2_outcome, method, round, time)
    VALUES (?, ?, ?, 'Linked Fighter', 'Some Opponent', 'win', 'loss', 'U-DEC', '3', '5:00')`).run(fightId, eventId, fighterId);
  db.prepare(`INSERT INTO career_profiles (fighter_id, source, status, source_url)
    VALUES (?, 'sherdog', 'verified', 'https://www.sherdog.com/fighter/Linked-Fighter-987654322')`).run(fighterId);
  t.mock.method(globalThis, "fetch", async () => new Response(`
    <div class="fighter-title"><span class="fn">Linked Fighter</span></div>
    <div class="module fight_history"><table class="fighter">
      <tr><td>win</td><td><a href="/fighter/Some-Opponent-123">Some Opponent</a></td>
      <td><a href="/events/UFC-Link-Test-123">UFC Link Test</a><span class="sub_line">Jan / 01 / 2020</span></td>
      <td><b>Decision (Unanimous)</b></td><td>3</td><td>5:00</td></tr>
      <tr><td>win</td><td><a href="/fighter/Regional-Foe-123">Regional Foe</a></td>
      <td><a href="/events/Cage-Show-123">Cage Show</a><span class="sub_line">Jan / 01 / 2019</span></td>
      <td><b>Decision (Unanimous)</b></td><td>3</td><td>5:00</td></tr>
    </table></div>`, { status: 200 }));
  assert.equal(await syncCareerRecord(fighterId), true);
  const { opponent_url: url } = db.prepare("SELECT opponent_url FROM career_bouts WHERE fighter_id = ? AND opponent_name = 'Regional Foe'").get(fighterId) as { opponent_url: string };
  assert.match(url, /Regional-Foe-123/);
  db.prepare("INSERT INTO career_profiles (fighter_id, source, status, source_url) VALUES (?, 'sherdog', 'verified', ?)").run(directoryId, url);

  const opponent = async () => {
    const fighter = await resolvePublicApi(new URL(`http://localhost/api/fighters/${fighterId}`)) as any;
    return fighter.pro_history.find((row: any) => row.opponent.name === "Regional Foe").opponent;
  };
  assert.deepEqual([(await opponent()).id, (await opponent()).source_url], ["", url]);

  // Once they have a UFC bout they have a profile, and the link goes there.
  db.prepare("UPDATE fights SET f2_id = ? WHERE id = ?").run(directoryId, fightId);
  assert.equal((await opponent()).id, directoryId);
});

test("a verified opponent's booking can resolve an omitted middle name only with matching birth date and totals", async t => {
  const fighter = "face000000000041", opponent = "face000000000042", event = "face000000000043", fight = "face000000000044";
  t.after(() => {
    db.prepare("DELETE FROM career_bouts WHERE fighter_id = ?").run(fighter);
    db.prepare("DELETE FROM career_profiles WHERE fighter_id IN (?, ?)").run(fighter, opponent);
    db.prepare("DELETE FROM fights WHERE id = ?").run(fight);
    db.prepare("DELETE FROM events WHERE id = ?").run(event);
    db.prepare("DELETE FROM fighters WHERE id IN (?, ?)").run(fighter, opponent);
  });
  db.prepare("INSERT INTO fighters (id, name, norm_name, wins, birth_date) VALUES (?, 'Alex Lee Green', 'alex lee green', 1, '1992-01-01')").run(fighter);
  db.prepare("INSERT INTO fighters (id, name, norm_name) VALUES (?, 'Test Rival', 'test rival')").run(opponent);
  db.prepare("INSERT INTO events (id, name, date, complete) VALUES (?, 'UFC Test', '2030-01-01', 0)").run(event);
  db.prepare("INSERT INTO fights (id, event_id, f1_id, f1_name, f2_id, f2_name) VALUES (?, ?, ?, 'Alex Lee Green', ?, 'Test Rival')").run(fight, event, fighter, opponent);
  db.prepare("INSERT INTO career_profiles (fighter_id, source, status, source_url) VALUES (?, 'sherdog', 'verified', 'https://www.sherdog.com/fighter/Test-Rival-123')").run(opponent);
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("/search/")) return Response.json({ error: "search unavailable" });
    if (url.endsWith("Test-Rival-123")) return new Response(`<div class="fight_card_preview">
      <div class="fighter"><h3><a href="/fighter/Alex-Green-456">Alex Green</a></h3></div></div>`);
    return new Response(`<div class="fighter-title"><span class="fn">Alex Green</span></div>
      <span itemprop="birthDate">Jan 2, 1992</span>
      <div class="module fight_history"><table class="fighter"><tr><td>win</td><td>Regional Foe</td>
      <td>Regional Show<span class="sub_line">Jan / 01 / 2025</span></td><td>KO</td><td>1</td><td>1:00</td></tr></table></div>`);
  });
  assert.equal(await syncCareerRecord(fighter), false, "wrong birthday");
  db.prepare("UPDATE fighters SET birth_date = '1992-01-02', wins = 2 WHERE id = ?").run(fighter);
  assert.equal(await syncCareerRecord(fighter), false, "one win missing");
  db.prepare("UPDATE fighters SET wins = 1 WHERE id = ?").run(fighter);
  assert.equal(await syncCareerRecord(fighter), true);
});
