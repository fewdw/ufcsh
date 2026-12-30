import assert from "node:assert/strict";
import test from "node:test";
import { athleteSlug, parseAthleteDivision, parseAthleteImages, parseAthleteStatus, parseCardRounds, parseEventFeedId, parseFeedSegments, parseFightIds, parseNewestAthletes, parseRankingsHtml, parseSearchAthlete, scrapeAthleteStatus, scrapeEventCard, scrapeFighterImages } from "./ufccom.ts";

const MEDIA_LABELS = [
  "Men's Pound-for-Pound",
  "Peso mosca",
  "Poids coq",
  "Featherweight",
  "Ligero",
  "Poids mi-moyen",
  "Peso medio",
  "Poids mi-lourd",
  "De peso pesado",
  "Women's Pound-for-Pound",
  "Peso de la mujer",
  "Poids mouche féminin",
  "Gallo de las mujeres",
];

const MEDIA_DIVISIONS = [
  "Men's Pound-for-Pound",
  "Flyweight",
  "Bantamweight",
  "Featherweight",
  "Lightweight",
  "Welterweight",
  "Middleweight",
  "Light Heavyweight",
  "Heavyweight",
  "Women's Pound-for-Pound",
  "Women's Strawweight",
  "Women's Flyweight",
  "Women's Bantamweight",
];

const META_DIVISIONS = [
  "Flyweight",
  "Bantamweight",
  "Featherweight",
  "Lightweight",
  "Welterweight",
  "Middleweight",
  "Light Heavyweight",
  "Heavyweight",
  "Women's Strawweight",
  "Women's Flyweight",
  "Women's Bantamweight",
];

function group(label: string, index: number, meta: boolean, rankChange = "", ranks = Array.from({ length: 15 }, (_, i) => i + 1)): string {
  const prefix = meta ? "meta-weight-class" : "weight-class";
  const rows = ranks.map((rank, i) => {
    return `<tr>
      <td class="views-field-${prefix}-rank">${rank}</td>
      <td class="views-field-title">Fighter ${index}-${i + 1}</td>
      <td class="views-field-${prefix}-rank-change">${rank === 1 ? rankChange : ""}</td>
    </tr>`;
  }).join("");
  return `
    <div class="view-grouping">
      <div class="view-grouping-header">${label}</div>
      <div class="rankings--athlete--champion"><h5>Champion ${index}</h5></div>
      <table><tbody>${rows}</tbody></table>
    </div>`;
}

function page(mediaLabels = MEDIA_LABELS, metaLabels = META_DIVISIONS, middleweight?: number[]): string {
  const increase = '<span class="athlete-rankings--rank-change athlete-rankings--rank-increase">Up</span> 2';
  return `
    <div class="view-display-id-block_1">
      ${mediaLabels.map((label, i) => group(label, i, false, "", i === 6 && middleweight ? middleweight : undefined)).join("")}
    </div>
    <div class="view-display-id-meta_rankings">
      ${metaLabels.map((label, i) => group(label, i, true, i === 10 ? increase : "")).join("")}
    </div>`;
}

test("parses and separates complete Media and Meta ranking views", () => {
  const rankings = parseRankingsHtml(page());

  assert.deepEqual(rankings.media.map((division) => division.division), MEDIA_DIVISIONS);
  assert.deepEqual(rankings.meta.map((division) => division.division), META_DIVISIONS);
  assert.equal(rankings.media.length, 13);
  assert.equal(rankings.meta.length, 11);
  assert.equal(rankings.media[0].entries.length, 15);
  assert.equal(rankings.media[1].entries.length, 16);
  assert.equal(rankings.meta[0].entries.length, 16);
  assert.equal(rankings.meta[10].entries[1].rankChange, "+2");
  assert.equal(rankings.meta[8].weightLimit, "115 lbs");
});

test("uses each view's stable division order for completely unknown languages", () => {
  const unknownMedia = MEDIA_DIVISIONS.map((_, i) => `Unknown media label ${i}`);
  const unknownMeta = META_DIVISIONS.map((_, i) => `Unknown meta label ${i}`);
  const rankings = parseRankingsHtml(page(unknownMedia, unknownMeta));

  assert.deepEqual(rankings.media.map((division) => division.division), MEDIA_DIVISIONS);
  assert.deepEqual(rankings.meta.map((division) => division.division), META_DIVISIONS);
});

test("rejects a partial ranking view instead of returning inaccurate data", () => {
  assert.throws(
    () => parseRankingsHtml(page(MEDIA_LABELS.slice(0, 12))),
    /media rankings divisions invalid/,
  );
});

