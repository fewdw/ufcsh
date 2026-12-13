import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { normalizeUsername, scoringEligibility, ScoringStore, ScoringError, UsernameError, validateSubmission, type ScoringFight } from "./scoring.ts";
import { authenticateScorer, createScoringHandler, SigningKeys } from "./scoring-http.ts";
import { deductionsIn, type PointDeduction } from "./point-deduction-rules.ts";

const id = "aaaaaaaaaaaaaaaa";
const fight: ScoringFight = { id, event_date: "2020-01-01", f1_outcome: "win", f2_outcome: "loss", scheduled_rounds: 3, round: "3", time: "5:00", method: "U-DEC", detail_json: JSON.stringify({ type: "past", methodInfo: { "Time format": "3 Rnd (5-5)" } }), f1_name: "Anna Ant", f2_name: "Bea Bee", event_id: "e1", event_name: "UFC 1", weight_class: "Flyweight", f1_id: "f1", f2_id: "f2", f1_photo: "/api/images/f1", f2_photo: null };
const rounds = [1, 2, 3].map(round => ({ round, f1: 10, f2: 9, deduct1: 0, deduct2: 0 }));
function fixture(t: any, initial = fight) {
  const dir = mkdtempSync(path.join(tmpdir(), "ufc-scoring-"));
  let current = initial;
  // The fight database's revision moves whenever a bout changes, as it does in production.
  let revision = 0;
  const store = new ScoringStore(path.join(dir, "scores.db"), ids => ids.filter(key => key === id).map(() => current), () => String(revision));
  t.after(() => { store.db.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, setFight: (value: ScoringFight) => { current = value; revision++; } };
}

const disputedRounds = rounds.map(r => ({ ...r, f1: r.round === 2 ? 9 : 10, f2: r.round === 2 ? 10 : 9 }));
function confirmedFight(items: PointDeduction[]): ScoringFight {
  const officialRounds = disputedRounds.map(r => {
    const points = deductionsIn(items, r.round);
    return { round: r.round, f1Score: r.f1 - points.deduct1, f2Score: r.f2 - points.deduct2 };
  });
  return { ...fight, deductions_json: JSON.stringify({ source: "MMA Decisions", sourceUrl: "https://mmadecisions.com/decision/1", items }),
    judge_rounds_json: JSON.stringify({ judges: [{ judge: "A Judge",
      f1Score: officialRounds.reduce((sum, r) => sum + r.f1Score, 0), f2Score: officialRounds.reduce((sum, r) => sum + r.f2Score, 0), rounds: officialRounds }] }) };
}

test("confirmation reconciles every local card, profile, total and distribution without deducting twice", t => {
  const { store, setFight } = fixture(t);
  const reported = disputedRounds.map(r => ({ ...r, deduct1: r.round === 1 ? 1 : 0 }));
  store.save(id, "alice", { revision: 0, rounds: reported });
  store.save(id, "bob", { revision: 0, rounds: disputedRounds });
  let result = store.summary(id);
  assert.equal(result.deductions.confirmed, false);
  assert.equal(result.totals.avg1, 28.5);
  assert.equal(result.totals.draws, 1);
  assert.equal(result.totals.f1, 1);
  const identity = store.identity("alice");
  assert.equal(store.profile(identity.handle).cards[0].total1, 28);
  const stored = store.db.prepare("SELECT rounds_json, revision, updated_at FROM scorecards ORDER BY user_id").all();

  const one: PointDeduction = { side: "f1", round: 1, points: 1, reason: "Low blow" };
  setFight(confirmedFight([one]));
  result = store.summary(id);
  assert.equal(result.totals.avg1, 28);
  assert.equal(result.totals.avg2, 28);
  assert.equal(result.totals.draws, 2);
  assert.equal(result.totals.f1, 0);
  assert.equal(result.rounds[0].total1, 9);
  assert.equal(result.rounds[0].deduct1, 1);
  assert.equal(store.profile(identity.handle).cards[0].total1, 28);
  assert.equal(store.profile(identity.handle).cards[0].fans!.total1, 28);
  assert.equal(store.mine(id, "alice").rounds[0].deduct1, 1, "original report stays editable and is never doubled");

  // Correcting the amount changes the winner, even on a profile cached before it arrived.
  setFight(confirmedFight([{ ...one, points: 2 }]));
  result = store.summary(id);
  assert.equal(result.totals.avg1, 27);
  assert.equal(result.totals.f2, 2);
  assert.equal(result.totals.draws, 0);
  assert.equal(store.profile(identity.handle).cards[0].total1, 27);

  // A corrected fighter/round replaces the entire report, not just its amount.
  setFight(confirmedFight([{ ...one, side: "f2", round: 2 }]));
  result = store.summary(id);
  assert.equal(result.totals.avg1, 29);
  assert.equal(result.totals.avg2, 27);
  assert.equal(result.rounds[0].deduct1, 0);
  assert.equal(result.rounds[1].deduct2, 1);

  // Several penalties can affect both corners and more than one round.
  setFight(confirmedFight([one, { ...one, round: 3, points: 2 }, { ...one, side: "f2", round: 2 }]));
  result = store.summary(id);
  assert.equal(result.totals.avg1, 26);
  assert.equal(result.totals.avg2, 27);
  assert.equal(result.totals.f2, 2);
  assert.equal(store.profile(identity.handle).cards[0].total1, 26);

  // A confirmed absence clears the provisional penalty, without changing what was saved.
  setFight(confirmedFight([]));
  result = store.summary(id);
  assert.equal(result.deductions.confirmed, true);
  assert.equal(result.totals.avg1, 29);
  assert.equal(result.totals.avg2, 28);
  assert.equal(result.totals.f1, 2);
  assert.equal(store.profile(identity.handle).cards[0].rounds[0].deduct1, 0);
  assert.deepEqual(store.db.prepare("SELECT rounds_json, revision, updated_at FROM scorecards ORDER BY user_id").all(), stored);
});

test("mixed Verdict and local averages use one confirmed penalty, with complete-card totals only", t => {
  const one: PointDeduction = { side: "f1", round: 1, points: 1, reason: "Low blow" };
  const imported = { source: "Verdict MMA", cards: 100, avg1: 28.7, avg2: 28.3,
    rounds: disputedRounds.map(r => ({ round: r.round, avg1: r.f1 === 10 ? 9.9 : 8.9, avg2: r.f2 === 10 ? 9.9 : 9.2 })) };
  // Keep the independently rounded source total within the validator's tolerance.
  const current = { ...confirmedFight([one]), community_score_json: JSON.stringify(imported) };
  const { store } = fixture(t, current);
  const reported = disputedRounds.map(r => ({ ...r, deduct1: r.round === 1 ? 1 : 0, deduct2: r.round === 3 ? 2 : 0 }));
  store.save(id, "alice", { revision: 0, rounds: reported });
  store.save(id, "bob", { revision: 0, rounds: disputedRounds });
  const result = store.summary(id);
  assert.equal(result.totals.completeCards, 102);
  assert.ok(Math.abs(result.totals.avg1! - (28 * 2 + 27.7 * 100) / 102) < 1e-9);
  assert.ok(Math.abs(result.totals.avg2! - (28 * 2 + 28.3 * 100) / 102) < 1e-9);
  assert.equal(result.rounds[0].deduct1, 1);
  assert.equal(result.rounds[2].deduct2, 0);
  assert.ok(Math.abs(result.rounds[0].total1! - (9 * 2 + 8.9 * 100) / 102) < 1e-9);
  const profile = store.profile(store.identity("alice").handle).cards[0];
  assert.equal(profile.total1, 28);
  assert.equal(profile.total2, 28);
  assert.equal(profile.fans!.total1, result.totals.avg1);
  assert.equal(profile.fans!.total2, result.totals.avg2);
});

test("one live scorer's provisional deduction never changes imported scores or another card", t => {
  const live = { ...fight, event_date: new Date().toISOString().slice(0, 10), f1_outcome: null, f2_outcome: null,
    round: null, method: null, detail_json: JSON.stringify({ totalsRounds: { rounds: [{}, {}] } }),
    verdict_live_json: JSON.stringify({ sourceUrl: "https://verdictmma.com/event/1/fight/1", status: 1, started: 2, ended: 1,
      community: { cards: 100, avg1: 9.8, avg2: 9.2, rounds: [{ round: 1, avg1: 9.8, avg2: 9.2 }] } }) };
  const { store } = fixture(t, live);
  store.save(id, "alice", { revision: 0, rounds: [{ ...rounds[0], deduct1: 2 }, rounds[1]] });
  store.save(id, "bob", { revision: 0, rounds: rounds.slice(0, 2) });
  const result = store.summary(id);
  assert.equal(result.closed, 1);
  assert.equal(result.deductions.confirmed, false);
  assert.ok(Math.abs(result.rounds[0].total1! - (8 + 10 + 9.8 * 100) / 102) < 1e-9);
  assert.ok(Math.abs(result.rounds[0].deduct1 - 2 / 102) < 1e-9);
  assert.equal(store.mine(id, "bob").rounds[0].deduct1, 0);
  assert.equal(store.profile(store.identity("bob").handle).cards[0].rounds.length, 1, "the current live round remains private");
});

test("eligibility uses actual rounds and distinguishes live, future, historical and stoppages", () => {
  assert.equal(scoringEligibility(fight).available, 3);
  assert.equal(scoringEligibility({ ...fight, method: "KO/TKO", round: "2" }).available, 1);
  assert.equal(scoringEligibility({ ...fight, method: "SUB", round: "1" }).available, 0);
  assert.equal(scoringEligibility({ ...fight, round: "8" }).available, 0);
  assert.equal(scoringEligibility({ ...fight, detail_json: '{"methodInfo":{"Time format":"1 Rnd + OT (12-3)"}}' }).available, 0);
  const live = { ...fight, f1_outcome: null, f2_outcome: null, event_date: new Date().toISOString().slice(0, 10), detail_json: JSON.stringify({ type: "past", totalsRounds: { rounds: [{}, {}] } }) };
  assert.equal(scoringEligibility(live).state, "live");
  assert.equal(scoringEligibility(live).available, 2);
  assert.equal(scoringEligibility({ ...live, event_date: "2099-01-01" }).available, 0);
  // A live page prints the format placeholder; the booked length still counts.
  assert.equal(scoringEligibility({ ...live, detail_json: JSON.stringify({ type: "past", methodInfo: { "Time format": "--" }, totalsRounds: { rounds: [{}] } }) }).available, 1);
  assert.equal(scoringEligibility({ ...live, detail_json: '{"type":"future"}' }).available, 0);
});

test("Verdict MMA's live rounds open ours and its fans' average joins the closed rounds", t => {
  const today = new Date().toISOString().slice(0, 10);
  const verdict = (value: object) => JSON.stringify({ sourceUrl: "https://verdictmma.com/event/1/fight/4", status: 1, started: 2, ended: 1,
    community: { cards: 1800, avg1: 9.8, avg2: 9.2, rounds: [{ round: 1, avg1: 9.8, avg2: 9.2 }] }, ...value });
  // Nothing from UFCStats yet: Verdict alone has round 2 under way.
  const live: ScoringFight = { ...fight, f1_outcome: null, f2_outcome: null, round: null, method: null, event_date: today,
    scheduled_rounds: 5, detail_json: null, verdict_live_json: verdict({}) };
  assert.deepEqual(scoringEligibility(live), { state: "live", scheduled: 5, available: 2, ended: 1, reason: null });
  // Between rounds Verdict has ended round 2 before round 3 starts: it is public at once.
  assert.equal(scoringEligibility({ ...live, verdict_live_json: verdict({ ended: 2 }) }).ended, 2);
  // A finished bout's stoppage round also reads as ended, so that word only counts while Verdict has it on.
  assert.equal(scoringEligibility({ ...live, verdict_live_json: verdict({ status: 3, ended: 2 }) }).ended, undefined);
  assert.equal(scoringEligibility({ ...live, event_date: "2099-01-01" }).available, 0);

  const { store, setFight } = fixture(t, live);
  store.save(id, "alice", { revision: 0, rounds: [{ round: 1, f1: 10, f2: 9, deduct1: 0, deduct2: 0 }, { round: 2, f1: 9, f2: 10, deduct1: 0, deduct2: 0 }] });
  let summary = store.summary(id) as any;
  assert.equal(summary.closed, 1);
  assert.deepEqual(summary.rounds.map((r: any) => [r.round, r.scorers]), [[1, 1801]]);
  assert.ok(Math.abs(summary.rounds[0].avg1 - (10 + 9.8 * 1800) / 1801) < 1e-9);
  assert.equal(summary.totals.completeCards, 1801);
  // Round 2 is over on Verdict but its fans' average has not arrived: it adds
  // to no total, and the local card covering both rounds still counts.
  setFight({ ...live, verdict_live_json: verdict({ ended: 2 }) });
  summary = store.summary(id) as any;
  assert.equal(summary.closed, 2);
  assert.deepEqual(summary.rounds.map((r: any) => [r.round, r.scorers]), [[1, 1801], [2, 1]]);
  assert.equal(summary.totals.completeCards, 1);
  assert.equal(summary.totals.avg1, 19);
  // A finished tally, once imported, replaces the live one.
  setFight({ ...live, f1_outcome: "win", f2_outcome: "loss", method: "U-DEC", round: "5", detail_json: JSON.stringify({ type: "past" }),
    community_score_json: JSON.stringify({ cards: 5000, avg1: 48, avg2: 47, rounds: [1, 2, 3, 4, 5].map(round => ({ round, avg1: 9.6, avg2: 9.4 })) }) });
  assert.equal((store.summary(id) as any).totals.importedCards, 5000);
});

test("server rejects incomplete cards, skipped and duplicate rounds, invalid scores and deductions", () => {
  const eligibility = scoringEligibility(fight);
  const invalid = [null, {}, { revision: -1, rounds }, { revision: 0, rounds: [] }, { revision: 0, rounds: rounds.slice(0, 2) },
    ...[{ round: 4 }, { round: 2 }, { f1: 9, f2: 9 }, { f1: 11 }, { f2: 6 }, { f2: 8.5 }, { f2: "9" }, { deduct1: -1 }, { deduct2: 3 }].map(change => ({ revision: 0, rounds: [{ ...rounds[0], ...change }, ...rounds.slice(1)] }))];
  for (const body of invalid) assert.throws(() => validateSubmission(body, eligibility), ScoringError);
  assert.deepEqual(validateSubmission({ revision: 0, rounds }, eligibility).rounds, rounds);
  assert.equal(validateSubmission({ revision: 0, rounds: [{ ...rounds[0], f2: 10, deduct1: 1 }, ...rounds.slice(1)] }, eligibility).rounds[0].deduct1, 1);
});

test("overturned decisions retain their judged rounds while overturned finishes do not", t => {
  const decision = { ...fight, method: "Overturned", f1_outcome: "nc", f2_outcome: "nc",
    detail_json: JSON.stringify({ methodInfo: { "Time format": "3 Rnd (5-5-5)" }, judges: [{ judge: "A Judge", f1Score: 29, f2Score: 28 }] }),
    community_score_json: JSON.stringify({ cards: 100, avg1: 30, avg2: 27, rounds: [1, 2, 3].map(round => ({ round, avg1: 10, avg2: 9 })) }) };
  assert.equal(scoringEligibility(decision).available, 3);
  const { store } = fixture(t, decision);
  assert.equal((store.summary(id) as any).totals.importedCards, 100);
  const finish = { ...decision, detail_json: JSON.stringify({ methodInfo: { "Time format": "3 Rnd (5-5-5)" } }) };
  assert.equal(scoringEligibility(finish).available, 2);
});

test("atomic edits, duplicates, private ownership, deletion and decimal aggregates", t => {
  const { store } = fixture(t);
  const first = store.save(id, "alice", { revision: 0, rounds });
  assert.equal(first.revision, 1);
  assert.throws(() => store.save(id, "alice", { revision: 0, rounds }), /another tab/);
  assert.equal(store.mine(id, "bob").rounds.length, 0);
  const second = rounds.map(r => ({ ...r, f1: 9, f2: 10, deduct2: r.round === 1 ? 1 : 0 }));
  store.save(id, "bob", { revision: 0, rounds: second });
  let result = store.summary(id) as any;
  assert.deepEqual({ ...result.totals }, {
    scorers: 2, completeCards: 2, avg1: 28.5, avg2: 28, f1: 1, f2: 1, draws: 0,
    distributionCards: 2, localCards: 2, importedCards: 0, source: null,
  });
  assert.equal(result.rounds[0].deduct2, 0.5);
  assert.equal(result.rounds[0].scorers, 2);
  const json = JSON.stringify(store.summary(id));
  assert.ok(!json.includes("alice") && !json.includes("bob") && !json.includes("user_id"));
  store.save(id, "alice", { revision: 1, rounds: rounds.map(r => ({ ...r, f2: 8 })) });
  result = store.summary(id) as any;
  assert.equal(result.totals.scorers, 2);
  assert.equal(result.totals.avg2, 26.5);
  store.save(id, "alice", { revision: 2 }, true);
  assert.equal((store.summary(id) as any).totals.scorers, 1);
  assert.equal(store.mine(id, "alice").revision, 3);
  assert.throws(() => store.save(id, "alice", { revision: 0, rounds }), /another tab/);
  assert.throws(() => store.save("bbbbbbbbbbbbbbbb", "alice", { revision: 0, rounds }), /not found/);
});

test("external community aggregates are weighted with real local cards without inventing profiles", t => {
  const external = {
    source: "Verdict MMA", sourceUrl: "https://verdictmma.com/event/1/fight/1", cards: 4,
    avg1: 28.5, avg2: 28.5,
    rounds: [1, 2, 3].map(round => ({ round, avg1: 9.5, avg2: 9.5 })),
  };
  const { store } = fixture(t, { ...fight, community_score_json: JSON.stringify(external) });
  let result = store.summary(id) as any;
  assert.equal(result.totals.scorers, 4);
  assert.equal(result.totals.completeCards, 4);
  assert.equal(result.totals.avg1, 28.5);
  assert.equal(result.cards, undefined, "an aggregate is not expanded into fake users");

  store.save(id, "alice", { revision: 0, rounds });
  result = store.summary(id) as any;
  assert.equal(result.totals.scorers, 5);
  assert.equal(result.totals.localCards, 1);
  assert.equal(result.totals.importedCards, 4);
  assert.equal(result.totals.avg1, 28.8);
  assert.equal(result.totals.avg2, 28.2);
  assert.equal(result.rounds[0].total1, 9.6);
  assert.equal(result.rounds[0].total2, 9.4);
  assert.equal(result.totals.distributionCards, 1);
  assert.deepEqual([result.totals.f1, result.totals.draws, result.totals.f2], [1, 0, 0]);
});

test("incompatible source totals and rounds cannot contaminate real local cards", t => {
  const valid = { cards: 4, avg1: 30, avg2: 27,
    rounds: [1, 2, 3].map(round => ({ round, avg1: 10, avg2: 9 })) };
  const invalid = [
    { ...valid, avg1: 50, avg2: 45, rounds: [1, 2, 3, 4, 5].map(round => ({ round, avg1: 10, avg2: 9 })) },
    { ...valid, rounds: valid.rounds.slice(0, 2) },
    { ...valid, rounds: [valid.rounds[0], valid.rounds[0], valid.rounds[2]] },
    { ...valid, avg2: 24 },
    { ...valid, cards: 1.5 },
    { ...valid, rounds: [{ round: 1, avg1: 11, avg2: 9 }, ...valid.rounds.slice(1)] },
  ];
  const { store, setFight } = fixture(t);
  store.save(id, "alice", { revision: 0, rounds });
  for (const value of invalid) {
    setFight({ ...fight, community_score_json: JSON.stringify(value) });
    const summary = store.summary(id) as any;
    assert.equal(summary.totals.importedCards, 0);
    assert.equal(summary.totals.scorers, 1);
    assert.equal(summary.totals.avg1, 30);
    assert.equal(summary.totals.avg2, 27);
    assert.deepEqual(summary.rounds.map((r: any) => r.total2), [9, 9, 9]);
  }
});

test("live partial cards have separate per-round samples and cannot include future or finishing rounds", t => {
  const live: ScoringFight = { ...fight, f1_outcome: null, f2_outcome: null, event_date: new Date().toISOString().slice(0, 10), detail_json: JSON.stringify({ type: "past", totalsRounds: { rounds: [{}, {}] } }) };
  const { store, setFight } = fixture(t, live);
  store.save(id, "alice", { revision: 0, rounds: rounds.slice(0, 1) });
  store.save(id, "bob", { revision: 0, rounds: rounds.slice(0, 2) });
  let summary = store.summary(id) as any;
  // Round 2 is the newest open round and may still be being fought: it is
  // scored, but nobody sees it until round 3 opens or the result lands.
  assert.equal(summary.closed, 1);
  assert.equal(summary.totals.scorers, 2);
  assert.equal(summary.totals.completeCards, 2);
  assert.equal(summary.totals.avg1, 10);
  assert.deepEqual(summary.rounds.map((r: any) => r.scorers), [2]);
  assert.equal(store.mine(id, "bob").rounds.length, 2, "a scorer always sees their own round");
  assert.deepEqual(store.profile(store.identity("bob").handle)!.cards[0].rounds.map((r: any) => r.round), [1], "a public profile shows closed rounds only");
  setFight({ ...live, detail_json: JSON.stringify({ type: "past", totalsRounds: { rounds: [{}, {}, {}] } }) });
  summary = store.summary(id) as any;
  assert.equal(summary.closed, 2, "round 2 closes when round 3 opens");
  assert.deepEqual(summary.rounds.map((r: any) => r.scorers), [2, 1]);
  assert.equal(summary.totals.completeCards, 1);
  assert.equal(summary.totals.avg1, 20);
  setFight(live);
  assert.throws(() => store.save(id, "alice", { revision: 1, rounds }), /available rounds/);
  setFight({ ...fight, method: "KO/TKO", round: "2" });
  summary = store.summary(id) as any;
  assert.equal(summary.rounds.length, 1);
  assert.equal(summary.totals.avg1, 10);
  assert.equal(store.mine(id, "bob").rounds.length, 1);
});

test("public profiles list a scorer's own cards, newest first, and never name the account", t => {
  const { store, setFight } = fixture(t);
  const other = "bbbbbbbbbbbbbbbb";
  store.save(id, "alice", { revision: 0, rounds });
  store.save(id, "bob", { revision: 0, rounds: rounds.map(r => ({ ...r, f1: 9, f2: 10 })) });
  const alice = store.mine(id, "alice").scorer!;
  // Everyone is named the moment they exist: two words and a number, which is
  // also the address, and nobody is left reading a bare identifier.
  assert.match(alice.displayName, /^[A-Z][a-z]+[A-Z][a-z]+\d{2,3}$/);
  assert.equal(alice.username, alice.displayName);
  assert.equal(alice.handle, alice.displayName.toLowerCase());
  assert.notEqual(alice.displayName, store.mine(id, "bob").scorer!.displayName);
  // The reader's own identity is minted on request, before any card exists.
  const fresh = store.identity("carol");
  assert.match(fresh.username!, /^[A-Za-z]+\d{2,3}$/);
  assert.equal(store.identity("carol").publicId, fresh.publicId);
  assert.equal(store.identity("carol").username, fresh.username);
  assert.equal(store.profile(fresh.handle).cards.length, 0);
  assert.equal(store.profile(fresh.handle).scorer.cards, 0);
  assert.throws(() => store.profile("00000000-0000-4000-8000-000000000000"), /not found/);

  const profile = store.profile(alice.handle);
  assert.equal(profile.scorer.displayName, alice.displayName);
  assert.ok(profile.scorer.joinedAt != null);
  assert.ok(profile.scorer.joinedAt! > 0 && profile.scorer.joinedAt! <= Date.now());
  // The public id it was minted with answers just as well.
  assert.equal(store.profile(alice.publicId).scorer.handle, alice.handle);
  assert.equal(profile.scorer.cards, 1);
  assert.equal(profile.cards.length, 1);
  assert.deepEqual(profile.cards[0].rounds, rounds);
  assert.equal(profile.cards[0].total1, 30);
  assert.equal(profile.cards[0].total2, 27);
  assert.equal(profile.cards[0].revision, 1);
  assert.equal(profile.cards[0].fight.f1_name, "Anna Ant");
  assert.equal(profile.cards[0].fight.f1_photo, "/api/images/f1");
  assert.equal(profile.cards[0].fight.event_name, "UFC 1");
  assert.ok(!JSON.stringify(profile).includes("alice"));
  // A fight's average names nobody: no scorer, no account.
  const summary = store.summary(id) as any;
  assert.equal(summary.totals.localCards, 2);
  assert.ok(![alice.publicId, alice.username!, "alice", "bob"].some(name => JSON.stringify(summary).includes(name)));

  // A removed card leaves a tombstone behind; a profile lists scored fights.
  store.save(id, "bob", { revision: 1 }, true);
  assert.equal(store.profile(store.mine(id, "bob").scorer!.handle).cards.length, 0);
  assert.equal((store.summary(id) as any).totals.localCards, 1);

  // Rounds that stopped being scorable are dropped on a profile exactly as
  // they are on the fight page.
  setFight({ ...fight, method: "KO/TKO", round: "2" });
  assert.equal(store.profile(alice.publicId).cards[0].rounds.length, 1);
  // A card whose bout is no longer in the fight database cannot be listed
  // (the bout leaving moves the fight database's revision).
  store.db.prepare("UPDATE scorecards SET fight_id = ? WHERE user_id = ?").run(other, "alice");
  setFight({ ...fight, method: "KO/TKO", round: "2" });
  assert.equal(store.profile(alice.publicId).cards.length, 0);
});

test("a profile row sets the card beside the fans' average and the judges' totals the fight page shows", t => {
  const judged = { ...fight,
    detail_json: JSON.stringify({ methodInfo: { "Time format": "3 Rnd (5-5-5)" }, judges: [{ judge: "A", f1Score: 29, f2Score: 28 }, { judge: "B", f1Score: 28, f2Score: 29 }] }),
    community_score_json: JSON.stringify({ cards: 3, avg1: 28, avg2: 29, rounds: [1, 2, 3].map(round => ({ round, avg1: 9.3, avg2: 9.7 })) }) };
  const { store, setFight } = fixture(t, judged);
  store.save(id, "alice", { revision: 0, rounds });
  const handle = store.identity("alice").handle;
  const [card] = store.profile(handle).cards;
  const totals = (store.summary(id) as any).totals;
  assert.deepEqual(card.fans, { cards: 4, total1: totals.avg1, total2: totals.avg2 });
  assert.equal(card.fans!.total1, (30 + 28 * 3) / 4);
  assert.deepEqual(card.judges, [{ f1: 29, f2: 28 }, { f1: 28, f2: 29 }]);
  // Without official cards the imported ones are read; a finish has neither.
  setFight({ ...judged, detail_json: fight.detail_json, judge_rounds_json: JSON.stringify({ judges: [{ judge: "C", f1Score: 30, f2Score: 27 }] }) });
  assert.deepEqual(store.profile(handle).cards[0].judges, [{ f1: 30, f2: 27 }]);
  setFight({ ...fight, method: "SUB", round: "1" });
  assert.deepEqual(store.profile(handle).cards[0].judges, []);
  assert.equal(store.profile(handle).cards[0].fans, null);
});

test("a profile lists its cards in the order the bouts were fought, not the order they were scored", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "ufc-order-"));
  const bouts = [
    { ...fight, id: "1111111111111111", event_id: "e1", event_date: "2024-06-01", card_place: 0 },
    { ...fight, id: "2222222222222222", event_id: "e2", event_date: "2025-03-01", card_place: 4 },
    { ...fight, id: "3333333333333333", event_id: "e2", event_date: "2025-03-01", card_place: 0 },
  ];
  const store = new ScoringStore(path.join(dir, "scores.db"), ids => bouts.filter(bout => ids.includes(bout.id)));
  t.after(() => { store.db.close(); rmSync(dir, { recursive: true, force: true }); });
  for (const bout of [bouts[0], bouts[1], bouts[2]]) store.save(bout.id, "alice", { revision: 0, rounds });
  assert.deepEqual(store.profile(store.identity("alice").handle).cards.map(card => card.fightId), ["3333333333333333", "2222222222222222", "1111111111111111"]);
});

