import test from "node:test";
import assert from "node:assert/strict";
import { predictionRoundShares } from "../src/predictionRounds.ts";
import { pickShares, type PredictionDistribution } from "../src/predictions.ts";

test("the two displayed shares round to their combined percentage without breaking ties", () => {
  assert.deepEqual(pickShares([200, 210], 1265), ["15.5%", "16.5%"]);
  assert.deepEqual(pickShares([22, 21], 1265), ["1.5%", "1.5%"]);
  assert.deepEqual(pickShares([1, 7], 8), ["12.5%", "87.5%"]);
  assert.deepEqual(pickShares([0, 1], 1265), ["0%", "<1%"]);
  for (let a = 0; a <= 73; a++) for (let b = 0; a + b <= 73; b++) {
    const [left, right] = pickShares([a, b], 73).map(parseFloat);
    assert.equal(left + right, Math.round(100 * (a + b) / 73));
    assert.ok(Math.abs(left - 100 * a / 73) <= 0.5 && Math.abs(right - 100 * b / 73) <= 0.5);
    if (a === b) assert.equal(left, right);
  }
});

test("without a separate Verdict split, keep decisions and leave missing rounds unspecified", () => {
  const distribution: PredictionDistribution = {
    total: 105, local: 5,
    fighters: [
      { fighterId: "a", name: "A", count: 63,
        methods: [{ method: "ko", count: 12 }, { method: "submission", count: 5 }, { method: "decision", count: 45 }, { method: null, count: 1 }],
        rounds: [{ round: 1, count: 0 }, { round: 2, count: 1 }, { round: 3, count: 0 }, { round: null, count: 2 }] },
      { fighterId: "b", name: "B", count: 42,
        methods: [{ method: "ko", count: 20 }, { method: "submission", count: 1 }, { method: "decision", count: 21 }],
        rounds: [{ round: 1, count: 0 }, { round: 2, count: 0 }, { round: 3, count: 1 }, { round: null, count: 1 }] },
    ],
    methods: [{ method: "ko", count: 32 }, { method: "submission", count: 6 }, { method: "decision", count: 66 }, { method: null, count: 1 }],
    rounds: [{ round: 1, count: 0 }, { round: 2, count: 1 }, { round: 3, count: 1 }, { round: null, count: 3 }],
  };
  const { rounds } = predictionRoundShares(distribution);
  assert.deepEqual(rounds.map(round => [round.short, round.count, round.sides]), [
    ["1", 0, [0, 0]], ["2", 1, [1, 0]], ["3", 1, [0, 1]], ["DEC", 66, [45, 21]], ["?", 37, [17, 20]],
  ]);
  assert.equal(rounds.reduce((sum, round) => sum + round.count, 0), distribution.total);
});

test("Verdict-only and local-only polls keep every pick, including bouts without scheduled rounds", () => {
  for (const local of [0, 10]) for (const length of [0, 3, 5]) {
    const distribution: PredictionDistribution = {
      total: 10, local,
      fighters: [
        { fighterId: "a", name: "A", count: 4, methods: [{ method: "decision", count: 4 }], rounds: [] },
        { fighterId: "b", name: "B", count: 6, methods: [{ method: "decision", count: 6 }], rounds: [] },
      ],
      methods: [{ method: "decision", count: 10 }],
      rounds: Array.from({ length }, (_, index) => ({ round: index + 1, count: 0 })),
    };
    const { rounds } = predictionRoundShares(distribution);
    assert.equal(rounds.length, length + 1);
    assert.deepEqual(rounds.at(-1), { key: "decision", label: "Decision", short: "DEC", sides: [4, 6], count: 10 });
    assert.ok(rounds.slice(0, -1).every(round => round.count === 0));
  }
});

test("winner-only picks remain unspecified instead of being called decisions", () => {
  const { rounds } = predictionRoundShares({ total: 2, local: 2,
    fighters: [{ fighterId: "a", name: "A", count: 2, methods: [{ method: null, count: 2 }], rounds: [] }],
    methods: [{ method: null, count: 2 }], rounds: [],
  });
  assert.equal(rounds.find(round => round.short === "DEC")?.count, 0);
  assert.equal(rounds.find(round => round.short === "?")?.count, 2);
});

