import { useMemo, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { MarketDetail } from "../polymarket-types";
import {
  chartGap,
  chartModel,
  chartTime,
  clampRange,
  marketPct as pct,
  panRange,
  resizeRange,
} from "../market-chart";
import type { TimeRange } from "../market-chart";

type Model = ReturnType<typeof chartModel>;

export default function PolymarketChart({ data }: { data: MarketDetail }) {
  const model = useMemo(() => chartModel(data), [data]);
  // An identity/source change or transition into live capture starts a new window.
  return <ChartWindow key={model.key} data={data} model={model} />;
}

function ChartWindow({ data, model }: { data: MarketDetail; model: Model }) {
  const [manual, setManual] = useState<TimeRange | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const range = clampRange(manual ?? model.initial, model.domain);
  const points = model.points.filter(
    (p) => p.at >= range.from && p.at <= range.to,
  );
  const selected =
    cursor == null
      ? points.length - 1
      : points.reduce(
          (best, p, i) =>
            Math.abs(p.at - cursor) < Math.abs(points[best].at - cursor)
              ? i
              : best,
          0,
        );
  const point = points[selected];
  const seconds = range.to - range.from < 10 * 60_000;
  const x = (at: number) =>
    range.to === range.from
      ? 367
      : 42 + ((at - range.from) / (range.to - range.from)) * 650;
  const y = (p: number) => 18 + (1 - p) * 150;
  const maxGap = chartGap(model.points, model.fightScope);
  // A lone observation between gaps has no line segment to draw.
  const isolated = model.adjusted
    ? points.filter(
        (p, i) =>
          (!i || p.at - points[i - 1].at > maxGap) &&
          (i === points.length - 1 || points[i + 1].at - p.at > maxGap),
      )
    : [];
  const path = (flip: boolean) =>
    points
      .map(
        (p, i) =>
          `${i === 0 || p.at - points[i - 1].at > maxGap ? "M" : "L"}${x(p.at).toFixed(1)},${y(flip ? 1 - p.p : p.p).toFixed(1)}`,
      )
      .join(" ");
  const { end } = model;
  const endAt = end?.at;
  const endVisible = endAt != null && endAt >= range.from && endAt <= range.to;
  const endFraction = endVisible ? (x(endAt) - 42) / 650 : 0;
  const rounds = model.rounds
    .filter((r) => r.at >= range.from && r.at <= range.to && (endAt == null || r.at <= endAt))
    .filter((r, i, rows) => !i || x(r.at) - x(rows[i - 1].at) > 25);
  const inspectPoint = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    setCursor(
      range.from +
        ((event.clientX - rect.left) / rect.width) * (range.to - range.from),
    );
  };
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Probability history</h3>
        {point ? (
          <span className="text-[10px] tabular-nums text-zinc-500">
            {chartTime(point.at, seconds)}
          </span>
        ) : null}
      </div>
      {point ? (
        <>
          <div className="grid grid-cols-2 items-end gap-x-4">
            <div className="min-w-0 text-blue-700 dark:text-blue-400">
              <div className="text-xs font-semibold leading-4">
                {data.fight.f1.name}
              </div>
              <RollingPct value={point.p} />
            </div>
            <div className="min-w-0 text-right text-red-700 dark:text-red-400">
              <div className="text-xs font-semibold leading-4">
                {data.fight.f2.name}
              </div>
              <RollingPct value={1 - point.p} />
            </div>
          </div>
          <div className="mt-1.5 flex h-1.5 gap-0.5" aria-hidden="true">
            <div
              className="rounded-full bg-blue-500 transition-[width] duration-300 ease-out"
              style={{ width: `${point.p * 100}%` }}
            />
            <div className="flex-1 rounded-full bg-red-500" />
          </div>
          <div className="relative mt-2 pl-9">
            {[0, 0.25, 0.5, 0.75, 1].map((p) => (
              <span
                key={p}
                aria-hidden="true"
                className="absolute left-0 -translate-y-1/2 text-[10px] text-zinc-500"
                style={{ top: `${(y(p) / 184) * 100}%` }}
              >
                {Math.round(p * 100)}%
              </span>
            ))}
            <svg
              viewBox="42 0 650 184"
              preserveAspectRatio="none"
              className="h-44 w-full touch-none overflow-visible"
              role="img"
              aria-label={`Win probability history for ${data.fight.f1.name} and ${data.fight.f2.name}. Use arrow keys to inspect observations.`}
              tabIndex={0}
              data-own-arrows
              onKeyDown={(event) => {
                const next =
                  event.key === "ArrowLeft"
                    ? selected - 1
                    : event.key === "ArrowRight"
                      ? selected + 1
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? points.length - 1
                          : null;
                if (next == null) return;
                event.preventDefault();
                setCursor(
                  points[Math.max(0, Math.min(points.length - 1, next))].at,
                );
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                inspectPoint(event);
              }}
              onPointerUp={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  event.currentTarget.releasePointerCapture(event.pointerId);
              }}
              onPointerCancel={() => setCursor(null)}
              onPointerLeave={() => setCursor(null)}
              onPointerMove={(event) => {
                if (event.buttons !== 1 && event.pointerType !== "mouse")
                  return;
                inspectPoint(event);
              }}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((p) => (
                <g key={p} className="text-zinc-300 dark:text-zinc-700">
                  <line
                    x1="42"
                    x2="692"
                    y1={y(p)}
                    y2={y(p)}
                    stroke="currentColor"
                    strokeDasharray={p === 0.5 ? "4 4" : undefined}
                  />
                </g>
              ))}
              {rounds.map((r) => (
                <g key={r.round}>
                  <line
                    x1={x(r.at)}
                    x2={x(r.at)}
                    y1="18"
                    y2="168"
                    stroke="currentColor"
                    className="text-zinc-400"
                    strokeDasharray="2 4"
                  />
                </g>
              ))}
              <path
                d={path(false)}
                fill="none"
                stroke="#3b82f6"
                strokeWidth="2.5"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
              <path
                d={path(true)}
                fill="none"
                stroke="#ef4444"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
              {isolated.map((p) => (
                <g key={p.at}>
                  <circle cx={x(p.at)} cy={y(p.p)} r="2" fill="#3b82f6" />
                  <circle cx={x(p.at)} cy={y(1 - p.p)} r="2" fill="#ef4444" />
                </g>
              ))}
              <line
                x1={x(point.at)}
                x2={x(point.at)}
                y1="18"
                y2="168"
                stroke="currentColor"
                className="text-zinc-400"
              />
              {endVisible && (
                <line
                  x1={x(endAt)}
                  x2={x(endAt)}
                  y1="16"
                  y2="168"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  vectorEffect="non-scaling-stroke"
                  className="text-amber-600 dark:text-amber-400"
                />
              )}
            </svg>
            {endVisible && end && (
              <span
                className="pointer-events-none absolute top-0 whitespace-nowrap text-[10px] font-semibold tabular-nums text-amber-800 dark:text-amber-400"
                style={{
                  left: `calc(2.25rem + (100% - 2.25rem) * ${endFraction})`,
                  transform: `translateX(-${endFraction * 100}%)`,
                }}
              >
                {end.estimated ? "≈ " : ""}{end.label}
              </span>
            )}
            {rounds.map((r) => (
              <span
                key={r.round}
                className="pointer-events-none absolute bottom-0 -translate-x-1/2 text-[10px] text-zinc-500"
                style={{
                  left: `calc(2.25rem + (100% - 2.25rem) * ${(x(r.at) - 42) / 650})`,
                }}
              >
                R{r.round}
              </span>
            ))}
          </div>
        </>
      ) : (
        <p
          role="status"
          className={`rounded-lg bg-zinc-50 p-4 text-xs text-zinc-500 dark:bg-zinc-800 ${model.points.length ? "flex min-h-52 items-center" : ""}`}
        >
          {model.points.length
            ? "No observations in this time window. Drag the handles to adjust it."
            : model.fightScope
              ? "Waiting for the first live observation. Pre-fight prices are excluded from the fight view."
              : data.historyCheckedAt
                ? "No price history is available yet."
                : "Fetching source history. New observations will appear automatically."}
        </p>
      )}
      {model.points.length ? (
        <>
          {model.domain.to > model.domain.from ? (
            <RangeNavigator
              model={model}
              range={range}
              onChange={(next) => {
                setManual(next);
                setCursor(null);
              }}
            />
          ) : null}
          <div
            className="mt-1 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[10px] tabular-nums text-zinc-500"
            aria-label="Selected time window"
          >
            <span>{chartTime(range.from, seconds)}</span>
            <span>{chartTime(range.to, seconds)}</span>
          </div>
          {manual && (manual.from !== range.from || manual.to !== range.to) ? (
            <p
              role="status"
              className="mt-1 text-xs text-amber-700 dark:text-amber-400"
            >
              Available history changed. The window is limited to available
              observations.
            </p>
          ) : null}
          {manual && data.fight.state === "live" ? (
            <div className="mt-1 flex justify-end text-[10px]">
              <button
                type="button"
                onClick={() => {
                  setManual(null);
                  setCursor(null);
                }}
                className="min-h-8 rounded px-2 font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950"
              >
                Follow live
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {end && (endAt == null || endAt < model.domain.from || endAt > model.domain.to) && (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          {end.label} · {endAt == null ? "Chart timing unavailable" : "Outside recorded prices"}
        </p>
      )}
      {model.adjusted && (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          Round times are approximate due to the broadcast delay.
        </p>
      )}
      {data.historyError ? (
        <p
          role="status"
          className="mt-2 text-xs text-amber-700 dark:text-amber-400"
        >
          {data.historyError}
        </p>
      ) : null}
    </div>
  );
}

/** A digit on a strip of 0–9 that slides to its place, so a drag rolls the
 *  number and a new value mid-roll just changes where it is heading. */
function Digit({ digit }: { digit: number }) {
  return (
    <span className="relative inline-block h-[1.2em] w-[1ch] overflow-hidden [mask-image:linear-gradient(transparent,black_12%,black_88%,transparent)]">
      <span
        className="absolute inset-x-0 top-0 transition-transform duration-300 ease-out"
        style={{ transform: `translateY(-${digit * 10}%)` }}
      >
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <span key={n} className="block h-[1.2em] text-center leading-[1.2em]">
            {n}
          </span>
        ))}
      </span>
    </span>
  );
}