test("a profile's list is worked out once, and a scorer's own save or the fight database moving replaces it", t => {
  const { store, setFight } = fixture(t);
  store.save(id, "alice", { revision: 0, rounds });
  const handle = store.identity("alice").handle;
  let reads = 0;
  const spied = store as unknown as { fights: (ids: string[]) => ScoringFight[] };
  const load = spied.fights;
  spied.fights = ids => { reads++; return load(ids); };
  // How many times the list was worked out while reading it.
  const reading = (read: () => void) => { reads = 0; read(); return reads; };
  // Filters, searches and pages all read the one list.
  assert.equal(reading(() => {
    for (const filter of ["all", "decisions", "agreed", "disagreed", "fans-agreed", "fans-disagreed"] as const) store.profile(handle, { filter });
    store.profile(handle, { query: "anna", offset: 25 });
  }), 1);
  // Another fan's card reaches the fans' average once the list is next worked out.
  store.save(id, "bob", { revision: 0, rounds: rounds.map(r => ({ ...r, f1: 9, f2: 10 })) });
  assert.equal(reading(() => assert.equal(store.profile(handle).cards[0].fans!.total1, 30)), 0);
  // The scorer's own save shows at once.
  store.save(id, "alice", { revision: 1, rounds: rounds.map(r => ({ ...r, f1: 10, f2: 10 })) });
  assert.equal(reading(() => {
    const [card] = store.profile(handle).cards;
    assert.deepEqual([card.total1, card.total2, card.fans!.total1], [30, 30, 28.5]);
  }), 1);
  // So does a change to the bout.
  setFight({ ...fight, weight_class: "Bantamweight" });
  assert.equal(reading(() => assert.equal(store.profile(handle).cards[0].fight.weight_class, "Bantamweight")), 1);
});

