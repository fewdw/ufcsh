import { TOOLS } from "./mcp-tools.ts";

export type Limit = { burst: number; perSecond: number };
export const DEFAULT_LIMITS = { api: { burst: 600, perSecond: 60 }, mcp: { burst: 120, perSecond: 10 } };
type Limits = typeof DEFAULT_LIMITS;
type Channel = keyof Limits;

export function parseLimits(input: unknown): Limits | null {
  const { api, mcp } = (input ?? {}) as Limits;
  const valid = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
  const limit = (v: Limit) => v && valid(v.burst, 5000) && valid(v.perSecond, 500)
    ? { burst: v.burst, perSecond: v.perSecond } : null;
  const a = limit(api), m = limit(mcp);
  return a && m ? { api: a, mcp: m } : null;
}

type Counts = { calls: number; errors: number; limited: number; ms: number };
type Sample = { at: number; name: string; query: string; status: number; failed: boolean; ms: number };
const empty = (): Counts => ({ calls: 0, errors: 0, limited: 0, ms: 0 });
const MINUTE = 60_000;

// Never keep raw requests, arbitrary property names, nested objects or MCP metadata.
function describe(name: string, args: unknown) {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool || !args || typeof args !== "object") return "";
  const clean = (v: unknown) => {
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (typeof v !== "string" || /[?@#=]|bearer\s|[\w-]{32}/i.test(v)) return "…";
    return v.slice(0, 80);
  };
  return Object.keys(tool.inputSchema.properties).filter(k => Object.hasOwn(args, k)).map(k => {
    const v = (args as Record<string, unknown>)[k];
    return k + "=" + (Array.isArray(v) ? v.slice(0, 6).map(clean).join(",") : clean(v));
  }).join(" · ").slice(0, 240);
}

export class ApiActivity {
  limits = DEFAULT_LIMITS;
  private minutes = new Map<number, Map<string, Counts>>();
  private recent: Record<Channel, Sample[]> = { api: [], mcp: [] };

  private save: (value: string) => void;

  constructor(saved: string | null, save: (value: string) => void) {
    this.save = save;
    try { this.limits = parseLimits(JSON.parse(saved ?? "null")) ?? DEFAULT_LIMITS; } catch { /* use defaults */ }
  }

  update(limits: Limits) {
    this.save(JSON.stringify(limits));
    this.limits = limits;
  }

  record(channel: Channel, operation: string, args: unknown, status: number, ms: number, rpcFailed = false, at = Date.now()) {
    const name = TOOLS.some(t => t.name === operation) ||
      ["openapi", "initialize", "notifications/initialized", "server/discover", "tools/list", "tools/call", "ping"].includes(operation) ? operation : "unknown";
    const failed = rpcFailed || status >= 400;
    const minute = Math.floor(at / MINUTE);
    let rows = this.minutes.get(minute);
    if (!rows) {
      for (const key of this.minutes.keys()) if (key <= minute - 60) this.minutes.delete(key);
      this.minutes.set(minute, rows = new Map());
    }
    const key = channel + ":" + name;
    const row = rows.get(key) ?? empty();
    row.calls++;
    row.ms += ms;
    if (status === 429) row.limited++;
    else if (failed) row.errors++;
    rows.set(key, row);
    const list = this.recent[channel];
    list.unshift({ at, name, query: describe(name, args), status, failed, ms: Math.round(ms) });
    if (list.length > 100) list.pop();
  }

  expire(now = Date.now()) {
    for (const list of Object.values(this.recent)) {
      while (list.length && list[list.length - 1].at <= now - 60 * MINUTE) list.pop();
    }
  }

  snapshot(now = Date.now()) {
    const cutoff = Math.floor(now / MINUTE) - 59;
    const summary = (channel: Channel) => {
      const totals = new Map<string, Counts>();
      for (const [minute, rows] of this.minutes) {
        if (minute < cutoff) continue;
        for (const [key, row] of rows) {
          const [source, name] = key.split(":");
          if (source !== channel) continue;
          const sum = totals.get(name) ?? empty();
          sum.calls += row.calls;
          sum.errors += row.errors;
          sum.limited += row.limited;
          sum.ms += row.ms;
          totals.set(name, sum);
        }
      }
      return {
        rows: [...totals].map(([name, row]) => ({ name, ...row, ms: Math.round(row.ms / row.calls) })).sort((a, b) => b.calls - a.calls),
        recent: this.recent[channel].filter(row => row.at >= cutoff * MINUTE),
      };
    };
    return { limits: this.limits, defaults: DEFAULT_LIMITS, api: summary("api"), mcp: summary("mcp") };
  }
}
