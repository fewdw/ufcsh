import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS, STATS_CHOICES, statsRequest, type StatsView } from "../src/statsDefaults.ts";
import { parseStatsLink, statsLink } from "../src/statsLinks.ts";

const opening = { ...STATS_CHOICES, settings: DEFAULT_SETTINGS, fighterIds: [] };
const parse = (path: string) => parseStatsLink(new URL(path, "https://ufc.sh").search);

test("sharing a default board bypasses personal settings while a normal visit retains them", () => {
  const link = statsLink("record", opening);
  assert.equal(link, "/stats?board=record");
  assert.deepEqual(parse(link), { ...opening, board: "record" });
  assert.equal(parse("/stats?utm_source=test"), null);
  assert.equal(parse("/stats?board=unknown&limit=70"), null);
});

test("a shared board reproduces the full query including other boards, order and comparison filters", () => {
  const view: StatsView = {
    division: "Women's Flyweight", includeWomen: true, includeInactiveFighters: false,
    showMoreInfo: true, keepFullLists: false,
    settings: { ...DEFAULT_SETTINGS, statsSince: "2018", statsUntil: "2024", minimumFights: "5",
      actionType: "knockdowns", outputOrder: "low", recordGroup: "wins", winsByMethod: "ko", limit: "40" },
    fighterIds: ["abcd012345678901", "0123456789abcdef"],
  };
  const link = statsLink("output", view);
  const shared = parse(link)!;
  assert.deepEqual(shared, { ...view, board: "output" });
  assert.equal(statsRequest(shared), statsRequest(view));
  assert.equal(statsLink(shared.board, shared), link);
});

test("malformed links discard invalid filters and constrain fighter IDs to the comparison limit", () => {
  const ids = Array.from({ length: 31 }, (_, i) => String(i).padStart(16, "0"));
  const shared = parse("/stats?board=fights&division=bogus&limit=20000&statsSince=1980&judgesMode=bad&minimumFights=5"
    + `&fighterIds=bad,${ids[0]},${ids.join(",")}`)!;
  assert.deepEqual(shared, { ...opening, board: "fights", fighterIds: ids.slice(0, 30),
    settings: { ...DEFAULT_SETTINGS, minimumFights: "5" } });
});