test("usernames are unique whatever their capitalisation, address the profile, and keep the reader's own", t => {
  const { store } = fixture(t);
  for (const bad of [null, 42, "", "ab", "a".repeat(21), "fe wdw", "fe-wdw", "fe.wdw", "fewdw!", "héllo", "admin", "ME", "Profiles"]) {
    assert.throws(() => normalizeUsername(bad), UsernameError, `expected ${JSON.stringify(bad)} to be refused`);
  }
  assert.deepEqual(normalizeUsername(" FeWdW "), { username: "FeWdW", key: "fewdw" });

  assert.ok(store.identity("alice").username, "a scorer is named before they choose one");
  const claimed = store.setUsername("alice", "FeWdW");
  assert.equal(claimed.username, "FeWdW");
  assert.equal(claimed.displayName, "FeWdW");
  assert.equal(claimed.handle, "fewdw");
  // Every capitalisation of a taken name is taken.
  for (const attempt of ["fewdw", "FEWDW", "fEwDw"]) {
    assert.throws(() => store.setUsername("bob", attempt), /already taken/);
  }
  // The owner can recapitalise their own, every way round, and the address
  // stays the one their links already use.
  assert.equal(store.setUsername("alice", "FEWDW").username, "FEWDW");
  assert.equal(store.setUsername("alice", "Fewdw").username, "Fewdw");
  assert.equal(store.setUsername("alice", "Fewdw").handle, "fewdw");
  assert.equal(store.setUsername("alice", "FEWDW").username, "FEWDW");
  assert.equal(store.profile("FeWdW").scorer.username, "FEWDW");
  assert.equal(store.profile("fewdw").scorer.publicId, claimed.publicId);
  // The public id still answers, so links made before the name keep working.
  assert.equal(store.profile(claimed.publicId).scorer.handle, "fewdw");
  // Renaming frees the old name for someone else.
  store.setUsername("alice", "Grasso");
  assert.throws(() => store.profile("fewdw"), /not found/);
  assert.equal(store.setUsername("bob", "fewdw").handle, "fewdw");

  // Pictures are stored beside the profile, and only Clerk's own hosts.
  assert.equal(store.identity("alice").imageUrl, null);
  assert.equal(store.imageSyncedAt("alice"), 0);
  assert.equal(store.setImage("alice", "https://img.clerk.com/portrait").imageUrl, "https://img.clerk.com/portrait");
  assert.ok(store.imageSyncedAt("alice") > 0);
  assert.equal(store.profile("grasso").scorer.imageUrl, "https://img.clerk.com/portrait");
  store.setImage("alice", "https://img.clerk.com/portrait", 1_700_000_000_000);
  assert.equal(store.profile("grasso").scorer.joinedAt, 1_700_000_000_000);
});

