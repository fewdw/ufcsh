import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublicApi } from "./api.ts";
import { db } from "./db.ts";
import { mockFetch } from "./mock-fetch.ts";
import { missingBonuses, syncMissingBonuses } from "./sync.ts";
import { applyVerifiedBonuses } from "./verified-bonuses.ts";

test("the bonus backfill repairs a finished all-zero card and the event API shows both kinds of award", async t => {
  const id = "face0000000000b1";
  const ids = ["face0000000000b2", "face0000000000b3"];
  const fighters = ["face0000000000b4", "face0000000000b5", "face0000000000b6", "face0000000000b7"];
  t.after(() => {
    db.prepare("DELETE FROM fights WHERE event_id = ?").run(id);
    db.prepare("DELETE FROM events WHERE id = ?").run(id);
    for (const fighter of fighters) db.prepare("DELETE FROM fighters WHERE id = ?").run(fighter);
  });
  db.prepare("INSERT INTO events (id, name, date, complete) VALUES (?, 'Fixture', '2099-12-12', 1)").run(id);
  const rows = ids.map((fight, i) => {
    const a = fighters[i * 2], b = fighters[i * 2 + 1];
    db.prepare(`INSERT INTO fights (id, event_id, ord, f1_id, f2_id, f1_name, f2_name, f1_outcome, f2_outcome, perf_bonus, fotn_bonus)
      VALUES (?, ?, ?, ?, ?, 'Red', 'Blue', 'win', 'loss', 0, 0)`).run(fight, id, i, a, b);
    return `<tr data-href="/fight-details/${fight}"><td><p>win</p></td>
      <td><p><a href="/fighter-details/${a}">Red</a></p><p><a href="/fighter-details/${b}">Blue</a></p></td>
      <td></td><td></td><td></td><td></td><td><p>Lightweight<br>
      <img src="/static/img/${i ? "fight" : "perf"}.60f088ccf1de.png"></p></td></tr>`;
  });
  const html = `<span class="b-content__title-highlight">Fixture</span><li class="b-list__box-list-item">Date: December 12, 2099</li><table>${rows.join("")}</table>`;
  mockFetch(t, async (url: string) => {
    assert.equal(url, `https://www.ufcstats.com/event-details/${id}`);
    return new Response(html);
  });
  const missing = () => missingBonuses().some(event => event.id === id);
  assert.ok(missing());
  await syncMissingBonuses(1);
  assert.ok(!missing());
  const event = await resolvePublicApi(new URL(`http://localhost/api/events/${id}`)) as any;
  assert.deepEqual(event.fights.map((f: any) => f.bonuses), [{ perf: true, fotn: false }, { perf: false, fotn: true }]);
  db.prepare("UPDATE fights SET fotn_bonus = NULL WHERE id = ?").run(ids[0]);
  assert.ok(missing(), "a missing Fight of the Night field also qualifies");
  db.prepare("UPDATE events SET complete = 0 WHERE id = ?").run(id);
  assert.ok(!missing(), "bookings must not trigger a bonus repair");
});

test("verified omissions repair the correct fight once and leave a changed pairing alone", t => {
  db.exec("SAVEPOINT checked_bonus");
  t.after(() => db.exec("ROLLBACK TO checked_bonus; RELEASE checked_bonus"));
  const id = "2560ea97b2cce4ef";
  db.prepare("UPDATE fights SET perf_bonus = 1, fotn_bonus = 0 WHERE id = ?").run(id);
  const flags = () => Object.values(db.prepare("SELECT perf_bonus, fotn_bonus FROM fights WHERE id = ?").get(id)!);
  applyVerifiedBonuses("2025-10-04");
  assert.deepEqual(flags(), [1, 1]);
  applyVerifiedBonuses("2025-10-04");
  assert.deepEqual(flags(), [1, 1]);
  db.prepare("UPDATE fights SET f2_name = 'New Opponent', fotn_bonus = 0 WHERE id = ?").run(id);
  applyVerifiedBonuses("2025-10-04");
  assert.deepEqual(flags(), [1, 0]);
});
