import type { ControversialShow, ControversialSort, ControversyRow as Row } from "./api";
import { lastName } from "./format";

export const STATS_JUDGE = "The stats judge is an average UFC judge reading only the numbers: who it would give the round to from the strikes, knockdowns, takedowns, control and submission attempts";

/** The reasons, each in its own colour wherever they appear. */
export const SIGNAL_TONE = {
  close: "bg-amber-100 text-amber-800",
  fans_other: "bg-rose-100 text-rose-700",
  rounds_total: "bg-violet-100 text-violet-700",
  stats_other: "bg-sky-100 text-sky-700",
} as const;

/** Why a decision is controversial, as short pills: "Fans 0.04 apart",
 *  "Fans had Dudakova", "More fan rounds: Rosales", "Stats judge had Soliz". */
export function signalPills(row: Pick<Row, "signals" | "margin" | "fans" | "fan_rounds" | "stats" | "f1" | "f2">) {
  const name = (side: number) => lastName(side > 0 ? row.f1.name : row.f2.name);
  const fanPick = Math.abs(row.fans.avg1 - row.fans.avg2) < 0.1 ? 0 : Math.sign(row.fans.avg1 - row.fans.avg2);
  const pills: { key: keyof typeof SIGNAL_TONE; label: string; title: string }[] = [];
  if (row.signals.fans_other && fanPick) pills.push({ key: "fans_other", label: `Fans had ${name(fanPick)}`, title: "The fans' average card had the other fighter winning" });
  if (row.signals.rounds_total) {
    const more = Math.sign(row.fan_rounds[0] - row.fan_rounds[1]);
    pills.push({ key: "rounds_total", label: `More fan rounds: ${name(more)}`, title: `${name(more)} won ${Math.max(...row.fan_rounds)} rounds on the fans' average card, but lost its total` });
  }
  if (row.signals.close) pills.push({ key: "close", label: `Fans ${row.margin.toFixed(2)} apart`, title: "Points between the fans' two average totals" });
  if (row.signals.stats_other && row.stats?.pick) pills.push({ key: "stats_other", label: `Stats judge had ${name(row.stats.pick)}`, title: `${STATS_JUDGE}. Round by round, it had the other fighter winning` });
  return pills;
}

export const SHOW_LABELS: Record<ControversialShow, string> = {
  "all": "Every controversial decision",
  "close": "Fans under half a point apart",
  "fans-other": "Fans had the other winner",
  "rounds-total": "Fans' rounds against their total",
  "stats-other": "The stats judge had the other winner",
  "against-fans": "Their card against the fans",
};
/** Widest first by default: with the fans' winner the other way, the biggest robberies lead. */
export const SORTS: { value: ControversialSort; label: string; title: string }[] = [
  { value: "widest", label: "Widest", title: "The fans' two totals furthest apart first: with “Fans had the other winner”, the biggest robberies" },
  { value: "closest", label: "Closest", title: "The fans' two totals nearest first" },
  { value: "newest", label: "Newest", title: "Most recent first" },
];
export const DEFAULT_SORT: ControversialSort = "widest";
