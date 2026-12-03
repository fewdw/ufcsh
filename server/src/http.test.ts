import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fetchHtml, HttpRateLimitError, parseChallenge, postJson } from "./http.ts";

for (const [name, retryAfter, delay] of [
  ["seconds", "120", 120_000],
  ["HTTP date", "Tue, 01 Jan 2030 00:02:00 GMT", 120_000],
  ["missing header", null, 300_000],
  ["invalid header", "later", 300_000],
  ["past date", "Mon, 01 Jan 2029 00:00:00 GMT", 300_000],
  ["overflow", "9".repeat(400), 300_000],
] as const) {
  test(`429 cooldown handles ${name}, blocks queued jobs and recovers`, async (t) => {
    const started = Date.parse("2030-01-01T00:00:00Z");
    let now = started;
    t.mock.method(Date, "now", () => now);
    const request = t.mock.method(globalThis, "fetch", async () => new Response("You are being rate limited", {
      status: 429, headers: retryAfter == null ? {} : { "Retry-After": retryAfter },
    }));
    const url = `https://${name.replaceAll(" ", "-")}.example/gql`;
    const results = await Promise.allSettled([postJson(url, {}), postJson(url, {}), fetchHtml(url)]);
    assert.equal(request.mock.callCount(), 1, "neither retries nor queued jobs reach the limited host");
    for (const result of results) {
      assert.equal(result.status, "rejected");
      if (result.status !== "rejected") continue;
      assert.ok(result.reason instanceof HttpRateLimitError);
      assert.equal(result.reason.retryAt, started + delay);
      assert.match(String(result.reason), /HTTP 429.*retry after.*You are being rate limited/);
    }
    now += delay - 1;
    await assert.rejects(postJson(url, {}), HttpRateLimitError);
    assert.equal(request.mock.callCount(), 1);

    request.mock.mockImplementation(async () => Response.json({ ok: true }));
    assert.deepEqual(await postJson("https://other.example/gql", {}), { ok: true }, "other hosts stay available");
    now++;
    assert.deepEqual(await postJson(url, {}), { ok: true }, "the host resumes after its cooldown");
    assert.equal(request.mock.callCount(), 3);
  });
}

test("a page's 429 also pauses JSON requests to that host", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response("Limited", { status: 429 }));
  await assert.rejects(fetchHtml("https://pages.example/board"), HttpRateLimitError);
  await assert.rejects(postJson("https://pages.example/gql", {}), HttpRateLimitError);
  assert.equal(request.mock.callCount(), 1);
});

test("transient failures other than 429 keep their existing retries", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response("Unavailable", { status: 503 }));
  request.mock.mockImplementationOnce(async () => Response.json({ ok: true }), 1);
  assert.deepEqual(await postJson("https://retry.example/gql", {}), { ok: true });
  assert.equal(request.mock.callCount(), 2);
});

test("a Cloudflare block page pauses the host for an hour with a readable error", async (t) => {
  const started = Date.parse("2030-01-01T00:00:00Z");
  let now = started;
  t.mock.method(Date, "now", () => now);
  const page = '<!DOCTYPE html><title>Attention Required! | Cloudflare</title><h1 data-translate="block_headline">Sorry, you have been blocked</h1>'
    + '<span>Cloudflare Ray ID: <strong class="font-semibold">a5c403931ebaab15</strong></span>';
  const request = t.mock.method(globalThis, "fetch", async () => new Response(page, { status: 403 }));
  const results = await Promise.allSettled([postJson("https://blocked.example/gql", {}), fetchHtml("https://blocked.example/board")]);
  assert.equal(request.mock.callCount(), 1, "no retry, and the queued page waits out the block");
  for (const result of results) {
    assert.equal(result.status, "rejected");
    if (result.status !== "rejected") continue;
    assert.ok(result.reason instanceof HttpRateLimitError);
    assert.equal(result.reason.retryAt, started + 3_600_000);
    assert.equal(result.reason.message, "HTTP 403 for https://blocked.example/gql; retry after 2030-01-01T01:00:00.000Z: Cloudflare blocked this server (Ray ID a5c403931ebaab15)");
  }
  now += 3_600_000;
  request.mock.mockImplementation(async () => Response.json({ ok: true }));
  assert.deepEqual(await postJson("https://blocked.example/gql", {}), { ok: true }, "the host is tried again after an hour");
});

