import { rankingsLink } from "./divisionOrder.ts";
import { DEFAULT_SETTINGS, parseStatsSettings, STATS_CHOICES, type StatsView } from "./statsDefaults.ts";

const BOARDS = ["record", "finishing", "output", "context", "market", "fights"];

/** The board also distinguishes a shared all-default view from a normal visit. */
export function statsLink(board: string, view: StatsView): string {
  const params = new URLSearchParams({ board });
  for (const key of Object.keys(STATS_CHOICES) as (keyof typeof STATS_CHOICES)[]) {
    const value = view[key];
    if (value !== STATS_CHOICES[key]) params.set(key, typeof value === "boolean" ? (value ? "1" : "0") : value);
  }
  for (const [key, value] of Object.entries(view.settings)) {
    if (value !== DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS]) params.set(key, value);
  }
  if (view.fighterIds.length) params.set("fighterIds", view.fighterIds.join(","));
  return `/stats?${params}`;
}

export function parseStatsLink(search: string): (StatsView & { board: string }) | null {
  const params = new URLSearchParams(search);
  const board = params.get("board");
  if (!board || !BOARDS.includes(board)) return null;
  const includeWomen = params.get("includeWomen") === "1";
  const division = params.get("division") ?? "all";
  const known = rankingsLink(division) || ["Women's Featherweight", "Open Weight", "Catch Weight"].includes(division);
  const ids = (params.get("fighterIds") ?? "").split(",").filter(id => /^[a-f0-9]{16}$/.test(id));
  return {
    board, includeWomen,
    division: known && (includeWomen || !division.startsWith("Women's ")) ? division : "all",
    includeInactiveFighters: params.get("includeInactiveFighters") !== "0",
    showMoreInfo: params.get("showMoreInfo") === "1",
    keepFullLists: params.get("keepFullLists") !== "0",
    settings: parseStatsSettings(Object.fromEntries(params))!,
    fighterIds: [...new Set(ids)].slice(0, 30),
  };
}