test("a profile counts agreement over every card and lists only the ones a filter asks for", t => {
  // Four bouts: a decision scored the judges' way, a decision scored against
  // them, a decision scored even, and a stoppage — which was never judged.
  const bout = (key: string, over: Partial<ScoringFight>): ScoringFight => ({ ...fight, id: key, ...over });
  const fights = new Map([
    ["1111111111111111", bout("1111111111111111", {})],
    ["2222222222222222", bout("2222222222222222", { f1_outcome: "loss", f2_outcome: "win" })],
    ["3333333333333333", bout("3333333333333333", {})],
    ["4444444444444444", bout("4444444444444444", { method: "KO/TKO", round: "2" })],
  ]);
  const dir = mkdtempSync(path.join(tmpdir(), "ufc-profile-"));
  const store = new ScoringStore(path.join(dir, "scores.db"), keys => keys.flatMap(key => {
    const found = fights.get(key);
    return found ? [found] : [];
  }));
  t.after(() => { store.db.close(); rmSync(dir, { recursive: true, force: true }); });

  store.save("1111111111111111", "alice", { revision: 0, rounds });
  store.save("2222222222222222", "alice", { revision: 0, rounds });
  store.save("3333333333333333", "alice", { revision: 0, rounds: rounds.map(r => ({ ...r, f2: 10, f1: r.round === 3 ? 10 : 9 })) });
  store.save("4444444444444444", "alice", { revision: 0, rounds: rounds.slice(0, 1) });
  // Two fans read the first bout the other way, so the fans' average does too.
  for (const user of ["bob", "carol"]) store.save("1111111111111111", user, { revision: 0, rounds: rounds.map(r => ({ ...r, f1: 9, f2: 10 })) });
  const handle = store.identity("alice").handle;

  const all = store.profile(handle);
  assert.equal(all.scorer.cards, 4);
  assert.equal(all.total, 4);
  // Three judged bouts: one read the same way, two not — an even card on a
  // decision is a disagreement, since the judges named a winner.
  // Against the fans' average (her own card included), the first bout is the
  // one she reads differently.
  assert.deepEqual(all.agreement, { decisions: 3, agreed: 1, disagreed: 2, finishes: 1, fansAgreed: 2, fansDisagreed: 1 });
  assert.equal(all.cards.filter(card => card.decision).length, 3);
  // A profile with nothing but judged bouts has no finishes to hide.
  assert.equal(store.profile(handle, { query: "nothing" }).agreement.finishes, 1);
  assert.equal(all.cards.find(card => card.fightId === "4444444444444444")!.agreement, null);

  // Hiding finishes leaves the bouts that were actually judged.
  const decisions = store.profile(handle, { filter: "decisions" });
  assert.equal(decisions.total, 3);
  assert.ok(decisions.cards.every(card => card.decision));
  assert.equal(store.profile(handle, { filter: "agreed" }).total, 1);
  assert.equal(store.profile(handle, { filter: "agreed" }).cards[0].fightId, "1111111111111111");
  assert.deepEqual(store.profile(handle, { filter: "disagreed" }).cards.map(c => c.fightId).sort(), ["2222222222222222", "3333333333333333"]);
  // The tally describes the whole profile whichever slice is being read.
  assert.deepEqual(store.profile(handle, { filter: "agreed" }).agreement, all.agreement);

  assert.deepEqual(store.profile(handle, { filter: "fans-disagreed" }).cards.map(c => c.fightId), ["1111111111111111"]);
  assert.deepEqual(store.profile(handle, { filter: "fans-agreed" }).cards.map(c => c.fightId).sort(), ["2222222222222222", "3333333333333333"]);

  // Searching finds either fighter, in any capitalisation, never the event or
  // the division.
  assert.equal(store.profile(handle, { query: "anna" }).total, 4);
  assert.equal(store.profile(handle, { query: "BEA BEE" }).total, 4);
  assert.equal(store.profile(handle, { query: "ufc 1" }).total, 0);
  assert.equal(store.profile(handle, { query: "flywei" }).total, 0);
  assert.equal(store.profile(handle, { query: "nobody" }).total, 0);
  // A search narrows the list, never the tally behind the chart.
  assert.deepEqual(store.profile(handle, { query: "nobody" }).agreement, all.agreement);
  // Search and filter apply together.
  assert.equal(store.profile(handle, { query: "anna", filter: "agreed" }).total, 1);

  // Paging walks the filtered list, and the totals say how far it goes.
  const page = store.profile(handle, { filter: "decisions", offset: 2 });
  assert.equal(page.total, 3);
  assert.equal(page.cards.length, 1);
  assert.equal(page.offset, 2);
  assert.equal(store.profile(handle, { offset: 9_000 }).cards.length, 0);
});

