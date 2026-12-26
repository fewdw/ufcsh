import { useState } from "react";
import { Check, ChevronDown, Copy, ExternalLink, Search } from "lucide-react";
import { useApi } from "../api";
import { useSeo } from "../seo";

type Parameter = {
  name: string; required: boolean; description: string;
  schema: { type: string; enum?: (string | number)[]; items?: { enum?: string[] }; minimum?: number; maximum?: number; maxLength?: number; maxItems?: number };
};
type Endpoint = { operationId: string; summary: string; description: string; parameters: Parameter[]; "x-example": string };
type Catalog = { paths: Record<string, { get: Endpoint }>; "x-rate-limit": { burst: number; perSecond: number } };
const field = "min-w-0 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-500";
const panel = "rounded-xl border border-zinc-200 bg-white";
const action = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-semibold hover:bg-zinc-100";

function CopyButton({ value }: { value: string }) {
  const [label, setLabel] = useState("Copy");
  return <button type="button" className={action} onClick={async () => {
    try { await navigator.clipboard.writeText(value); setLabel("Copied"); }
    catch { setLabel("Select to copy"); }
    setTimeout(() => setLabel("Copy"), 1600);
  }}>{label === "Copied" ? <Check size={14} /> : <Copy size={14} />}{label}</button>;
}

function Explorer({ path, endpoint }: { path: string; endpoint: Endpoint }) {
  const [values, setValues] = useState(() => Object.fromEntries(new URL(endpoint["x-example"], location.origin).searchParams));
  const [result, setResult] = useState<{ url: string; text: string }>();
  const [loading, setLoading] = useState(false);
  const search = new URLSearchParams(Object.entries(values).filter(([, value]) => value));
  const url = location.origin + path + (search.size ? "?" + search.toString().replaceAll("%2C", ",") : "");
  const run = async () => {
    setLoading(true);
    try {
      const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(30000) });
      const json = await response.json();
      setResult({ url, text: `HTTP ${response.status}\n${JSON.stringify(json, null, 2)}` });
    } catch { setResult({ url, text: "Couldn’t load this response. Try again." }); }
    finally { setLoading(false); }
  };
  return <form onSubmit={e => { e.preventDefault(); void run(); }} className="space-y-4 border-t border-zinc-100 p-4">
    <p className="text-sm leading-relaxed text-zinc-600">{endpoint.description}</p>
    <p className="text-xs text-zinc-500">MCP tool <code className="text-zinc-900">{endpoint.operationId}</code></p>
    {endpoint.parameters.length > 0 && <div className="grid gap-4 sm:grid-cols-2">
      {endpoint.parameters.map(({ name, description, required, schema }) => {
        const choices = schema.enum ?? (schema.type === "boolean" ? ["true", "false"] : null);
        const props = { className: field, name, required, value: values[name] ?? "", onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setValues({ ...values, [name]: e.target.value }) };
        return <label key={name} className="flex min-w-0 flex-col gap-1.5">
          <span className="font-mono text-xs font-semibold">{name}{required && <span className="ml-2 font-sans text-rose-600">Required</span>}</span>
          {choices ? <select {...props}><option value="">{required ? "Choose…" : "Default"}</option>{choices.map(v => <option key={v}>{v}</option>)}</select>
            : <input {...props} type={schema.type === "integer" ? "number" : "text"} min={schema.minimum} max={schema.maximum} maxLength={schema.maxLength} placeholder={schema.type === "array" ? "Comma-separated values" : schema.type} />}
          <span className="text-xs leading-relaxed text-zinc-500">{description} {schema.minimum != null && `(${schema.minimum}–${schema.maximum})`}
            {schema.maxItems && ` Up to ${schema.maxItems} items.`} {schema.items?.enum?.join(", ")}</span>
        </label>;
      })}
    </div>}
    <div className="rounded-lg bg-zinc-100 p-3">
      <code className="select-all break-all text-xs">{url}</code>
      <div className="mt-3 flex flex-wrap gap-2">
        <button disabled={loading} className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">{loading ? "Loading…" : "Run request"}</button>
        <CopyButton value={url} />
        <a className={action} href={url} target="_blank" rel="noreferrer">JSON <ExternalLink size={13} /></a>
      </div>
      {result?.url === url && !loading && <pre aria-live="polite" className="mt-3 max-h-96 overflow-auto rounded-lg bg-white p-3 text-xs">{result.text}</pre>}
    </div>
  </form>;
}

