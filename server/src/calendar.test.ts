import test from "node:test";
import assert from "node:assert/strict";
import { db } from "./db.ts";
import {
  calendarEntry, calendarFeed, calendarOptions, calendarQuery, calendarZone, eventCalendarFile, foldLine, googleCalendarUrl,
  type EventRow, type FightRow,
} from "./calendar.ts";

const HOUR = 3_600_000;
const EARLY = Date.UTC(2099, 9, 24, 22);
const event = (times: Partial<Pick<EventRow, "early_prelims_at" | "prelims_at" | "main_card_at">>): EventRow => ({
  id: "face0000000000c1", name: "UFC 999: Alpha vs. Beta", date: "2099-10-24", location: "Las Vegas, Nevada, USA",
  early_prelims_at: null, prelims_at: null, main_card_at: null, ...times,
});
const fight = (ord: number, segment: string | null, card_pos: number | null = ord): FightRow => ({
  event_id: "face0000000000c1", ord, segment, card_pos, f1_name: `Red ${ord}`, f2_name: `Blue ${ord}`,
  scheduled_rounds: ord === 0 ? 5 : 3, title_type: "",
});
const split = [fight(0, "main"), fight(1, "main"), fight(2, "prelims"), fight(3, "prelims"), fight(4, "early")];
const fullTimes = { early_prelims_at: EARLY, prelims_at: EARLY + 2 * HOUR, main_card_at: EARLY + 4 * HOUR };

test("a card starts at the chosen section and lists its bouts from the main card down", () => {
  const entry = calendarEntry(event(fullTimes), split, "prelims", "T-Mobile Arena")!;
  assert.equal(entry.start, EARLY + 2 * HOUR);
  // Main card: a five-round main event (40 min) and one three-rounder (30 min).
  assert.equal(entry.end, EARLY + 4 * HOUR + 70 * 60_000);
  assert.equal(entry.location, "T-Mobile Arena, Las Vegas, Nevada, USA");
  assert.equal(entry.description, [
    "Main card\nRed 0 vs. Blue 0\nRed 1 vs. Blue 1",
    "Prelims\nRed 2 vs. Blue 2\nRed 3 vs. Blue 3",
    "https://ufc.sh/events/face0000000000c1",
  ].join("\n\n"));
  assert.equal(calendarEntry(event(fullTimes), split, "main")!.description.split("\n\n")[0], "Main card\nRed 0 vs. Blue 0\nRed 1 vs. Blue 1");
  assert.match(calendarEntry(event(fullTimes), split, "early")!.description, /Early prelims\nRed 4 vs\. Blue 4/);
});