test("accepts a tie the UFC publishes and rejects a list caught mid-update", () => {
  const tie = [...Array.from({ length: 15 }, (_, i) => i + 1), 15];
  assert.equal(parseRankingsHtml(page(MEDIA_LABELS, META_DIVISIONS, tie)).media[6].entries.length, 17);
  const shared = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 13, 14, 15];
  assert.equal(parseRankingsHtml(page(MEDIA_LABELS, META_DIVISIONS, shared)).media[6].entries.at(-1)?.rank, "15");
  assert.throws(() => parseRankingsHtml(page(MEDIA_LABELS, META_DIVISIONS, tie.slice(0, 14))), /Middleweight rankings invalid/);
  assert.throws(() => parseRankingsHtml(page(MEDIA_LABELS, META_DIVISIONS, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 15])), /Middleweight rankings invalid/);
  // One place the UFC leaves empty after removing a fighter.
  const vacant = Array.from({ length: 14 }, (_, i) => i + 2);
  assert.deepEqual(parseRankingsHtml(page(MEDIA_LABELS, META_DIVISIONS, vacant)).media[6].entries.slice(1).map((entry) => entry.rank), vacant.map(String));
  assert.throws(() => parseRankingsHtml(page(MEDIA_LABELS, META_DIVISIONS, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 14])), /Middleweight rankings invalid/);
});

// ---------------------------------------------------------------------------
// Athlete pictures

const athletePage = ({ og, fullBody, extra = "" }: { og?: string; fullBody?: string; extra?: string }) => `
<html><head>
  ${og ? `<meta property="og:image" content="${og}" />` : ""}
</head><body>
  <div class="hero-profile">
    ${fullBody ? `<img src="${fullBody}">` : ""}
  </div>
  <div class="athlete-results">
    <img src="https://ufc.com/images/styles/event_results_athlete_headshot/s3/2025-10/OPPONENT_ONE_10-25.png?itok=aaa">
    <img src="https://ufc.com/images/styles/event_results_athlete_headshot/s3/2025-10/OPPONENT_TWO_10-25.png?itok=bbb">
  </div>
  ${extra}
</body></html>`;

test("takes the bio hero as the full body and never an opponent's headshot", () => {
  const images = parseAthleteImages(athletePage({
    og: "https://ufc.com/images/styles/teaser/s3/2025-10/ABDELWAHAB_HAMDY_10-25.png?itok=xyz",
    fullBody: "https://ufc.com/images/styles/athlete_bio_full_body/s3/2025-10/ABDELWAHAB_HAMDY_L_10-25.png?itok=O14",
  }));

  assert.equal(images.headshot, "https://ufc.com/images/styles/teaser/s3/2025-10/ABDELWAHAB_HAMDY_10-25.png?itok=xyz");
  assert.equal(images.fullBody, "https://ufc.com/images/styles/athlete_bio_full_body/s3/2025-10/ABDELWAHAB_HAMDY_L_10-25.png?itok=O14");
});

test("a fighter with no full-body art still yields a headshot", () => {
  const images = parseAthleteImages(athletePage({ og: "https://ufc.com/images/styles/teaser/s3/LIDDELL_CHUCK.png" }));
  assert.equal(images.headshot, "https://ufc.com/images/styles/teaser/s3/LIDDELL_CHUCK.png");
  assert.equal(images.fullBody, null);
});

test("reads the hero wrapper when the full-body image style is renamed", () => {
  const images = parseAthleteImages(
    `<html><body>
       <div class="hero-profile__image-wrap"><img src="/images/styles/whatever_new/s3/POGUES_JAMAL_L.png" class="hero-profile__image"></div>
       <div class="athlete-results"><img src="https://ufc.com/images/styles/event_results_athlete_headshot/s3/OPPONENT.png"></div>
     </body></html>`,
  );
  assert.equal(images.fullBody, "https://www.ufc.com/images/styles/whatever_new/s3/POGUES_JAMAL_L.png");
});

test("treats the roster placeholder as no picture, and never borrows an opponent's face", () => {
  const images = parseAthleteImages(athletePage({ og: "/themes/custom/ufc/assets/img/no-profile-image.png" }));
  assert.equal(images.headshot, null);
  assert.equal(images.fullBody, null);
});

test("refuses the shadow figure ufc.com stands in for an unphotographed athlete", () => {
  // Served through the very image style the real cut-outs use, so only the file
  // name gives it away. Left in, the fighter stands as a grey outline in the
  // matchup beside an empty round avatar, and no later pass ever corrects it.
  const images = parseAthleteImages(athletePage({
    fullBody: "https://ufc.com/images/styles/athlete_bio_full_body/s3/image/fighter_images/SHADOW_Fighter_fullLength_RED.png?itok=DfVddCfn",
  }));
  assert.equal(images.headshot, null);
  assert.equal(images.fullBody, null);
});

