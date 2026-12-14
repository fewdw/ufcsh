import { useCallback, useEffect, useRef, useState } from "react";

import { apiCache, useApi, type Matchup } from "../api";
import { accountsEnabled, useAccount, useAuth } from "../auth";
import { recallMine, rememberMine, useSessionUser } from "../profile";
import { lastName } from "../format";
import { METHOD_LABEL, predictionLabel, predictionPoints, pickShares } from "../predictions";
import { predictionRoundShares } from "../predictionRounds";
import type { ExternalPicks, MyPrediction, PredictionDistribution, PredictionMethod, PredictionSummary } from "../predictions";
import { PANEL_SHELL, PanelHeading } from "./FightStats";
import { BUTTON_PRIMARY_LARGE } from "../ui";

/** A method or round choice: a full-width cell in an even grid. */
const option = "rounded-xl border px-2 py-2 text-center text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 sm:text-[13px]";
const optionIdle = "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50";
/** Defined in index.css: ink on paper, inverted in the dark theme. */
const optionOn = "pick-option-on";
const primary = BUTTON_PRIMARY_LARGE;

export default function FightPredictions({ fight }: { fight: Matchup }) {
  const { data, error, retry } = useApi<PredictionSummary>(`/api/fights/${fight.id}/predictions`, 3_000);
  // Past Cloudflare's shared copy, so the reader's own pick is in what they see.
  const saved = useCallback(() => { void apiCache.loadAfterWrite(`/api/fights/${fight.id}/predictions`); }, [fight.id]);
  if (!data) return <section className={`appear-late ${PANEL_SHELL} p-5 text-sm text-zinc-500`} role="status">
    {error ? <>{error} <button className="underline" onClick={retry}>Retry</button></> : "Loading predictions…"}
  </section>;
  return <>
    {data.total ? <CommunityPicks distribution={data.distribution} fight={fight} /> : null}
    {accountsEnabled ? <PredictionGate key={fight.id} fight={fight} status={data} onSaved={saved} />
      : <section className={`${PANEL_SHELL} p-5 text-sm text-zinc-500`}>Sign-in must be configured to save predictions.</section>}
  </>;
}

type Share = { key: string; label: string; count: number; percent: string; color: string; counterClockwise?: boolean };

/** Each corner's colour, darkest for a knockout down to lightest for no
 *  method named: the method pie reads by fighter and by how at once. */
const SHADES: Record<string, [string, string]> = {
  ko: ["#1e40af", "#991b1b"], submission: ["#3b82f6", "#ef4444"],
  decision: ["#93c5fd", "#fca5a5"], none: ["#dbeafe", "#fee2e2"],
};
const picksWord = (count: number) => `${count.toLocaleString()} ${count === 1 ? "pick" : "picks"}`;
/**
 * How many picks, never claiming more than is known. Verdict publishes each
 * option's share, not its count: when its numbers allow only one total that
 * total is shown; otherwise the fewest they allow, to three figures and
 * rounded down ("8,450").
 */
function countLabel(local: number, external: ExternalPicks | null): string {
  if (!external || external.exact) return picksWord(local + (external?.total ?? 0));
  const least = local + external.least;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(least)) - 2);
  return picksWord(Math.floor(least / step) * step);
}

/** A full pie from twelve o'clock: red's slices run clockwise from the top,
 *  blue's counter-clockwise, so the two corners meet at twelve and the split
 *  reads like a tug of war. Slices are parted by a hairline of the panel's
 *  own colour. */
