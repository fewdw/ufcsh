import type { Limit } from "./api-activity.ts";
import { TOOLS, type createMcpServer } from "./mcp-tools.ts";
import { canonicalApiKey } from "./api-policy.ts";
import { representation, type ResponseCache } from "./response-cache.ts";

const examples: Record<string, string> = {
  get_event: "event=next", get_events: "when=upcoming&limit=5", get_fight: "fight=Jones+vs+Cormier&include=tape,career_stats",
  get_fighter: "fighter=Jon+Jones", search: "query=GSP", get_rankings: "division=Lightweight", get_live: "",
  leaderboard: "board=wins&limit=10", get_official: "name=Herb+Dean", browse_directory: "kind=venues",
  get_place: "place=Brazil", get_controversial: "limit=5", get_news: "limit=5", get_markets: "limit=5",
  get_roster_changes: "kind=signed", get_awards: "year=2024",
};

const endpoints = new Map(TOOLS.map(tool => [
  "/api/v1/" + tool.name.replace(/^get_/, "").replaceAll("_", "-"), tool,
]));

const paths = Object.fromEntries([...endpoints].map(([path, tool]) => {
  const { properties, required } = tool.inputSchema;
  const example = examples[tool.name];
  return [path, { get: {
    operationId: tool.name, summary: tool.title, description: tool.description,
    "x-example": path + (example ? "?" + example : ""),
    parameters: Object.entries(properties).map(([name, schema]) => ({
      name, in: "query", required: required?.includes(name) ?? false, description: schema.description, schema,
      ...(schema.type === "array" ? { style: "form", explode: false } : {}),
    })),
    responses: {
      200: { description: "Public UFC data. Unknown fields and empty lists may be omitted.", content: { "application/json": { schema: { type: "object" } } } },
      400: { description: "Invalid query parameters" }, 422: { description: "Unresolved or ambiguous input. Check error and candidates." },
      429: { description: "Rate limit reached. Wait for Retry-After seconds." }, 503: { description: "Busy. Retry shortly." },
    },
  } }];
}));

export function apiDocument(limit: Limit) {
  return {
    openapi: "3.1.0",
    info: { title: "ufc.sh public API", version: "1.0.0", description: "Free, read-only JSON. No key. Start with /api/v1/event?event=next. Each operationId is also an MCP tool at /mcp." },
    servers: [{ url: process.env.SITE_ORIGIN || "https://ufc.sh" }],
    "x-rate-limit": limit, paths,
  };
}

function parseArgs(tool: typeof TOOLS[number], params: URLSearchParams) {
  const args: Record<string, unknown> = Object.create(null);
  const rules = tool.inputSchema.properties;
  for (const [key, value] of params) {
    if (!Object.hasOwn(rules, key)) return { error: `Unknown parameter: ${key}.` };
    if (Object.hasOwn(args, key)) return { error: `Use ${key} only once. Separate list items with commas.` };
    const type = rules[key].type;
    args[key] = type === "array" ? value.split(",").map(v => v.trim())
      : type === "integer" && /^\d+$/.test(value) ? Number(value)
      : type === "boolean" && /^(true|false)$/.test(value) ? value === "true" : value;
  }
  return { args };
}

export function publicQuery(url: URL) {
  const tool = endpoints.get(url.pathname);
  const index = url.pathname === "/api/v1" || url.pathname === "/api/v1/";
  const parsed = tool && parseArgs(tool, url.searchParams);
  return {
    name: tool?.name ?? (index ? "openapi" : "unknown"),
    args: parsed?.args,
    async answer(cache: ResponseCache, query: ReturnType<typeof createMcpServer>["query"], limit: Limit) {
      if (index) return cache.get(`openapi:${limit.burst}:${limit.perSecond}`, 60_000, async () => ({ status: 200, json: JSON.stringify(apiDocument(limit)) }));
      if (!tool || !parsed) return representation({ status: 404, json: JSON.stringify({ error: "Unknown endpoint. See /api/v1." }) });
      const { args, error } = parsed;
      if (!args) return representation({ status: 400, json: JSON.stringify({ error }) });
      const ttl = tool.name === "get_live" || tool.name === "get_markets" ? 1_000 : 5_000;
      return cache.get(canonicalApiKey(url), ttl, async () => {
        const { status, body } = await query(tool, args);
        return { status, json: JSON.stringify(body) };
      }, 0);
    },
  };
}
