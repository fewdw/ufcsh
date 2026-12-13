import test from "node:test";
import assert from "node:assert/strict";
import { pageSeo } from "./seo.ts";
import { db } from "./db.ts";
import { boutResult, resolvePublicApi, warmingUp } from "./api.ts";

test("live, result and pending views follow the card across a late addition and a missed result", async () => {
  const event = "face0000000000ca", opener = "face0000000000cb", late = "face0000000000cc";
  const api = (path: string) => resolvePublicApi(new URL(path, "http://localhost")) as Promise<any>;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("UPDATE events SET complete = 1 WHERE date BETWEEN date('now', '-1 day') AND date('now')");
    db.prepare("INSERT INTO events (id, name, date, prelims_at, main_card_at) VALUES (?, 'Test', date('now'), ?, ?)").run(event, Date.now() - 60_000, Date.now() + 3_600_000);
    const add = db.prepare("INSERT INTO fights (id,event_id,ord,segment,card_pos,f1_name,f2_name) VALUES (?,?,?,?,?,'One','Two')");
    add.run(opener, event, 0, "prelims", 1);
    add.run(late, event, 1, "main", 0);
    const fighter = "face0000000000cd";
    db.prepare("INSERT INTO fighters (id,name) VALUES (?, 'One')").run(fighter);
    db.prepare("UPDATE fights SET f1_id=? WHERE id=?").run(fighter, late);
    await warmingUp(async () => {
      const live = await api("/api/live");
      assert.equal(live.fight.id, opener);
      assert.equal(live.live, true);
      assert.equal(live.fight_number, 1);
      db.prepare("UPDATE fights SET f1_outcome='win', f2_outcome='loss' WHERE id=?").run(opener);
      assert.equal(boutResult(opener)?.fight_number, 1);
      assert.equal((await api("/api/live")).fight_number, 2);
      db.prepare("UPDATE events SET date=date('now','-2 days') WHERE id=?").run(event);
      const card = await api("/api/events/" + event);
      assert.equal(card.results_pending, true);
      assert.ok(card.fights.every((fight: any) => fight.starts_at == null && !fight.bets_open));
      const pending = await api("/api/fights/" + late);
      assert.equal(pending.status, "pending");
      const missedPage = pageSeo("/fights/" + late);
      assert.equal(missedPage.structuredData, undefined);
      assert.equal(missedPage.finishedFight, false, "pending results must not preload scores and picks");
      assert.equal(pageSeo("/events/" + event).structuredData, undefined);
      const finishedPage = pageSeo("/fights/" + opener);
      assert.equal(finishedPage.structuredData?.eventStatus, "https://schema.org/EventCompleted");
      assert.equal(finishedPage.finishedFight, true, "a finished bout can preload while the card awaits results");
      assert.equal(pending.prediction_available, false);
      assert.equal(pending.bets_open, false);
      const profile = await api("/api/fighters/" + fighter);
      assert.deepEqual(profile.history, [], "the missed result is not an upcoming fight");
    });
  } finally { db.exec("ROLLBACK"); }
});