test("a block that goes on doubles the wait up to a day, and a request that gets through resets it", async (t) => {
  let now = Date.parse("2030-01-01T00:00:00Z");
  t.mock.method(Date, "now", () => now);
  const page = '<h1 data-translate="block_headline">Sorry, you have been blocked</h1>';
  const request = t.mock.method(globalThis, "fetch", async () => new Response(page, { status: 403 }));
  const waits: number[] = [];
  for (let i = 0; i < 7; i++) {
    const error = await postJson("https://still-blocked.example/gql", {}).catch((err: HttpRateLimitError) => err);
    assert.ok(error instanceof HttpRateLimitError);
    waits.push((error.retryAt - now) / 3_600_000);
    now = error.retryAt;
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 24, 24]);
  assert.equal(request.mock.callCount(), 7, "one request per cooldown");
  request.mock.mockImplementationOnce(async () => Response.json({ ok: true }));
  assert.deepEqual(await postJson("https://still-blocked.example/gql", {}), { ok: true });
  const again = await postJson("https://still-blocked.example/gql", {}).catch((err: HttpRateLimitError) => err);
  assert.ok(again instanceof HttpRateLimitError);
  assert.equal(again.retryAt - now, 3_600_000);
});

test("an API's own 403 is not a block", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ errors: [{ message: "Unknown query" }] }, { status: 403 }));
  await assert.rejects(postJson("https://api-403.example/gql", {}), /HTTP 403 for https:\/\/api-403\.example\/gql: \{"errors"/);
  await assert.rejects(postJson("https://api-403.example/gql", {}), /Unknown query/);
  assert.equal(request.mock.callCount(), 4, "each try reaches the host, with its retry");
});

// Invented pages: neither copies a real site's.
const UNKNOWN_CHECK = '<title>Checking your browser</title><script nonce="abc">/* unknown */</script><noscript>This site requires JavaScript.</noscript>';
const KNOWN_CHECK = `<p>Checking your browser</p><script>nonce="abc"; new Array(1+1).join('0')</script>`;
/** A response read at `url`, as after redirects. */
const from = (url: string, body: string, status = 200) => Object.defineProperty(new Response(body, { status }), "url", { value: url });

test("a browser check we don't know is a refusal by the host asked for: one request, nothing sent, one try an hour, reset by a real page", async (t) => {
  const started = Date.parse("2030-01-01T00:00:00Z");
  let now = started;
  t.mock.method(Date, "now", () => now);
  const request = t.mock.method(globalThis, "fetch", async (input: string | URL | Request, _init?: RequestInit) =>
    from(String(input).replace("http://check", "https://www.check"), UNKNOWN_CHECK));
  const results = await Promise.allSettled([1, 2, 3].map(id => fetchHtml(`http://check.example/fight/${id}`)));
  assert.equal(request.mock.callCount(), 1, "no retry, and queued pages fail at once");
  for (const result of results) {
    assert.ok(result.status === "rejected" && result.reason instanceof HttpRateLimitError);
    assert.deepEqual(result.reason.blocked, { host: "check.example", since: started }, "the host asked for, not the one it redirects to");
    assert.equal(result.reason.message, "HTTP 200 for http://check.example/fight/1; retry after 2030-01-01T01:00:00.000Z: the site asks for a browser check that this server doesn't pass");
  }
  const waits: number[] = [];
  for (let i = 0; i < 6; i++) {
    now += 3_600_000;
    const error = await fetchHtml("http://check.example/events").catch((err: HttpRateLimitError) => err);
    assert.ok(error instanceof HttpRateLimitError);
    assert.deepEqual(error.blocked, { host: "check.example", since: started }, "one run of refusals");
    waits.push((error.retryAt - now) / 3_600_000);
  }
  assert.deepEqual(waits, [1, 1, 1, 1, 1, 1], "a check never stretches past an hour, as a firewall block does");
  assert.equal(request.mock.callCount(), 7, "one request per cooldown");
  assert.ok(request.mock.calls.every(call => call.arguments[1]?.method === undefined), "nothing is ever submitted");

  now += 3_600_000;
  request.mock.mockImplementationOnce(async () => new Response("Unavailable", { status: 503 }));
  await assert.rejects(fetchHtml("http://check.example/events", { retries: 0 }), /HTTP 503/);
  request.mock.mockImplementationOnce(async () => new Response("<h1>Events</h1>"));
  assert.equal(await fetchHtml("http://check.example/events"), "<h1>Events</h1>");
  const again = await fetchHtml("http://check.example/events").catch((err: HttpRateLimitError) => err);
  assert.ok(again instanceof HttpRateLimitError);
  assert.deepEqual([again.retryAt - now, again.blocked?.since], [3_600_000, now], "a new run starts at an hour");
});