test("refuses the roster stand-ins whatever case ufc.com spells them in", () => {
  for (const placeholder of [
    "https://ufc.com/images/2019-04/SILHOUETTE.png?VersionId=gr9Cvr32",
    "https://www.ufc.com/themes/custom/ufc/assets/img/silhouette-headshot-female.png",
    "https://ufc.com/images/styles/teaser/s3/image/fighter_images/Shadow/UFCWomen_Headshot.png?itok=zreVzeAW",
    "/themes/custom/ufc/assets/img/no-profile-image.png",
  ]) {
    assert.equal(parseAthleteImages(athletePage({ og: placeholder })).headshot, null, placeholder);
  }
});

test("keeps a real picture whose name merely looks like a stand-in", () => {
  const images = parseAthleteImages(athletePage({
    og: "https://ufc.com/images/2026-09/SHADOWY_JONES_09-05.png",
  }));
  assert.equal(images.headshot, "https://ufc.com/images/2026-09/SHADOWY_JONES_09-05.png");
});

test("an athlete page with no pictures reports none rather than throwing", () => {
  assert.deepEqual(parseAthleteImages("<html><body><p>Not found</p></body></html>"), {
    headshot: null,
    fullBody: null,
  });
});

test("a search hit is followed to the athlete page that holds the full body", () => {
  const hit = parseSearchAthlete(`
    <div class="solr-athlete-card">
      <a href="/athlete/petr-yan"><img src="/images/styles/teaser/s3/YAN_PETR.png"></a>
    </div>`);
  assert.equal(hit.href, "https://www.ufc.com/athlete/petr-yan");
  assert.equal(hit.img, "https://www.ufc.com/images/styles/teaser/s3/YAN_PETR.png");
});

test("slugs a name the way ufc.com spells its athlete URLs", () => {
  assert.equal(athleteSlug("José Aldo"), "jose-aldo");
  assert.equal(athleteSlug("Yair Rodríguez"), "yair-rodriguez");
  assert.equal(athleteSlug("Khalil Rountree Jr."), "khalil-rountree-jr");
});

test("continues searching for a full body when the direct page only has a headshot", async () => {
  const visited: string[] = [];
  const images = await scrapeFighterImages("Test Fighter", async (url) => {
    visited.push(url);
    if (url.includes("/search?")) return '<div class="solr-athlete-card"><a href="/athlete/test-fighter-correct"><h2>Test Fighter</h2><img src="/images/HEAD.png"></a></div>';
    if (url.endsWith("-correct")) return athletePage({ fullBody: "/images/styles/athlete_bio_full_body/s3/FIGHTER_L.png" });
    return athletePage({ og: "/images/HEAD.png" });
  });
  assert.equal(visited.length, 3);
  assert.equal(images.headshot, "https://www.ufc.com/images/HEAD.png");
  assert.equal(images.fullBody, "https://www.ufc.com/images/styles/athlete_bio_full_body/s3/FIGHTER_L.png");
});

test("retains the direct headshot if the full-body search fails", async () => {
  const images = await scrapeFighterImages("Test Fighter", async (url) => {
    if (url.includes("/search?")) throw new Error("unavailable");
    return athletePage({ og: "/images/HEAD.png" });
  });
  assert.deepEqual(images, { headshot: "https://www.ufc.com/images/HEAD.png", fullBody: null });
});

test("search ignores unrelated athletes and finds the matching name beyond the first card", () => {
  const html = '<div class="solr-athlete-card"><a href="/athlete/other"><h2>Other Fighter</h2></a></div>' +
    '<div class="solr-athlete-card"><a href="/athlete/correct"><h2>José Aldo</h2><img src="/images/ALDO.png"></a></div>';
  assert.equal(parseSearchAthlete(html, "Jose Aldo").href, "https://www.ufc.com/athlete/correct");
  assert.deepEqual(parseSearchAthlete(html, "Missing Fighter"), { href: null, img: null });
});