function Pie({ entries, total, size = 76 }: { entries: Share[]; total: number; size?: number }) {
  const shown = entries.filter(entry => entry.count > 0);
  const c = size / 2;
  const r = c - 1;
  const TOP = -Math.PI / 2;
  let clockwise = TOP;
  let counter = TOP;
  const point = (at: number) => `${(c + r * Math.cos(at)).toFixed(2)} ${(c + r * Math.sin(at)).toFixed(2)}`;
  return <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0" role="img"
    aria-label={shown.map(entry => `${entry.label} ${entry.percent}`).join(", ")}>
    {shown.length === 1
      ? <circle cx={c} cy={c} r={r} fill={shown[0].color}><title>{`${shown[0].label}: ${picksWord(shown[0].count)} (100%)`}</title></circle>
      : shown.map(entry => {
        const sweep = (entry.count / total) * Math.PI * 2;
        let from: number;
        if (entry.counterClockwise) { counter -= sweep; from = counter; } else { from = clockwise; clockwise += sweep; }
        const large = sweep > Math.PI ? 1 : 0;
        return <path key={entry.key} d={`M ${c} ${c} L ${point(from)} A ${r} ${r} 0 ${large} 1 ${point(from + sweep)} Z`}
          fill={entry.color} strokeWidth={1.5} strokeLinejoin="round" className="stroke-white dark:stroke-[#18181b]">
          <title>{`${entry.label}: ${picksWord(entry.count)} (${entry.percent})`}</title>
        </path>;
      })}
  </svg>;
}

const chartTitle = "text-[10px] font-semibold uppercase tracking-wide text-zinc-500";
type BreakdownRow = { key: string; label: string; count: number; sides?: number[]; colors?: string[] };

/** The same denominator on both sides lets the fighter columns add up to All. */
function Breakdown({ fighters, rows, total, bars = false }: {
  fighters: Share[]; rows: BreakdownRow[]; total: number; bars?: boolean;
}) {
  const max = Math.max(1, ...rows.map(row => row.count));
  return <table aria-label={bars ? "Finish rounds and decisions" : "Winner and method"} className="w-full table-fixed text-right text-xs leading-5 tabular-nums">
    <thead className="text-[10px] text-zinc-500 @[20rem]:text-[11px]">
      <tr>
        <th scope="col" className="w-[33%] text-left @[20rem]:w-[36%] font-medium">Of all picks</th>
        {fighters.map((fighter, i) => <th key={fighter.key} scope="col" title={fighter.label}
          className={`truncate pl-1 font-semibold ${i === 0 ? "text-f1-ink" : "text-f2-ink"}`}>
          {lastName(fighter.label)}
        </th>)}
        <th scope="col" className="w-[17%] font-semibold">All</th>
      </tr>
    </thead>
    <tbody>
      {rows.map(row => {
        const shares = row.sides && pickShares(row.sides, total);
        return <tr key={row.key} className={row.key === "winner" || (bars && row.key === "decision") ? "border-y border-zinc-100" : ""}>
          <th scope="row" className={`text-left font-medium text-zinc-600 ${bars && rows.length <= 5 ? "py-0.5 @[40rem]:py-1.5" : "py-0.5"}`}>
            <div className="flex items-center gap-2">
              <span className={bars ? "min-w-7" : ""}>{row.label}</span>
              {bars && row.sides && <span aria-hidden="true" className="flex h-2 flex-1 overflow-hidden rounded-sm bg-zinc-100">
                {row.sides.map((n, i) => <span key={i} style={{ width: `${100 * n / max}%`, backgroundColor: fighters[i].color }} />)}
              </span>}
            </div>
          </th>
          {fighters.map((fighter, i) => <td key={fighter.key} className={`font-medium ${i === 0 ? "text-f1-ink" : "text-f2-ink"}`}>
            {row.colors && <span aria-hidden="true" className="mr-1 inline-block size-2 rounded-full" style={{ backgroundColor: row.colors[i] }} />}
            {shares?.[i] ?? "—"}
          </td>)}
          <td className="font-semibold text-zinc-900">{pickShares([row.count], total)[0]}</td>
        </tr>;
      })}
    </tbody>
  </table>;
}

