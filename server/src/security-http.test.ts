import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("HTTP security holds across alternate page paths and arbitrary resource URLs", async t => {
  // This test needs no archive or credentials, including when CI sets DB_INIT=0.
  const data = await mkdtemp(path.join(tmpdir(), "ufcsh-security-"));
  process.env.DATA_DIR = data;
  process.env.DB_INIT = "1";
  process.env.NO_SYNC = "1";
  process.env.NODE_ENV = "production";
  process.env.API_WORKERS = "0";
  process.env.METRICS_PORT = "0";
  process.env.HOST = "127.0.0.1";
  process.env.ADMIN_TOKEN = "security-test-only";
  const { startApi } = await import("./api.ts");
  const { db, setMeta } = await import("./db.ts");
  setMeta("public_api_limits", JSON.stringify({ api: { burst: 2, perSecond: 1 }, mcp: { burst: 60, perSecond: 5 } }));
  const server = startApi(0);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
    await rm(data, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const request = (pathname: string, init?: RequestInit) => fetch(base + pathname, {
    ...init, signal: AbortSignal.timeout(10_000),
  });
  // Alive at once, whether or not it is ready yet. (That it is not ready until
  // the build is compressed is shown below by what a ready release serves: a
  // 503 asserted here would race the compression on a fast machine.)
  assert.equal((await request("/healthz")).status, 200);

  await t.test("only shared answers are held at the edge; anything else is kept nowhere", async () => {
    const page = await request("/");
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-cache");
    assert.match(page.headers.get("cloudflare-cdn-cache-control") ?? "", /^public, max-age=60,/);
    // Only a document that states nothing that changes may be served a day stale.
    const staleFor = async (pathname: string) => /stale-while-revalidate=(\d+)/.exec((await request(pathname)).headers.get("cloudflare-cdn-cache-control") ?? "")?.[1];
    assert.equal(await staleFor("/"), "86400");
    assert.equal(await staleFor("/rankings"), "86400");
    assert.equal(await staleFor("/profiles/someone"), "600");
    for (const pathname of ["/missing-page", "/api/fighters/ffffffffffffffff", "/api/status", "/api/admin/bugs", "/api/profiles/mine",
      "/api/fights/ffffffffffffffff/scores/mine", "/api/fights/ffffffffffffffff/predictions/mine", "/healthz"]) {
      const response = await request(pathname);
      assert.equal(response.headers.get("cloudflare-cdn-cache-control"), null, pathname);
      assert.match(response.headers.get("cache-control") ?? "", /no-store|no-cache/, pathname);
    }
  });

  await t.test("the public guide, per-address budgets and browser access stay separate from admin routes", async () => {
    for (const path of ["/api", "/api/"]) {
      const guide = await request(path);
      assert.equal(guide.status, 200);
      assert.match(guide.headers.get("content-type")!, /text\/html/);
      assert.match(await guide.text(), /UFC API/);
    }
    const preflight = await request("/api/v1/events", { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-methods")!, /GET/);
    assert.equal((await request("/api/v1/events", { method: "POST" })).status, 405);
    const catalog = await request("/api/v1");
    assert.deepEqual((await catalog.json())["x-rate-limit"], { burst: 2, perSecond: 1 });
    assert.equal((await request("/api/v1/admin/api-usage")).status, 404);
    const denied = await request("/api/v1/events");
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get("access-control-allow-origin"), "*");
    assert.equal(denied.headers.get("retry-after"), "1");
    assert.equal((await request("/api/events")).status, 200);
    const admin = await request("/api/admin/api-usage");
    assert.ok([401, 503].includes(admin.status));
    assert.equal(admin.headers.get("access-control-allow-origin"), null);
  });

  await t.test("MCP answers both protocol eras, reads no credentials and exposes only public data", async () => {
    const post = (message: unknown, headers: Record<string, string> = {}) => request("/mcp", {
      method: "POST", body: typeof message === "string" ? message : JSON.stringify(message), headers: { "Content-Type": "application/json", ...headers },
    });
    const opened = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get("mcp-session-id"), null);
    assert.equal(opened.headers.get("access-control-allow-origin"), "*");
    assert.match(opened.headers.get("cache-control") ?? "", /no-store/);
    assert.equal((await opened.json()).result.serverInfo.name, "ufc.sh");
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);

    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const modern = { "MCP-Protocol-Version": "2026-07-28" };
    const tools = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: meta } }, { ...modern, "Mcp-Method": "tools/list" });
    const listed = (await tools.json()).result;
    assert.equal(listed.resultType, "complete");
    assert.ok(listed.tools.length >= 16);
    const called = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_events", arguments: {}, _meta: meta } }, { ...modern, "Mcp-Method": "tools/call", "Mcp-Name": "get_events" });
    assert.equal((await called.json()).result.isError, false);
    assert.equal((await post({ jsonrpc: "2.0", id: 4, method: "tools/list", params: { _meta: meta } }, modern)).status, 400);

    assert.equal((await request("/mcp")).status, 405);
    assert.equal((await request("/mcp", { method: "DELETE" })).status, 405);
    const preflight = await request("/mcp", { method: "OPTIONS", headers: { Origin: "https://agent.example", "Access-Control-Request-Method": "POST" } });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /Mcp-Method/);
    assert.equal((await post({ jsonrpc: "2.0", id: 5, method: "ping" }, { Origin: "null" })).status, 403);
    assert.equal((await post("{not json")).status, 400);
    assert.equal((await post("x".repeat(70_000))).status, 413);
    assert.equal((await request("/mcp", { method: "OPTIONS", headers: { Origin: "null" } })).status, 403);

    let throttled: Response | undefined;
    for (let i = 0; i < 80 && !throttled; i++) {
      const response = await post({ jsonrpc: "2.0", id: 6, method: "ping" });
      if (response.status === 429) throttled = response;
    }
    assert.ok(throttled, "a burst past the limit is refused");
    assert.equal(throttled.headers.get("access-control-allow-origin"), "*");
    assert.equal(throttled.headers.get("retry-after"), "1");
    assert.match(throttled.headers.get("access-control-expose-headers") ?? "", /Retry-After/);
  });

  await t.test("framing protection covers the SPA, alternate admin spellings and errors", async () => {
    // A SPA can navigate to admin without another document response. Its router
    // also accepts case-insensitive and percent-encoded versions of /admin.
    for (const pathname of ["/", "/index.html", "/admin", "/ADMIN", "/%61dmin", "/admin/bugs", "/missing-page", "/.env"]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await request(pathname, { method });
        assert.equal(response.headers.get("X-Frame-Options"), "DENY", `${method} ${pathname}`);
        assert.match(response.headers.get("Content-Security-Policy") ?? "", /(?:^|;\s*)frame-ancestors 'none'(?:;|$)/, `${method} ${pathname}`);
        await response.arrayBuffer();
      }
    }
    const denied = await request("/api/metrics");
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get("X-Frame-Options"), "DENY");
    await denied.arrayBuffer();
  });

  await t.test("a release is not ready until its build is compressed, so the first answer is already Brotli", async () => {
    // Nothing here waits for the compression itself: only for /readyz, as the proxy does.
    for (let waited = 0; (await request("/readyz")).status !== 200; waited += 50) {
      assert.ok(waited < 60_000, "the release became ready");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const page = await (await request("/")).text();
    const scripts = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map(match => match[1]);
    assert.ok(scripts.length > 5);
    let brotli = 0;
    for (const script of scripts) {
      const response = await request(script, { headers: { "Accept-Encoding": "br, gzip" } });
      assert.equal(response.status, 200, script);
      // Files of a kilobyte or less are sent as they are.
      if (response.headers.get("content-encoding") === "br") brotli++;
      else assert.ok((await response.arrayBuffer()).byteLength <= 1024, `${script} was not Brotli`);
    }
    assert.ok(brotli > 5);
  });

  await t.test("search engines may read every page; SEO-product crawlers are asked to stay out", async () => {
    const robots = await (await request("/robots.txt")).text();
    const groups = robots.trim().split("\n\n").map(group => group.split("\n"));
    assert.deepEqual(groups[0], ["User-agent: *", "Allow: /", "Disallow: /admin"]);
    assert.equal(groups[1].at(-1), "Disallow: /");
    const refused = groups[1].slice(0, -1).map(line => line.replace("User-agent: ", ""));
    assert.ok(refused.includes("AhrefsBot") && refused.includes("SemrushBot"));
    // Everyone a reader can arrive from, or ask through, stays welcome.
    for (const welcome of ["Googlebot", "bingbot", "DuckDuckBot", "Applebot", "GPTBot", "ClaudeBot", "PerplexityBot", "facebookexternalhit", "SeznamBot", "PetalBot"]) {
      assert.ok(!refused.some(name => name.toLowerCase() === welcome.toLowerCase()), welcome);
    }
    assert.match(groups[2].join("\n"), /^Sitemap: https?:\/\/\S+\/sitemap\.xml$/);
  });

  await t.test("an address that names a host or cannot be read is refused, never served or failed", async () => {
    // A request names a path. "//example.com/api/events" once read as
    // /api/events on another host, and "//[" as a server error.
    assert.equal((await request("/api/events")).status, 200);
    for (const pathname of ["//example.com/api/events", "//[", "/fights/100%", "/fighters/%E0%A4%A"]) {
      const response = await request(pathname);
      assert.equal(response.status, 404, pathname);
      assert.equal(response.headers.get("X-Frame-Options"), "DENY", pathname);
      await response.arrayBuffer();
    }
    // Only a raw client can send a target that is no address at all.
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(address.port, "127.0.0.1", () => socket.write("GET http://[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"));
      let text = "";
      socket.setEncoding("utf8").on("data", chunk => { text += chunk; }).on("end", () => resolve(text)).on("error", reject);
      socket.setTimeout(10_000, () => socket.destroy(new Error("no answer")));
    });
    assert.match(answer, /^HTTP\/1\.1 400 /);
  });

  await t.test("unknown IDs and slugs cannot create permanent per-URL metrics entries", async () => {
    // POST is rejected before query execution or the public-read rate limiter,
    // but still reaches the response-finish metrics callback.
    for (let i = 0; i < 24; i++) {
      const id = i.toString(16).padStart(16, "0");
      for (const pathname of [`/api/judges/probe-${i}`, `/api/venues/probe-${i}`,
        `/api/fighters/${id}/stats`, `/api/fights/potential-probe-${i}`]) {
        const response = await request(pathname, { method: "POST" });
        assert.equal(response.status, 405);
        await response.arrayBuffer();
      }
    }
    const response = await request("/api/metrics", { headers: { Authorization: "Bearer security-test-only" } });
    assert.equal(response.status, 200);
    const { routes } = await response.json() as { routes: Record<string, { count: number }> };
    assert.ok(Object.keys(routes).every(key => !key.includes("/")), "metrics retain fixed route groups, never raw URLs");
    for (const group of ["officials", "venues", "fighter_stats", "api_other"]) {
      assert.equal(routes[group]?.count, 24, group);
    }
  });
});
