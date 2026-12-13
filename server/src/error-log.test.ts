import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ErrorLog } from "./error-log.ts";
import { isTransientUpstream } from "./sync-status.ts";

const DAY = 86_400_000;

test("failing addresses are kept by exact URL across a restart, then forgotten after a week", () => {
  const db = new DatabaseSync(":memory:");
  let clock = Date.UTC(2026, 9, 11, 12);
  const first = new ErrorLog(db, () => clock);
  first.record({ status: 500, method: "GET", path: "/favicon.svg", message: "Error: EACCES: permission denied" });
  first.record({ status: 500, method: "GET", path: "/favicon.svg" });
  first.record({ status: 404, method: "GET", path: "/fighters/ffffffffffffffff", fromSite: true });
  first.record({ status: 404, method: "GET", path: "/wp-login.php" });
  first.record({ status: 404, method: "GET", path: "/wp-login.php" });
  first.record({ status: 429, method: "GET", path: "/api/search?q=x" });
  first.record({ status: 200, method: "GET", path: "/" });
  first.flush();

  clock += 60_000;
  const second = new ErrorLog(db, () => clock);
  second.record({ status: 500, method: "GET", path: "/favicon.svg" });
  const list = second.list();
  assert.deepEqual(list.serverErrors.map(row => [row.path, row.count, row.message]), [["/favicon.svg", 3, "Error: EACCES: permission denied"]]);
  assert.equal(list.serverErrors[0].lastAt, clock);
  // A broken link on the site outranks a probe that is hit more often.
  assert.deepEqual(list.notFound.map(row => row.path), ["/fighters/ffffffffffffffff", "/wp-login.php"]);
  assert.deepEqual(list.totals, { serverErrors: 3, notFound: 3, notFoundFromSite: 1 });

  clock += 8 * DAY;
  second.compact();
  assert.equal(second.list().serverErrors.length, 0);
});

test("clearing forgets one address or a whole list; an address that fails again comes back", () => {
  const db = new DatabaseSync(":memory:");
  let clock = Date.UTC(2026, 9, 11, 12);
  const log = new ErrorLog(db, () => clock);
  const unflushed = { status: 500, method: "GET", path: "/a" };
  log.record({ ...unflushed, message: "boom" });
  log.record({ status: 503, method: "GET", path: "/b" });
  log.record({ status: 404, method: "GET", path: "/c" });
  log.record({ status: 404, method: "GET", path: "/d" });

  // A row can only be cleared from its own list, and only that row goes.
  log.clear("notFound", unflushed);
  assert.equal(log.list().serverErrors.length, 2);
  log.clear("server", unflushed);
  assert.deepEqual(log.list().serverErrors.map(row => row.path), ["/b"]);
  assert.equal(log.list().totals.serverErrors, 1);
  assert.equal(log.list().notFound.length, 2);

  log.clear("notFound");
  assert.equal(log.list().notFound.length, 0);
  assert.equal(log.list().serverErrors.length, 1, "clearing one list leaves the other");

  clock += 60_000;
  log.record(unflushed);
  const again = log.list().serverErrors.find(row => row.path === "/a")!;
  assert.deepEqual([again.count, again.firstAt, again.message], [1, clock, ""]);
});

test("an upstream that is overloaded, rate-limiting or unreachable is transient; a bad answer is not", () => {
  for (const message of [
    'Error: HTTP 502 for https://api.fightodds.io/gql: {"type":"cloudflare"}',
    "Error: HTTP 429 for https://api.fightodds.io/gql",
    'Error: HTTP 400 for https://api.fightodds.io/gql: {"errors":[{"message":"connection already closed"}]}',
    "Error: fightodds: server closed the connection unexpectedly",
    "TypeError: fetch failed",
    "TimeoutError: The operation was aborted due to timeout",
  ]) assert.ok(isTransientUpstream(new Error(message)), message);
  assert.ok(!isTransientUpstream(new Error("HTTP 404 for https://api.fightodds.io/gql")));
  assert.ok(!isTransientUpstream(new Error('fightodds: Cannot query field "x"')));
});

test("a new same-site 404 stays visible above a stale burst without losing either count", () => {
  const db = new DatabaseSync(":memory:");
  let clock = Date.UTC(2026, 11, 8);
  const log = new ErrorLog(db, () => clock);
  for (let i = 0; i < 110; i++) {
    const row = { status: 404, method: "GET", path: `/fights/${i}`, fromSite: true };
    log.record(row);
    log.record(row);
  }
  clock += DAY;
  log.record({ status: 404, method: "GET", path: "/missing", fromSite: true });
  clock += DAY;
  log.record({ status: 404, method: "GET", path: "/external" });
  const list = log.list();
  assert.equal(list.notFound[0].path, "/missing");
  assert.equal(list.totals.notFoundFromSite, 221);
  assert.equal(list.totals.notFound, 222);
  db.close();
});