/** One chart each for who, how and when, including Verdict MMA's picks. */
function CommunityPicks({ distribution, fight }: { distribution: PredictionDistribution; fight: Matchup }) {
  const total = distribution.total;
  const external = distribution.external ?? null;
  const winnerShares = pickShares(distribution.fighters.map(f => f.count), total);
  const fighters: Share[] = distribution.fighters.map((entry, index) => ({
    key: entry.fighterId || `f${index}`, label: entry.name, count: entry.count, percent: winnerShares[index],
    color: index === 0 ? "var(--color-f1)" : "var(--color-f2)", counterClockwise: index === 0,
  }));
  // The matchup and picks refresh independently after opponent changes.
  const samePair = distribution.fighters.every(side => side.fighterId === fight.f1.id || side.fighterId === fight.f2.id);
  const { rounds, basis } = predictionRoundShares(distribution, samePair ? fight.odds?.props?.additional : undefined);
  const byFighter = distribution.fighters.every(side => side.methods);
  const local = distribution.local ?? total - (external?.total ?? 0);

  const methods = distribution.methods.filter(entry => entry.method || entry.count).map(({ method, count }) => {
    const sides = byFighter ? distribution.fighters.map(side => side.methods!.find(m => m.method === method)?.count ?? 0) : undefined;
    return { key: method ?? "none", label: method ? METHOD_LABEL[method] : "Unspecified", count, sides,
      colors: byFighter ? SHADES[method ?? "none"] : undefined };
  });
  // Mirror the winner pie, with knockouts nearest twelve o'clock.
  const calls: Share[] = methods.flatMap(row => {
    const counts = row.sides ?? [row.count];
    const shares = pickShares(counts, total);
    return counts.map((count, i) => ({
      key: `${i}-${row.key}`, label: row.sides ? `${fighters[i].label} · ${row.label}` : row.label,
      count, percent: shares[i], color: SHADES[row.key][i], counterClockwise: byFighter && i === 0,
    }));
  });
  const winner = { key: "winner", label: "Win", count: total, sides: fighters.map(f => f.count), colors: fighters.map(f => f.color) };

  return (
    <section className={`${PANEL_SHELL} @container`} aria-label="Community picks">
      <PanelHeading title="Community picks" divider={false} aside={<span className="text-xs tabular-nums text-zinc-500">{countLabel(local, external)}</span>} />
      <div className="grid gap-4 px-4 pb-4 @[40rem]:grid-cols-2 @[40rem]:gap-0 @[40rem]:px-5">
        <div className="flex min-w-0 flex-col justify-center @[40rem]:pr-5">
          <div className="mb-2 grid grid-cols-2">
            <div className="flex flex-col items-center gap-2">
              <h3 className={chartTitle}>Picks</h3>
              <Pie entries={fighters} total={total} />
            </div>
            <div className="flex flex-col items-center gap-2">
              <h3 className={chartTitle}>Method</h3>
              <Pie entries={calls} total={total} />
            </div>
          </div>
          <Breakdown fighters={fighters} rows={[winner, ...methods]} total={total} />
        </div>
        <div className="flex min-w-0 flex-col justify-center border-t border-zinc-100 pt-3 @[40rem]:border-t-0 @[40rem]:border-l @[40rem]:pt-0 @[40rem]:pl-5">
          <h3 className={`mb-2 text-center ${chartTitle}`}>{basis ? "Round estimates" : "Round"}</h3>
          <Breakdown fighters={fighters} total={total} bars rows={rounds.map(round => ({
            ...round, label: round.key === "decision" ? "Dec" : round.key === "unspecified" ? "No round" : `R${round.short}`,
          }))} />
        </div>
      </div>
    </section>
  );
}

type EditorProps = { fight: Matchup; status: PredictionSummary; onSaved: () => void };
function PredictionGate(props: EditorProps) {
  const { signIn } = useAccount();
  // The account this browser last saw stands in until Clerk answers, so the
  // pick is on screen at once; with none, the reader is taken as signed out.
  const { userId } = useSessionUser();
  if (!userId) return <section className={PANEL_SHELL}>
    <PredictionHeading open={props.status.open} />
    <div className="px-4 py-4 text-center">
      <button type="button" className={primary} onClick={signIn}>Sign in to {props.status.open ? "predict" : "view your pick"}</button>
    </div>
  </section>;
  return <PredictionEditor key={`${props.fight.id}:${userId}`} {...props} userId={userId} />;
}