test("a search hit under a longer first name is taken only when it is the one such card", () => {
  const card = (title: string, slug: string) => `<div class="solr-athlete-card"><h2>${title}</h2><a href="/athlete/${slug}"><img src="/images/${slug}.png"></a></div>`;
  assert.equal(parseSearchAthlete(card("Joseph Kropschot", "joseph-kropschot"), "Joe Kropschot").href, "https://www.ufc.com/athlete/joseph-kropschot");
  assert.equal(parseSearchAthlete(card("Tim Elliott", "tim-elliott") + card("Oban Elliott", "oban-elliott"), "Ezra Elliott").href, null);
  assert.equal(parseSearchAthlete(card("Joseph Smith", "joseph-smith") + card("Joel Smith", "joel-smith"), "Joe Smith").href, null);
});

test("a search hit whose surname is spelled one letter apart is taken only for the same first name", () => {
  const card = (title: string, slug: string) => `<div class="solr-athlete-card"><h2>${title}</h2><a href="/athlete/${slug}"><img src="/images/${slug}.png"></a></div>`;
  assert.equal(parseSearchAthlete(card("Ezra Elliot", "ezra-elliot"), "Ezra Elliott").href, "https://www.ufc.com/athlete/ezra-elliot");
  assert.equal(parseSearchAthlete(card("Ezra Miller", "ezra-miller") + card("Ezra Elliot", "ezra-elliot"), "Ezra Elliott").href, "https://www.ufc.com/athlete/ezra-elliot");
  assert.equal(parseSearchAthlete(card("Ezra Elliotts", "ezra-elliotts") + card("Ezra Elliot", "ezra-elliot"), "Ezra Elliott").href, null);
  assert.equal(parseSearchAthlete(card("Oban Elliot", "oban-elliot"), "Ezra Elliott").href, null);
  assert.equal(parseSearchAthlete(card("Ezra Ellison", "ezra-ellison"), "Ezra Elliott").href, null);
});

test("the event page's fight ids are read in card order, once each", () => {
  const html = `<div class="c-listing-fight" data-fmid="13017"></div><div class="c-listing-fight" data-fmid="13018"></div>
    <div class="c-listing-fight" data-fmid="13017"></div><div class="c-listing-fight" data-fmid="x"></div>`;
  assert.deepEqual(parseFightIds(html), [13017, 13018]);
});

const eventSettings = (settings: unknown) => `<script type="application/json" data-drupal-selector="drupal-settings-json">${JSON.stringify(settings)}</script>`;

test("reads the event's feed id from page settings, never from a fight or ticker", () => {
  // Configuration from UFC 333 and Moicano vs Nolan, 2026-10-16.
  assert.equal(parseEventFeedId(eventSettings({ eventLiveStats: { event_fmid: "1336" } })), 1336);
  assert.equal(parseEventFeedId(eventSettings({ eventLiveStats: { event_fmid: "1339" } })), 1339);
  assert.equal(parseEventFeedId('<div class="c-listing-fight" data-fmid="13313"></div><div id="c-listing-ticker" data-fmid="999"></div>'), null);
  for (const id of [null, "", 0, -1, "not-an-id", 1.5]) {
    assert.equal(parseEventFeedId(eventSettings({ eventLiveStats: { event_fmid: id } })), null);
  }
  assert.equal(parseEventFeedId(eventSettings({})), null);
  assert.equal(parseEventFeedId('<script data-drupal-selector="drupal-settings-json">{broken</script>'), null);
});

const eventCardHtml = `<div class="fight-card"><div class="c-listing-fight" data-fmid="13313">
  <div class="c-listing-fight__names-row"><span class="c-listing-fight__corner-name">Renato Moicano</span>
  <span class="c-listing-fight__corner-name">Tom Nolan</span></div></div></div>`;
const eventFeed = { LiveEventDetail: { EventId: 1339, Location: { Venue: "Meta Apex", City: "Las Vegas" }, FightCard: [{
  FightId: 13313, FightOrder: 1, RuleSet: { PossibleRounds: 5, Description: "5 Rnd (5-5-5-5-5)" },
  Fighters: [{ Name: { FirstName: "Renato", LastName: "Moicano" } }, { Name: { FirstName: "Tom", LastName: "Nolan" } }],
}] } };

test("sync reads the event feed without depending on the broken first fight feed", async (t) => {
  const visited: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    visited.push(input);
    if (input === "https://www.ufc.com/event/ufc-fight-night-october-31-2026") {
      return new Response(eventCardHtml + eventSettings({ eventLiveStats: { event_fmid: "1339" } }));
    }
    assert.equal(input, "https://d29dxerjsp82wz.cloudfront.net/api/v3/event/live/1339.json");
    return Response.json(eventFeed);
  });
  const card = await scrapeEventCard("ufc-fight-night-october-31-2026");
  assert.equal(visited.length, 2);
  assert.deepEqual(card.segments, [{ segment: "main", f1: "Renato Moicano", f2: "Tom Nolan" }]);
  // This feed names no segments, so only the page's list can place the bout.
  assert.deepEqual(card.feedSegments, [{ segment: null, f1: "Renato Moicano", f2: "Tom Nolan" }]);
  assert.equal(card.feedWhole, false);
  assert.equal(card.rounds?.[0].rounds, 5);
  assert.equal(card.info?.venue, "Meta Apex");
});

