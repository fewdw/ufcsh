import type { OddsQuote } from "./api";
import { bestPrice, impliedProbability } from "./methodOdds.ts";
import { organizeAdditionalOdds, type RoundMethod } from "./oddsLayout.ts";
import type { PredictionDistribution } from "./predictions";

// UFC finishes by round, 2000 through the day before Verdict's first UFC poll.
// Standard five-minute rounds only. See docs/predictions.md for the sample.
const historicalFinishes = {
  3: { ko: [620, 327, 141], submission: [371, 229, 113] },
  5: { ko: [72, 34, 22, 12, 7], submission: [16, 13, 10, 8, 6] },
};

/** Never treat an unpriced round as a zero chance of finishing there. */
function marketWeights(lines: RoundMethod[], length: number) {
  if (lines.length !== length) return null;
  const weights = Array.from({ length }, (_, i) => {
    const price = bestPrice(lines.find(row => row.round === i + 1)?.quote);
    return price ? impliedProbability(price.line) : 0;
  });
  return weights.every(weight => weight > 0) ? weights : null;
}

/** Apportion a method's picks by weight. No ballot can beat Verdict's most
 * popular one. Fill capped rounds first, then give leftover whole picks to
 * the largest fractional remainders. */
function allocate(count: number, weights: number[], cap: number, known: number) {
  const result = weights.map(() => 0);
  if (known >= 0) {
    result[known] = cap;
    count -= cap;
  }
  const open = weights.map((weight, i) => ({ weight, i })).filter(row => row.i !== known)
    .sort((a, b) => b.weight - a.weight);
  while (count > 0 && open.length) {
    const sum = open.reduce((n, row) => n + row.weight, 0);
    if (count * open[0].weight >= cap * sum) {
      result[open.shift()!.i] = cap;
      count -= cap;
      continue;
    }
    const shares = open.map(({ weight, i }) => ({ i, share: count * weight / sum }));
    for (const { i, share } of shares) {
      result[i] = Math.floor(share);
      count -= result[i];
    }
    shares.sort((a, b) => (b.share % 1) - (a.share % 1));
    for (const { i } of shares.slice(0, count)) result[i]++;
    break;
  }
  return result;
}

/** Timing estimates are for the chart only. Recorded local picks and the
 * method and fighter totals from both communities are left intact. */
export function predictionRoundShares(distribution: PredictionDistribution, quotes: OddsQuote[] = []) {
  const { fighters, external } = distribution;
  const rounds = distribution.rounds.filter(entry => entry.round != null).map(entry => ({
    key: `r${entry.round}`, label: `Round ${entry.round}`, short: `${entry.round}`,
    sides: fighters.map(side => side.rounds?.find(pick => pick.round === entry.round)?.count ?? 0),
  }));
  const length = rounds.length;
  const sources = new Set<string>();
  if (external && fighters.length === 2 && (length === 3 || length === 5)) {
    const { roundMethods } = organizeAdditionalOdds(quotes, fighters[0].name, fighters[1].name);
    const top = external.f1.top ?? external.f2.top;
    const cap = top?.rounds === length ? top.count : external.total;
    for (const [index, side] of [external.f1, external.f2].entries()) {
      for (const method of ["ko", "submission"] as const) {
        const count = side[method];
        if (!count) continue;
        const known = side.top?.rounds === length && side.top.method === method ? side.top.round! - 1 : -1;
        const lines = roundMethods.filter(row => row.fighter === index + 1 && row.method === (method === "ko" ? "KO/TKO" : "SUB"));
        const weights = marketWeights(lines, length);
        if (known < 0 || count > cap) sources.add(weights ? "odds" : "UFC history");
        const counts = allocate(count, weights ?? historicalFinishes[length][method], cap, known);
        counts.forEach((n, i) => { rounds[i].sides[index] += n; });
      }
    }
  }
  const basis = [...sources].join(" and ");
  if (basis) for (const round of rounds) round.label += " (estimated)";
  rounds.push({ key: "decision", label: "Decision", short: "DEC",
    sides: fighters.map(side => side.methods?.find(entry => entry.method === "decision")?.count ?? 0) });
  const unspecified = fighters.map((side, index) =>
    Math.max(0, side.count - rounds.reduce((sum, round) => sum + round.sides[index], 0)));
  if (unspecified.some(count => count > 0)) rounds.push({ key: "unspecified", label: "Round unspecified", short: "?", sides: unspecified });
  return { basis, rounds: rounds.map(round => ({ ...round, count: round.sides.reduce((sum, count) => sum + count, 0) })) };
}
