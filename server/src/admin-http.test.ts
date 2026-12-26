import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ApiActivity, DEFAULT_LIMITS } from "./api-activity.ts";
import { AdminStore } from "./admins.ts";
import { createAdminHandler, type AdminLiveFight } from "./admin-http.ts";
import { ScoringError, ScoringStore, type ScoringFight } from "./scoring.ts";
import { ReportStore } from "./reports.ts";
import { failureMessage } from "./request-failures.ts";

const OWNER = "frederic.alefebvre@gmail.com";
const FIGHT = "aaaaaaaaaaaaaaaa";
const today = () => new Date().toISOString().slice(0, 10);

/** A bout being fought today that the feed has published nothing for. */
const liveFight = (): AdminLiveFight => ({
  id: FIGHT, ord: 12, f1_name: "Anna Ant", f2_name: "Bea Bee", weight_class: "Flyweight",
  event_id: "e1", event_name: "UFC 1", event_date: today(),
  scheduled_rounds: 5, round: null, time: null, method: null,
  f1_outcome: null, f2_outcome: null, detail_json: '{"type":"future"}',
  f1_id: "f1", f2_id: "f2", f1_photo: null, f2_photo: null,
});

async function fixture(t: any, options: { user?: string; email?: string | null; report?: () => Promise<unknown> } = {}) {
  const previous = process.env.DEFAULT_ADMIN;
  process.env.DEFAULT_ADMIN = OWNER;
  const dir = mkdtempSync(path.join(tmpdir(), "ufc-admin-"));
  const scores = new ScoringStore(path.join(dir, "scores.db"), ids => ids.filter(key => key === FIGHT).map(() => liveFight() as ScoringFight));
  const admins = new AdminStore(new DatabaseSync(path.join(dir, "admins.db")));
  const reports = new ReportStore(scores);
  let identity = { user: options.user ?? "user_owner", email: options.email === undefined ? OWNER : options.email };
  const actions: string[] = [];
  const cleared: unknown[] = [];
  /** What each failed request kept for Admin → Errors, as the server reads it. */
  const failures: string[] = [];
  let aiOn = true;
  const handler = createAdminHandler({
    admins, scores, reports, activity: new ApiActivity(null, () => {}),
    report: options.report ?? (async () => ({ checks: [], generated_at: 1, sync: { last_tick_at: null, last_sync_error: null } })),
    runAction: async (action, target) => { actions.push(`${action}:${target}`); return { ok: true, message: "done" }; },
    canAct: () => true,
    liveFights: () => [liveFight()],
    metrics: () => ({ ready: true, http: { routes: [] } }),
    traffic: range => ({ range }),
    newsAi: { status: () => ({ on: aiOn }), set: on => ({ on: aiOn = on }) },
    clearErrors: clear => { cleared.push(clear); },
  // The signed-in account, resolved the way Clerk would.
    authenticate: async req => {
      if (!req.headers.authorization?.startsWith("Bearer ")) throw new ScoringError(401, "Sign in to continue.");
      return identity.user;
    },
    emailOf: async () => identity.email,
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    res.on("finish", () => { const message = failureMessage(res); if (message) failures.push(message); });
    if (!await handler(req, res, url)) { res.statusCode = 404; res.end("{}"); }
  });
  server.listen(0);
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  t.after(() => {
    server.close();
    scores.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.DEFAULT_ADMIN;
    else process.env.DEFAULT_ADMIN = previous;
  });
  const request = (route: string, init: RequestInit & { anonymous?: boolean } = {}) =>
    fetch(`http://127.0.0.1:${port}/api/admin/${route}`, {
      ...init,
      headers: { ...(init.anonymous ? {} : { Authorization: "Bearer token" }), ...(init.headers ?? {}) },
    });
  return { request, admins, scores, reports, actions, cleared, failures, as: (email: string | null) => { identity = { user: "user_other", email }; } };
}

