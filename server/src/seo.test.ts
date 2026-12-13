import test from "node:test";
import assert from "node:assert/strict";
import { fixedDocument, injectPageSeo, pageRedirect, pageSeo } from "./seo.ts";
import { db } from "./db.ts";

test("unknown routes and unknown records answer 404 and ask not to be indexed", () => {
  for (const path of ["/nope", "/graphic", "/fighters/0000000000000000", "/fights/zzz", "/judges/no-one", "/venues/nowhere", "/events/a/b"]) {
    const seo = pageSeo(path);
    assert.equal(seo.status, 404, path);
    assert.equal(seo.noindex, true, path);
  }
});

test("an address with a stray percent sign is not found rather than a failure", () => {
  for (const path of ["/fights/100%", "/fighters/%E0%A4%A", "/profiles/%", "/judges/%zz"]) {
    const seo = pageSeo(path);
    assert.equal(seo.status, 404, path);
    assert.equal(seo.noindex, true, path);
  }
});

test("only documents that state no changing fact are the ones kept longest at the edge", () => {
  for (const path of ["/", "/index.html", "/rankings", "/stats", "/news", "/info"]) assert.ok(fixedDocument(path), path);
  // A record, a result, a card: what a link preview would show as it stands.
  for (const path of ["/fighters/07f72a2a7591b409", "/fights/588347615984ec29", "/events/110404b505fb562c", "/judges/sal-d-amato",
    "/venues/t-mobile-arena", "/profiles/someone", "/constructor", "/toString"]) assert.ok(!fixedDocument(path), path);
});

test("known routes answer 200 with a canonical address and share image", () => {
  const fight = db.prepare("SELECT id FROM fights LIMIT 1").get() as { id: string } | undefined;
  for (const path of ["/", "/rankings", "/stats", "/officials", "/venues", "/info", ...(fight ? [`/fights/${fight.id}`] : [])]) {
    const seo = pageSeo(path);
    assert.equal(seo.status, 200, path);
    assert.ok(seo.canonical.startsWith("http"), path);
    assert.ok(seo.image, path);
  }
});

test("page metadata is escaped and the preview becomes a large image", () => {
  const html = `<html><head><title>x</title><meta name="description" content="x" /><meta name="twitter:card" content="summary" /><link rel="canonical" href="x" /></head><body><noscript>old</noscript></body></html>`;
  const out = injectPageSeo(html, "/x", {
    title: `A "quoted" <title>`, description: "d", canonical: "https://ufc.sh/x", type: "website", status: 200,
    image: "https://ufc.sh/og.jpg", summary: "<p>hi</p>",
  });
  assert.match(out, /<title>A &quot;quoted&quot; &lt;title&gt;<\/title>/);
  assert.match(out, /twitter:card" content="summary_large_image"/);
  assert.match(out, /og:image" content="https:\/\/ufc.sh\/og.jpg"/);
  assert.match(out, /<noscript><p>hi<\/p>/);
});

test("the home page names the card it opens, and only a card id", () => {
  const html = `<!doctype html>\n<html lang="en"><head><title>x</title><link rel="canonical" href="x" /></head></html>`;
  const page = { title: "t", description: "d", canonical: "https://ufc.sh/", type: "website" as const, status: 200 };
  assert.match(injectPageSeo(html, "/", { ...page, landing: "0123456789abcdef" }), /<html lang="en" data-landing="0123456789abcdef">/);
  assert.doesNotMatch(injectPageSeo(html, "/", { ...page, landing: `"><script>` }), /data-landing/);
  assert.doesNotMatch(injectPageSeo(html, "/", page), /data-landing/);
});

test("stream overlays load for a streaming tool but are never indexed", () => {
  for (const path of ["/overlay", "/overlay/7a2c841693b54dd7"]) {
    const seo = pageSeo(path);
    assert.equal(seo.status ?? 200, 200, path);
    assert.equal(seo.noindex, true, path);
  }
  assert.equal(pageSeo("/overlay/not-a-fight").status, 404);
});

test("a fighter or bout written by name, or an id with junk pasted after it, redirects to its page", () => {
  const slug = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  // The latest meeting of two fighters whose names no one else's read as.
  const slugs = new Map<string, number>();
  for (const { name } of db.prepare("SELECT name FROM fighters").all() as { name: string }[]) slugs.set(slug(name), (slugs.get(slug(name)) ?? 0) + 1);
  const fight = (db.prepare(`SELECT f.id, a.id AS a, a.name AS a_name, b.name AS b_name FROM fights f
    JOIN fighters a ON a.id = f.f1_id JOIN fighters b ON b.id = f.f2_id JOIN events e ON e.id = f.event_id
    WHERE NOT EXISTS (SELECT 1 FROM fights g JOIN events ge ON ge.id = g.event_id
      WHERE ((g.f1_id = f.f1_id AND g.f2_id = f.f2_id) OR (g.f1_id = f.f2_id AND g.f2_id = f.f1_id)) AND ge.date > e.date)
    ORDER BY e.date DESC LIMIT 500`).all() as { id: string; a: string; a_name: string; b_name: string }[])
    .find(row => slugs.get(slug(row.a_name)) === 1 && slugs.get(slug(row.b_name)) === 1);
  if (!fight) return;
  assert.equal(pageRedirect(`/fighters/${slug(fight.a_name)}`), `/fighters/${fight.a}`);
  assert.equal(pageRedirect(`/fights/${slug(fight.b_name)}-vs-${slug(fight.a_name)}`), `/fights/${fight.id}`);
  assert.equal(pageRedirect(`/fights/${fight.id}&gsessionid=abc`), `/fights/${fight.id}`);
  const seo = pageSeo(`/fighters/${slug(fight.a_name)}`);
  assert.equal(seo.status, 301);
  assert.equal(seo.redirect, `/fighters/${fight.a}`);
  assert.equal(pageRedirect("/events"), "/");
  assert.equal(pageRedirect("/contact"), "/info");
  for (const path of ["/fighters/no-one-by-this-name", "/fights/no-one-vs-nobody", "/fights/0000000000000000&x", "/nope"]) {
    assert.equal(pageRedirect(path), null, path);
  }
});

test("the public summary hint follows the bout result, even before its whole card is complete", () => {
  const fight = db.prepare("SELECT id FROM fights LIMIT 1").get() as { id: string } | undefined;
  if (!fight) return;
  const render = () => injectPageSeo('<html lang="en"><head></head></html>', `/fights/${fight.id}`);
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE events SET complete = 0 WHERE id = (SELECT event_id FROM fights WHERE id = ?)").run(fight.id);
    db.prepare("UPDATE fights SET f1_outcome = NULL, f2_outcome = NULL WHERE id = ?").run(fight.id);
    assert.doesNotMatch(render(), /data-finished-fight/);
    db.prepare("UPDATE fights SET f1_outcome = 'draw', f2_outcome = 'draw' WHERE id = ?").run(fight.id);
    assert.match(render(), /data-finished-fight/);
  } finally { db.exec("ROLLBACK"); }
});
