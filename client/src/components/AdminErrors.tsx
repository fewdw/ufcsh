import { useEffect, useState } from "react";
import { useAdminRequest, useAdminResource } from "../admin";
import { relativeAge } from "../format";
import { ClearButton, DOT, FailingUrlRow, Loading, SectionHead, stamp, ViewHead, whole, type FailingUrl } from "./adminKit";

/** Server `sync-status.ts`. */
export type SyncStatus = {
  generatedAt: number;
  sources: { name: string; at: number | null; everyMs: number; late: boolean; down?: boolean; due?: boolean }[];
  errors: { at: number; job: string; error: string }[];
  errorsLastDay: number;
  failingLastDay: { kind: string; count: number; lastAt: number }[];
};
export type Errors = {
  http: { since: number; serverErrors: FailingUrl[]; notFound: FailingUrl[]; totals: { serverErrors: number; notFound: number; notFoundFromSite: number } };
  sync: SyncStatus;
};

const every = (value: number) => value >= 86_400_000 ? `${Math.round(value / 86_400_000)} d`
  : value >= 3_600_000 ? `${Math.round(value / 3_600_000)} h` : `${Math.round(value / 60_000)} min`;

function List({ children, empty }: { children: React.ReactNode[]; empty: string }) {
  return children.length
    ? <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">{children}</ul>
    : <p className="rounded-xl border border-zinc-200 bg-white px-4 py-6 text-center text-xs text-zinc-400">{empty}</p>;
}

/** Everything that went wrong, most serious first: addresses the server failed
 *  to answer, sync jobs that failed, sources that stopped refreshing, and
 *  addresses that do not exist. Data that is wrong rather than failing is in
 *  Data → Bugs. */
export default function AdminErrors() {
  const { data, error, loading, reload } = useAdminResource<Errors>("/api/admin/errors", 30_000);
  const request = useAdminRequest();
  const [clearError, setClearError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [allNotFound, setAllNotFound] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  if (!data) return <Loading>{loading || !error ? "Loading errors…" : `Couldn’t load errors. ${error}`}</Loading>;
  const { http, sync } = data;
  const clear = async (list: "server" | "notFound" | "sync", row?: FailingUrl | { job: string; error: string }) => {
    setClearError(null);
    try {
      await request("/api/admin/errors/clear", { method: "POST", body: { list, row } });
      await reload(true);
    } catch (err) {
      setClearError(err instanceof Error ? err.message : String(err));
    }
  };
  const clearAll = (list: "server" | "notFound" | "sync", name: string) => {
    if (window.confirm(`Clear all ${name}? Any that fail again will come back.`)) void clear(list);
  };
  const late = sync.sources.filter(source => source.late);
  const notFound = allNotFound ? http.notFound : http.notFound.slice(0, 10);
  return (
    <div className="flex flex-col gap-5">
      <ViewHead title="Errors" note="The last 7 days, kept across restarts. Each address is listed once with how often it failed. Clear what has been dealt with: anything that fails again comes back." />
      {clearError ? <p role="alert" className="text-xs text-rose-700">Couldn’t clear. {clearError}</p> : null}

      <section className="flex flex-col gap-2">
        <SectionHead title={`Server errors · ${whole(http.totals.serverErrors)}`} note="Addresses the server failed to answer (5xx), newest first. Open one to try it.">
          {http.serverErrors.length ? <ClearButton onClick={() => clearAll("server", "server errors")} label="Clear all server errors">Clear all</ClearButton> : null}
        </SectionHead>
        <List empty="No server errors in the last 7 days.">
          {http.serverErrors.map(row => <FailingUrlRow key={`${row.status} ${row.method} ${row.path}`} row={row} now={now} onClear={() => void clear("server", row)} />)}
        </List>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHead title={`Failed sync jobs · ${whole(sync.errorsLastDay)} in 24 h`} note="Most retry on their own at the next pass; a source that keeps failing turns late below.">
          {sync.errors.length ? <ClearButton onClick={() => clearAll("sync", "failed sync jobs")} label="Clear all failed sync jobs">Clear all</ClearButton> : null}
        </SectionHead>
        {sync.failingLastDay.length ? (
          <div className="flex flex-wrap gap-1.5">
            {sync.failingLastDay.map(job => (
              <span key={job.kind} className="rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-700" title={`last ${stamp(job.lastAt)}`}>
                <b className="font-semibold text-zinc-900">{job.kind}</b> · {whole(job.count)}
              </span>
            ))}
          </div>
        ) : null}
        <List empty="No sync errors recorded.">
          {sync.errors.map(entry => (
            <li key={`${entry.at}-${entry.job}`} className="flex items-start gap-2 px-4 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap gap-x-2"><b className="font-semibold text-zinc-900">{entry.job}</b><span className="text-zinc-400" title={stamp(entry.at)}>{relativeAge(entry.at, now)}</span></p>
                <p className="mt-0.5 break-words font-mono text-[11px] text-zinc-600">{entry.error}</p>
              </div>
              <ClearButton onClick={() => void clear("sync", { job: entry.job, error: entry.error })} label={`Clear ${entry.job}, every time this failure was recorded`} />
            </li>
          ))}
        </List>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHead title={late.length ? `Data sources · ${late.length} late` : "Data sources"} note="Each source's last successful refresh. Late after missing three refreshes in a row, or while a site we depend on refuses us." />
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
          <table className="w-full text-xs">
            <tbody className="divide-y divide-zinc-100">
              {[...sync.sources].sort((a, b) => Number(b.late) - Number(a.late)).map(source => (
                <tr key={source.name} className={source.late ? "bg-amber-50" : ""}>
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-1.5 font-medium text-zinc-900">
                      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[source.late ? "warn" : source.at == null || source.down || source.due === false ? "idle" : "ok"]}`} />
                      {source.name}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-zinc-600" title={source.at ? stamp(source.at) : undefined}>
                    {source.at != null ? relativeAge(source.at, now) : source.due === false ? "Not due yet" : source.due ? "No prices" : "Never recorded"}
                    {source.late && " · late"}
                  </td>
                  <td className="hidden px-3 py-2 text-right tabular-nums text-zinc-500 sm:table-cell">{source.due === false || source.down ? "—" : `every ${every(source.everyMs)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHead title={`Not found · ${whole(http.totals.notFoundFromSite)} with a same-site referrer · ${whole(http.totals.notFound)} in all`} note="Requests reporting this site as the referrer appear first, newest first. Bots can send that header too.">
          {http.notFound.length ? <ClearButton onClick={() => clearAll("notFound", "not-found addresses")} label="Clear all not-found addresses">Clear all</ClearButton> : null}
        </SectionHead>
        <List empty="Nothing missing in the last 7 days.">
          {notFound.map(row => <FailingUrlRow key={`${row.status} ${row.method} ${row.path}`} row={row} now={now} onClear={() => void clear("notFound", row)} />)}
        </List>
        {http.notFound.length > 10 ? (
          <button type="button" onClick={() => setAllNotFound(value => !value)} className="self-start text-xs font-medium text-zinc-600 underline">
            {allNotFound ? "Show fewer" : `Show ${http.notFound.length} addresses`}
          </button>
        ) : null}
      </section>
    </div>
  );
}
