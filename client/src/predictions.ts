import type { Matchup } from "./api";

export type PredictionMethod = "ko" | "submission" | "decision";
export const METHOD_LABEL: Record<PredictionMethod, string> = { ko: "KO/TKO", submission: "Submission", decision: "Decision" };
export type PredictionPick = {
  fighterId: string; method: PredictionMethod | null; round: number | null;
  f1Id: string; f2Id: string; f1Name: string; f2Name: string;
  eventId: string; eventName: string; eventDate: string; ruleVersion: number;
};
export type PredictionResult = {
  state: "pending" | "won" | "lost" | "void"; points: number | null;
  /** What a pick is worth just for being made, right or wrong. */
  entry: number; fighter: number; method: number; round: number; reason: string | null;
};
type MethodSplit = Record<PredictionMethod, number> & {
  top?: { method: PredictionMethod; round: number | null; count: number; rounds: number };
};
/** Picks made on Verdict MMA, counted in with ours for who and how. `least`
 * is the fewest picks Verdict's numbers allow; `exact` when `total` is the only
 * one. `final` once its picks have locked; `fetchedAt` when last read. */
export type ExternalPicks = {
  source: string; sourceUrl: string; total: number; least: number; exact: boolean;
  fetchedAt: number; final: boolean; f1: MethodSplit; f2: MethodSplit;
};
/** How everyone has called this bout, for the community charts. */
export type PredictionDistribution = {
  total: number;
  /** Picks made here, the only ones the round counts cover. */
  local?: number;
  external?: ExternalPicks | null;
  fighters: { fighterId: string; name: string; count: number; methods?: { method: PredictionMethod | null; count: number }[]; rounds?: { round: number | null; count: number }[] }[];
  methods: { method: PredictionMethod | null; count: number }[];
  rounds: { round: number | null; count: number }[];
};
export type PredictionStatus = {
  matchupKey: string;
  open: boolean; reason: string; lockedAt: number | null; eventStartsAt: number | null;
  closesAt: number | null;
  triggerFightId: string | null; scheduledRounds: number | null;
  fighters: { fighterId: string; name: string }[];
  /** False once the official result is published: the pick is on the record. */
  removable: boolean;
  rules: { version: number; entry: number; fighter: number; method: number; round: number };
  maxPoints: number;
};
export type FanPrediction = {
  updatedAt: number; pick: PredictionPick;
  scorer: { publicId: string; handle: string; username: string | null; displayName: string; imageUrl: string | null };
};
export type PredictionSummary = PredictionStatus & { total: number; distribution: PredictionDistribution; recent: FanPrediction[] };
export type MyPrediction = PredictionStatus & { revision: number; pick: PredictionPick | null; updatedAt: number | null; result: PredictionResult | null };
/** Right/wrong over the calls a fan actually made. `pct` is null with none. */
export type PredictionRate = { right: number; wrong: number; total: number; pct: number | null };
export type ProfilePredictions = {
  total: number; offset: number; pageSize: number;
  totals: { points: number; won: number; lost: number; pending: number; void: number };
  accuracy: { fighter: PredictionRate; method: PredictionRate; round: PredictionRate };
  predictions: {
    fightId: string; revision: number; updatedAt: number; pick: PredictionPick; result: PredictionResult;
    f1Photo: string | null; f2Photo: string | null;
    /** Who won, once the bout has a winner. */
    winnerId: string | null;
  }[];
};
export const predictionPoints = (points: number) => `${points > 0 ? "+" : ""}${points.toLocaleString()}`;
export const predictionName = (pick: PredictionPick) => pick.fighterId === pick.f1Id ? pick.f1Name : pick.f2Name;
export const predictionLabel = (pick: PredictionPick) => [predictionName(pick), pick.method ? METHOD_LABEL[pick.method] : null, pick.round ? `R${pick.round}` : null].filter(Boolean).join(" · ");
/** Round a row together. If rounding each fighter separately misses the
 * combined share by a point, split the correction between the two. This
 * keeps equal shares equal and each within half a point of its true value. */
export function pickShares(counts: number[], total: number): string[] {
  const pct = (count: number) => total ? Math.round(count * 100 / total) : 0;
  const rounded = counts.map(pct);
  const difference = counts.length === 2 ? pct(counts[0] + counts[1]) - rounded[0] - rounded[1] : 0;
  return rounded.map((n, i) => counts[i] > 0 && counts[i] * 100 < total ? "<1%" : `${n + difference / 2}%`);
}

/** Keep completed predictions readable, but don't offer an empty closed tab.
 * A failed summary still offers the panel's retry action. */
export function predictionTabVisible(
  fight: Pick<Matchup, "status" | "prediction_available">,
  summary: Pick<PredictionSummary, "total"> | null,
  failed = false,
): boolean {
  if (fight.prediction_available === false) return false;
  return fight.status !== "past" || (summary ? summary.total > 0 : failed);
}
