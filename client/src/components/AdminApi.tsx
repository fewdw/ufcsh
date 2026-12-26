import { useState } from "react";
import { useAdminRequest, useAdminResource } from "../admin";
import { Card, SectionHead, ViewHead } from "./adminKit";
import { segmentedGroup, segmentedIdle, segmentedOption, segmentedSelected } from "./segmented";

type Channel = "api" | "mcp";
type Limits = Record<Channel, { perSecond: number; burst: number }>;
type Usage = { limits: Limits; defaults: Limits } & Record<Channel, {
  rows: { name: string; calls: number; errors: number; limited: number; ms: number }[];
  recent: { at: number; name: string; query: string; status: number; failed: boolean; ms: number }[];
}>;
const path = "/api/admin/api-usage";
const channels = ["api", "mcp"] as const;
const box = "rounded-xl border border-zinc-200 bg-white";
const field = "min-w-0 w-full rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-sm text-zinc-900";

function LimitsForm({ data, onSaved }: { data: Usage; onSaved: (data: Usage) => void }) {
  const request = useAdminRequest();
  const [draft, setDraft] = useState<Limits>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const limits = draft ?? data.limits;
  const save = async () => {
    setSaving(true);
    try {
      onSaved(await request<Usage>(path, { method: "PUT", body: limits }));
      setDraft(undefined);
      setMessage("Limits saved.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Couldn’t save limits."); }
    finally { setSaving(false); }
  };
  return <form className={box + " space-y-3 p-4"} onSubmit={e => { e.preventDefault(); void save(); }}>
    <SectionHead title="Limits per IP" note="Each request uses one slot. Slots refill every second up to the burst size. Changes apply immediately." />
    <fieldset disabled={saving} className="grid grid-cols-[auto_1fr_1fr] items-center gap-2 text-xs">
      <span /><span>Per second</span><span>Burst</span>
      {channels.map(channel => <div key={channel} className="contents">
        <span className="pr-3 font-semibold uppercase">{channel}</span>
        {(["perSecond", "burst"] as const).map(key => <input key={key} aria-label={channel + " " + key}
          type="number" min={1} max={key === "burst" ? 5000 : 500} required className={field}
          value={limits[channel][key] || ""} onChange={e => {
            setMessage("");
            setDraft({ ...limits, [channel]: { ...limits[channel], [key]: Number(e.target.value) } });
          }} />)}
      </div>)}
    </fieldset>
    <div className="flex flex-wrap items-center gap-3 text-xs">
      <button disabled={!draft || saving} className="rounded-lg bg-zinc-900 px-3 py-2 font-semibold text-white disabled:opacity-50">{saving ? "Saving…" : "Save limits"}</button>
      <button type="button" disabled={saving} className="font-semibold text-zinc-600 hover:underline" onClick={() => { setMessage(""); setDraft(data.defaults); }}>Use defaults</button>
      <span role="status">{message}</span>
    </div>
  </form>;
}

export default function AdminApi() {
  const { data, error, reload, setData } = useAdminResource<Usage>(path, 10_000);
  const [channel, setChannel] = useState<Channel>("api");
  const [filter, setFilter] = useState("");
  const [failed, setFailed] = useState(false);
  if (!data) return <div role="status" className="text-sm">{error ? <button onClick={() => void reload()}>{error} Retry</button> : "Loading usage…"}</div>;
  const { rows, recent } = data[channel];
  const calls = (key: Channel) => data[key].rows.reduce((sum, row) => sum + row.calls, 0).toLocaleString();
  const results = recent.filter(row => (!failed || row.failed) && (row.name + " " + row.query).toLowerCase().includes(filter.toLowerCase()));
  return <div className="flex flex-col gap-4">
    <ViewHead title="API & MCP" note="Last hour on this server, cleared on restart. Updates every 10 seconds.">
      <a href="/api" className="text-xs font-semibold underline">API guide</a>
    </ViewHead>
    {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
    <div className="grid grid-cols-2 gap-2">
      <Card label="Public API requests" value={calls("api")} hint="/api/v1" />
      <Card label="MCP requests" value={calls("mcp")} hint="/mcp" />
    </div>
    <LimitsForm data={data} onSaved={setData} />
    <div className={segmentedGroup + " self-start"}>
      {channels.map(key => <button key={key} aria-pressed={channel === key} className={segmentedOption + " uppercase " + (channel === key ? segmentedSelected : segmentedIdle)}
        onClick={() => { setChannel(key); setFilter(""); }}>{key}</button>)}
    </div>
    <section className="space-y-2">
      <SectionHead title={channel === "api" ? "By API operation" : "By MCP tool or method"} note="Errors include unsuccessful tool calls. Rate limits are counted separately." />
      <div className={box + " overflow-x-auto"}>
        <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
          <thead className="bg-zinc-50 text-zinc-500"><tr>{["Operation", "Calls", "Errors", "Limited", "Avg. ms"].map(label => <th key={label} className="px-3 py-2 font-medium first:text-left">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.name} className="border-t border-zinc-100">
            <td className="px-3 py-2 text-left"><button className="font-mono hover:underline" onClick={() => setFilter(row.name)}>{row.name}</button></td>
            {[row.calls, row.errors, row.limited, row.ms].map((n, i) => <td key={i} className="px-3 py-2">{n.toLocaleString()}</td>)}
          </tr>)}</tbody>
        </table>
        {!rows.length && <p className="p-3 text-xs text-zinc-500">No requests this hour.</p>}
      </div>
    </section>
    <section className="space-y-2">
      <SectionHead title="Recent queries" note="Latest 100 requests. Only known parameters are shown. Long values are shortened." />
      <div className="flex items-center gap-3">
        <input type="search" className={field} placeholder="Filter by operation or parameter" aria-label="Filter recent queries" value={filter} onChange={e => setFilter(e.target.value)} />
        <label className="flex shrink-0 items-center gap-1 text-xs"><input type="checkbox" checked={failed} onChange={e => setFailed(e.target.checked)} /> Failed only</label>
      </div>
      <ol className={box + " divide-y divide-zinc-100 text-xs"}>
        {results.map((row, i) => <li key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 p-3">
          <time className="text-zinc-500">{new Date(row.at).toLocaleTimeString()}</time>
          <code className="break-all font-semibold">{row.name}</code>
          <span className={"ml-auto font-medium " + (row.failed ? "text-rose-600" : "text-emerald-700")}>{row.failed && row.status < 400 ? "MCP error" : row.status}</span>
          <span className="text-zinc-500">{row.ms} ms</span>
          {row.query && <code className="w-full break-words text-zinc-600">{row.query}</code>}
        </li>)}
        {!results.length && <li className="p-3 text-zinc-500">No matching requests.</li>}
      </ol>
    </section>
  </div>;
}