function poll(length = 3): PredictionDistribution {
  return {
    total: 101, local: 3,
    external: {
      source: "Verdict MMA", sourceUrl: "", total: 98, least: 98, exact: true, final: true, fetchedAt: 1,
      f1: { ko: 40, submission: 0, decision: 8 },
      f2: { ko: 0, submission: 40, decision: 10 },
    },
    fighters: [
      { fighterId: "a", name: "Alpha One", count: 50, methods: [{ method: "decision", count: 8 }],
        rounds: [{ round: 3, count: 1 }, { round: null, count: 1 }] },
      { fighterId: "b", name: "Beta Two", count: 51, methods: [{ method: "decision", count: 11 }], rounds: [{ round: null, count: 1 }] },
    ],
    methods: [{ method: "decision", count: 19 }],
    rounds: Array.from({ length }, (_, i) => ({ round: i + 1, count: i === 2 ? 1 : 0 })),
  };
}

const prices = (label: string, lines: string[]) => lines.map((line, i) => ({
  label: `${label} in round ${i + 1}`, prices: [{ bookmaker: "Book", line }],
}));
const ko = prices("One wins by TKO/KO", ["+100", "+300", "+300"]);
const sub = prices("Two wins by submission", ["+300", "+300", "+100"]);

test("priced rounds apply only to the corresponding fighter and finish, keeping local picks intact", () => {
  const data = poll();
  const { rounds, basis } = predictionRoundShares(data, [...sub, ...ko]);
  assert.equal(basis, "odds");
  assert.deepEqual(rounds.map(r => [r.short, ...r.sides]), [
    ["1", 20, 10], ["2", 10, 10], ["3", 11, 20], ["DEC", 8, 11], ["?", 1, 0],
  ]);
  assert.equal(data.fighters[0].rounds?.[0].count, 1);
});

test("the leading finish is fixed and no individual estimate exceeds it", () => {
  const data = poll();
  data.external!.f2.top = { method: "submission", round: 2, count: 16, rounds: 3 };
  const { rounds } = predictionRoundShares(data, [...ko, ...sub]);
  assert.deepEqual(rounds.map(r => r.sides), [[16, 8], [12, 16], [13, 16], [8, 11], [1, 0]]);
});

test("incomplete or invalid prices use historical timing for only that method", () => {
  const data = poll();
  const fallback = predictionRoundShares(data);
  assert.equal(fallback.basis, "UFC history");
  for (const partial of [sub.slice(0, 2), prices("Two wins by submission", ["+300", "OFF", "+100"])]) {
    const { basis, rounds } = predictionRoundShares(data, [...ko, ...partial]);
    assert.equal(basis, "odds and UFC history");
    assert.deepEqual(rounds.map(r => r.sides[0]), [20, 10, 11, 8, 1]);
    assert.deepEqual(rounds.map(r => r.sides[1]), fallback.rounds.map(r => r.sides[1]));
  }
});

test("five-round estimates conserve each side, ignoring a top ballot for another format", () => {
  const data = poll(5);
  const expected = predictionRoundShares(data);
  data.external!.f1.top = { method: "ko", round: 1, count: 32, rounds: 3 };
  const result = predictionRoundShares(data, [...ko, ...sub]);
  assert.deepEqual(result, expected);
  assert.equal(result.rounds.length, 7);
  assert.ok(result.rounds.slice(0, 5).every(r => r.sides.every(n => Number.isInteger(n) && n > 0)));
  for (const [i, side] of data.fighters.entries()) {
    assert.equal(result.rounds.reduce((sum, r) => sum + r.sides[i], 0), side.count);
  }
});

test("no scheduled length means no estimates", () => {
  const { basis, rounds } = predictionRoundShares(poll(0), [...ko, ...sub]);
  assert.equal(basis, "");
  assert.deepEqual(rounds.map(r => [r.short, r.count]), [["DEC", 19], ["?", 82]]);
});
