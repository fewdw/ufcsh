import test from "node:test";
import assert from "node:assert/strict";
import { ApiActivity, DEFAULT_LIMITS } from "./api-activity.ts";
import { apiDocument, publicQuery } from "./public-api.ts";
import { createMcpServer, MAX_RESULT_CHARS, TOOLS } from "./mcp-tools.ts";
import { ResponseCache } from "./response-cache.ts";

test("the catalog covers every MCP tool with a usable example and typed parameters", () => {
  const catalog = apiDocument(DEFAULT_LIMITS.api);
  assert.deepEqual(Object.values(catalog.paths).map(({ get }) => get.operationId), TOOLS.map(tool => tool.name));
  for (const [path, { get }] of Object.entries(catalog.paths)) {
    const url = new URL(get["x-example"], "https://ufc.sh");
    assert.equal(url.pathname, path);
    const { name, args } = publicQuery(url);
    assert.equal(name, get.operationId);
    assert.ok(args);
    for (const param of get.parameters) if (param.required) assert.ok(Object.hasOwn(args, param.name));
  }
  const query = publicQuery(new URL("https://ufc.sh/api/v1/leaderboard?board=wins&active_only=false&limit=3&fighters=A,B"));
  assert.deepEqual({ ...query.args }, { board: "wins", active_only: false, limit: 3, fighters: ["A", "B"] });
});

test("only public operations run, duplicate reads coalesce and REST keeps complete lists beyond the MCP budget", async () => {
  let reads = 0;
  const server = createMcpServer({
    read: async path => {
      assert.equal(path, "/api/events");
      reads++;
      return Array.from({ length: 50 }, (_, i) => ({ id: String(i), status: "past", name: "a".repeat(500) }));
    }, markets: () => [], fanScores: async () => null, liveOdds: async () => null,
  });
  const cache = new ResponseCache();
  const get = (path: string) => publicQuery(new URL("https://ufc.sh/api/v1/" + path)).answer(cache, server.query, DEFAULT_LIMITS.api);
  for (const path of ["events?limit=1.5", "events?limit=1&limit=2", "events?constructor=x", "events?__proto__=x", "fight?include=private", "leaderboard?board=wins&active_only=yes"]) {
    assert.equal((await get(path)).status, 400, path);
  }
  assert.equal((await get("admin")).status, 404);
  assert.equal(reads, 0);
  const [a, b] = await Promise.all([get("events?when=past&limit=50"), get("events?limit=50&when=past")]);
  assert.equal(reads, 1);
  assert.equal(a.etag, b.etag);
  assert.ok(a.body.length > MAX_RESULT_CHARS);
  assert.equal(JSON.parse(a.body.toString()).events.length, 50);
  const mcp = await server.call("get_events", { when: "past", limit: 50 });
  assert.ok(mcp.text.length <= MAX_RESULT_CHARS);
  assert.ok(JSON.parse(mcp.text).truncated);
});

test("activity keeps bounded, separate, short-lived samples and counts HTTP 200 tool errors", () => {
  let saved = "";
  const activity = new ApiActivity("invalid", value => { saved = value; });
  assert.deepEqual(activity.limits, DEFAULT_LIMITS);
  activity.update({ ...DEFAULT_LIMITS, mcp: { perSecond: 2, burst: 10 } });
  assert.deepEqual(new ApiActivity(saved, () => {}).limits, activity.limits);
  for (let i = 0; i < 120; i++) activity.record("api", "search", { query: "GSP", secret: "private" }, 200, 10, false, 0);
  activity.record("mcp", "get_fighter", { fighter: "https://example.com/?token=private", include: [{ secret: "private" }] }, 200, 4, true, 0);
  activity.record("mcp", "private", {}, 429, 1, false, 0);
  const report = activity.snapshot(1000);
  assert.equal(report.api.recent.length, 100);
  assert.equal(report.api.recent[0].query, "query=GSP");
  assert.equal(report.api.rows[0].calls, 120);
  assert.equal(report.mcp.rows[0].errors, 1);
  assert.equal(report.mcp.rows[1].limited, 1);
  assert.ok(!JSON.stringify(report).includes("private"));
  assert.deepEqual(activity.snapshot(3600000).api, { recent: [], rows: [] });
});