test("older pages without event settings still discover the feed through a fight", async (t) => {
  const visited: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    visited.push(input);
    if (input === "https://www.ufc.com/event/legacy-card") return new Response(eventCardHtml);
    if (input === "https://d29dxerjsp82wz.cloudfront.net/api/v3/fight/live/13313.json") {
      return Response.json({ LiveFightDetail: { Event: { EventId: 1339 } } });
    }
    assert.equal(input, "https://d29dxerjsp82wz.cloudfront.net/api/v3/event/live/1339.json");
    return Response.json(eventFeed);
  });
  const card = await scrapeEventCard("legacy-card");
  assert.equal(visited.length, 3);
  assert.equal(card.info?.eventId, 1339);
  assert.equal(card.rounds?.[0].rounds, 5);
});

for (const [label, feed] of [["an empty", { LiveEventDetail: {} }], ["another event's", { LiveEventDetail: { EventId: 1336 } }]] as const) {
  test(`${label} event feed preserves page sections without clearing stored rounds`, async (t) => {
    t.mock.method(globalThis, "fetch", async (input: string) => input.includes("www.ufc.com")
      ? new Response(eventCardHtml + eventSettings({ eventLiveStats: { event_fmid: "1339" } }))
      : Response.json(feed));
    const card = await scrapeEventCard("bad-feed");
    assert.equal(card.segments.length, 1);
    assert.equal(card.rounds, null);
    assert.equal(card.info, null);
    assert.deepEqual(card.feedSegments, []);
    assert.match(card.feedError ?? "", /event 1339 returned no matching event/);
  });
}

test("an explicit page event id reads the feed before any fight ids or names are rendered", async t => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("www.ufc.com")) return new Response(eventSettings({ eventLiveStats: { event_fmid: "1339" } }));
    assert.equal(url, "https://d29dxerjsp82wz.cloudfront.net/api/v3/event/live/1339.json");
    return Response.json({ LiveEventDetail: { ...eventFeed.LiveEventDetail, FightCard: [{ ...eventFeed.LiveEventDetail.FightCard[0], CardSegment: "Main" }] } });
  });
  const card = await scrapeEventCard("early-feed");
  assert.deepEqual(card.segments, []);
  assert.deepEqual(card.feedSegments, [{ segment: "main", f1: "Renato Moicano", f2: "Tom Nolan" }]);
  assert.equal(card.rounds?.[0].rounds, 5);
});

test("the page's event id accepts cancelled page fights missing from its newer feed, but never a different event", () => {
  const feed = { LiveEventDetail: { ...eventFeed.LiveEventDetail, FightCard: [{ ...eventFeed.LiveEventDetail.FightCard[0], CardSegment: "Main" }] } };
  assert.equal(parseFeedSegments(feed, [999], 1339).length, 1);
  assert.equal(parseCardRounds(feed, [999], 1339).length, 1);
  assert.deepEqual(parseFeedSegments(feed, [13313], 999), []);
  assert.deepEqual(parseCardRounds(feed, [13313], 999), []);
  assert.deepEqual(parseFeedSegments(feed, [999]), [], "legacy fight discovery still requires every page fight id");
});

test("a broken feed with no usable page sections still fails visibly", async t => {
  t.mock.method(globalThis, "fetch", async (url: string) => url.includes("www.ufc.com")
    ? new Response(eventSettings({ eventLiveStats: { event_fmid: "1339" } })) : Response.json({ LiveEventDetail: {} }));
  await assert.rejects(scrapeEventCard("empty-card"), /event 1339 returned no matching event/);
});

test("a matched empty event feed is valid for a zero-bout announcement and confirms no booked lengths", async t => {
  t.mock.method(globalThis, "fetch", async (url: string) => url.includes("www.ufc.com")
    ? new Response(eventSettings({ eventLiveStats: { event_fmid: "1339" } }))
    : Response.json({ LiveEventDetail: { EventId: 1339, FightCard: [] } }));
  const card = await scrapeEventCard("unannounced-card");
  assert.deepEqual(card.feedSegments, []);
  assert.equal(card.rounds, null);
  assert.equal(card.info?.eventId, 1339);
  assert.equal(card.feedError, undefined);
});

