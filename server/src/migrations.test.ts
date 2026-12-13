import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ScoringStore } from "./scoring.ts";

function migrate(directory: string) {
  return spawnSync(process.execPath, [new URL("./db.ts", import.meta.url).pathname], {
    env: { ...process.env, DATA_DIR: directory, DB_INIT: "1", NO_SYNC: "1" }, encoding: "utf8",
  });
}

test("legacy archive and scorer data survive two startups with intact databases", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ufcsh-migrate-"));
  try {
    const archive = path.join(dir, "ufc.db"), scoring = path.join(dir, "scoring.db");
    const old = new DatabaseSync(archive);
    old.exec(`CREATE TABLE rankings (division TEXT, weight_limit TEXT, div_pos INTEGER, rank TEXT,
      fighter_name TEXT, fighter_id TEXT, rank_change TEXT, PRIMARY KEY (division, div_pos));
      INSERT INTO rankings VALUES ('Test', '', 1, '1', 'Fixture', 'abc', NULL)`);
    old.close();
    const accounts = new DatabaseSync(scoring);
    accounts.exec(`CREATE TABLE scorers (user_id TEXT PRIMARY KEY, public_id TEXT NOT NULL UNIQUE);
      INSERT INTO scorers VALUES ('private', 'public')`);
    accounts.close();

    for (let pass = 0; pass < 2; pass++) {
      const result = migrate(dir);
      assert.equal(result.status, 0, result.stderr);
      const db = new DatabaseSync(archive);
      const store = new ScoringStore(scoring, () => []);
      try {
        assert.equal(db.prepare("SELECT fighter_id FROM rankings WHERE ranking_type = 'media'").get()?.fighter_id, "abc");
        assert.equal(store.db.prepare("SELECT public_id FROM scorers WHERE created_at IS NOT NULL").get()?.public_id, "public");
        for (const connection of [db, store.db]) {
          assert.equal(connection.prepare("PRAGMA quick_check").get()?.quick_check, "ok");
          assert.equal(connection.prepare("PRAGMA foreign_key_check").get(), undefined);
        }
      } finally { db.close(); store.db.close(); }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a failed column migration stops startup at the offending ALTER", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ufcsh-invalid-schema-"));
  try {
    const db = new DatabaseSync(path.join(dir, "ufc.db"));
    db.exec("CREATE VIEW odds AS SELECT 1 AS fight_id");
    db.close();
    const result = migrate(dir);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Cannot add a column to a view/i);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