// Clerk's session JWT category, required by the SDK on bearer requests.
const sessionHeader = { alg: "RS256", typ: "JWT", cat: "cl_B7d4PD111AAA" };

test("Clerk verifies signatures, expiry and authorized parties; cookie-only and forged sessions fail", async () => {
  const previous = { ...process.env };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from("scoring-test.clerk.accounts.dev$").toString("base64")}`;
  process.env.CLERK_SECRET_KEY = "sk_test_unit_test_only";
  process.env.CLERK_JWT_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();
  process.env.CLERK_AUTHORIZED_PARTIES = "http://localhost:8000";
  const token = (extra: object = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ ...sessionHeader, kid: "test" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ iss: "https://scoring-test.clerk.accounts.dev", sub: "user_test", sid: "sess_test", azp: "http://localhost:8000", iat: now, nbf: now - 1, exp: now + 60, v: 2, fva: [0, -1], ...extra })).toString("base64url");
    const unsigned = `${header}.${payload}`;
    return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
  };
  const req = (jwt: string) => ({ url: `/api/fights/${id}/scores/mine`, headers: { authorization: `Bearer ${jwt}` } }) as http.IncomingMessage;
  try {
    assert.equal(await authenticateScorer(req(token())), "user_test");
    await assert.rejects(authenticateScorer(req(token({ exp: 1 }))));
    await assert.rejects(authenticateScorer(req(token({ azp: "https://evil.example" }))));
    await assert.rejects(authenticateScorer(req(token({ azp: undefined }))));
    await assert.rejects(authenticateScorer(req(token().slice(0, -10) + "xxxxxxxxxx")));
    await assert.rejects(authenticateScorer({ url: "/", headers: { cookie: `__session=${token()}` } } as http.IncomingMessage));
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});

test("a process reads Clerk's signing keys as it starts, so its first token is checked locally", async () => {
  let loads = 0;
  const keys = new SigningKeys(async () => { loads++; return { keys: [] }; });
  keys.warm();
  await keys.loading;
  assert.equal(loads, 1);
  keys.pemFor("x.y");
  assert.equal(loads, 1, "a fresh copy is not read again");
});

test("Clerk's signing keys are held an hour, picked by the token's key id, and accepted by the SDK", async () => {
  const previous = { ...process.env };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as { kty: string; n: string; e: string };
  let now = 0, loads = 0, failing = false;
  const keys = new SigningKeys(async () => {
    loads++;
    if (failing) throw new Error("Clerk unreachable");
    return { keys: [{ use: "sig", kty: "RSA", kid: "ins_1", alg: "RS256", n: jwk.n, e: jwk.e }] };
  }, () => now);
  const unsigned = (kid: string, payload: object) => `${Buffer.from(JSON.stringify({ ...sessionHeader, kid })).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  // The first request starts the read and goes to the SDK; later ones use the copy.
  assert.equal(keys.pemFor(unsigned("ins_1", {})), undefined);
  await keys.loading;
  const pem = keys.pemFor(unsigned("ins_1", {}));
  assert.match(pem!, /BEGIN PUBLIC KEY/);
  assert.equal(keys.pemFor(unsigned("ins_2", {})), undefined, "a key not held yet");
  assert.equal(keys.pemFor("not a token"), undefined);
  now += 59 * 60_000;
  keys.pemFor(unsigned("ins_1", {}));
  assert.equal(loads, 1);
  now += 2 * 60_000;
  failing = true;
  assert.equal(keys.pemFor(unsigned("ins_1", {})), pem, "an old copy serves while it is read again");
  await keys.loading;
  assert.equal(keys.pemFor(unsigned("ins_1", {})), pem, "a failed read keeps the copy");
  assert.equal(loads, 2, "and tries again a minute later, not on every request");

  // The SDK verifies a session token against the PEM made from Clerk's JWK.
  process.env.CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from("scoring-test.clerk.accounts.dev$").toString("base64")}`;
  process.env.CLERK_SECRET_KEY = "sk_test_unit_test_only";
  process.env.CLERK_JWT_KEY = pem;
  process.env.CLERK_AUTHORIZED_PARTIES = "http://localhost:8000";
  const at = Math.floor(Date.now() / 1000);
  const body = unsigned("ins_1", { iss: "https://scoring-test.clerk.accounts.dev", sub: "user_keys", sid: "sess_keys", azp: "http://localhost:8000", iat: at, nbf: at - 1, exp: at + 60, v: 2, fva: [0, -1] });
  const jwt = `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
  try {
    assert.equal(await authenticateScorer({ url: `/api/fights/${id}/scores/mine`, headers: { authorization: `Bearer ${jwt}` } } as http.IncomingMessage), "user_keys");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});

