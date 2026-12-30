import type { TestContext } from "node:test";
import { db } from "./db.ts";

// Feed reads commit their own transactions. Save and restore the whole rows
// in SQLite, including article bodies and feed state, without per-row commits.
export function emptyNews(t: TestContext) {
  db.exec(`
    CREATE TEMP TABLE saved_news AS SELECT * FROM news;
    CREATE TEMP TABLE saved_news_meta AS SELECT * FROM meta WHERE key GLOB 'news_*';
    DELETE FROM news;
  `);
  t.after(() => db.exec(`
    DELETE FROM news;
    INSERT INTO news SELECT * FROM saved_news;
    DROP TABLE saved_news;
    DELETE FROM meta WHERE key GLOB 'news_*';
    INSERT INTO meta SELECT * FROM saved_news_meta;
    DROP TABLE saved_news_meta;
  `));
}
