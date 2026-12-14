import { DatabaseSync } from "node:sqlite";
import { repairVerifiedPointDeductions } from "./verified-point-deductions.ts";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { samePlace } from "./scrape/wikipedia.ts";
import { consistentMoneyline } from "./method-odds.ts";
import { decisionFromCards } from "./judge-scorecards.ts";
import { replaceDroppedMedia } from "./point-deduction-rules.ts";
import { flaglessCountryCode } from "./util.ts";

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data"));
mkdirSync(DATA_DIR, { recursive: true });
export const db = new DatabaseSync(path.join(DATA_DIR, "ufc.db"));

/** A compiled statement reused across requests: compiling costs ~30µs, far
 * more than running a typical indexed query. Bounded for dynamic SQL. */
const statements = new Map<string, ReturnType<typeof db.prepare>>();
export function prepared(sql: string): ReturnType<typeof db.prepare> {
  let statement = statements.get(sql);
  if (!statement) {
    if (statements.size >= 1000) statements.clear();
    statements.set(sql, statement = db.prepare(sql));
  }
  return statement;
}

// Reads dominate: memory-map the file (shared page cache across the API,
// workers and scraper) and keep sort/temp b-trees in memory. Transactions that
// write begin IMMEDIATE: a plain BEGIN that reads first fails at once with
// "database is locked", without waiting, if another process wrote meanwhile.
db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 1000;
  PRAGMA mmap_size = 268435456; PRAGMA temp_store = MEMORY;`);

// The supervisor initializes once before starting API workers and the scraper.
if (process.env.DB_INIT !== "0") {
db.exec(`
CREATE TABLE IF NOT EXISTS refresh_jobs (
  key TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'queued',
  available_at INTEGER NOT NULL,
  cooldown_ms INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_refresh_jobs_available ON refresh_jobs(state, available_at);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- A mapping is invalidated when either fighter or the event date changes.
-- Observed samples freeze comparison inputs before the card's first start.
CREATE TABLE IF NOT EXISTS polymarket_bouts (
  fight_id TEXT PRIMARY KEY,
  identity TEXT NOT NULL,
  market_json TEXT,
  checked_at INTEGER NOT NULL,
  history_at INTEGER,
  error TEXT,
  history_error TEXT
);
CREATE TABLE IF NOT EXISTS polymarket_samples (
  fight_id TEXT NOT NULL,
  identity TEXT NOT NULL,
  market_key TEXT NOT NULL,
  at INTEGER NOT NULL,
  p REAL NOT NULL CHECK(p >= 0 AND p <= 1),
  phase TEXT NOT NULL CHECK(phase IN ('prefight', 'live', 'unknown')),
  source TEXT NOT NULL CHECK(source IN ('observed', 'history')),
  sports REAL,
  community REAL,
  community_n INTEGER,
  end_at INTEGER,
  PRIMARY KEY(fight_id, identity, market_key, at, source)
) WITHOUT ROWID;
-- Every read filters by the primary key's leading columns.
DROP INDEX IF EXISTS idx_polymarket_samples_fight;
CREATE TABLE IF NOT EXISTS polymarket_rounds (
  fight_id TEXT NOT NULL, identity TEXT NOT NULL, round INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(fight_id, identity, round)
);

CREATE TABLE IF NOT EXISTS events (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  date              TEXT NOT NULL,
  location          TEXT NOT NULL DEFAULT '',
  complete          INTEGER NOT NULL DEFAULT 0,
  detail_fetched_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_date ON events(date);

-- One row per card: the crew read from its report, and the last unreadable report.
CREATE TABLE IF NOT EXISTS event_crews (
  event_id TEXT PRIMARY KEY REFERENCES events(id),
  data_json TEXT,
  url TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  checked_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS fighters (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  norm_name        TEXT NOT NULL DEFAULT '',
  nickname         TEXT NOT NULL DEFAULT '',
  height           TEXT NOT NULL DEFAULT '',
  weight           TEXT NOT NULL DEFAULT '',
  reach            TEXT NOT NULL DEFAULT '',
  stance           TEXT NOT NULL DEFAULT '',
  birth_date       TEXT NOT NULL DEFAULT '',
  birth_fetched_at INTEGER,
  wins             INTEGER NOT NULL DEFAULT 0,
  losses           INTEGER NOT NULL DEFAULT 0,
  draws            INTEGER NOT NULL DEFAULT 0,
  belt             INTEGER NOT NULL DEFAULT 0,
  photo_url        TEXT,
  photo_checked_at INTEGER,
  bfo_url          TEXT,
  bfo_checked_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_fighters_norm ON fighters(norm_name);

CREATE TABLE IF NOT EXISTS fights (
  id                TEXT PRIMARY KEY,
  event_id          TEXT NOT NULL,
  ord               INTEGER NOT NULL DEFAULT 0,
  weight_class      TEXT NOT NULL DEFAULT '',
  title_fight       INTEGER NOT NULL DEFAULT 0,
  title_type        TEXT NOT NULL DEFAULT '',
  f1_id             TEXT NOT NULL DEFAULT '',
  f2_id             TEXT NOT NULL DEFAULT '',
  f1_name           TEXT NOT NULL DEFAULT '',
  f2_name           TEXT NOT NULL DEFAULT '',
  f1_outcome        TEXT,
  f2_outcome        TEXT,
  method            TEXT,
  method_details    TEXT,
  round             TEXT,
  time              TEXT,
  f1_kd TEXT, f1_str TEXT, f1_td TEXT, f1_sub TEXT,
  f2_kd TEXT, f2_str TEXT, f2_td TEXT, f2_sub TEXT,
  perf_bonus       INTEGER,
  fotn_bonus       INTEGER,
  detail_json       TEXT,
  detail_fetched_at INTEGER,
  judge_rounds_json TEXT,
  community_score_json TEXT,
  verdict_checked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_fights_event ON fights(event_id);
CREATE INDEX IF NOT EXISTS idx_fights_f1 ON fights(f1_id);
CREATE INDEX IF NOT EXISTS idx_fights_f2 ON fights(f2_id);

CREATE TABLE IF NOT EXISTS rankings (
  ranking_type TEXT NOT NULL CHECK (ranking_type IN ('meta', 'media')),
  division     TEXT NOT NULL,
  weight_limit TEXT NOT NULL DEFAULT '',
  div_pos      INTEGER NOT NULL,
  rank         TEXT NOT NULL,
  fighter_name TEXT NOT NULL,
  fighter_id   TEXT NOT NULL DEFAULT '',
  rank_change  TEXT,
  PRIMARY KEY (ranking_type, division, div_pos)
);

-- Every official list we know of, one snapshot per date it changed. 'C' and
-- 'IC' for champions, '1'..'15' otherwise. See ranking-history.ts.
CREATE TABLE IF NOT EXISTS ranking_history (
  ranking_type TEXT NOT NULL CHECK (ranking_type IN ('meta', 'media')),
  date         TEXT NOT NULL,
  division     TEXT NOT NULL,
  rank         TEXT NOT NULL,
  fighter_name TEXT NOT NULL,
  fighter_id   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (ranking_type, date, division, fighter_name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_ranking_history_fighter ON ranking_history(fighter_id, ranking_type, date, division, rank);

CREATE TABLE IF NOT EXISTS image_queue (
  fighter_id   TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS odds (
  fight_id   TEXT PRIMARY KEY,
  f1_open    TEXT,
  f1_close   TEXT,
  f2_open    TEXT,
  f2_close   TEXT,
  f1_history TEXT,
  f2_history TEXT,
  source_url TEXT,
  final      INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER
);

-- Pre-fight prop prices, kept separately from the two-way moneyline.
-- markets_json holds every named sportsbook quote (or the source's mean price
-- where no book column survives) and the fighter ids it was verified against.
-- final = 1 once read from the completed event's board: closing prices.
CREATE TABLE IF NOT EXISTS potential_matchups (
  id TEXT PRIMARY KEY,
  f1_id TEXT NOT NULL,
  f2_id TEXT NOT NULL,
  f1_name TEXT NOT NULL,
  f2_name TEXT NOT NULL,
  odds_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS method_odds (
  fight_id          TEXT PRIMARY KEY,
  markets_json      TEXT NOT NULL,
  source_url        TEXT NOT NULL,
  final             INTEGER NOT NULL DEFAULT 0,
  fetched_at        INTEGER NOT NULL
);

-- A verified link from our UFCStats identity to a complete professional
-- record source. A verified status is deliberately required before any of
-- the rows below are used: common names are never joined by name alone.
CREATE TABLE IF NOT EXISTS career_profiles (
  fighter_id       TEXT PRIMARY KEY,
  source           TEXT NOT NULL DEFAULT 'sherdog',
  source_url       TEXT,
  source_name      TEXT,
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'verified', 'not_found', 'ambiguous', 'error')),
  checked_at       INTEGER,
  fetched_at       INTEGER,
  error            TEXT NOT NULL DEFAULT '',
  source_wins      INTEGER,
  source_losses    INTEGER,
  source_draws     INTEGER,
  source_ncs       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_career_profiles_refresh
  ON career_profiles(status, checked_at);
-- Opponents in a history are linked to their own profile by source URL.
CREATE INDEX IF NOT EXISTS idx_career_profiles_source_url
  ON career_profiles(source_url);

-- All professional rows from the verified source are retained, including the
-- UFC rows used for reconciliation. Unmatched non-UFC rows are therefore the
-- exact, dated outside-UFC history; matched UFC rows cannot be double-counted.
CREATE TABLE IF NOT EXISTS career_bouts (
  fighter_id        TEXT NOT NULL,
  source            TEXT NOT NULL DEFAULT 'sherdog',
  source_bout_key   TEXT NOT NULL,
  source_order      INTEGER NOT NULL DEFAULT 0,
  date              TEXT NOT NULL,
  outcome           TEXT NOT NULL CHECK (outcome IN ('win', 'loss', 'draw', 'nc')),
  opponent_name     TEXT NOT NULL,
  opponent_norm     TEXT NOT NULL,
  opponent_url      TEXT,
  event_name        TEXT NOT NULL DEFAULT '',
  event_url         TEXT,
  method            TEXT NOT NULL DEFAULT '',
  round             TEXT NOT NULL DEFAULT '',
  time              TEXT NOT NULL DEFAULT '',
  is_ufc            INTEGER NOT NULL DEFAULT 0,
  ufc_fight_id      TEXT,
  PRIMARY KEY (fighter_id, source, source_bout_key)
);
CREATE INDEX IF NOT EXISTS idx_career_bouts_fighter_date
  ON career_bouts(fighter_id, date, source_order);
CREATE INDEX IF NOT EXISTS idx_career_bouts_ufc
  ON career_bouts(ufc_fight_id);
`);

const careerBoutColumns = db.prepare("PRAGMA table_info(career_bouts)").all() as { name: string }[];
if (!(db.prepare("PRAGMA table_info(polymarket_samples)").all() as { name: string }[]).some(column => column.name === "end_at")) {
  db.exec("ALTER TABLE polymarket_samples ADD COLUMN end_at INTEGER");
}
if (!careerBoutColumns.some((column) => column.name === "is_ufc")) {
  db.exec("ALTER TABLE career_bouts ADD COLUMN is_ufc INTEGER NOT NULL DEFAULT 0");
}

const fighterColumns = db.prepare("PRAGMA table_info(fighters)").all() as { name: string }[];
if (!fighterColumns.some((column) => column.name === "birth_date")) {
  db.exec("ALTER TABLE fighters ADD COLUMN birth_date TEXT NOT NULL DEFAULT ''");
}
if (!fighterColumns.some((column) => column.name === "birth_fetched_at")) {
  db.exec("ALTER TABLE fighters ADD COLUMN birth_fetched_at INTEGER");
}

// The event listing only marks that a belt is at stake. The fight-details page
// supplies the authoritative distinction between undisputed and interim belts.
const fightColumns = db.prepare("PRAGMA table_info(fights)").all() as { name: string }[];
if (!fightColumns.some((column) => column.name === "title_type")) {
  db.exec("ALTER TABLE fights ADD COLUMN title_type TEXT NOT NULL DEFAULT ''");
}
// Verdict MMA publishes two things UFCStats does not: every official judge's
// round card, and a large community aggregate. They live beside (rather than
// inside) the UFCStats payload so a normal stats refresh cannot erase them.
for (const [name, type] of [
  ["judge_rounds_json", "TEXT"],
  ["community_score_json", "TEXT"],
  ["verdict_checked_at", "INTEGER"],
  // Why the last Verdict read of this bout failed; NULL once one succeeds.
  ["verdict_error", "TEXT"],
  // Verdict's word on a bout being fought: its rounds and the fans' average
  // so far (verdict-live.ts). Rewritten every few seconds on fight night, so
  // it never moves the analytics revision.
  ["verdict_live_json", "TEXT"],
  // Verdict's fans' picks on this bout (verdict-picks.ts), read live by the
  // Predict tab alone.
  ["verdict_picks_json", "TEXT"],
  // MMA Decisions' word on points taken by the referee, including "none"
  // (point-deductions.ts), and when its page was last looked for.
  ["deductions_json", "TEXT"],
  ["deductions_checked_at", "INTEGER"],
  // The same page's media scores: journalists' cards (point-deductions.ts).
  ["media_scores_json", "TEXT"],
  // When the promotion's fight feed was last read for this decision's round
  // cards (ufc-judge-rounds.ts).
  ["ufc_rounds_checked_at", "INTEGER"],
] as const) {
  if (!fightColumns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE fights ADD COLUMN ${name} ${type}`);
  }
}
// Pages read before media scores were kept are offered to the hourly
// MMA Decisions pass again, which reads never-checked decisions newest first.
if (!fightColumns.some((column) => column.name === "media_scores_json")) {
  db.exec("UPDATE fights SET deductions_checked_at = NULL");
}
db.exec(`
  UPDATE fights
  SET title_type = CASE
    WHEN detail_json LIKE '%"titleBout":"interim"%' THEN 'interim'
    WHEN detail_json LIKE '%"titleBout":"title"%' THEN 'title'
    ELSE title_type
  END
  WHERE title_type = '' AND detail_json IS NOT NULL
`);

// UFC's first championship was called the Superfight Championship. UFCStats
// marks these five bouts with a belt but its historical headings do not use the
// modern "Title Bout" wording. Keep the immutable fight IDs explicit so no
// ordinary open-weight bout can be promoted by a fuzzy name/date heuristic.
// UFC 5 was the inaugural (drawn) title bout; UFC 6–9 continued that lineage.
db.exec(`
  UPDATE fights
  SET title_type = 'title',
      detail_json = CASE
        WHEN detail_json IS NULL THEN NULL
        ELSE json_set(detail_json, '$.titleBout', 'title')
      END
  WHERE title_fight = 1 AND id IN (
    'db8df615610f3632',
    'd62aec55bc142346',
    '3932f8e9a74f3d11',
    '16b4a0b06427f1ac',
    '6a060498e60756af'
  )
`);

// Earlier title typing treated tournament/TUF finals as UFC divisional belts.
// Re-fetch those authoritative headings once so they cannot create fake reigns.
if (getMeta("migration_title_types") !== "2") {
  db.exec(`
    UPDATE fights SET title_type = '', detail_json = NULL, detail_fetched_at = NULL
    WHERE title_fight = 1
  `);
  setMeta("migration_title_types", "2");
}

// Meta rankings were added alongside the traditional media-panel rankings.
// Rebuild the old single-source table once so both complete datasets can be
// stored without colliding on division/position. Existing rows are Media rows.
const rankingColumns = db.prepare("PRAGMA table_info(rankings)").all() as { name: string }[];
if (!rankingColumns.some((column) => column.name === "ranking_type")) {
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE rankings RENAME TO rankings_single_source;
      CREATE TABLE rankings (
        ranking_type TEXT NOT NULL CHECK (ranking_type IN ('meta', 'media')),
        division     TEXT NOT NULL,
        weight_limit TEXT NOT NULL DEFAULT '',
        div_pos      INTEGER NOT NULL,
        rank         TEXT NOT NULL,
        fighter_name TEXT NOT NULL,
        fighter_id   TEXT NOT NULL DEFAULT '',
        rank_change  TEXT,
        PRIMARY KEY (ranking_type, division, div_pos)
      );
      INSERT INTO rankings
        (ranking_type, division, weight_limit, div_pos, rank, fighter_name, fighter_id, rank_change)
      SELECT 'media', division, weight_limit, div_pos, rank, fighter_name, fighter_id, rank_change
      FROM rankings_single_source;
      DROP TABLE rankings_single_source;
      INSERT INTO meta (key, value) VALUES ('rankings_synced_at', '0')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value;
      COMMIT;
    `);
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The failing statement may already have ended the transaction.
    }
    throw err;
  }
}
db.exec("CREATE INDEX IF NOT EXISTS idx_rankings_fighter ON rankings(fighter_id, ranking_type)");

// Columns added after the first release; ignore "duplicate column" on re-run.
// The schedule columns hold what UFCStats has no notion of: when each segment
// of a card starts, and which segment a bout is on. Both come from ufc.com.
for (const alter of [
  "ALTER TABLE fighters ADD COLUMN bfo_url TEXT",
  "ALTER TABLE fighters ADD COLUMN bfo_checked_at INTEGER",
  "ALTER TABLE fights ADD COLUMN perf_bonus INTEGER",
  "ALTER TABLE fights ADD COLUMN fotn_bonus INTEGER",
  "ALTER TABLE events ADD COLUMN ufc_slug TEXT",
  "ALTER TABLE events ADD COLUMN main_card_at INTEGER",
  "ALTER TABLE events ADD COLUMN prelims_at INTEGER",
  "ALTER TABLE events ADD COLUMN early_prelims_at INTEGER",
  "ALTER TABLE events ADD COLUMN schedule_fetched_at INTEGER",
  "ALTER TABLE events ADD COLUMN segments_fetched_at INTEGER",
  "ALTER TABLE events ADD COLUMN bfo_url TEXT",
  "ALTER TABLE events ADD COLUMN bfo_checked_at INTEGER",
  "ALTER TABLE events ADD COLUMN bfo_final_at INTEGER",
  "ALTER TABLE fights ADD COLUMN segment TEXT",
  // The bout's place on ufc.com's card, main event 0. UFCStats appends a late
  // addition to the bottom of its list (`ord`), wherever it is booked; this is
  // where it is actually fought. NULL until ufc.com's page names the bout.
  "ALTER TABLE fights ADD COLUMN card_pos INTEGER",
  // How many rounds the bout is booked for, from ufc.com's live-card feed.
  // NULL until that feed has identified the bout; never inferred.
  "ALTER TABLE fights ADD COLUMN scheduled_rounds INTEGER",
  // Weigh-in misses, from the event's Wikipedia article: the weight in pounds
  // as text, "" when the article gives none, NULL when the fighter made weight
  // or the card has not been read (events.wiki_checked_at says which).
  "ALTER TABLE fights ADD COLUMN f1_weight_miss TEXT",
  "ALTER TABLE fights ADD COLUMN f2_weight_miss TEXT",
  "ALTER TABLE events ADD COLUMN wiki_title TEXT",
  "ALTER TABLE events ADD COLUMN wiki_checked_at INTEGER",
  // Nationality comes from the same verified professional-history page the
  // career record does, so it costs no extra source and cannot be attached to
  // a fighter whose identity was never established.
  "ALTER TABLE fighters ADD COLUMN country TEXT",
  "ALTER TABLE fighters ADD COLUMN country_code TEXT",
  "ALTER TABLE fighters ADD COLUMN birthplace TEXT",
  // ufc.com's full-body cut-out, kept beside the headshot rather than
  // replacing it: the two are different crops with different coverage, and the
  // interface offers both.
  "ALTER TABLE fighters ADD COLUMN photo_full_url TEXT",
  // When a bout's moneyline was last looked for, found or not. fetched_at only
  // moves when a price is stored, so on its own it can't tell "not posted yet"
  // from "never tried".
  "ALTER TABLE odds ADD COLUMN checked_at INTEGER",
  // Where a card is staged, from the promotion's own live-card feed: its
  // venue id (stable across renamings), the offset it was scheduled in, and
  // who carried each segment. Wikipedia's infobox adds the name the venue
  // had that night, attendance, gate and the article's background prose.
  "ALTER TABLE events ADD COLUMN ufc_event_id INTEGER",
  "ALTER TABLE events ADD COLUMN venue_id INTEGER",
  "ALTER TABLE events ADD COLUMN venue_name TEXT",
  "ALTER TABLE events ADD COLUMN venue_city TEXT",
  "ALTER TABLE events ADD COLUMN venue_state TEXT",
  "ALTER TABLE events ADD COLUMN venue_country TEXT",
  "ALTER TABLE events ADD COLUMN venue_tz TEXT",
  "ALTER TABLE events ADD COLUMN broadcast_json TEXT",
  "ALTER TABLE events ADD COLUMN venue_checked_at INTEGER",
  "ALTER TABLE events ADD COLUMN wiki_venue TEXT",
  "ALTER TABLE events ADD COLUMN wiki_city TEXT",
  "ALTER TABLE events ADD COLUMN attendance INTEGER",
  "ALTER TABLE events ADD COLUMN gate TEXT",
  "ALTER TABLE events ADD COLUMN wiki_background TEXT",
  "ALTER TABLE events ADD COLUMN wiki_info_checked_at INTEGER",
  // The referee the promotion has assigned to a bout, before UFCStats names one.
  "ALTER TABLE fights ADD COLUMN referee_assigned TEXT",
  // The agreed limit of a catchweight bout, in pounds, from Wikipedia (the
  // event's results table, else either fighter's record table). NULL until
  // found; catch_weight_checked_at says when it was last looked for.
  "ALTER TABLE fights ADD COLUMN catch_weight REAL",
  "ALTER TABLE fights ADD COLUMN catch_weight_checked_at INTEGER",
  // Signed on Wikipedia's roster list but not yet on UFCStats: a profile of
  // our own until UFCStats books them, when the real one takes over.
  "ALTER TABLE fighters ADD COLUMN signee INTEGER NOT NULL DEFAULT 0",
  // Late changes, from the event article's prose: whom a fighter replaced
  // (their name, "" when the article does not say, NULL when the fighter was
  // booked from the start), and 1 when they took the bout on short notice.
  "ALTER TABLE fights ADD COLUMN f1_replaced TEXT",
  "ALTER TABLE fights ADD COLUMN f2_replaced TEXT",
  "ALTER TABLE fights ADD COLUMN f1_short_notice INTEGER",
  "ALTER TABLE fights ADD COLUMN f2_short_notice INTEGER",
  // The replaced fighter's profile, and the notice the article states
  // ("10 days", "under 2 weeks", "fight week"); NULL when it doesn't.
  "ALTER TABLE fights ADD COLUMN f1_replaced_id TEXT",
  "ALTER TABLE fights ADD COLUMN f2_replaced_id TEXT",
  "ALTER TABLE fights ADD COLUMN f1_notice TEXT",
  "ALTER TABLE fights ADD COLUMN f2_notice TEXT",
  // Bouts announced for the card that never happened on it, as JSON:
  // [{ f1, f2, f1_id, f2_id, division, reason }].
  "ALTER TABLE events ADD COLUMN cancelled_json TEXT",
  // What each fighter was paid, as published (fight-pay.ts): disclosed
  // purses and bonus amounts, as JSON. The card
  // records when its sources were last read and what in them could not be.
  "ALTER TABLE fights ADD COLUMN pay_json TEXT",
  "ALTER TABLE events ADD COLUMN pay_checked_at INTEGER",
  "ALTER TABLE events ADD COLUMN pay_issues_json TEXT",
  // Beside a coming bout's moneyline: each sportsbook's own price from the
  // card's BestFightOdds board, and Kalshi's market (each side's chance and
  // contracts traded), as JSON keyed to the fighter pair they were read for.
  "ALTER TABLE odds ADD COLUMN books_json TEXT",
  "ALTER TABLE odds ADD COLUMN kalshi_json TEXT",
  // Kalshi's winner price by the hour, for its chart: { at, f1_id, points: [{ at, p }] }.
  "ALTER TABLE odds ADD COLUMN kalshi_history_json TEXT",
]) {
  try {
    db.exec(alter);
  } catch (error) {
    // A repeat startup is normal. A failed migration must block readiness.
    if (!(error instanceof Error && error.message.startsWith("duplicate column name: "))) throw error;
  }
}

// Full-body pictures arrived after every fighter's headshot was checked;
// clearing the stamp lets the image pass collect them, most-visible first.
if (getMeta("migration_full_body_photos") !== "1") {
  db.exec("UPDATE fighters SET photo_checked_at = NULL WHERE photo_full_url IS NULL");
  setMeta("migration_full_body_photos", "1");
}

// Directory imports previously marked headshot-only rows as fully checked.
// Retry those athlete pages once now that the directory leaves the stamp alone.
if (getMeta("migration_directory_image_checks") !== "1") {
  db.exec("UPDATE fighters SET photo_checked_at = NULL WHERE photo_full_url IS NULL OR photo_full_url = ''");
  setMeta("migration_directory_image_checks", "1");
}

// ufc.com silhouettes were once stored as real pictures and would never be
// replaced, so clear them for the image pass to retry (v2: the directory pass
// also wrote them back).
if (getMeta("migration_placeholder_photos_v2") !== "1") {
  db.exec(`
    UPDATE fighters SET photo_checked_at = NULL,
      photo_url = CASE WHEN photo_url LIKE '%no-profile-image%' OR photo_url LIKE '%silhouette%'
                         OR photo_url LIKE '%shadow%' THEN NULL ELSE photo_url END,
      photo_full_url = CASE WHEN photo_full_url LIKE '%no-profile-image%' OR photo_full_url LIKE '%silhouette%'
                         OR photo_full_url LIKE '%shadow%' THEN NULL ELSE photo_full_url END
    WHERE photo_url LIKE '%no-profile-image%' OR photo_url LIKE '%silhouette%' OR photo_url LIKE '%shadow%'
       OR photo_full_url LIKE '%no-profile-image%' OR photo_full_url LIKE '%silhouette%' OR photo_full_url LIKE '%shadow%'
  `);
  setMeta("migration_placeholder_photos_v2", "1");
}

// Replacements and short notice are read with the rest of the event
// article; past cards were read before that, so read them once more
// (v3: months and acronyms were read as the replaced fighter's name;
// v4: cited replacement reports also retain the announcement date;
// v5: "X was expected to face Y, but … was replaced by Z" and "Y instead faced
// Z" after X withdrew name X, so cards with an unnamed replacement are read again;
// v6: "replaced by Bruno Silva" was read as Ariane da Silva on her card, and a
// cancellation told as another card's history was read as this card's, so
// every past card is read again).
if (getMeta("migration_bout_changes") !== "6") {
  db.exec("UPDATE events SET wiki_info_checked_at = NULL WHERE complete = 1");
  setMeta("migration_bout_changes", "6");
}

// A bare surname could be attributed to a card fighter when the article meant
// a namesake (Michel Pereira's miss on Alex Pereira's bout). Read the weigh-ins
// of cards with a stored miss once more; recent cards keep their confirmed read.
// v2: "128, 129, 160 and 120 pounds" lists, "da Silva", and the other fighter
// of "the bout between X and Y" were misread.
if (getMeta("migration_weight_miss_namesakes") !== "2") {
  db.exec(`UPDATE events SET wiki_checked_at = NULL WHERE complete = 1 AND date < date('now', '-30 day')
    AND id IN (SELECT event_id FROM fights WHERE f1_weight_miss IS NOT NULL OR f2_weight_miss IS NOT NULL)`);
  setMeta("migration_weight_miss_namesakes", "2");
}

// A pass whose MMA Decisions requests all failed (the site refused production
// with a 403) still marked every decision it was given as checked. Decisions
// with nothing stored are offered to the hourly pass again.
if (getMeta("migration_unread_mma_decisions") !== "1") {
  db.exec(`UPDATE fights SET deductions_checked_at = NULL
    WHERE deductions_checked_at IS NOT NULL AND deductions_json IS NULL AND media_scores_json IS NULL`);
  setMeta("migration_unread_mma_decisions", "1");
}

// Media cards naming a surname both fighters share ("Silva" for Karine Silva
// against Ariane da Silva) were dropped; the stored cards are placed again.
// MMA Decisions refuses production, so they would never be re-read.
if (getMeta("migration_media_shared_surnames") !== "1") {
  const rows = db.prepare(`SELECT id, f1_name, f2_name, media_scores_json FROM fights
    WHERE media_scores_json LIKE '%"dropped":[{%'`).all() as { id: string; f1_name: string; f2_name: string; media_scores_json: string }[];
  const update = db.prepare("UPDATE fights SET media_scores_json = ? WHERE id = ?");
  for (const row of rows) {
    const placed = replaceDroppedMedia(row.media_scores_json, row.f1_name, row.f2_name);
    if (placed) update.run(placed, row.id);
  }
  setMeta("migration_media_shared_surnames", "1");
}

if (getMeta("migration_career_identity_and_unlinked_bouts") !== "1") {
  db.exec("UPDATE career_profiles SET checked_at = NULL WHERE status != 'verified'");
  setMeta("migration_career_identity_and_unlinked_bouts", "1");
}

if (getMeta("migration_ring_names") !== "1") {
  db.exec("UPDATE career_profiles SET checked_at = 0 WHERE status IN ('not_found', 'ambiguous')");
  setMeta("migration_ring_names", "1");
}

// Old reads can outlive fixes to the source parsers. Remove only metadata
// contradicted by the card's location, then let the normal sync fill it again.
if (getMeta("migration_stale_source_metadata") !== "1") {
  const events = db.prepare("SELECT id, location, venue_city, wiki_city FROM events").all() as
    { id: string; location: string; venue_city: string | null; wiki_city: string | null }[];
  const clearFeed = db.prepare(`UPDATE events SET ufc_event_id = NULL, venue_id = NULL, venue_name = NULL,
    venue_city = NULL, venue_state = NULL, venue_country = NULL, venue_tz = NULL, broadcast_json = NULL,
    venue_checked_at = NULL WHERE id = ?`);
  const clearOfficials = db.prepare("UPDATE fights SET referee_assigned = NULL, scheduled_rounds = NULL WHERE event_id = ?");
  const clearArticle = db.prepare(`UPDATE events SET wiki_venue = NULL, wiki_city = NULL, attendance = NULL,
    gate = NULL, wiki_background = NULL, wiki_info_checked_at = NULL WHERE id = ?`);
  for (const event of events) {
    if (!samePlace(event.venue_city, event.location.split(",")[0])) {
      clearFeed.run(event.id);
      clearOfficials.run(event.id);
    }
    if (!samePlace(event.wiki_city, event.location)) clearArticle.run(event.id);
  }
  db.exec("UPDATE career_profiles SET checked_at = 0 WHERE status IN ('not_found', 'ambiguous') AND source_url IS NOT NULL");
  db.exec("DELETE FROM meta WHERE key = 'roster_moves_checked_at'");
  // Repair legacy chart/range prices through the source queue, retaining the
  // existing values until a fighter-page read supplies their replacement.
  const odds = db.prepare("SELECT fight_id, f1_close, f2_close FROM odds WHERE f1_close IS NOT NULL OR f2_close IS NOT NULL").all() as
    { fight_id: string; f1_close: string | null; f2_close: string | null }[];
  const queue = db.prepare(`INSERT INTO refresh_jobs (key, available_at, cooldown_ms) VALUES (?, ?, 86400000)
    ON CONFLICT(key) DO UPDATE SET state = 'queued', available_at = excluded.available_at, attempts = 0, error = ''`);
  for (const row of odds) if (!consistentMoneyline(row.f1_close, row.f2_close)) queue.run(`moneyline:${row.fight_id}`, Date.now());
  setMeta("migration_stale_source_metadata", "1");
}

}

export function getMeta(key: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

export function metaAgeMs(key: string): number {
  const v = getMeta(key);
  return v ? Date.now() - Number(v) : Infinity;
}

export function touchMeta(key: string): void {
  setMeta(key, String(Date.now()));
}

// Cached fight details predate the per-round tables and the f1/f2-normalised
// scorecards. Drop the stale copies so they are re-fetched (lazily, on first
// view) in the current shape.
if (process.env.DB_INIT !== "0") {
if (getMeta("migration_detail_rounds") !== "2") {
  db.exec(
    `UPDATE fights SET detail_json = NULL, detail_fetched_at = NULL
     WHERE detail_json LIKE '%"past"%'
       AND (detail_json NOT LIKE '%totalsRounds%'
            OR (detail_json LIKE '%judges%' AND detail_json NOT LIKE '%f1Score%'))`,
  );
  setMeta("migration_detail_rounds", "2");
}

// v1: every stat table on a fight-details page was read by column position, but
// the page orders the fighters by the original bout order while the event page
// puts the winner first — so roughly half of all cached details had both
// fighters' stats swapped. v2: details now also carry which belt is on the line
// (interim vs undisputed), which only the fight-details page names. Either way
// the fix is the same — drop the cached copies and let them re-fetch.
if (getMeta("migration_detail_fighter_order") !== "2") {
  db.exec("UPDATE fights SET detail_json = NULL, detail_fetched_at = NULL WHERE detail_json IS NOT NULL");
  setMeta("migration_detail_fighter_order", "2");
}

// Props before v4 were either stored without fighter ids or hidden behind a
// timestamp gate, and older boards were never priced. Re-read every board.
if (getMeta("migration_method_odds") !== "4") {
  db.exec("DELETE FROM method_odds");
  db.exec("UPDATE events SET bfo_checked_at = NULL, bfo_final_at = NULL");
  setMeta("migration_method_odds", "4");
}

// Event boards now also fill moneylines the fighter pages missed. Re-read the
// completed cards that still have a fight without one (props already stored
// as final are skipped, so this costs a board request, not a re-scrape).
if (getMeta("migration_board_moneyline") !== "2") {
  db.exec(`UPDATE events SET bfo_final_at = NULL WHERE complete = 1 AND id IN (
    SELECT f.event_id FROM fights f LEFT JOIN odds o ON o.fight_id = f.id WHERE o.f1_close IS NULL)`);
  // Fighter pages now also yield bouts filed under the source's undated
  // "Future Events" page; rescan fighters who still have a missing line.
  db.exec(`UPDATE fighters SET bfo_checked_at = NULL WHERE id IN (
    SELECT f.f1_id FROM fights f JOIN events e ON e.id = f.event_id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 1 AND o.f1_close IS NULL
    UNION SELECT f.f2_id FROM fights f JOIN events e ON e.id = f.event_id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE e.complete = 1 AND o.f1_close IS NULL)`);
  setMeta("migration_board_moneyline", "2");
}

// BestFightOdds moved each bout's matchup id in October 2026 and its boards
// read as empty until the parser caught up, so cards finished in that window
// were marked read in full with props or a board-only closing line missing.
// Read those again; stored prices stay (final rows are skipped, and a line is
// only filled where none is stored).
if (getMeta("migration_bfo_markup_gap") !== "2") {
  db.prepare(`UPDATE events SET bfo_final_at = NULL WHERE complete = 1 AND bfo_final_at >= ? AND id IN (
    SELECT f.event_id FROM fights f LEFT JOIN method_odds m ON m.fight_id = f.id LEFT JOIN odds o ON o.fight_id = f.id
    WHERE m.fight_id IS NULL OR o.f1_close IS NULL)`).run(Date.parse("2026-10-15T00:00:00Z"));
  setMeta("migration_bfo_markup_gap", "2");
}

// Knockout and Submission of the Night (the pre-2014 performance awards) were
// not read before. Re-read bonuses for every card from those years.
if (getMeta("migration_bonus_kinds") !== "1") {
  db.exec("UPDATE fights SET perf_bonus = NULL WHERE event_id IN (SELECT id FROM events WHERE date < '2014-07-01')");
  setMeta("migration_bonus_kinds", "1");
}

// A decision's kind now follows its three cards when UFCStats' label
// contradicts them (judge-scorecards.ts, decisionFromCards).
if (getMeta("migration_decision_kinds") !== "1") {
  const fix = db.prepare("UPDATE fights SET method = ? WHERE id = ?");
  for (const row of db.prepare("SELECT id, method, f1_outcome, detail_json FROM fights WHERE method IN ('U-DEC', 'S-DEC', 'M-DEC') AND detail_json LIKE '%\"judges\"%'").all() as
    { id: string; method: string; f1_outcome: string | null; detail_json: string }[]) {
    let judges: unknown = null;
    try { judges = JSON.parse(row.detail_json).judges; } catch { /* unreadable: keep */ }
    const method = decisionFromCards(row.method, row.f1_outcome, judges);
    if (method !== row.method) fix.run(method, row.id);
  }
  setMeta("migration_decision_kinds", "1");
}

// Sherdog profiles without a flag image left their fighters without a code.
if (getMeta("migration_flagless_countries") !== "1") {
  const fix = db.prepare("UPDATE fighters SET country_code = ? WHERE id = ?");
  for (const row of db.prepare("SELECT id, country FROM fighters WHERE country != '' AND (country_code IS NULL OR country_code = '')").all() as { id: string; country: string }[]) {
    const code = flaglessCountryCode(row.country);
    if (code) fix.run(code, row.id);
  }
  setMeta("migration_flagless_countries", "1");
}

// Data revisions survive process boundaries without invalidating analytics on
// scheduler heartbeats, refresh queues, or unchanged scraper checks.
// Each recent UFC fighter's status on their ufc.com athlete page. left_at is
// when we saw it go from active to not fighting: the moment they left the roster.
db.exec(`CREATE TABLE IF NOT EXISTS ufc_status (
  fighter_id TEXT PRIMARY KEY,
  url        TEXT,
  status     TEXT,
  checked_at INTEGER NOT NULL,
  left_at    INTEGER
)`);
// The news feeds' items, kept a month (news.ts). Not a revision table:
// news arriving must not rebuild the fight index.
db.exec(`CREATE TABLE IF NOT EXISTS news (
  url          TEXT PRIMARY KEY,
  source       TEXT NOT NULL,
  title        TEXT NOT NULL,
  summary      TEXT NOT NULL DEFAULT '',
  categories   TEXT NOT NULL DEFAULT '[]',
  published_at INTEGER NOT NULL,
  seen_at      INTEGER NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_news_published ON news(published_at)");
// Outlets' pictures were kept at first and are no longer shown.
if (db.prepare("SELECT 1 FROM pragma_table_info('news') WHERE name = 'image'").get()) db.exec("ALTER TABLE news DROP COLUMN image");
// The article as the feed gives it, for Gemini to read (news-ai.ts), and its
// reading, kept on the story's first report: whether it is news (NULL until
// read), the story it repeats, and what it says.
if (!db.prepare("SELECT 1 FROM pragma_table_info('news') WHERE name = 'ai_keep'").get()) {
  db.exec("ALTER TABLE news ADD COLUMN body TEXT NOT NULL DEFAULT ''");
  db.exec("ALTER TABLE news ADD COLUMN ai_keep INTEGER");
  db.exec("ALTER TABLE news ADD COLUMN ai_same TEXT");
  db.exec("ALTER TABLE news ADD COLUMN ai_summary TEXT NOT NULL DEFAULT ''");
}
// Bookings that fell through, as FightOdds.io's boards keep them on the card
// they were booked for (cancelled-bouts.ts). Ids are UFCStats', as the board
// files each corner; a corner it hasn't linked is matched by name, or left null.
db.exec(`CREATE TABLE IF NOT EXISTS cancelled_bouts (
  slug         TEXT PRIMARY KEY,
  board_pk     INTEGER NOT NULL,
  date         TEXT NOT NULL,
  event_name   TEXT NOT NULL,
  weight_class TEXT NOT NULL DEFAULT '',
  f1_id        TEXT,
  f2_id        TEXT,
  f1_name      TEXT NOT NULL,
  f2_name      TEXT NOT NULL,
  checked_at   INTEGER NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_cancelled_bouts_f1 ON cancelled_bouts(f1_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_cancelled_bouts_f2 ON cancelled_bouts(f2_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_cancelled_bouts_board ON cancelled_bouts(board_pk)");
// Pairings UFCStats listed on a card and then dropped before they were
// fought (or gave one corner a new opponent): cancellations seen at first
// hand, with both fighters' ids, whatever FightOdds.io or an article says.
// Stored with f1_id < f2_id. Listed once a later read confirms the drop; a
// pairing listed on the card again is no longer dropped and its row goes.
// The table's drafts (preview builds only) lacked these columns: their rows
// predate the rules, so it starts again.
const droppedColumns = (db.prepare("PRAGMA table_info(dropped_bouts)").all() as { name: string }[]).map((column) => column.name);
if (droppedColumns.length && !["confirmed", "moved"].every((name) => droppedColumns.includes(name))) db.exec("DROP TABLE dropped_bouts");
db.exec(`CREATE TABLE IF NOT EXISTS dropped_bouts (
  event_id     TEXT NOT NULL,
  f1_id        TEXT NOT NULL,
  f2_id        TEXT NOT NULL,
  fight_id     TEXT NOT NULL,
  weight_class TEXT NOT NULL DEFAULT '',
  f1_name      TEXT NOT NULL,
  f2_name      TEXT NOT NULL,
  dropped_at   INTEGER NOT NULL,
  confirmed    INTEGER NOT NULL DEFAULT 0,
  -- UFCStats put the bout (fight_id) on another card: shown as moved there.
  moved        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, f1_id, f2_id)
) WITHOUT ROWID`);
// Who dropped it, when not UFCStats: ufc.com's card, while UFCStats can't be read.
if (!(db.prepare("PRAGMA table_info(dropped_bouts)").all() as { name: string }[]).some((column) => column.name === "source_url")) {
  db.exec("ALTER TABLE dropped_bouts ADD COLUMN source_url TEXT");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_dropped_bouts_f1 ON dropped_bouts(f1_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_dropped_bouts_f2 ON dropped_bouts(f2_id)");
// Whom a fighter replaced, for the bookings a profile lists as fallen through.
db.exec("CREATE INDEX IF NOT EXISTS idx_fights_f1_replaced ON fights(f1_replaced_id) WHERE f1_replaced_id IS NOT NULL");
db.exec("CREATE INDEX IF NOT EXISTS idx_fights_f2_replaced ON fights(f2_replaced_id) WHERE f2_replaced_id IS NOT NULL");
// Each FightOdds.io UFC board and when its cancelled bouts were last read.
db.exec(`CREATE TABLE IF NOT EXISTS cancelled_boards (
  pk       INTEGER PRIMARY KEY,
  date     TEXT NOT NULL,
  slug     TEXT NOT NULL,
  name     TEXT NOT NULL,
  read_at  INTEGER,
  error    TEXT NOT NULL DEFAULT ''
)`);
// Each athlete's anti-doping tests a year as the program lists them, and the
// fighter the name was tied to (antidoping.ts), re-linked after every read.
db.exec(`CREATE TABLE IF NOT EXISTS antidoping_tests (
  year       INTEGER NOT NULL,
  name       TEXT NOT NULL,
  tests      INTEGER NOT NULL,
  fighter_id TEXT,
  PRIMARY KEY (year, name)
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_antidoping_fighter ON antidoping_tests(fighter_id)");
db.exec("CREATE TABLE IF NOT EXISTS data_revisions (key TEXT PRIMARY KEY, value INTEGER NOT NULL)");
for (const key of ["analytics", "profiles", "search"]) {
  db.prepare("INSERT OR IGNORE INTO data_revisions VALUES (?, 0)").run(key);
}
const revisionTables: Record<string, string[]> = {
  fighters: ["analytics", "profiles", "search"],
  events: ["analytics", "profiles", "search"],
  fights: ["analytics", "profiles", "search"],
  odds: ["analytics", "profiles"],
  method_odds: ["profiles"],
  potential_matchups: ["profiles"],
  career_profiles: ["analytics", "profiles"],
  career_bouts: ["analytics", "profiles"],
  rankings: ["profiles"],
  ranking_history: ["profiles"],
  cancelled_bouts: ["profiles"],
  dropped_bouts: ["profiles"],
  antidoping_tests: ["profiles"],
};
for (const [table, revisions] of Object.entries(revisionTables)) {
  const checkTimestamps = new Set(["detail_fetched_at", "birth_fetched_at", "photo_checked_at", "bfo_checked_at", "bfo_final_at",
    "schedule_fetched_at", "segments_fetched_at", "wiki_checked_at", "fetched_at", "checked_at",
    "venue_checked_at", "wiki_info_checked_at", "catch_weight_checked_at", "verdict_checked_at", "verdict_error", "verdict_live_json", "verdict_picks_json", "deductions_checked_at", "ufc_rounds_checked_at",
    // Read live by the matchup alone; no index or list is built from it.
    "media_scores_json", "pay_json", "pay_checked_at", "pay_issues_json"]);
  const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[])
    .map(row => row.name).filter(name => !checkTimestamps.has(name));
  for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
    // Lines on bouts not yet fought move every few minutes in fight week, and
    // analytics (the fight index) reads odds only for bouts with a result: a
    // moving line must not rebuild every query worker.
    const fought = table === "odds" ? `EXISTS (SELECT 1 FROM fights WHERE id = ${operation === "DELETE" ? "OLD" : "NEW"}.fight_id
      AND (f1_outcome IS NOT NULL OR f2_outcome IS NOT NULL))` : "";
    const always = revisions.filter(key => !fought || key !== "analytics").map(key => `'${key}'`).join(",");
    const update = `UPDATE data_revisions SET value = value + 1 WHERE key IN (${always})${fought ? ` OR (key = 'analytics' AND ${fought})` : ""};`;
    const changed = columns.map(name => `OLD.${name} IS NOT NEW.${name}`);
    if (table === "fights") changed.push("(OLD.detail_fetched_at IS NULL) != (NEW.detail_fetched_at IS NULL)");
    if (table === "events") changed.push("(OLD.wiki_checked_at >= unixepoch(OLD.date) * 1000) IS NOT (NEW.wiki_checked_at >= unixepoch(NEW.date) * 1000)");
    const condition = operation === "UPDATE" ? `WHEN ${changed.join(" OR ")}` : "";
    // A trigger lists the columns it watches, so one created before a column
    // was added would miss changes to it: rebuild any whose text differs.
    const name = `revision_${table}_${operation.toLowerCase()}`;
    const sql = `CREATE TRIGGER ${name} AFTER ${operation} ON ${table}
      ${condition} BEGIN ${update} END`;
    const existing = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string } | undefined;
    if (existing?.sql === sql) continue;
    db.exec(`DROP TRIGGER IF EXISTS ${name}`);
    db.exec(sql);
  }
}
// Reviewed source omissions are repaired only after schema and revision triggers exist.
repairVerifiedPointDeductions(db);
}

export function dataRevision(key: "analytics" | "profiles" | "search"): string {
  const row = prepared("SELECT value FROM data_revisions WHERE key = ?").get(key) as { value: number };
  return String(row.value);
}
