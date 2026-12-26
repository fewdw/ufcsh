import type { IncomingMessage, ServerResponse } from "node:http";
import { RateLimiter, clientAddress } from "./api-policy.ts";
import { authenticateScorer, scoringOrigins, scorerEmail } from "./scoring-http.ts";
import { fightIsUnderway, verdictLive } from "./live-state.ts";
import { ScoringError, scoringEligibility, type ScoringFight, type ScoringStore } from "./scoring.ts";
import type { AdminStore } from "./admins.ts";
import type { ReportStore } from "./reports.ts";
import type { CommentStore } from "./comments.ts";
import type { ErrorList } from "./error-log.ts";
import { SLOW_MAX_HOURS } from "./slow-log.ts";
import { isTrafficRange, type TrafficRange } from "./traffic-history.ts";
import { parseLimits, type ApiActivity } from "./api-activity.ts";
import { reportFailure } from "./request-failures.ts";

/** A bout the panel can release rounds for: everything on a card being fought
 *  today, whether or not the feed has noticed it has started. Listed in the
 *  order they are fought: opening bout first. */
export type AdminLiveFight = ScoringFight & { ord: number };

export type AdminHandlerOptions = {
  admins: AdminStore;
  scores: ScoringStore;
  reports: ReportStore;
  /** Fight discussions: the reported-comment queue and account mutes. */
  comments?: CommentStore;
  /** The data-quality report, which may be computed in a query worker. */
  report: () => Promise<unknown>;
  runAction: (action: string, target: string, actor: string) => Promise<unknown>;
  /** Live server health and traffic for the dashboard. */
  activity?: ApiActivity;
  metrics?: () => unknown;
  /** Traffic kept on disk across restarts, for one time range. */
  traffic?: (range: TrafficRange) => unknown;
  /** Every account, with what Clerk knows about each (Admin → Accounts). */
  accounts?: () => Promise<unknown>;
  /** Failing addresses, recent sync failures and how current each source is. */
  errors?: () => unknown;
  /** Clears one row of a list on Admin → Errors, or the whole list. */
  clearErrors?: (clear: ClearErrors) => void;
  /** Addresses that answered slowly, by address and by route (Admin → Slow). */
  slow?: (hours: number) => unknown;
  canAct: () => boolean;
  /** Gemini on /news: its state, and the switch that turns it off. */
  newsAi?: { status: () => unknown; set: (on: boolean) => unknown };
  liveFights: () => AdminLiveFight[];
  /** The bout on now — the one the site's LIVE tag names — and whether it has
   *  started. Defaults to the first bout without a result. */
  currentBout?: () => { id: string; live: boolean } | null;
  authenticate?: (req: IncomingMessage) => Promise<string>;
  emailOf?: (userId: string) => Promise<string | null>;
  now?: () => number;
};

export type ClearErrors =
  | { list: ErrorList; row?: { status: number; method: string; path: string } }
  | { list: "sync"; row?: { job: string; error: string } };

