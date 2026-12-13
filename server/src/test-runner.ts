import { DatabaseSync, backup } from "node:sqlite";
import { constants, copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const serverDir = fileURLToPath(new URL("..", import.meta.url));
const src = path.join(serverDir, "src");
const available = (await readdir(src, { recursive: true })).filter(file => file.endsWith(".test.ts"));
const requested = process.argv.slice(2);
const files = (requested.length ? requested : available).map(file => {
  if (!available.includes(file)) throw new Error(`Unknown test under server/src: ${file}`);
  return path.join(src, file);
});
const temporary = await mkdtemp(path.join(tmpdir(), "ufcsh-tests-"));
try {
  const destination = path.join(temporary, "ufc.db");
  if (process.env.UFC_TEST_SEED) {
    // refresh-seed publishes a closed, standalone backup. Even opening it
    // read-only with SQLite can create -wal and -shm files beside the seed.
    await copyFile(process.env.UFC_TEST_SEED, destination, constants.COPYFILE_FICLONE);
    delete process.env.UFC_TEST_SEED;
  } else {
    // An ordinary DATA_DIR can have uncheckpointed writes in its WAL.
    const source = path.join(process.env.DATA_DIR || path.join(serverDir, "data"), "ufc.db");
    const original = new DatabaseSync(source, { readOnly: true });
    try { await backup(original, destination); }
    finally { original.close(); }
  }
  process.env.DATA_DIR = temporary;
  process.env.DB_INIT = "1";
  const { db } = await import("./db.ts");
  db.close();
  // Several files hold write transactions across awaits. One archive copy
  // cannot be safely shared by concurrent writers, even with WAL enabled.
  const child = spawn(process.execPath, ["--test", "--test-concurrency=1", ...files], {
    cwd: serverDir, stdio: "inherit",
    env: { ...process.env, NODE_ENV: "test", DB_INIT: "0", NO_SYNC: "1", API_WORKERS: "0" },
  });
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", code => resolve(code ?? 1));
  });
} finally { await rm(temporary, { recursive: true, force: true }); }
