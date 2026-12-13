import test from "node:test";
import assert from "node:assert/strict";
import { judgeProfile, keptApart, officialKey, officialsDirectory, refereeProfile } from "./officials.ts";
import { fightIndex } from "./fight-index.ts";
import { db } from "./db.ts";

test("short and long first names, particles and titles resolve to one official", () => {
  assert.equal(officialKey("Mike Bell"), officialKey("Michael Bell"));
  assert.equal(officialKey("Sal D'amato"), officialKey("Salvatore D'Amato"));
  assert.equal(officialKey("Danny De Alejandro"), officialKey("Danny Dealejandro"));
  assert.equal(officialKey("Dr. Greg Jackson"), officialKey("Greg Jackson"));
  assert.equal(officialKey("Munah Holland"), officialKey("Maimunah Querido"));
  // Two sources' spellings of one judge on the same bout.
  assert.equal(officialKey("Stephen Faragher"), officialKey("Steve Faragher"));
});

test("people who merely share an initial and a surname stay apart", () => {
  assert.notEqual(officialKey("Chris Lee"), officialKey("Charles Lee"));
  assert.notEqual(officialKey("Mike Bell"), officialKey("Gene LeBell"));
  // Reviewed and found to be two people, in either order; an unreviewed pair is still listed.
  assert.ok(keptApart(officialKey("Richard Davis")!, officialKey("Raphael Davis")!));
  assert.ok(keptApart(officialKey("Raphael Davis")!, officialKey("Richard Davis")!));
  assert.ok(!keptApart(officialKey("Gerald Ritter")!, officialKey("Gary Ritter")!));
  assert.equal(officialKey(""), null);
});

test("a judge's figures are counted over the cards shown, with their samples", () => {
  const directory = officialsDirectory() as { judges: { slug: string; n: number }[] };
  const busiest = directory.judges[0];
  if (!busiest) return;
  const profile = judgeProfile(busiest.slug, new URLSearchParams()) as any;
  assert.equal(profile.total, busiest.n);
  assert.ok(profile.summary.dissents <= profile.summary.panels);
  assert.ok(profile.summary.agreed_result <= profile.summary.with_result);
  assert.ok(profile.summary.ten_eights <= profile.summary.rounds_scored);
  assert.ok(profile.rows.length <= profile.limit);
  // A dissent is always a card against both colleagues.
  for (const row of profile.rows) {
    if (!row.dissent) continue;
    const pick = (a: number, b: number) => Math.sign(a - b);
    const mine = pick(row.card.f1, row.card.f2);
    assert.ok(row.others.every((other: any) => pick(other.f1, other.f2) !== mine));
  }
  // Agreement is a percentage, left unranked on too few cards.
  for (const judge of directory.judges as any[]) {
    for (const rate of [judge.agree_all, judge.agree_judges, judge.agree_fans]) assert.ok(rate === null || (rate >= 0 && rate <= 100));
    if (judge.n < 50) assert.equal(judge.agree_judges, null);
    if (judge.fan_cards < 5) assert.equal(judge.agree_fans, null);
  }
  const filtered = judgeProfile(busiest.slug, new URLSearchParams({ result: "split" })) as any;
  assert.ok(filtered.rows.every((row: any) => row.verdict === "split"));
  assert.ok(filtered.baseline.cards < profile.baseline.cards);
  assert.deepEqual((judgeProfile(busiest.slug, new URLSearchParams("view=title")) as any).baseline, profile.baseline);
});

test("a referee's counts add up and carry a same-filter baseline", () => {
  const directory = officialsDirectory() as { referees: { slug: string; n: number }[] };
  const busiest = directory.referees[0];
  if (!busiest) return;
  const profile = refereeProfile(busiest.slug, new URLSearchParams()) as any;
  const counts = Object.values(profile.summary.counts as Record<string, number>).reduce((sum, n) => sum + n, 0);
  assert.equal(counts, profile.summary.fights);
  assert.ok(profile.baseline.fights >= profile.summary.fights);
  const year = fightIndex().lastYear;
  const recent = refereeProfile(busiest.slug, new URLSearchParams({ from: String(year) })) as any;
  assert.ok(recent.rows.every((row: any) => Number(row.date.slice(0, 4)) >= year));
  assert.ok(recent.baseline.fights < profile.baseline.fights);
  assert.deepEqual((refereeProfile(busiest.slug, new URLSearchParams("result=ko")) as any).baseline, profile.baseline);
});

