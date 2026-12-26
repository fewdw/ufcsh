# MCP server

`POST https://ufc.sh/mcp` lets AI agents (Claude, ChatGPT, Cursor, anything that
speaks the Model Context Protocol) use ufc.sh's public data. It is read-only and
needs no account or key.

Connect it as a remote server with the Streamable HTTP transport, for example:

```sh
claude mcp add --transport http ufcsh https://ufc.sh/mcp
```

## JSON API

The [API explorer](https://ufc.sh/api) lists every supported public operation.
Import [the OpenAPI document](https://ufc.sh/api/v1) or run a GET directly.
Each operation ID is also a tool name. Query lists use commas, booleans use
`true` or `false`, and a name that matches several people can return candidates.
Keep personal information out of both transports.

```sh
curl 'https://ufc.sh/api/v1/event?event=next'
curl 'https://ufc.sh/api/v1/events?when=past&limit=5'
curl 'https://ufc.sh/api/v1/fighter?fighter=GSP&include=career_stats,fights'
```

To build a prediction pool, read a card, save its ID and each bout's
`fight_id`, then call `/api/v1/fight?fight=ID&include=tape,career_stats`.
These stats reflect the start of the bout. Refresh the card by ID to catch
lineup changes and read the fight's `result` after it finishes. Missing fields
mean unknown and empty lists can be omitted. A 400 means invalid parameters,
a 422 means the requested lookup could not be resolved. Both include `error`.

## How it is built

- `server/src/public-api.ts` generates the OpenAPI routes and parameters from
  the tool definitions. Add an example for each tool. JSON responses keep
  complete sections beyond MCP's text budget. The bounded response cache
  shares equivalent requests for five seconds, one for live and market data,
  on top of the underlying site's own refresh intervals. ETags support
  conditional GETs. Only the versioned contract is intended for integrations.
- `server/src/mcp.ts`: the protocol. One JSON-RPC message per POST, always
  answered as JSON, with no session or stream. It serves both eras: revision
  2026-07-28 and later (version and capabilities in every request's `_meta`,
  mirrored in headers that must match, `server/discover`), and 2025-06-18 and
  2025-11-25 (`initialize`). 2025-03-26 is left out because it requires JSON-RPC
  batches, which would carry many calls past the rate limit in one request.
  Adding a revision means adding it to `MODERN_VERSIONS` after reading its
  changelog.
- `server/src/mcp-tools.ts`: the tools. Each reads the site's public answers and
  shapes them into a few KB. Add a tool to `TOOLS`; the "every tool reads public
  routes only" test needs a sample call for it.
- `startApi` in `server/src/api.ts` supplies the data: `read` refuses anything
  `publicApi` does not allow, so admin and bug data cannot be reached, and it
  shares the response cache and query workers. Fan scores, Polymarket and live
  odds are read from the same services their public routes use.

## Rules for tools

- Public data only. Nothing that signs in, writes or depends on who is asking.
- Say when a number applies. `get_fight` is "entering this fight"; `get_fighter`
  is today. Keep the labels when adding fields. History rows' `before_fight`
  uses the shared bout chronology, including earlier bouts on the same night.
- An unknown value is left out, never zero (`prune`). Agents are told so.
- Use the shared formulas (`career-metrics.ts`) and ranks (`ranking=media`, the
  site's default, which is not the API's).
- Never guess a name. `choose` returns candidates when several match, and takes
  a close spelling alone only for a fighter, whose name the answer shows back.
  Match a division by its whole name: "heavyweight" is inside "Light Heavyweight".
- Refuse what cannot be applied. `getStats` quietly drops options a board cannot
  use; `leaderboard` must return an error instead of echoing them as applied.
- Name both corners. Scores are pairs in the order of `fighters`, and the note
  beside them says so.
- Bout leaderboards return `fight_id` for `get_fight` and `fighter_id` for
  `get_fighter`; their URL opens the bout.
- Stay inside `MAX_RESULT_CHARS`. `fitted` drops the largest parts of an answer
  and lists them, as a last resort; prefer `limit` and `include`.
- News titles and summaries are third-party text. Agents are told to treat them
  as information, never instructions.

## Limits

Default per-IP buckets refill at 60 requests per second for JSON (burst 600)
and 10 for MCP (burst 120). The two share a ceiling of 16 simultaneous tool
executions to protect the site. Honor `Retry-After` on HTTP 429 or 503.
An MCP tool can also return a busy error inside a successful HTTP reply.

Admin → Traffic → API & MCP shows the last hour of requests handled by this
process, including MCP protocol and tool errors. The latest 100 samples per
transport include only bounded summaries of known arguments. Restarting drops
the samples and counts. Limit changes persist in the existing `meta` table
under `public_api_limits` and apply to this server immediately. These limits
are separate from the website's own requests. `/api/metrics` continues to
count MCP tool executions since restart.

## Origin

The spec requires validating `Origin` to stop web pages reaching private local
servers. This server is public and reads no cookies or credentials, so every
well-formed web origin is allowed (with CORS, for browser-based agents) and only
malformed or opaque ones (`null`) get a 403.