test("with the reader's time zone, each bout carries its estimated walkout there", () => {
  // Main card at 02:00 UTC in November: 9 PM in New York (EST), 2 AM in
  // London, 12:30 PM in Adelaide (summer time).
  const main = Date.UTC(2099, 10, 15, 2);
  const late = { early_prelims_at: main - 4 * HOUR, prelims_at: main - 2 * HOUR, main_card_at: main };
  const entry = calendarEntry(event(late), split, "prelims", null, "America/New_York")!;
  assert.equal(entry.description, [
    // Red 1 opens the main card; the five-round main event follows 30 minutes later.
    "Main card\nRed 0 vs. Blue 0 (9:30PM EST)\nRed 1 vs. Blue 1 (9:00PM EST)",
    // Two hours for two bouts: 30 minutes each, from 7 PM.
    "Prelims\nRed 2 vs. Blue 2 (7:30PM EST)\nRed 3 vs. Blue 3 (7:00PM EST)",
    "https://ufc.sh/events/face0000000000c1",
  ].join("\n\n"));
  assert.match(calendarEntry(event(late), split, "main", null, "Australia/Adelaide")!.description, /Red 1 vs\. Blue 1 \(12:30PM GMT\+10:30\)/);
  assert.match(calendarEntry(event(late), split, "main", null, "Europe/London")!.description, /Red 1 vs\. Blue 1 \(2:00AM GMT\)/);
  assert.doesNotMatch(calendarEntry(event(late), split, "main")!.description, /\(/, "no zone, no times");
  assert.doesNotMatch(calendarEntry({ ...event(late), complete: 1 }, split, "main", null, "America/New_York")!.description, /EST/,
    "a card that is over keeps its bouts without estimates");
  const unplaced = calendarEntry(event(late), [fight(0, "main"), fight(1, null)], "main", null, "America/New_York")!;
  assert.doesNotMatch(unplaced.description, /EST/, "no estimate while a bout is unplaced, as on the event page");
});

test("only time zones the runtime knows are accepted, by their canonical name", () => {
  assert.equal(calendarZone("America/New_York"), "America/New_York");
  assert.equal(calendarZone("america/new_york"), "America/New_York");
  assert.equal(calendarZone("UTC"), "UTC");
  assert.equal(calendarZone("Mars/Olympus"), null);
  assert.equal(calendarZone(""), null);
  assert.equal(calendarZone(null), null);
});

test("a section without a start time starts the card at the next one; no time at all leaves it out", () => {
  const noEarly = { prelims_at: EARLY + 2 * HOUR, main_card_at: EARLY + 4 * HOUR };
  assert.equal(calendarEntry(event(noEarly), split, "early")!.start, EARLY + 2 * HOUR);
  assert.equal(calendarEntry(event({ main_card_at: EARLY }), split, "early")!.start, EARLY);
  assert.equal(calendarEntry(event({}), split, "early"), null);
});

test("an unsplit card lists every bout and partial cards keep unplaced bouts separate", () => {
  const unsplit = calendarEntry(event(fullTimes), [fight(0, null), fight(1, null)], "main")!;
  assert.equal(unsplit.description.split("\n\n")[0], "Fight card (sections not announced yet)\nRed 0 vs. Blue 0\nRed 1 vs. Blue 1");
  assert.equal(unsplit.end, EARLY + 7 * HOUR, "three hours of main card when its bouts are unknown");
  const partial = [fight(0, "main"), fight(1, null, null), fight(2, "prelims"), fight(3, null, null)];
  const entry = calendarEntry(event(fullTimes), partial, "early")!;
  assert.deepEqual(entry.description.split("\n\n").slice(0, -1), [
    "Main card\nRed 0 vs. Blue 0",
    "Prelims\nRed 2 vs. Blue 2",
    "Unplaced bouts\nRed 1 vs. Blue 1\nRed 3 vs. Blue 3",
  ]);
  assert.equal(entry.end, unsplit.end, "a single confirmed headliner cannot establish the main card's duration");
});

test("long lines fold at 75 octets without splitting a character", () => {
  const line = `DESCRIPTION:${"Jiří Procházka vs. Khalil Rountree Jr.\\n".repeat(6)}`;
  const folded = foldLine(line);
  for (const part of folded.split("\r\n")) assert.ok(Buffer.byteLength(part) <= 75, part);
  assert.equal(folded.replace(/\r\n /g, ""), line);
});

test("feed options keep one address per feed, unknown values falling back", () => {
  assert.equal(calendarQuery(calendarOptions(new URLSearchParams("cards=all&from=early"))), "");
  assert.equal(calendarQuery(calendarOptions(new URLSearchParams("from=main&cards=ppv&x=1"))), "cards=ppv&from=main");
  assert.equal(calendarQuery(calendarOptions(new URLSearchParams("cards=nope&from=late"))), "");
  assert.equal(calendarQuery(calendarOptions(new URLSearchParams("from=main&tz=america/new_york"))), "from=main&tz=America%2FNew_York");
  assert.equal(calendarQuery(calendarOptions(new URLSearchParams("tz=Nowhere/Else"))), "");
});

test("the feed is a UFC calendar with each timed card once, filtered by tier", t => {
  const ids = { ppv: "face0000000000c2", night: "face0000000000c3", untimed: "face0000000000c4" };
  t.after(() => {
    for (const id of Object.values(ids)) {
      db.prepare("DELETE FROM fights WHERE event_id = ?").run(id);
      db.prepare("DELETE FROM events WHERE id = ?").run(id);
    }
  });
  const insert = db.prepare("INSERT INTO events (id, name, date, location, complete, main_card_at, prelims_at) VALUES (?, ?, '2099-10-24', 'Paris, France', 0, ?, ?)");
  insert.run(ids.ppv, "UFC 999: Alpha, the Great vs. Beta", EARLY + 4 * HOUR, EARLY + 2 * HOUR);
  insert.run(ids.night, "UFC Fight Night: Gamma vs. Delta", EARLY, null);
  insert.run(ids.untimed, "UFC Fight Night: Untimed", null, null);
  db.prepare("INSERT INTO fights (id, event_id, ord, f1_name, f2_name, segment) VALUES (?, ?, 0, 'Alpha', 'Beta', 'main')")
    .run("face0000000000c5", ids.ppv);

  const feed = calendarFeed(calendarOptions(new URLSearchParams()));
  assert.match(feed, /^BEGIN:VCALENDAR\r\n/);
  assert.match(feed, /\r\nX-WR-CALNAME:UFC\r\n/);
  assert.match(feed, /\r\nEND:VCALENDAR\r\n$/);
  assert.doesNotMatch(feed.replace(/\r\n/g, ""), /\n/, "every line ends in CRLF");
  assert.match(feed, new RegExp(`UID:event-${ids.ppv}@ufc.sh\\r\\nDTSTAMP:\\d{8}T\\d{6}Z\\r\\nDTSTART:20991025T000000Z`), "starts at the prelims");
  assert.match(feed, /SUMMARY:UFC 999: Alpha\\, the Great vs\. Beta/);
  assert.match(feed, new RegExp(`UID:event-${ids.night}@`));
  assert.doesNotMatch(feed, /\r\nURL:/, "the link is in the description only, so Apple Calendar shows it once");
  assert.match(calendarFeed(calendarOptions(new URLSearchParams("tz=America/New_York"))), /Alpha vs\. Beta \(10:00PM EDT\)/,
    "with a zone, the feed's bouts carry walkout times");
  assert.doesNotMatch(feed, new RegExp(ids.untimed), "a card without a start time waits for one");

  const ppv = calendarFeed(calendarOptions(new URLSearchParams("cards=ppv")));
  assert.match(ppv, new RegExp(ids.ppv));
  assert.doesNotMatch(ppv, new RegExp(ids.night));
  const nights = calendarFeed(calendarOptions(new URLSearchParams("cards=fight_night")));
  assert.doesNotMatch(nights, new RegExp(ids.ppv));
  assert.match(nights, new RegExp(ids.night));
});

test("a single card is a file of its own and a filled-in Google Calendar event", () => {
  const entry = calendarEntry(event(fullTimes), split, "main")!;
  const file = eventCalendarFile(entry, EARLY);
  assert.match(file, /UID:card-face0000000000c1@ufc\.sh/);
  assert.doesNotMatch(file, /X-WR-CALNAME/, "a file adds to a calendar the reader picks, not one of its own");
  const unfolded = file.replace(/\r\n /g, "");
  assert.equal(unfolded.split("https://ufc.sh/events/face0000000000c1").length - 1, 1, "the link appears once, in the description");
  assert.doesNotMatch(unfolded, /\r\nURL:/);
  const url = new URL(googleCalendarUrl(entry));
  assert.equal(url.searchParams.get("dates"), "20991025T020000Z/20991025T031000Z");
  assert.equal(url.searchParams.get("text"), "UFC 999: Alpha vs. Beta");
  assert.match(url.searchParams.get("details")!, /^Main card\nRed 0 vs\. Blue 0/);
});
