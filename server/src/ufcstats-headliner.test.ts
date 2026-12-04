import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { db } from "./db.ts";
import { syncEventDetail } from "./sync.ts";

test("an upcoming refresh reads the changed UFCStats page and replaces a withdrawn headliner", async t => {
  const event = "face0000000000e8";
  const oldFight = "face0000000000f8", newFight = "face0000000000f9";
  const first = "face0000000000a8", withdrawn = "face0000000000b8", substitute = "face0000000000c8";
  t.after(() => {
    db.prepare("DELETE FROM odds WHERE fight_id IN (?, ?)").run(oldFight, newFight);
    db.prepare("DELETE FROM dropped_bouts WHERE event_id = ?").run(event);
    db.prepare("DELETE FROM fights WHERE event_id = ?").run(event);
    db.prepare("DELETE FROM events WHERE id = ?").run(event);
    db.prepare("DELETE FROM fighters WHERE id IN (?, ?)").run(first, substitute);
  });
  db.prepare("INSERT INTO events (id, name, date) VALUES (?, 'First vs. Withdrawn', '2099-12-05')").run(event);
  db.prepare("INSERT INTO fights (id, event_id, f1_id, f1_name, f2_id, f2_name) VALUES (?, ?, ?, 'First', ?, 'Withdrawn')")
    .run(oldFight, event, first, withdrawn);
  db.prepare("INSERT INTO odds (fight_id, f1_close, fetched_at) VALUES (?, '-150', 1)").run(oldFight);

  const origin = "https://www.ufcstats.com";
  const page = `<span class="b-content__title-highlight">First vs. Substitute</span>
    <li class="b-list__box-list-item">Date: December 5, 2099</li>
    <table><tbody class="b-fight-details__table-body"><tr class="row-clickable" data-href="/fight-details/${newFight}">
    <td></td><td><p><a href="/fighter-details/${first}">First</a></p>
    <p><a href="/fighter-details/${substitute}">Substitute</a></p></td></tr></tbody></table>`;
  let accepted = false;
  const requests = t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") {
      assert.equal(String(input), origin + "/__c");
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("nonce"), "fixture");
      assert.match(createHash("sha256").update("fixture:" + form.get("n")).digest("hex"), /^00/);
      accepted = true;
      return new Response(null, { status: 204, headers: { "Set-Cookie": "pass=fixture; Path=/" } });
    }
    assert.equal(String(input), origin + "/event-details/" + event);
    if (!accepted) return new Response('<p>Checking your browser</p><script>var nonce="fixture", target="00";</script>');
    assert.equal(new Headers(init?.headers).get("Cookie"), "pass=fixture");
    return new Response(page);
  });
  await syncEventDetail(event);
  assert.equal(requests.mock.callCount(), 3);
  assert.equal(db.prepare("SELECT name FROM events WHERE id = ?").get(event)?.name, "First vs. Substitute");
  const bouts = db.prepare("SELECT id, f1_id, f2_id FROM fights WHERE event_id = ?").all(event);
  assert.deepEqual(bouts.map(b => [b.id, b.f1_id, b.f2_id]), [[newFight, first, substitute]]);
  assert.equal(db.prepare("SELECT fight_id FROM dropped_bouts WHERE event_id = ?").get(event)?.fight_id, oldFight);
  assert.equal(db.prepare("SELECT 1 FROM odds WHERE fight_id IN (?, ?)").get(oldFight, newFight), undefined);
});