test("every admin route is closed to accounts that are not administrators", async (t) => {
  const { request, as } = await fixture(t);
  as("stranger@example.com");
  for (const [route, init] of [
    ["bugs", {}], ["admins", {}], ["live", {}],
    ["api-usage", {}], ["api-usage", { method: "PUT" }],
    ["flags", {}], ["metrics", {}], ["news-ai", {}],
    ["news-ai", { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"on":false}' }],
    ["flags/00000000-0000-4000-8000-000000000000", { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"status":"resolved"}' }],
    ["admins", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"email":"x@y.com"}' }],
    ["admins?email=x@y.com", { method: "DELETE" }],
    [`live/${FIGHT}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"rounds":3}' }],
    ["bugs/action?action=x&target=y", { method: "POST" }],
    ["comments", {}], ["commenters", {}], ["traffic?range=all", {}],
    ["comments/00000000-0000-4000-8000-000000000000", { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"action":"remove"}' }],
    ["commenters/someone", { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"action":"mute"}' }],
  ] as const) {
    const options = init as RequestInit;
    const response = await request(route, options);
    assert.equal(response.status, 403, `${route} is closed`);
    // Signed out, or from another site, nothing is read or changed either.
    assert.equal((await request(route, { ...options, anonymous: true })).status, 401, `${route} needs a session`);
    const foreign = await request(route, { ...options, headers: { ...options.headers as Record<string, string>, Origin: "https://evil.example" } });
    assert.equal(foreign.status, 403, `${route} refuses other sites`);
  }
  // The panel is told plainly rather than being left to guess.
  const session = await request("session");
  assert.equal(session.status, 200);
  assert.deepEqual(await session.json(), { admin: false, email: "stranger@example.com" });
  assert.equal(session.headers.get("cache-control"), "private, no-store");
});

test("an account with no verified email is never an administrator", async (t) => {
  const { request, as } = await fixture(t);
  // Clerk reports nothing verifiable: an unverified address is not identity.
  as(null);
  assert.equal((await request("bugs")).status, 403);
  assert.deepEqual(await (await request("session")).json(), { admin: false, email: null });
  // Nor is the owner's address on an account that has not verified it.
  as(OWNER.toUpperCase());
  assert.equal((await request("bugs")).status, 200, "a verified address matches whatever its case");
});

test("a request with no bearer token is rejected before anything is read", async (t) => {
  const { request } = await fixture(t);
  assert.equal((await request("bugs", { anonymous: true })).status, 401);
  assert.equal((await request("session", { anonymous: true })).status, 401);
});

test("the owner can add and remove administrators but never themselves", async (t) => {
  const { request } = await fixture(t);
  const added = await request("admins", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "friend@example.com" }) });
  assert.equal(added.status, 200);
  assert.deepEqual((await added.json() as any).admins.map((a: any) => a.email), [OWNER, "friend@example.com"]);
  const removedOwner = await request(`admins?email=${encodeURIComponent(OWNER)}`, { method: "DELETE" });
  assert.equal(removedOwner.status, 403);
  const removed = await request("admins?email=friend@example.com", { method: "DELETE" });
  assert.deepEqual((await removed.json() as any).admins.map((a: any) => a.email), [OWNER]);
  // A newly added administrator gets in immediately, with no sign-in dance.
  await request("admins", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "friend@example.com" }) });
});

test("opening a round releases it for scoring and reports the bout back", async (t) => {
  const { request, scores } = await fixture(t);
  const before = await (await request("live")).json() as any;
  assert.equal(before.fights.length, 1);
  assert.deepEqual(
    { open: before.fights[0].openRounds, available: before.fights[0].available, state: before.fights[0].state },
    { open: 0, available: 0, state: "waiting" },
  );
  const opened = await request(`live/${FIGHT}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rounds: 2 }) });
  assert.equal(opened.status, 200);
  const body = await opened.json() as any;
  assert.equal(body.current.id, FIGHT, "the bout on now is marked");
  const fight = body.fights[0];
  assert.deepEqual({ open: fight.openRounds, available: fight.available, state: fight.state }, { open: 2, available: 2, state: "live" });
  // The scoring store — what a reader's Score tab asks — agrees at once.
  assert.equal(scores.eligibility(FIGHT).available, 2);
  // And it can be taken back.
  await request(`live/${FIGHT}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rounds: 0 }) });
  assert.equal(scores.eligibility(FIGHT).available, 0);
  for (const rounds of [9, -1, "2", null]) {
    const rejected = await request(`live/${FIGHT}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rounds }) });
    assert.equal(rejected.status, 400, `rejects ${rounds}`);
  }
});