test("a browser check that names no nonce is a refusal too, never a page; an article that mentions one is a page", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response("<h1>Checking your browser…</h1><p>This site requires JavaScript.</p>"));
  await assert.rejects(fetchHtml("https://no-nonce.example/"), HttpRateLimitError);
  assert.equal(request.mock.callCount(), 1);
  request.mock.mockImplementation(async () => new Response("<p>Checking your browser is up to date</p>"));
  assert.match(await fetchHtml("https://article.example/"), /up to date/);
});

test("a known check still standing after three answers is a refusal, not retried", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, _init?: RequestInit) => new Response(KNOWN_CHECK));
  const error = await fetchHtml("https://not-passed.example/").catch((err: HttpRateLimitError) => err);
  assert.ok(error instanceof HttpRateLimitError);
  assert.equal(error.blocked?.host, "not-passed.example");
  await assert.rejects(fetchHtml("https://not-passed.example/"), HttpRateLimitError);
  assert.deepEqual(request.mock.calls.map(call => call.arguments[1]?.method ?? "GET"), ["GET", "POST", "GET", "POST", "GET", "POST"], "once through, as before");
});

test("a Cloudflare block after a redirect is kept under the host asked for", async (t) => {
  t.mock.method(globalThis, "fetch", async () => from("https://www.moved.example/", '<h1 data-translate="block_headline"></h1>', 403));
  const error = await fetchHtml("https://moved.example/").catch((err: HttpRateLimitError) => err);
  assert.ok(error instanceof HttpRateLimitError);
  assert.equal(error.blocked?.host, "moved.example");
});

// Invented, in the shape UFCStats' check took in November 2026: the target
// written out and the answer posted to a path the script names.
const challengePage = (nonce: string, target: string) => `<p>Checking your browser…</p><noscript>This site requires JavaScript.</noscript>
<script>var nonce="${nonce}",
    target="${target}";
var xhr=new XMLHttpRequest();xhr.open('POST',"/__pass",true);xhr.send('nonce='+encodeURIComponent(nonce)+'&n='+n);</script>`;

test("both check formats are read; anything else, or a target too long to meet, is not", () => {
  assert.deepEqual(parseChallenge(challengePage("ab12", "00")), { nonce: "ab12", target: "00", path: "/__pass" });
  assert.deepEqual(parseChallenge(KNOWN_CHECK), { nonce: "abc", target: "0", path: "/__c" });
  assert.equal(parseChallenge(UNKNOWN_CHECK), null);
  assert.equal(parseChallenge(challengePage("ab12", "")), null);
  assert.equal(parseChallenge(challengePage("ab12", "000000")), null);
});

test("a check passed after a redirect is answered, and the page asked again, where the site redirected", async (t) => {
  const pass = "_pass=ok";
  const request = t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const cookie = new Headers(init?.headers).get("Cookie");
    if (init?.method === "POST") {
      const [, nonce, n] = /nonce=([^&]+)&n=(\d+)/.exec(String(init.body)) ?? [];
      const solved = createHash("sha256").update(`${nonce}:${n}`).digest("hex").startsWith("00");
      return new Response(null, { status: solved ? 204 : 403, headers: solved ? { "Set-Cookie": `${pass}; Path=/` } : {} });
    }
    // Fetch drops cookies on a redirect to another origin, so the bare
    // address only ever sees the check.
    if (url.startsWith("http://pow.example")) return from(url.replace("http://pow", "https://www.pow"), challengePage("n0nce", "00"));
    return from(url, cookie === pass ? "<h1>Events</h1>" : challengePage("n0nce", "00"));
  });
  assert.equal(await fetchHtml("http://pow.example/events"), "<h1>Events</h1>");
  assert.deepEqual(request.mock.calls.map(call => `${call.arguments[1]?.method ?? "GET"} ${String(call.arguments[0])}`),
    ["GET http://pow.example/events", "POST https://www.pow.example/__pass", "GET https://www.pow.example/events"]);
});