test("an unknown official is not found rather than empty", () => {
  assert.equal(judgeProfile("no-such-judge", new URLSearchParams()), null);
  assert.equal(refereeProfile("no-such-referee", new URLSearchParams()), null);
});

test("source-only scorecards appear in the judges' directory and profiles", async t => {
  const row = db.prepare(`SELECT f.id, f.detail_json, f.judge_rounds_json, f.community_score_json FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method LIKE '%DEC' AND f.round = '3' LIMIT 1`).get() as { id: string; detail_json: string | null; judge_rounds_json: string | null; community_score_json: string | null };
  assert.ok(row);
  const update = db.prepare("UPDATE fights SET detail_json = ?, judge_rounds_json = ?, community_score_json = ? WHERE id = ?");
  t.after(async () => {
    update.run(row.detail_json, row.judge_rounds_json, row.community_score_json, row.id);
    await new Promise(resolve => setTimeout(resolve, 5100));
    fightIndex();
  });
  const judges = ["Archive Only Judge A", "Archive Only Judge B", "Archive Only Judge C"].map(judge => ({ judge, f1Score: 29, f2Score: 28,
    rounds: [{ round: 1, f1Score: 10, f2Score: 9 }, { round: 2, f1Score: 9, f2Score: 10 }, { round: 3, f1Score: 10, f2Score: 9 }],
  }));
  update.run(JSON.stringify({ ...JSON.parse(row.detail_json ?? "{}"), judges: [] }), JSON.stringify({ source: "MMA Decisions", judges }),
    JSON.stringify({ source: "Verdict MMA", sourceUrl: "https://verdictmma.com/event/1/fight/1", cards: 100,
      avg1: 50, avg2: 45, rounds: [1, 2, 3, 4, 5].map(round => ({ round, avg1: 10, avg2: 9 })) }), row.id);
  await new Promise(resolve => setTimeout(resolve, 5100));
  const profile = judgeProfile("archive-only-judge-a", new URLSearchParams()) as any;
  assert.equal(profile.total, 1);
  assert.equal(profile.rows[0].fight_id, row.id);
  assert.equal(profile.rows[0].card.rounds.length, 3);
  assert.equal(profile.rows[0].fans, null, "an incompatible fan aggregate must not enter judge agreement");
  const { bugReport } = await import("./bugs.ts");
  const issue = bugReport().checks.find(check => check.id === "fight-invalid-community-scores")!
    .items.find(item => item.key === row.id);
  assert.ok(issue, "the incompatible source card remains a visible data issue");
  assert.equal(issue.actions[0].target, "card:1");
});