test("a bout's rounds are kept only when the feed states them consistently", () => {
  const fighter = (first: string, last: string) => ({ Name: { FirstName: first, LastName: last } });
  const bout = (id: number, order: number, possible: unknown, description: string) => ({
    FightId: id, FightOrder: order, RuleSet: { PossibleRounds: possible, Description: description },
    Fighters: [fighter("Arman", "Tsarukyan"), fighter("Mauricio", "Ruffy")],
  });
  const feed = { LiveEventDetail: { FightCard: [
    bout(1, 2, 5, "5 Rnd (5-5-5-5-5)"),
    bout(2, 3, 3, "3 Rnd (5-5-5)"),
    bout(3, 4, 5, "3 Rnd (5-5-5)"),
    bout(4, 5, null, ""),
    bout(5, 6, 3, "3 Rnd + OT (5-5-5-5)"),
    bout(99, 1, 5, "5 Rnd (5-5-5-5-5)"),
  ] } };
  // Bout 99 is on the feed but not yet on the page: still this card.
  const rounds = parseCardRounds(feed, [1, 2, 3, 4, 5]);
  assert.deepEqual(rounds.map((r) => [r.fightId, r.order, r.rounds]), [[1, 2, 5], [2, 3, 3], [99, 1, 5]]);
  assert.equal(rounds[0].f1, "Arman Tsarukyan");
  assert.deepEqual(parseCardRounds({}, [1]), []);
  // A page listing a bout the feed does not carry means the feed is another card.
  assert.deepEqual(parseCardRounds(feed, [1, 12345]), []);
});

test("the feed places every bout, late additions included, in card order", () => {
  const bout = (id: number, order: number, segment: string, f1: string, f2: string) => ({
    FightId: id, FightOrder: order, CardSegment: segment,
    Fighters: [f1, f2].map((name) => ({ Name: { FirstName: name.split(" ")[0], LastName: name.split(" ")[1] } })),
  });
  // UFC 333 a week out: the page listed 11 bouts, the feed 14.
  const feed = { LiveEventDetail: { FightCard: [
    bout(14, 14, "Prelims2", "Iasmin Lucindo", "Nicolle Caliari"),
    bout(1, 1, "Main", "Alexander Volkanovski", "Movsar Evloev"),
    bout(6, 6, "Prelims1", "Azamat Murzakanov", "Dominick Reyes"),
  ] } };
  assert.deepEqual(parseFeedSegments(feed, [1, 6]), [
    { segment: "main", f1: "Alexander Volkanovski", f2: "Movsar Evloev" },
    { segment: "prelims", f1: "Azamat Murzakanov", f2: "Dominick Reyes" },
    { segment: "early", f1: "Iasmin Lucindo", f2: "Nicolle Caliari" },
  ]);
  // Another card's feed is rejected. A single unknown segment does not hide
  // the three assignments this same event's feed already publishes.
  assert.deepEqual(parseFeedSegments(feed, [1, 99]), []);
  const unknown = { LiveEventDetail: { FightCard: [...feed.LiveEventDetail.FightCard, bout(15, 15, "Prelims3", "Kody Steele", "Noah Gugnon")] } };
  assert.deepEqual(parseFeedSegments(unknown, [1, 6]), [
    ...parseFeedSegments(feed, [1, 6]), { segment: null, f1: "Kody Steele", f2: "Noah Gugnon" },
  ]);
  const incomplete = { LiveEventDetail: { FightCard: [
    ...feed.LiveEventDetail.FightCard,
    { ...bout(16, 16, "Main", "Kody Steele", "Noah Gugnon"), Fighters: [] },
    bout(17, 0, "Main", "Kody Steele", "Noah Gugnon"),
  ] } };
  assert.deepEqual(parseFeedSegments(incomplete, [1, 6]), parseFeedSegments(feed, [1, 6]));
  const duplicateOrder = { LiveEventDetail: { FightCard: [...feed.LiveEventDetail.FightCard, bout(18, 1, "Main", "Kody Steele", "Noah Gugnon")] } };
  const tied = parseFeedSegments(duplicateOrder, [1, 6]);
  assert.deepEqual(tied.filter(bout => !bout.ambiguousOrder), parseFeedSegments(feed, [1, 6]).slice(1),
    "a tie at the top keeps the confirmed prelims");
  assert.deepEqual(tied.filter(bout => bout.ambiguousOrder).map(bout => bout.f1), ["Alexander Volkanovski", "Kody Steele"]);
});

