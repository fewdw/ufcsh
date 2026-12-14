import test from "node:test";
import { mockFetch } from "../mock-fetch.ts";
import assert from "node:assert/strict";
import { scrapeEventDetail, scrapeFightDetail, swapDetailCorners, type FightDetail } from "./ufcstats.ts";

test("a winner listed first turns the stored stats round instead of dropping them", () => {
  const detail: FightDetail = {
    type: "past",
    bonuses: { perf: false, fotn: false },
    judges: [{ judge: "A", f1Score: 28, f2Score: 29 }],
    totals: { labels: ["KD"], f1: ["0"], f2: ["1"] },
    totalsRounds: { labels: ["KD"], rounds: [{ f1: ["0"], f2: ["1"] }] },
  };
  const swapped = swapDetailCorners(detail);
  assert.deepEqual(swapped.judges, [{ judge: "A", f1Score: 29, f2Score: 28 }]);
  assert.deepEqual(swapped.totals, { labels: ["KD"], f1: ["1"], f2: ["0"] });
  assert.deepEqual(swapped.totalsRounds, { labels: ["KD"], rounds: [{ f1: ["1"], f2: ["0"] }] });
  assert.equal(swapped.sigStrikes, undefined);
  assert.deepEqual(swapDetailCorners(swapped), detail);
});

test("an event page with a bout row it can't tie to a fight is rejected, not read short", async (t) => {
  const row = (link: string) => `<tr class="js-fight-details-click" ${link}><td></td><td><a href="http://ufcstats.com/fighter-details/aaaa">A Fixture</a><a href="http://ufcstats.com/fighter-details/bbbb">B Fixture</a></td></tr>`;
  const page = (rows: string) => `<span class="b-content__title-highlight">UFC Fixture</span><li class="b-list__box-list-item">Date: March 07, 2099</li><table>${rows}</table>`;
  t.mock.method(globalThis, "fetch", async () => new Response(page(row('data-link="http://ufcstats.com/fight-details/cccc"') + row(""))));
  await assert.rejects(scrapeEventDetail("face0000000000s1"), /Incomplete event page \(1 bout row without a fight link or both fighters\)/);
  // A corner without its fighter link is no better.
  t.mock.method(globalThis, "fetch", async () => new Response(page(row('data-link="http://ufcstats.com/fight-details/cccc"')
    .replace('<a href="http://ufcstats.com/fighter-details/bbbb">B Fixture</a>', "B Fixture"))));
  await assert.rejects(scrapeEventDetail("face0000000000s3"), /Incomplete event page/);
  t.mock.method(globalThis, "fetch", async () => new Response(page(row('data-link="http://ufcstats.com/fight-details/cccc"')
    + '<tr data-href="/fight-details/dddd"><td></td><td>A damaged replacement</td></tr>')));
  await assert.rejects(scrapeEventDetail("face0000000000s5"), /Incomplete event page/);
  // Nor is a row with its fight link and neither fighter's.
  t.mock.method(globalThis, "fetch", async () => new Response(page(row('data-link="http://ufcstats.com/fight-details/cccc"')
    + '<tr class="js-fight-details-click" data-link="http://ufcstats.com/fight-details/dddd"><td></td><td>A Damaged row</td></tr>')));
  await assert.rejects(scrapeEventDetail("face0000000000s4"), /Incomplete event page/);
  t.mock.method(globalThis, "fetch", async () => new Response(page(row('data-link="http://ufcstats.com/fight-details/cccc"'))));
  assert.equal((await scrapeEventDetail("face0000000000s2")).fights.length, 1);
});

test("event and fight pages read versioned UFCStats award icons, title belts and legacy filenames", async t => {
  const icons = [
    '<img src="/static/img/belt.667745c3d6ce.png" alt="Title fight"><img src="/static/img/perf.60f088ccf1de.png" alt="PERF">',
    '<img src="/static/img/fight.e40813a57457.png"><img src="/static/img/ko.d6e7ed52d79e.png">',
    '<img src="/static/img/sub.png"><img src="/static/img/belt.png">',
    '<img src="/static/img/new.webp" alt="FIGHT" class="bonus-icon">',
    '<img src="/static/img/profile-fight.png">',
  ];
  const rows = icons.map((images, i) => `<tr data-href="/fight-details/abcd${i}"><td></td>
    <td><p><a href="/fighter-details/aaa">A Fixture</a></p><p><a href="/fighter-details/bbb">B Fixture</a></p></td>
    <td></td><td></td><td></td><td></td><td><p>Lightweight<br>${images}</p></td></tr>`);
  mockFetch(t, async (url: string) => new Response(url.includes("event-details")
    ? `<table>${rows.join("")}</table>`
    : `<i class="b-fight-details__fight-title">${icons[0]} UFC BMF Title Bout</i><div class="b-fight-details__person"></div><p class="b-fight-details__text"></p>`));
  const { fights } = await scrapeEventDetail("face0000000000b1");
  assert.deepEqual(fights.map(f => [f.titleFight, f.bonuses.perfKind, f.bonuses.fotn]), [
    [true, "perf", false], [false, "ko", true], [true, "sub", false], [false, undefined, true], [false, undefined, false],
  ]);
  const bout = await scrapeFightDetail(fights[0].id);
  assert.deepEqual(bout.bonuses, { perf: true, perfKind: "perf", fotn: false });
  assert.equal(bout.titleBout, "title");
});