test("HTTP isolation, validation, origin protection, throttling and 300 concurrent scorers", async t => {
  const { store } = fixture(t);
  const oldProxy = process.env.TRUSTED_PROXY_IPS;
  process.env.TRUSTED_PROXY_IPS = "127.0.0.1";
  t.after(() => { if (oldProxy === undefined) delete process.env.TRUSTED_PROXY_IPS; else process.env.TRUSTED_PROXY_IPS = oldProxy; });
  // Test-only identity injection. Production always uses the Clerk verifier above.
  const handler = createScoringHandler(store, async req => {
    const user = req.headers.authorization?.replace("Bearer ", "");
    if (!user) throw new ScoringError(401, "Sign in");
    return user;
  }, async () => "https://img.clerk.com/test-portrait");
  const server = http.createServer(async (req, res) => { if (!await handler(req, res, new URL(req.url!, "http://localhost"))) { res.statusCode = 404; res.end(); } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/fights/${id}/scores`;
  const put = (user: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + "/mine", { method: "PUT", headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await fetch(base + "/mine")).status, 401);
  assert.equal((await put("x", { revision: 0, rounds }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await put("x", { revision: 0, rounds }, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await put("x", { text: "x".repeat(5000) })).status, 413);
  assert.equal((await put("x", { revision: 0, rounds: [] })).status, 400);
  assert.equal((await fetch(base, { method: "PUT" })).status, 405);
  const started = performance.now();
  // Use a separate load-driver process so its connect burst cannot starve the
  // HTTP listener's event loop (macOS has a 128-entry TCP listen backlog).
  const driver = spawn(process.execPath, ["--input-type=module", "-e", `
    const base = process.env.SCORE_TEST_BASE;
    const rounds = JSON.parse(process.env.SCORE_TEST_ROUNDS);
    const writes = await Promise.all(Array.from({ length: 300 }, (_, i) => fetch(base + "/mine", {
      method: "PUT", headers: { Authorization: "Bearer load_" + i, "Content-Type": "application/json", "X-Real-IP": "10.1." + Math.floor(i / 250) + "." + (i % 250 + 1) }, body: JSON.stringify({ revision: 0, rounds })
    })));
    if (!writes.every(r => r.status === 200)) throw Error("Write statuses: " + writes.map(r => r.status));
    await Promise.all(writes.map(r => r.arrayBuffer()));
    const reads = await Promise.all(Array.from({ length: 300 }, (_, i) => fetch(base, { headers: { "X-Real-IP": "10.2." + Math.floor(i / 250) + "." + (i % 250 + 1) } })));
    if (!reads.every(r => r.status === 200)) throw Error("Read statuses: " + reads.map(r => r.status));
    await Promise.all(reads.map(r => r.arrayBuffer()));
  `], { env: { ...process.env, SCORE_TEST_BASE: base, SCORE_TEST_ROUNDS: JSON.stringify(rounds) }, stdio: ["ignore", "ignore", "pipe"] });
  let driverError = "";
  driver.stderr.on("data", chunk => { driverError += chunk; });
  assert.equal((await once(driver, "exit"))[0], 0, driverError);
  const summary = await (await fetch(base)).json() as any;
  assert.equal(summary.totals.scorers, 300);
  assert.ok(summary.rounds.every((r: any) => r.scorers === 300));
  assert.equal(summary.totals.avg1, 30);
  const mine = await fetch(base + "/mine", { headers: { Authorization: "Bearer load_0" } });
  assert.match(mine.headers.get("cache-control")!, /private, no-store/);
  assert.equal(mine.headers.get("cloudflare-cdn-cache-control"), null);
  assert.match((await fetch(base)).headers.get("cloudflare-cdn-cache-control")!, /^public, max-age=2,/);
  assert.equal((await mine.json() as any).rounds.length, 3);
  const races = await Promise.all([put("load_0", { revision: 1, rounds }), put("load_0", { revision: 1, rounds })]);
  assert.deepEqual(races.map(r => r.status).sort(), [200, 409]);
  // A saved card must be in the summary the scorer reloads, not behind the
  // short public cache the previous read just filled.
  const before = await (await fetch(base)).json() as any;
  assert.equal((await put("cache_probe", { revision: 0, rounds })).status, 200);
  assert.equal(((await (await fetch(base)).json()) as any).totals.scorers, before.totals.scorers + 1);
  for (let i = 0; i < 12; i++) await put("abuse", { revision: 0, rounds });
  assert.equal((await put("abuse", { revision: 0, rounds })).status, 429);
  // Profiles: the reader's own is authenticated and minted on request; reading
  // anyone's profile is public.
  const profiles = base.replace(`/fights/${id}/scores`, "/profiles");
  assert.equal((await fetch(`${profiles}/mine`)).status, 401);
  const me = await (await fetch(`${profiles}/mine`, { headers: { Authorization: "Bearer x" } })).json() as any;
  assert.match(me.publicId, /^[0-9a-f-]{36}$/);
  assert.match(me.displayName, /^[A-Z][a-z]+[A-Z][a-z]+\d{2,3}$/);
  assert.equal(me.handle, me.displayName.toLowerCase());
  assert.equal(me.imageUrl, "https://img.clerk.com/test-portrait");
  assert.equal((await fetch(`${profiles}/mine`, { method: "DELETE", headers: { Authorization: "Bearer x" } })).status, 405);
  const anyone = await fetch(`${profiles}/${me.publicId}`);
  assert.match(anyone.headers.get("cache-control")!, /^public/);
  assert.equal(anyone.headers.get("cloudflare-cdn-cache-control"), null, "profiles stay in this server's cache alone");
  assert.equal((await anyone.json() as any).scorer.displayName, me.displayName);
  assert.equal((await fetch(`${profiles}/00000000-0000-4000-8000-000000000000`)).status, 404);
  assert.equal((await fetch(`${profiles}/${me.publicId}?offset=-1`)).status, 400);
  assert.equal((await fetch(`${profiles}/${me.publicId}?filter=everything`)).status, 400);
  assert.equal((await fetch(`${profiles}/${me.publicId}?filter=decisions`)).status, 200);
  assert.equal((await fetch(`${profiles}/${me.publicId}?q=${"x".repeat(61)}`)).status, 400);
  assert.equal((await fetch(`${profiles}/${me.publicId}?q=anna%20ant`)).status, 200);
  assert.equal((await fetch(`${profiles}/nobody`)).status, 404);
  // Claiming a name: validated, unique, and immediately the profile's address.
  const claim = (user: string, body: unknown) => fetch(`${profiles}/mine`, { method: "PUT", headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await claim("x", { username: "no spaces" })).status, 400);
  assert.equal((await claim("x", { username: "admin" })).status, 400);
  assert.equal((await claim("x", { username: "FeWdW" })).status, 200);
  assert.equal((await claim("y", { username: "FEWDW" })).status, 409);
  assert.equal((await (await fetch(`${profiles}/fewdw`)).json() as any).scorer.username, "FeWdW");
  assert.equal((await fetch(`${profiles}/mine`, { method: "PUT", headers: { Authorization: "Bearer x", "Content-Type": "application/json" }, body: JSON.stringify({ username: "FeWdW" }), })).status, 200);
  t.diagnostic(`300 concurrent scorecard writes + 300 public reads: ${Math.round(performance.now() - started)} ms on local test host (Clerk verification tested separately).`);
});

test("an administrator can open a round the live feed has not published yet", () => {
  const today = new Date().toISOString().slice(0, 10);
  // A bout under way with nothing published for it: the feed has not caught up.
  const waiting: ScoringFight = { ...fight, f1_outcome: null, f2_outcome: null, event_date: today, method: null, round: null, detail_json: '{"type":"future"}' };
  assert.equal(scoringEligibility(waiting).state, "waiting");
  assert.equal(scoringEligibility(waiting).available, 0);
  // Released by hand: scoring opens without waiting for the feed at all.
  assert.equal(scoringEligibility(waiting, Date.now(), 2).state, "live");
  assert.equal(scoringEligibility(waiting, Date.now(), 2).available, 2);
  assert.equal(scoringEligibility(waiting, Date.now(), 2).reason, null);
  // Whichever source is further ahead wins; the panel never lowers the feed.
  const feed = { ...waiting, detail_json: JSON.stringify({ type: "past", totalsRounds: { rounds: [{}, {}, {}] } }) };
  assert.equal(scoringEligibility(feed, Date.now(), 1).available, 3);
  assert.equal(scoringEligibility(feed, Date.now(), 5).available, 3, "never past the booked length");
  // The guards around it still hold.
  assert.equal(scoringEligibility({ ...waiting, event_date: "2099-01-01" }, Date.now(), 3).available, 0, "not on a day the bout is not being fought");
  assert.equal(scoringEligibility(fight, Date.now(), 3).available, 3, "a finished bout follows its result, not the panel");
  assert.equal(scoringEligibility(waiting, Date.now(), -2).available, 0);
  assert.equal(scoringEligibility(waiting, Date.now(), 1.5).available, 0);
});

test("released rounds are stored per bout and drive what the store will accept", (t) => {
  const today = new Date().toISOString().slice(0, 10);
  const { store } = fixture(t, { ...fight, f1_outcome: null, f2_outcome: null, event_date: today, method: null, round: null, detail_json: '{"type":"future"}' });
  assert.equal(store.openRounds(id), 0);
  assert.equal(store.eligibility(id).available, 0);
  assert.equal(store.setOpenRounds(id, 2, "owner@example.com"), 2);
  assert.equal(store.openRounds(id), 2);
  assert.equal(store.eligibility(id).available, 2, "the store reads the release back");
  assert.deepEqual([...store.openRoundsFor([id, "ffffffffffffffff"])], [[id, 2]]);
  // A card can be saved for exactly those rounds, and no further.
  const saved = store.save(id, "user_1", { revision: 0, rounds: rounds.slice(0, 2) });
  assert.equal(saved.rounds.length, 2);
  assert.throws(() => store.save(id, "user_1", { revision: saved.revision, rounds }), ScoringError);
  // Taking a round back closes it again.
  store.setOpenRounds(id, 1, "owner@example.com");
  assert.equal(store.eligibility(id).available, 1);
  for (const bad of [-1, 6, 1.5, "2", null]) assert.throws(() => store.setOpenRounds(id, bad, "owner@example.com"), ScoringError, `rejects ${bad}`);
  assert.throws(() => store.setOpenRounds("ffffffffffffffff", 1, "owner@example.com"), ScoringError, "a bout that is not in the database cannot be opened");
});

test("an admin's live switch is kept apart from the rounds and cleared by the result", (t) => {
  const today = new Date().toISOString().slice(0, 10);
  const live = { ...fight, f1_outcome: null, f2_outcome: null, event_date: today, method: null, round: null, detail_json: '{"type":"future"}' };
  const { store, setFight } = fixture(t, live);
  assert.equal(store.liveMark(id), 0);
  assert.equal(store.markLive(id, true, "owner@example.com"), true);
  assert.equal(store.liveMark(id), 1);
  assert.equal(store.eligibility(id).available, 0, "marking it live opens no round");
  // Opening and closing rounds leaves the mark alone, and the mark the rounds.
  store.setOpenRounds(id, 2, "owner@example.com");
  store.setOpenRounds(id, 0, "owner@example.com");
  assert.equal(store.liveMark(id), 1);
  store.setOpenRounds(id, 1, "owner@example.com");
  store.markLive(id, false, "owner@example.com");
  assert.deepEqual({ live: store.liveMark(id), open: store.openRounds(id) }, { live: -1, open: 1 }, "switched off, it is held at Next");
  for (const bad of [1, "true", null, undefined]) assert.throws(() => store.markLive(id, bad, "owner@example.com"), ScoringError, `rejects ${bad}`);
  assert.throws(() => store.markLive("ffffffffffffffff", true, "owner@example.com"), ScoringError);
  store.markLive(id, true, "owner@example.com");
  const decision = { ...live, f1_outcome: "win", f2_outcome: "loss", method: "U-DEC", round: "3", time: "5:00", detail_json: '{"type":"past"}' };
  setFight(decision);
  store.settle(decision);
  assert.equal(store.liveMark(id), 0, "the result clears the mark");
});

test("a scoring database from before the live mark gains it in place", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "ufc-scoring-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "scores.db");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE live_rounds (fight_id TEXT PRIMARY KEY, rounds INTEGER NOT NULL CHECK(rounds BETWEEN 0 AND 5),
    updated_by TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL)`);
  old.prepare("INSERT INTO live_rounds VALUES (?, 2, '', 0)").run(id);
  old.close();
  const store = new ScoringStore(file, () => [], () => "0");
  t.after(() => store.db.close());
  assert.deepEqual({ open: store.openRounds(id), live: store.liveMark(id) }, { open: 2, live: 0 });
});

test("a result deletes rounds the bout never reached; closing a round by hand only hides its scores", (t) => {
  const today = new Date().toISOString().slice(0, 10);
  const live = { ...fight, f1_outcome: null, f2_outcome: null, event_date: today, method: null, round: null, detail_json: '{"type":"future"}' };
  const { store, setFight } = fixture(t, live);
  // Round 3 opened by mistake while round 2 was still being fought.
  store.setOpenRounds(id, 3, "owner@example.com");
  store.save(id, "alice", { revision: 0, rounds });
  store.save(id, "bob", { revision: 0, rounds: rounds.slice(0, 2) });
  assert.deepEqual(store.roundCounts(id), { 1: 2, 2: 2, 3: 1 });
  // Closing round 3 by hand hides what was scored for it, and keeps it.
  store.setOpenRounds(id, 2, "owner@example.com");
  assert.deepEqual(store.roundCounts(id), { 1: 2, 2: 2, 3: 1 });
  const hidden = store.mine(id, "alice");
  assert.equal(hidden.rounds.length, 2);
  assert.ok(store.summary(id).rounds.every(r => r.round <= 1), "only closed rounds are public");
  // A save while it is closed does not drop the hidden round.
  store.save(id, "alice", { revision: hidden.revision, rounds: rounds.slice(0, 2) });
  assert.deepEqual(store.roundCounts(id), { 1: 2, 2: 2, 3: 1 });
  // Reopening it brings the scores back.
  store.setOpenRounds(id, 3, "owner@example.com");
  assert.equal(store.mine(id, "alice").rounds.length, 3);
  store.setOpenRounds(id, 2, "owner@example.com");
  // An unusable result settles nothing.
  setFight({ ...live, f1_outcome: "win", f2_outcome: "loss", method: "KO/TKO", round: null });
  assert.equal(store.settle({ ...live, f1_outcome: "win", f2_outcome: "loss", method: "KO/TKO", round: null }), 0);
  assert.deepEqual(store.roundCounts(id), { 1: 2, 2: 2, 3: 1 });
  // A round-two stoppage: round two was never judged, round three never fought.
  const stopped = { ...live, f1_outcome: "win", f2_outcome: "loss", method: "KO/TKO", round: "2", detail_json: '{"type":"past"}' };
  setFight(stopped);
  assert.equal(store.settle(stopped), 3);
  assert.deepEqual(store.roundCounts(id), { 1: 2 });
  assert.equal(store.openRounds(id), 0, "the hand-opened rounds close with the result");
  const alice = store.mine(id, "alice");
  assert.deepEqual(alice.rounds.map(r => r.round), [1]);
  // The card is still the scorer's to edit: its revision did not move.
  assert.equal(store.save(id, "alice", { revision: alice.revision, rounds: rounds.slice(0, 1) }).rounds.length, 1);
  assert.equal(store.settle(stopped), 0, "settling twice changes nothing");
});

test("an own profile waits on Clerk only for a first picture; a stale one is refreshed behind the answer", async t => {
  const { store } = fixture(t);
  let picture = "https://img.clerk.com/first";
  let calls = 0;
  let release = () => {};
  const handler = createScoringHandler(store, async () => "alice", async () => {
    calls++;
    if (calls > 1) await new Promise<void>(resolve => { release = resolve; });
    return picture;
  });
  const server = http.createServer(async (req, res) => { if (!await handler(req, res, new URL(req.url!, "http://localhost"))) { res.statusCode = 404; res.end(); } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const mine = async () => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/profiles/mine`, {
      headers: { Authorization: "Bearer alice" }, signal: AbortSignal.timeout(2000),
    });
    return (await response.json()).imageUrl;
  };

  assert.equal(await mine(), "https://img.clerk.com/first");
  store.db.prepare("UPDATE scorers SET image_synced_at = 1 WHERE user_id = 'alice'").run();
  picture = "https://img.clerk.com/second";
  assert.equal(await mine(), "https://img.clerk.com/first", "answered without waiting on Clerk");
  assert.equal(await mine(), "https://img.clerk.com/first", "one refresh at a time");
  release();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(store.identity("alice").imageUrl, "https://img.clerk.com/second");
  assert.equal(calls, 2);
});