/** A row that does not parse is refused: it must never read as "the whole list". */
function clearRequest(body: unknown): ClearErrors {
  const { list, row } = (body ?? {}) as { list?: unknown; row?: Record<string, unknown> | null };
  if (list !== "server" && list !== "notFound" && list !== "sync") throw new ScoringError(400, "Unknown error list.");
  if (row === undefined) return { list };
  if (list === "sync") {
    if (typeof row?.job === "string" && typeof row.error === "string") return { list, row: { job: row.job, error: row.error } };
  } else if (Number.isInteger(row?.status) && typeof row?.method === "string" && typeof row.path === "string") {
    return { list, row: { status: row.status as number, method: row.method, path: row.path } };
  }
  throw new ScoringError(400, "Unknown error row.");
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") throw new ScoringError(415, "Send JSON.");
  if (Number(req.headers["content-length"]) > 4096) { req.resume(); throw new ScoringError(413, "Request is too large."); }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new ScoringError(413, "Request is too large.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new ScoringError(400, "Invalid JSON."); }
}

/**
 * Everything behind /admin. Every route here is identified by the verified
 * email on a Clerk account and checked against the administrator list on each
 * request, so removing someone takes effect on their next click rather than
 * whenever a token happens to expire.
 */
export function createAdminHandler(options: AdminHandlerOptions) {
  const { admins, scores, reports, comments, report, runAction, canAct, liveFights, metrics, traffic, accounts, errors, clearErrors, slow, newsAi } = options;
  const currentBout = options.currentBout ?? (() => {
    const bout = liveFights().find(fight => fight.f1_outcome == null && fight.f2_outcome == null);
    return bout ? { id: bout.id, live: false } : null;
  });
  const authenticate = options.authenticate ?? authenticateScorer;
  const emailOf = options.emailOf ?? scorerEmail;
  const now = options.now ?? Date.now;
  const limiter = new RateLimiter();

  const describe = (fight: AdminLiveFight) => {
    const released = scores.openRounds(fight.id);
    const eligibility = scoringEligibility(fight, now(), released);
    let detail: any = null;
    try { detail = fight.detail_json ? JSON.parse(fight.detail_json) : null; } catch { /* unreadable feed */ }
    return {
      id: fight.id, ord: fight.ord,
      f1_name: fight.f1_name, f2_name: fight.f2_name, weight_class: fight.weight_class,
      event: { id: fight.event_id, name: fight.event_name, date: fight.event_date },
      complete: fight.f1_outcome != null || fight.f2_outcome != null,
      scheduled: eligibility.scheduled,
      /** What the feed and Verdict MMA have started by themselves, which the panel cannot lower. */
      feedRounds: Math.max(detail?.totalsRounds?.rounds?.length ?? 0, detail?.sigStrikesRounds?.rounds?.length ?? 0, verdictLive(fight)?.started ?? 0),
      openRounds: released,
      /** Started by the feed's own word, which the panel cannot take back. */
      underway: fightIsUnderway(fight),
      /** The panel's live switch: 1 marked live, -1 held at Next, 0 untouched. */
      mark: scores.liveMark(fight.id),
      available: eligibility.available,
      state: eligibility.state,
      /** Cards holding each round, kept while a round is closed again. */
      scored: scores.roundCounts(fight.id),
    };
  };
  /** The whole card, in fight order, with the bout on now marked. A result
   *  landing settles that bout's rounds here too, so the panel never shows a
   *  round the bout did not reach. */
  const card = () => {
    const fights = liveFights();
    for (const fight of fights) scores.settle(fight);
    const current = currentBout();
    return {
      current: current && fights.some(fight => fight.id === current.id) ? current : null,
      fights: fights.map(describe),
    };
  };

  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (!url.pathname.startsWith("/api/admin/")) return false;
    const route = url.pathname.slice("/api/admin/".length);
    const liveFight = /^live\/([a-f0-9]{16})$/.exec(route);
    const flag = /^flags\/([0-9a-f-]{36})$/.exec(route);
    const moderated = /^comments\/([0-9a-f-]{36})$/.exec(route);
    const commenter = /^commenters\/([0-9a-f-]{36}|[a-z0-9]{3,20})$/.exec(route);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const send = (data: unknown, status = 200) => { res.statusCode = status; res.end(req.method === "HEAD" ? undefined : JSON.stringify(data)); };
    try {
      const allowed = route === "admins" ? ["GET", "HEAD", "POST", "DELETE"]
        : liveFight ? ["PUT"]
        : flag || moderated || commenter ? ["PUT"]
        : route === "bugs/action" || route === "errors/clear" ? ["POST"]
        : route === "news-ai" || route === "api-usage" ? ["GET", "HEAD", "PUT"]
        : ["GET", "HEAD"];
      if (!allowed.includes(req.method ?? "")) {
        res.setHeader("Allow", allowed.join(", "));
        throw new ScoringError(405, "Method not allowed.");
      }
      if (!limiter.allow(`ip:${clientAddress(req)}`, 120, 10)) throw new ScoringError(429, "Too many requests. Try again shortly.");
      // Same rule as every other authenticated write: a bearer token only, and
      // never a request a third-party page made on the reader's behalf.
      if ((req.headers.origin && !scoringOrigins().includes(req.headers.origin)) || req.headers["sec-fetch-site"] === "cross-site") {
        throw new ScoringError(403, "Request origin is not allowed.");
      }
      const user = await authenticate(req);
      const email = await emailOf(user);
      const admin = admins.isAdmin(email);
      // The panel asks this first, to decide between showing itself and saying
      // plainly that this account is not an administrator.
      if (route === "session") { send({ admin, email }); return true; }
      if (!admin) throw new ScoringError(403, "This account is not an administrator.");

      if (route === "bugs") send({ ...(await report() as object), can_act: canAct() });
      else if (route === "bugs/action") {
        if (!canAct()) throw new ScoringError(403, "Interactive repairs are disabled.");
        if (!limiter.allow(`repair:${email}`, 10, 0.1)) throw new ScoringError(429, "Too many repairs. Try again shortly.");
        send(await runAction(url.searchParams.get("action") ?? "", url.searchParams.get("target") ?? "", email ?? ""));
      }
      else if (route === "admins") {
        if (req.method === "POST") {
          if (!limiter.allow(`admins:${email}`, 20, 0.2)) throw new ScoringError(429, "Too many changes. Try again shortly.");
          const body = await readBody(req) as { email?: unknown };
          send({ admins: admins.add(body?.email, email ?? "") });
        } else if (req.method === "DELETE") {
          if (!limiter.allow(`admins:${email}`, 20, 0.2)) throw new ScoringError(429, "Too many changes. Try again shortly.");
          send({ admins: admins.remove(url.searchParams.get("email")) });
        } else send({ admins: admins.list() });
      }
      else if (route === "api-usage" && options.activity) {
        if (req.method === "PUT") {
          const limits = parseLimits(await readBody(req));
          if (!limits) throw new ScoringError(400, "Use whole numbers from 1 to 500 per second and 1 to 5000 per burst.");
          options.activity.update(limits);
        }
        send(options.activity.snapshot());
      }
      else if (route === "news-ai") {
        if (!newsAi) throw new ScoringError(404, "Not found.");
        if (req.method === "PUT") {
          const body = await readBody(req) as { on?: unknown };
          if (typeof body?.on !== "boolean") throw new ScoringError(400, "Send { on: true | false }.");
          send(newsAi.set(body.on));
        } else send(newsAi.status());
      }
      else if (route === "flags") send(reports.list());
      else if (flag) send(reports.update(flag[1], await readBody(req), email ?? ""));
      else if (route === "comments" || route === "commenters" || moderated || commenter) {
        if (!comments) throw new ScoringError(404, "Not found.");
        if (req.method === "PUT" && !limiter.allow(`moderate:${email}`, 60, 1)) throw new ScoringError(429, "Too many changes. Try again shortly.");
        if (route === "comments") send(comments.queue(url.searchParams.get("view")));
        else if (route === "commenters") send(comments.sanctions());
        else if (moderated) send(comments.moderate(moderated[1], await readBody(req), email ?? ""));
        else send(comments.sanction(commenter![1], await readBody(req), email ?? ""));
      }
      else if (route === "metrics") {
        if (!metrics) throw new ScoringError(404, "Not found.");
        send(metrics());
      }
      else if (route === "traffic") {
        if (!traffic) throw new ScoringError(404, "Not found.");
        const range = url.searchParams.get("range") ?? "24h";
        if (!isTrafficRange(range)) throw new ScoringError(400, "Unknown range.");
        send(traffic(range));
      }
      else if (route === "accounts") {
        if (!accounts) throw new ScoringError(404, "Not found.");
        send(await accounts());
      }
      else if (route === "errors") {
        if (!errors) throw new ScoringError(404, "Not found.");
        send(errors());
      }
      else if (route === "errors/clear") {
        if (!clearErrors) throw new ScoringError(404, "Not found.");
        if (!limiter.allow(`errors:${email}`, 120, 2)) throw new ScoringError(429, "Too many changes. Try again shortly.");
        clearErrors(clearRequest(await readBody(req)));
        send({ ok: true });
      }
      else if (route === "slow") {
        if (!slow) throw new ScoringError(404, "Not found.");
        const hours = Number(url.searchParams.get("hours") ?? SLOW_MAX_HOURS);
        if (!Number.isInteger(hours) || hours < 1 || hours > SLOW_MAX_HOURS) throw new ScoringError(400, `Hours must be 1 to ${SLOW_MAX_HOURS}.`);
        send(slow(hours));
      }
      else if (route === "live") send(card());
      else if (liveFight) {
        const body = await readBody(req) as { rounds?: unknown; live?: unknown };
        // Only a bout on today's card, and never one that is already over.
        const fight = liveFights().find(candidate => candidate.id === liveFight[1]);
        if (!fight) throw new ScoringError(404, "Fight not found.");
        if (fight.f1_outcome != null || fight.f2_outcome != null) throw new ScoringError(409, "This bout is over; its rounds follow the result.");
        if (body && typeof body === "object" && "live" in body) scores.markLive(fight.id, body.live, email ?? "");
        else scores.setOpenRounds(fight.id, body?.rounds, email ?? "");
        send(card());
      }
      else throw new ScoringError(404, "Not found.");
    } catch (error) {
      if (!(error instanceof ScoringError)) reportFailure(res, "admin", error);
      const busy = error instanceof Error && /database is locked|SQLITE_BUSY/.test(error.message);
      const status = error instanceof ScoringError ? error.status : busy ? 503 : 500;
      if (status === 429 || status === 503) res.setHeader("Retry-After", "5");
      send({ error: error instanceof ScoringError ? error.message : "Something went wrong. Please retry." }, status);
    }
    return true;
  };
}