test("a referee's recorded point deductions count by year, only where they fit the cards", async t => {
  const row = db.prepare(`SELECT f.id, f.detail_json, f.judge_rounds_json, f.deductions_json FROM fights f JOIN events e ON e.id = f.event_id
    WHERE e.complete = 1 AND f.method LIKE '%DEC' AND f.round = '3' LIMIT 1`).get() as { id: string; detail_json: string | null; judge_rounds_json: string | null; deductions_json: string | null };
  assert.ok(row);
  const update = db.prepare("UPDATE fights SET detail_json = ?, judge_rounds_json = ?, deductions_json = ? WHERE id = ?");
  t.after(async () => {
    update.run(row.detail_json, row.judge_rounds_json, row.deductions_json, row.id);
    await new Promise(resolve => setTimeout(resolve, 5100));
    fightIndex();
  });
  const detail = JSON.parse(row.detail_json ?? "{}");
  // The red corner won round 2 and lost a point for it: 9-9 on every card.
  const cards = (round2: [number, number]) => ["Judge A", "Judge B", "Judge C"].map(judge => ({ judge, f1Score: 20 + round2[0], f2Score: 18 + round2[1],
    rounds: [{ round: 1, f1Score: 10, f2Score: 9 }, { round: 2, f1Score: round2[0], f2Score: round2[1] }, { round: 3, f1Score: 10, f2Score: 9 }] }));
  const record = JSON.stringify({ source: "MMA Decisions", sourceUrl: "https://mmadecisions.com/decision/1/x", items: [{ side: "f1", round: 2, points: 1, reason: "Eye poke" }] });
  const set = async (round2: [number, number]) => {
    update.run(JSON.stringify({ ...detail, methodInfo: { ...detail.methodInfo, Referee: "Archive Deduction Referee" }, judges: cards(round2) }), null, record, row.id);
    await new Promise(resolve => setTimeout(resolve, 5100));
    return refereeProfile("archive-deduction-referee", new URLSearchParams()) as any;
  };

  const fits = await set([9, 9]);
  assert.equal(fits.summary.deductions, 1);
  assert.deepEqual(fits.deductions_by_year.map((entry: any) => [entry.n, entry.bouts]), [[1, 1]]);
  assert.equal(fits.deductions_by_year[0].year, Number(fits.rows[0].date.slice(0, 4)));
  assert.match(fits.rows[0].deductions, /^R2 −1 .+: Eye poke$/);
  assert.equal(fits.incidents[0].kind, "Point deduction");
  assert.ok(fits.baseline.deductions >= 1);

  // A 10-9 round leaves no room for the point, so the record isn't counted.
  const misfit = await set([10, 9]);
  assert.equal(misfit.summary.deductions, 0);
  assert.deepEqual(misfit.deductions_by_year, []);
  assert.equal(misfit.rows[0].deductions, null);
});

test("the bug board's officials checks only list real pairs and real merges", async () => {
  const { bugReport } = await import("./bugs.ts");
  const checks = bugReport().checks.filter((check) => check.group === "Venues & officials");
  const merged = checks.find((check) => check.id === "official-merged-spellings")!;
  for (const item of merged.items) assert.ok(item.facts.length >= 2, item.title);
  const duplicates = checks.find((check) => check.id === "official-possible-duplicate")!;
  for (const item of duplicates.items) assert.match(item.title, / \/ /);
});


test("symbolic whole-bout votes remain results and never enter a judge round sample", async t => {
  const id = "748657d9ba9d7c71";
  const row = db.prepare("SELECT detail_json, judge_rounds_json FROM fights WHERE id = ?").get(id) as any;
  assert.ok(row);
  const update = db.prepare("UPDATE fights SET detail_json = ?, judge_rounds_json = ? WHERE id = ?");
  t.after(async () => {
    update.run(row.detail_json, row.judge_rounds_json, id);
    await new Promise(resolve => setTimeout(resolve, 5100));
    fightIndex();
  });
  const judges = ["Symbolic Vote Judge A", "Symbolic Vote Judge B", "Symbolic Vote Judge C"].map((judge, index) => ({
    judge, f1Score: 1, f2Score: index === 2 ? 1 : 0,
    rounds: [{ round: 1, f1Score: 1, f2Score: index === 2 ? 1 : 0 }],
  }));
  update.run(JSON.stringify({ ...JSON.parse(row.detail_json ?? "{}"), judges: [] }),
    JSON.stringify({ source: "MMA Decisions", sourceUrl: "https://mmadecisions.com/decision/169/Randy-Couture-vs-Maurice-Smith", judges }), id);
  await new Promise(resolve => setTimeout(resolve, 5100));
  const profile = judgeProfile("symbolic-vote-judge-c", new URLSearchParams()) as any;
  assert.equal(profile.total, 1);
  assert.equal(profile.rows[0].fight_id, id);
  assert.deepEqual([profile.rows[0].card.f1, profile.rows[0].card.f2], [1, 1]);
  assert.deepEqual(profile.rows[0].card.rounds, []);
  assert.equal(profile.summary.rounds_scored, 0);
});