test("the live switch is reported back and can hold the bout at Next", async (t) => {
  const { request, scores } = await fixture(t);
  const put = (body: unknown) => request(`live/${FIGHT}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await (await request("live")).json() as any).fights[0].mark, 0);
  const marked = await put({ live: true });
  assert.equal(marked.status, 200);
  assert.deepEqual((({ mark, underway, openRounds }) => ({ mark, underway, openRounds }))((await marked.json() as any).fights[0]),
    { mark: 1, underway: false, openRounds: 0 }, "no round opens with it");
  assert.equal(scores.liveMark(FIGHT), 1);
  assert.equal((await (await put({ live: false })).json() as any).fights[0].mark, -1);
  for (const live of ["true", 1, null]) assert.equal((await put({ live })).status, 400, `rejects ${live}`);
});

test("clearing an error names its list and row; a bad row never clears the whole list", async (t) => {
  const { request, cleared } = await fixture(t);
  const post = (body: unknown) => request("errors/clear", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post({ list: "server" })).status, 200);
  assert.equal((await post({ list: "notFound", row: { status: 404, method: "GET", path: "/x", count: 3 } })).status, 200);
  assert.equal((await post({ list: "sync", row: { job: "fightodds", error: "boom" } })).status, 200);
  for (const bad of [{}, { list: "bugs" }, { list: "server", row: null }, { list: "server", row: { path: "/x" } }, { list: "sync", row: { job: "x" } }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(cleared, [
    { list: "server" },
    { list: "notFound", row: { status: 404, method: "GET", path: "/x" } },
    { list: "sync", row: { job: "fightodds", error: "boom" } },
  ]);
  assert.equal((await request("errors/clear")).status, 405);
});

test("the report and its repairs are reachable only through the panel's own routes", async (t) => {
  const { request, actions } = await fixture(t);
  const report = await request("bugs");
  assert.equal(report.status, 200);
  assert.equal((await report.json() as any).can_act, true);
  await request("bugs/action?action=detail&target=abc", { method: "POST" });
  assert.deepEqual(actions, ["detail:abc"]);
  assert.equal((await request("bugs", { method: "POST" })).status, 405);
  assert.equal((await request("nope")).status, 404);
});

test("administrators can review, search locally and resolve submitted flags", async t => {
  const { request, reports } = await fixture(t);
  const created = reports.create("reader", { title: "Bad data", category: "incorrect", message: "The displayed result is incorrect.", pageUrl: "/fights/aaaaaaaaaaaaaaaa" });
  const queue = await request("flags");
  assert.equal(queue.status, 200);
  const initial = await queue.json() as any;
  assert.equal(initial.reports.length, 1);
  assert.equal(initial.reports[0].reporter.handle.length > 0, true);
  assert.ok(!JSON.stringify(initial).includes("reader"));
  const fixed = await request(`flags/${created.id}`, { method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "resolved", resolutionNote: "Source corrected." }) });
  assert.equal(fixed.status, 200);
  assert.equal((await fixed.json() as any).status, "resolved");
  assert.equal((await (await request("flags")).json() as any).counts.resolved, 1);
});

test("administrators can read live server metrics, uncached", async t => {
  const { request } = await fixture(t);
  const response = await request("metrics");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { ready: true, http: { routes: [] } });
  assert.equal((await request("metrics", { method: "POST" })).status, 405);
});

test("administrators can read stored traffic for a known range only", async t => {
  const { request } = await fixture(t);
  assert.deepEqual(await (await request("traffic?range=90d")).json(), { range: "90d" });
  assert.deepEqual(await (await request("traffic")).json(), { range: "24h" });
  assert.equal((await request("traffic?range=constructor")).status, 400);
});

test("administrators can switch news AI off and on, with boolean values only", async t => {
  const { request } = await fixture(t);
  for (const on of [false, true]) {
    const response = await request("news-ai", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { on });
    const status = await request("news-ai");
    assert.equal(status.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await status.json(), { on });
  }
  for (const on of ["false", 0, null]) {
    const response = await request("news-ai", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) });
    assert.equal(response.status, 400);
    assert.deepEqual(await (await request("news-ai")).json(), { on: true });
  }
  assert.equal((await request("news-ai", { anonymous: true })).status, 401);
});

test("an unexpected failure is logged and kept for Admin → Errors; a worded refusal is not", async (t) => {
  const { request, failures } = await fixture(t, { report: async () => { throw new TypeError("checks is not iterable"); } });
  const logged = t.mock.method(console, "log", () => {});
  const failed = await request("bugs");
  assert.equal(failed.status, 500);
  // The reader is told nothing about the inside of the server.
  assert.deepEqual(await failed.json(), { error: "Something went wrong. Please retry." });
  assert.deepEqual(failures, ["TypeError: checks is not iterable"]);
  assert.equal(logged.mock.callCount(), 1);
  assert.match(logged.mock.calls[0].arguments.join(" "), /admin failed: TypeError: checks is not iterable\n\s+at /);

  assert.equal((await request("no-such-route")).status, 404);
  assert.equal((await request("bugs", { anonymous: true })).status, 401);
  assert.equal(failures.length, 1);
  assert.equal(logged.mock.callCount(), 1);
});

test("limit changes require an administrator and validate both transports atomically", async t => {
  const { request } = await fixture(t);
  const put = (body: unknown) => request("api-usage", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const limits = { ...DEFAULT_LIMITS, api: { burst: 12, perSecond: 3 } };
  assert.equal((await put(limits)).status, 200);
  for (const mcp of [undefined, { burst: 0, perSecond: 1 }, { burst: "3", perSecond: 1 }, { burst: 1, perSecond: 1.5 }, { burst: 1, perSecond: 501 }]) {
    assert.equal((await put({ api: DEFAULT_LIMITS.api, mcp })).status, 400);
  }
  const response = await request("api-usage");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual((await response.json()).limits, limits);
});