/** The one place the open/closed state is stated. */
function PredictionHeading({ open }: { open: boolean }) {
  return <PanelHeading title="Your prediction" divider={false} aside={
    <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide ${open ? "bg-emerald-100 text-emerald-700" : "bg-zinc-100 text-zinc-500"}`}>
      {open ? "Open" : "Closed"}
    </span>
  } />;
}

function PredictionEditor({ fight, status, onSaved, userId }: EditorProps & { userId: string }) {
  const { getToken } = useAuth();
  // The last pick seen here is shown at once and fetched again behind it.
  const [seed] = useState(() => recallMine<MyPrediction>(userId, `prediction:${fight.id}`));
  const [saved, setSaved] = useState<MyPrediction | null>(seed);
  const [fighterId, setFighter] = useState(seed?.pick?.fighterId ?? "");
  const [method, setMethod] = useState<PredictionMethod | null>(seed?.pick?.method ?? null);
  const [round, setRound] = useState<number | null>(seed?.pick?.round ?? null);
  /** Set once the reader changes a choice: a refresh then leaves it alone. */
  const edited = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const mounted = useRef(true);
  const request = useCallback(async (verb = "GET", body?: unknown, signal?: AbortSignal) => {
    const token = await getToken();
    if (!token) throw new Error("Your session expired. Sign in again.");
    const timeout = AbortSignal.timeout(20_000);
    const response = await fetch(`/api/fights/${fight.id}/predictions/mine`, {
      method: verb, cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 409 && mounted.current) { setConflict(true); onSaved(); }
      throw new Error(data.error ?? "Unable to save prediction.");
    }
    return data as MyPrediction;
  }, [fight.id, getToken, onSaved]);
  const accept = useCallback((data: MyPrediction, keepEdits = false) => {
    setSaved(data); setConflict(false);
    rememberMine(userId, `prediction:${fight.id}`, data);
    if (keepEdits && edited.current) return;
    edited.current = false;
    setFighter(data.pick?.fighterId ?? ""); setMethod(data.pick?.method ?? null); setRound(data.pick?.round ?? null);
  }, [userId, fight.id]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setError("");
    try { const data = await request("GET", undefined, signal); if (mounted.current && !signal?.aborted) accept(data, true); }
    catch (err) { if (mounted.current && !signal?.aborted) setError(err instanceof Error ? err.message : "Unable to load prediction."); }
  }, [request, accept]);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void load(controller.signal);
    return () => { mounted.current = false; controller.abort(); };
  }, [load, status.open, fight.status]);
  const submit = async (remove = false) => {
    if (!saved || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const data = await request(remove ? "DELETE" : "PUT", { revision: saved.revision, fighterId, method, round,
        matchupKey: `${fight.event.id}:${fight.f1.id}:${fight.f2.id}` });
      if (!mounted.current) return;
      accept(data); setMessage(remove ? "Prediction removed." : "Prediction saved."); onSaved();
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Unable to save prediction."); }
    finally { if (mounted.current) setBusy(false); }
  };

  // One rule decides every control: a closed fight edits nothing, ever.
  const open = status.open && saved?.open !== false;
  const dirty = fighterId !== (saved?.pick?.fighterId ?? "") || method !== (saved?.pick?.method ?? null) || round !== (saved?.pick?.round ?? null);
  const rules = status.rules;
  const onOffer = fighterId ? rules.entry + rules.fighter + (method ? rules.method : 0) + (method && round ? rules.round : 0) : rules.entry;
  const roundsKnown = status.scheduledRounds === 3 || status.scheduledRounds === 5;

  return <section className={PANEL_SHELL}>
    <PredictionHeading open={open} />
    <div className="px-4 pb-4 sm:px-5">
      {!saved ? (
        <p role="status" className="appear-late text-sm text-zinc-500">
          {error ? <>{error} <button className="underline" onClick={() => void load()}>Retry</button></> : "Loading your pick…"}
        </p>
      ) : <>
        {saved.pick ? <SavedPick pick={predictionLabel(saved.pick)} result={saved.result} open={open} /> : null}

        {!open ? (
          !saved.pick ? <p className="text-sm text-zinc-500">You didn’t pick this fight.</p> : null
        ) : <>
          <fieldset disabled={busy || conflict} className="min-w-0 space-y-3">
            <legend className="sr-only">Your fight prediction</legend>

            <div>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Winner">
                {status.fighters.map((item, index) => {
                  const picked = fighterId === item.fighterId;
                  return (
                    <button key={item.fighterId} type="button" aria-pressed={picked}
                      onClick={() => { setFighter(picked ? "" : item.fighterId); edited.current = true; setMessage(""); }}
                      className={`min-w-0 rounded-xl border px-3 py-2.5 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 ${
                        picked
                          ? index === 0 ? "border-f1 bg-f1-soft text-f1-ink" : "border-f2 bg-f2-soft text-f2-ink"
                          : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
                      }`}>
                      <span className="block break-words text-sm font-semibold leading-snug">{item.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Three ways it can end, a row of equal buttons under the two
                fighters. Optional: pressing the chosen one again clears it. */}
            <div>
              <div className="grid grid-cols-3 gap-2" role="group" aria-label="Method (optional)">
                {(["ko", "submission", "decision"] as const).map(value => {
                  const picked = method === value;
                  return (
                    <button key={value} type="button" aria-pressed={picked}
                      onClick={() => { const next = picked ? null : value; setMethod(next); if (next == null || next === "decision") setRound(null); edited.current = true; setMessage(""); }}
                      className={`${option} ${picked ? optionOn : optionIdle}`}>
                      {METHOD_LABEL[value]}
                    </button>
                  );
                })}
              </div>
            </div>

            {method === "ko" || method === "submission" ? (
              <div>
                {roundsKnown ? (
                  <div role="group" aria-label="Round (optional)" className={`grid gap-2 ${status.scheduledRounds === 5 ? "grid-cols-5" : "grid-cols-3"}`}>
                    {Array.from({ length: status.scheduledRounds! }, (_unused, index) => index + 1).map(value => {
                      const picked = round === value;
                      return (
                        <button key={value} type="button" aria-pressed={picked}
                          onClick={() => { setRound(picked ? null : value); edited.current = true; setMessage(""); }}
                          className={`${option} ${picked ? optionOn : optionIdle}`}>
                          R{value}
                        </button>
                      );
                    })}
                  </div>
                ) : <p className="text-xs text-zinc-500">Opens when the bout length is confirmed.</p>}
              </div>
            ) : null}
          </fieldset>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy || conflict || !fighterId || (!!saved.pick && !dirty)}
              className={primary} onClick={() => void submit()}>
              {busy ? "Saving…" : saved.pick ? "Update pick" : "Save pick"}
            </button>
            <p className="text-xs tabular-nums text-zinc-500"><span className="font-semibold text-zinc-900">{onOffer}</span> pts</p>
            {saved.pick && saved.removable ? (
              <button type="button" disabled={busy || conflict} onClick={() => void submit(true)}
                className="ml-auto text-xs text-zinc-400 underline underline-offset-2 hover:text-zinc-700 disabled:opacity-40">
                Remove
              </button>
            ) : null}
          </div>
        </>}

        {error ? <p role="alert" className="mt-3 text-xs text-rose-600">{error} <button className="underline" onClick={() => void load()}>Reload</button></p> : null}
        {message ? <p role="status" className="mt-3 text-xs text-emerald-700">{message}</p> : null}
      </>}
    </div>
  </section>;
}

/** The saved call, and what it was worth once the fight is settled. */
function SavedPick({ pick, result, open }: { pick: string; result: MyPrediction["result"]; open: boolean }) {
  const state = result?.state;
  const tone = state === "won" ? "text-emerald-600" : state === "lost" ? "text-zinc-500" : "text-zinc-400";
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl bg-zinc-50 px-3 py-2 ${open ? "mb-3" : ""}`}>
      <div className="min-w-0">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Your pick</p>
        <p className="mt-0.5 truncate text-sm font-semibold text-zinc-900">{pick}</p>
        {result?.reason ? <p className="mt-1 text-xs text-zinc-500">{result.reason}</p> : null}
      </div>
      <div className="shrink-0 text-right">
        {result?.points != null ? <>
          <p className={`text-lg font-semibold tabular-nums ${tone}`}>{predictionPoints(result.points)} <span className="text-xs font-medium text-zinc-400">pts</span></p>
          {state === "won" || state === "lost" ? (
            <p className="mt-0.5 text-[11px] tabular-nums text-zinc-400">
              {result.entry} picked{result.fighter ? ` · ${result.fighter} winner` : ""}{result.method ? ` · ${result.method} method` : ""}{result.round ? ` · ${result.round} round` : ""}
            </p>
          ) : null}
        </> : <p className="text-xs text-zinc-500">{open ? "You can still change this" : "Awaiting the result"}</p>}
      </div>
    </div>
  );
}