/** Folds an unused place away, as in 86% against 100% or 85.5%. */
function Place({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <span
      className={`inline-flex justify-end overflow-hidden transition-[max-width,opacity] duration-300 ease-out ${shown ? "max-w-[2ch] opacity-100" : "max-w-0 opacity-0"}`}
    >
      {children}
    </span>
  );
}

/** `marketPct`'s text, rolling. Every place stays mounted, so one that appears
 *  slides open rather than popping in. */
function RollingPct({ value }: { value: number }) {
  const text = pct(value);
  const [whole, tenths = ""] = text.slice(0, -1).split(".");
  const places = whole.padStart(3);
  return (
    <div className="text-2xl font-semibold leading-none tabular-nums">
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="inline-flex items-center">
        {[...places].map((place, i) => (
          <Place key={i} shown={place !== " "}>
            <Digit digit={Number(place)} />
          </Place>
        ))}
        <Place shown={tenths !== ""}>
          <span className="flex items-center">
            .<Digit digit={Number(tenths)} />
          </span>
        </Place>
        %
      </span>
    </div>
  );
}

function RangeNavigator({
  model,
  range,
  onChange,
}: {
  model: Model;
  range: TimeRange;
  onChange: (range: TimeRange) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: number;
    x: number;
    width: number;
    domain: TimeRange;
    range: TimeRange;
    edge: "from" | "to" | "pan";
  } | null>(null);
  const domain = model.domain;
  const width = domain.to - domain.from;
  const left = ((range.from - domain.from) / width) * 100;
  const right = ((range.to - domain.from) / width) * 100;
  const gap = chartGap(model.points, model.fightScope);
  const path = model.points
    .map(
      (p, i) =>
        `${!i || p.at - model.points[i - 1].at > gap ? "M" : "L"}${(((p.at - domain.from) / width) * 1000).toFixed(2)},${(4 + (1 - p.p) * 32).toFixed(2)}`,
    )
    .join(" ");
  const start = (
    event: PointerEvent<HTMLButtonElement>,
    edge: "from" | "to" | "pan",
  ) => {
    if (event.button !== 0 || !track.current) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      width: track.current.getBoundingClientRect().width,
      domain,
      range,
      edge,
    };
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId || current.width <= 0)
      return;
    // Freeze the coordinate mapping for this gesture if a poll extends the domain.
    const delta =
      ((event.clientX - current.x) / current.width) *
      (current.domain.to - current.domain.from);
    onChange(
      current.edge === "pan"
        ? panRange(current.range, delta, current.domain)
        : resizeRange(
            current.range,
            current.edge,
            current.range[current.edge] + delta,
            current.domain,
          ),
    );
  };
  const finish = () => {
    drag.current = null;
  };
  return (
    <div
      ref={track}
      className="relative mx-5 mt-3 h-6 rounded border border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800"
      aria-label="Chart time range"
    >
      <svg
        viewBox="0 0 1000 40"
        preserveAspectRatio="none"
        className="pointer-events-none h-full w-full"
        aria-hidden="true"
      >
        <path
          d={path}
          fill="none"
          stroke="#3b82f6"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div
        className="pointer-events-none absolute inset-y-0 left-0 bg-zinc-300/50 dark:bg-zinc-950/60"
        style={{ width: `${left}%` }}
      />
      <div
        className="pointer-events-none absolute inset-y-0 right-0 bg-zinc-300/50 dark:bg-zinc-950/60"
        style={{ width: `${100 - right}%` }}
      />
      {model.end?.at != null && model.end.at >= domain.from && model.end.at <= domain.to && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-amber-600 dark:bg-amber-400"
          style={{ left: `${((model.end.at - domain.from) / width) * 100}%` }}
        />
      )}
      <button
        type="button"
        aria-label="Move selected time window"
        data-own-arrows
        className="absolute inset-y-0 cursor-grab touch-none border-y border-blue-500/60 bg-blue-500/5 active:cursor-grabbing"
        style={{ left: `${left}%`, width: `${right - left}%` }}
        onPointerDown={(e) => start(e, "pan")}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          onChange(
            panRange(
              range,
              (e.key === "ArrowLeft" ? -1 : 1) *
                Math.max(1000, (range.to - range.from) / 100) *
                (e.shiftKey ? 10 : 1),
              domain,
            ),
          );
        }}
      />
      {(["from", "to"] as const).map((edge) => (
        <button
          key={edge}
          type="button"
          role="slider"
          aria-label={edge === "from" ? "Window start" : "Window end"}
          aria-valuemin={
            edge === "from" ? domain.from : range.from + Math.min(10_000, width)
          }
          aria-valuemax={
            edge === "to" ? domain.to : range.to - Math.min(10_000, width)
          }
          aria-valuenow={range[edge]}
          aria-valuetext={chartTime(range[edge], true)}
          data-own-arrows
          className="absolute inset-y-[-1px] z-10 flex w-6 cursor-ew-resize touch-none items-center justify-center rounded border border-blue-500 bg-white text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 dark:bg-zinc-900 dark:text-blue-400"
          style={{
            left: `${edge === "from" ? left : right}%`,
            transform: edge === "from" ? "translateX(-100%)" : undefined,
          }}
          onPointerDown={(e) => start(e, edge)}
          onPointerMove={move}
          onPointerUp={finish}
          onPointerCancel={finish}
          onLostPointerCapture={finish}
          onKeyDown={(e) => {
            const at =
              e.key === "Home"
                ? domain.from
                : e.key === "End"
                  ? domain.to
                  : e.key === "ArrowLeft"
                    ? range[edge] -
                      Math.max(1000, (range.to - range.from) / 100) *
                        (e.shiftKey ? 10 : 1)
                    : e.key === "ArrowRight"
                      ? range[edge] +
                        Math.max(1000, (range.to - range.from) / 100) *
                          (e.shiftKey ? 10 : 1)
                      : null;
            if (at == null) return;
            e.preventDefault();
            onChange(resizeRange(range, edge, at, domain));
          }}
        >
          {edge === "from" ? (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      ))}
    </div>
  );
}