test("reads an athlete's roster status in English or French", () => {
  const page = (name: string, label: string, status: string) =>
    `<h1 class="hero-profile__name">${name}</h1><div class="c-bio__field"><div class="c-bio__label">Lieu de naissance</div><div class="c-bio__text">Kazakhstan</div></div>
     <div class="c-bio__field"><div class="c-bio__label">${label}</div><div class="c-bio__text">${status}</div></div>`;
  assert.deepEqual(parseAthleteStatus(page("Lyman Good", "Status", "Ne se bat pas")), { name: "Lyman Good", status: "not_fighting", height: null, reach: null });
  assert.deepEqual(parseAthleteStatus(page("Lyman Good", "Status", "Not Fighting")), { name: "Lyman Good", status: "not_fighting", height: null, reach: null });
  assert.deepEqual(parseAthleteStatus(page("Islam Makhachev", "Statut", "Actif")), { name: "Islam Makhachev", status: "active", height: null, reach: null });
  assert.deepEqual(parseAthleteStatus(page("Mariya Agapova", "Status", "Retired")), { name: "Mariya Agapova", status: "retired", height: null, reach: null });
  assert.deepEqual(parseAthleteStatus(page("Colby Covington", "Status", "Retraité")), { name: "Colby Covington", status: "retired", height: null, reach: null });
  assert.equal(parseAthleteStatus(page("X", "Status", "Suspended")).status, null);
});

test("finds a fighter's ufc.com page under a spelling that agrees, and a namesake's by division", async () => {
  const athlete = (name: string, division: string, status: string) => `<h1 class="hero-profile__name">${name}</h1>
    <div class="hero-profile__division-title">${division}</div>
    <div class="c-bio__field"><div class="c-bio__label">Status</div><div class="c-bio__text">${status}</div></div>`;
  const card = (slug: string, name: string) => `<div class="solr-athlete-card"><a href="https://www.ufc.com/athlete/${slug}"><h2>${name}</h2></a></div>`;
  const site: Record<string, string> = {
    // ufc.com redirects the short form to the name it lists.
    "/athlete/zach-reese": athlete("Zachary Reese", "Poids moyens Division", "Actif"),
    "/athlete/jose-delgado": athlete("Jose Miguel Delgado", "Featherweight Division", "Active"),
    "/athlete/bruno-silva": athlete("Bruno Silva", "Poids mouche Division", "Actif"),
    "/athlete/bruno-silva-blindado": athlete("Bruno Silva", "Poids moyens Division", "Ne se bat pas"),
    "/athlete/mike-davis": athlete("Mike Davidson", "Lightweight Division", "Active"),
    "/search?query=Bruno%20Silva": card("bruno-silva", "Bruno Silva") + card("bruno-silva-blindado", "Bruno Silva") + card("bruno-souza", "Bruno Souza"),
  };
  const read: string[] = [];
  const load = async (url: string) => {
    const path = url.replace("https://www.ufc.com", "");
    read.push(path);
    if (!(path in site)) throw new Error("HTTP 404");
    return site[path];
  };
  assert.equal((await scrapeAthleteStatus("Zach Reese", null, load))?.status, "active");
  assert.equal((await scrapeAthleteStatus("Jose Delgado", null, load))?.status, "active");
  // Someone else's page under the slug is never read as theirs.
  assert.equal(await scrapeAthleteStatus("Mike Davis", null, load), null);

  // A namesake's page found before is dropped for their own, the second
  // search card under the name.
  const known = "https://www.ufc.com/athlete/bruno-silva";
  assert.deepEqual(await scrapeAthleteStatus("Bruno Silva", known, load, ["Middleweight", "Light Heavyweight"]),
    { url: "https://www.ufc.com/athlete/bruno-silva-blindado", status: "not_fighting", height: null, reach: null });
  assert.equal((await scrapeAthleteStatus("Bruno Silva", known, load, ["Flyweight"]))?.status, "active");
  // Found again with no page known: the direct page is read once.
  read.length = 0;
  assert.equal((await scrapeAthleteStatus("Bruno Silva", null, load, ["Middleweight"]))?.url, "https://www.ufc.com/athlete/bruno-silva-blindado");
  assert.equal(read.filter(path => path === "/athlete/bruno-silva").length, 1);
  // A page showing no division is unread, not someone else's.
  const flyweight = site["/athlete/bruno-silva"];
  site["/athlete/bruno-silva"] = athlete("Bruno Silva", "", "Actif");
  assert.equal(await scrapeAthleteStatus("Bruno Silva", known, load, ["Flyweight"]), null);
  site["/athlete/bruno-silva"] = flyweight;
  // With no page of their own, the namesake's status is not kept.
  delete site["/athlete/bruno-silva-blindado"];
  assert.deepEqual(await scrapeAthleteStatus("Bruno Silva", known, load, ["Middleweight"]),
    { url: null, status: null, height: null, reach: null });
  // An unreachable known page is only unread: what it said before stands.
  read.length = 0;
  assert.equal(await scrapeAthleteStatus("Bruno Silva", "https://www.ufc.com/athlete/gone", load, ["Middleweight"]), null);
  assert.deepEqual(read, ["/athlete/gone"]);
});