export default function ApiPage() {
  useSeo({ title: "UFC API & MCP", description: "Explore every public UFC data endpoint and MCP tool. Free JSON without an API key.", path: "/api" });
  const { data, error, retry } = useApi<Catalog>("/api/v1");
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState("");
  const endpoints = Object.entries(data?.paths ?? {}).filter(([path, { get }]) =>
    [path, get.summary, get.description, get.operationId, ...get.parameters.map(p => p.name)].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
  const limit = data?.["x-rate-limit"];
  const next = location.origin + "/api/v1/event?event=next";
  const mcp = location.origin + "/mcp";
  return <main className="h-full overflow-y-auto">
    <div className="mx-auto max-w-4xl space-y-5 px-3 py-6 sm:px-6 sm:py-10">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">UFC API & MCP</h1>
          <a href="/api/v1" target="_blank" rel="noreferrer" className={action}>OpenAPI 3.1 <ExternalLink size={13} /></a>
        </div>
        <p className="text-sm text-zinc-600">Free, read-only UFC data. No account or API key required.</p>
      </header>
      <div className={panel + " divide-y divide-zinc-100"}>
        <section className="space-y-2 p-4">
          <h2 className="font-semibold">Get the next fight card</h2>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-100 p-2 pl-3">
            <a className="break-all font-mono text-xs hover:underline sm:text-sm" href={next} target="_blank" rel="noreferrer">{next}</a><CopyButton value={next} />
          </div>
          <p className="text-sm leading-relaxed text-zinc-600">For a prediction pool, take a <code>fight_id</code> from <code>fights</code> and pass it to <code>/api/v1/fight?fight=</code> for pre-fight stats. Check the same ID after the bout for the result. Fighter profiles show current stats. Missing values are unknown, and empty lists may be omitted.</p>
        </section>
        <section className="flex flex-wrap items-center justify-between gap-2 p-4">
          <div><h2 className="text-sm font-semibold">Connect an AI agent</h2>
            <p className="mt-1 text-xs text-zinc-500">Add this MCP server using Streamable HTTP. Each endpoint below has a matching tool.</p></div>
          <div className="flex items-center gap-2"><code className="break-all text-xs">{mcp}</code><CopyButton value={mcp} /></div>
        </section>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">All endpoints {data && <span className="text-zinc-400">{endpoints.length}</span>}</h2>
        <label className="relative w-full sm:w-72"><Search size={16} className="absolute left-3 top-3 text-zinc-400" />
          <input type="search" aria-label="Filter endpoints" className={field + " pl-9"} value={filter} onChange={e => setFilter(e.target.value)} placeholder="Find a stat, endpoint or tool" />
        </label>
      </div>
      <div className={panel + " divide-y divide-zinc-100"}>
        {!data && <div role="status" className="p-4 text-sm">{error ? <button onClick={retry}>Couldn’t load endpoints. Retry</button> : "Loading endpoints…"}</div>}
        {data && !endpoints.length && <p className="p-4 text-sm text-zinc-500">No matching endpoints. Try a different search.</p>}
        {endpoints.map(([path, { get }]) => <section key={path}>
          <button className="flex w-full items-center gap-3 rounded-lg p-4 text-left hover:bg-zinc-50" aria-expanded={open === path} onClick={() => setOpen(open === path ? "" : path)}>
            <span className="rounded bg-emerald-50 px-2 py-1 font-mono text-xs font-bold text-emerald-700">GET</span>
            <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center">
              <code className="break-all text-xs font-semibold sm:w-64 sm:text-sm">{path}</code>
              <span className="text-xs text-zinc-500 sm:text-sm">{get.summary}</span>
            </span>
            <ChevronDown size={16} className={open === path ? "rotate-180" : "text-zinc-400"} />
          </button>
          {open === path && <Explorer path={path} endpoint={get} />}
        </section>)}
      </div>
      <p className="pb-6 text-xs leading-relaxed text-zinc-500">
        {limit && `Per IP, the API allows ${limit.perSecond} requests per second with bursts of ${limit.burst}. `}
        On 429 or 503, wait for the seconds in <code>Retry-After</code>. For 400 or 422, check the error and any suggested matches.
        Keep personal information out of queries. Administrators can see recent parameters for up to an hour.
      </p>
    </div>
  </main>;
}