test("reads an athlete's height and reach, not leg reach", () => {
  const field = (label: string, text: string) => `<div class="c-bio__field"><div class="c-bio__label">${label}</div><div class="c-bio__text">${text}</div></div>`;
  const html = `<h1 class="hero-profile__name">Bruce Whitehead</h1>${field("Taille", "70.50")}${field("Portée des jambes", "41.00")}${field("Portée", "73.50")}`;
  assert.deepEqual(parseAthleteStatus(html), { name: "Bruce Whitehead", status: null, height: 70.5, reach: 73.5 });
  assert.equal(parseAthleteStatus(`<h1 class="hero-profile__name">X</h1>${field("Height", "0")}`).height, null);
});

// Trimmed from https://www.ufc.com/search?type=athletes&query= (2026-09-28).
const NEWEST_ATHLETES = `<div class="view-header">1 - 21 of 4196</div><ul class="l-flex--3col-1to3 solr-athletes-list">
  <li class="l-flex__item solr-athletes-list__item"><div class="solr-athlete-card">
    <div class="node node--type-athlete node--view-mode-solr-search-results ds-1col clearfix">
    <a href="https://www.ufc.com/athlete/bruce-whitehead">
      <div class="field field--name-node-title field--type-ds field--label-hidden field__item"><h2>
  Bruce Whitehead
</h2></div>
      <span class="c-listing-athlete__record">0 - 0 - 0 | (W - L - D)</span>
      <div class="field field--name-origin field--type-address field--label-hidden field__item">  Houston
United States
</div></a></div></div></li>
  <li class="l-flex__item solr-athletes-list__item"><div class="solr-athlete-card">
    <div class="node node--type-athlete node--view-mode-solr-search-results ds-1col clearfix">
    <a href="https://www.ufc.com/athlete/alvi-dasuyev">
      <div class="field field--name-image field--type-entity-reference field--label-hidden field__item"><div class="c-embedded-single-media"><div class="c-embedded-single-media__item">
        <img src="https://ufc.com/images/styles/inline/s3/2026-09/DASUYEV_ALVI_09-22.png?itok=BJYD95NU" width="520" height="325" loading="lazy" class="image-style-inline" />
      </div></div></div>
      <div class="field field--name-node-title field--type-ds field--label-hidden field__item"><h2>
  Alvi Dasuyev
</h2></div>
      <div class="field field--name-stats-weight-class field--type-entity-reference field--label-hidden field__items"><div class="field__item">Welterweight</div></div>
      <span class="c-listing-athlete__record">1 - 0 - 0 | (W - L - D)</span>
    </a></div></div></li>
</ul>`;

test("reads ufc.com's newest athlete profiles in order", () => {
  assert.deepEqual(parseNewestAthletes(NEWEST_ATHLETES), [
    { slug: "bruce-whitehead", name: "Bruce Whitehead" },
    { slug: "alvi-dasuyev", name: "Alvi Dasuyev" },
  ]);
  assert.deepEqual(parseNewestAthletes("<div class=\"view-header\">0 results</div>"), []);
});

test("reads a new athlete's division in English, or none yet", () => {
  // Trimmed from https://www.ufc.com/athlete/akbar-abdullaev (served in French).
  const hero = (division: string) => `<p class="hero-profile__tag">Actif</p><h1 class="hero-profile__name">Akbar Abdullaev</h1>
    <div class="hero-profile__division"><p class="hero-profile__division-title">${division}</p><p class="hero-profile__division-body">1-0-0 (W-L-D)</p></div>`;
  assert.equal(parseAthleteDivision(hero("Poids légers Division")), "Lightweight");
  assert.equal(parseAthleteDivision(hero("Poids mi-moyens Division")), "Welterweight");
  assert.equal(parseAthleteDivision(hero("Poids mi-lourds Division")), "Light Heavyweight");
  assert.equal(parseAthleteDivision(hero("Women's Strawweight Division")), "Women's Strawweight");
  assert.equal(parseAthleteDivision(hero("")), null);
});
