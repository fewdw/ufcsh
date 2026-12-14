import { List, X } from "lucide-react";
import SwipePager from "../components/SwipePager";
import { warmFight } from "../warmFight";
import Flag from "../components/Flag";
import { isFightDay } from "../liveEvent";
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useApi } from "../api";
import type { EventDetail, EventFight, FightDetailBlock, HistoryRow, Matchup, MatchupSide, ProfessionalHistoryRow } from "../api";
import { boutChange,
  formatDate,
  formatDateShortWithYear,
  formatMethod,
  lastName,
  outcomeClasses,
  outcomeLabel,
  rankingTitle, rankLabel,
  roundsLabel,
  divisionName,
} from "../format";
import Avatar from "../components/Avatar";
import { CardEventTitle, NAV_STEP, CardNavigation } from "../components/CardHeader";
import FightScoring from "../components/FightScoring";
import FightPredictions from "../components/FightPredictions";
import PolymarketPanel, { MarketTeaser } from "../components/PolymarketPanel";
import KalshiTeaser from "../components/KalshiTeaser";
import { predictionTabVisible, type PredictionSummary } from "../predictions";
import { FightRail, FightRailSkeleton, FightStepLink, FightStrip, MatchupSkeleton } from "../components/FightRail";
// Part of this page's own code, so the Discussion tab opens with it rather
// than behind a fallback while a separate chunk loads.
import FightDiscussion from "../components/FightDiscussion";
import FightPay from "../components/FightPay";
import FighterPortrait from "../components/FighterPortrait";
import { resultDot } from "../resultDots";
import MatchupOdds, { OddsFormatTabs, OddsMarkets } from "../components/MatchupOdds";
import { hasOddsMarkets } from "../oddsLayout";
import { segmentedGroup, segmentedIdle, segmentedSelected, segmentedTab } from "../components/segmented";
import {
  CareerProfile,
  CHART_TEXT,
  CompareRow,
  FightStatistics,
  PANEL_SHELL,
  PanelEmpty,
  PanelHeading,
  Scorecards,
  TaleOfTape,
  compareLabel,
  compareValue,
  metaText,
} from "../components/FightStats";
import { cardFightSearch, useRouteScrollRestoration, useTabBarAnchor } from "../navigationState";
import { SITE_URL, useSeo } from "../seo";
import { useSettings, withRanking } from "../settings";
import { scoreableRoundCount } from "../scoring";
import { CLOSE_BUTTON, CLOSE_ICON, RESULT_PILL } from "../ui";
import { useShortcutNav } from "../shortcuts";
import { BONUS_TAG, FIGHT_BONUS, PERF_AWARD } from "../bonus";
import OppositionDetails from "../components/OppositionDetails";
import { SideName } from "../components/FightInsights";
import { betFightId } from "../parlay";

const shell = PANEL_SHELL;
/** Only a confirmed title type earns a belt label. The event flag alone can
 *  be set on ordinary bouts, including the debut fights on this card. */
function beltOf(fight: Matchup): "title" | "interim" | "tuf" | "tournament" | null {
  return fight.detail?.titleBout ?? fight.title_type ?? null;
}

const DECISION_LABEL: Record<string, string> = {
  "U-DEC": "UNANIMOUS",
  "S-DEC": "SPLIT",
  "M-DEC": "MAJORITY",
};

/**
 * Short, all-caps result label. ufcstats records knockouts and technical
 * knockouts in one "KO/TKO" bucket, so that is the most we can honestly say —
 * except for a doctor's stoppage, which the detail page names as a TKO.
 */
function shortMethod(fight: Matchup): string {
  const detailed = fight.detail?.methodInfo?.["Method"] ?? "";
  if (/^tko\b/i.test(detailed)) return "TKO";
  const decision = /^decision\s*-\s*(\w+)/i.exec(detailed);
  if (decision) return decision[1].toUpperCase();
  const method = fight.method ?? "";
  return DECISION_LABEL[method] ?? method.toUpperCase();
}

/** How it ended ("KO/TKO") and when ("R1/3 3:12"), under the winner's photo. */
type ResultSummary = { method: string; when: string };

function resultSummary(fight: Matchup): ResultSummary {
  const total = fight.detail?.methodInfo?.["Time format"]?.match(/(\d+)\s*Rnd/i)?.[1];
  // Early bouts were scheduled as "1 Rnd + OT", so a fight can end in a round
  // past the scheduled count. Drop the total rather than print "R2/1". Formats
  // with no round count at all ("No Time Limit") land here too.
  const scheduled = total && Number(fight.round) <= Number(total) ? total : "";
  return {
    method: shortMethod(fight),
    when: [fight.round ? `R${fight.round}${scheduled ? `/${scheduled}` : ""}` : "", fight.time ?? ""].filter(Boolean).join(" "),
  };
}

/** A hero pill in two unbreakable parts: one line when the corner has room,
 *  otherwise stacked in a box only as wide as its longer part. (Wrapped text
 *  would keep the box at the full corner width.) The row it sits in is the
 *  container, so the switch follows the corner's own width, and a corner too
 *  narrow for the full lead word shows its short form. */
function HeroPill({ lead, short, rest, srPrefix, className }: { lead: string; short?: string; rest?: string; srPrefix?: string; className: string }) {
  return (
    <span className={`${RESULT_PILL} flex-col items-center gap-x-1 rounded-md px-1.5 py-0.5 text-center tabular-nums @[10rem]:flex-row @[10rem]:rounded-full ${className}`}>
      <span className="whitespace-nowrap">
        {srPrefix ? <span className="sr-only">{srPrefix} </span> : null}
        {short && short !== lead ? <>
          <span className="@[7rem]:hidden">{short}</span>
          <span className="hidden @[7rem]:inline">{lead}</span>
        </> : lead}
      </span>
      {rest ? <span className="whitespace-nowrap font-semibold tracking-[0.02em]">{rest}</span> : null}
    </span>
  );
}

/** "Welterweight" / "Flyweight Title" / "Interim Heavyweight Title" — gold for
 *  the undisputed belt, steel for the interim one, spelled out either way so
 *  the colour is never the only thing saying what is at stake. */
function WeightClassLabel({ fight }: { fight: Matchup }) {
  const belt = beltOf(fight);
  const tournament = belt === "tuf" || belt === "tournament";
  return (
    <span
      className={`inline-flex flex-col items-center text-balance rounded-xl border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[9px] uppercase leading-[13px] tracking-[0.05em] @[30rem]:flex-row @[30rem]:rounded-full @[30rem]:px-2.5 @[30rem]:text-[10px] @[30rem]:leading-4 @[30rem]:tracking-[0.14em] ${
        belt === "interim"
          ? "font-bold text-belt-interim"
          : belt
            ? tournament
              ? "font-semibold text-zinc-600"
              : "font-bold text-belt"
            : "font-semibold text-zinc-500"
      }`}
    >
      {belt === "tuf" ? "TUF Tournament" : belt === "tournament" ? "Tournament" : (
        <>
          {belt === "interim" ? "Interim " : ""}
          {divisionName(fight.weight_class, fight.catch_weight)}
          {belt ? " Title" : ""}
        </>
      )}
      {fight.scheduled_rounds ? <span className="whitespace-nowrap text-zinc-400 @[30rem]:ml-1.5">{roundsLabel(fight.scheduled_rounds)}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------------------

/** The result reads off the winner's photo. A draw or no-contest belongs to
 *  both fighters; a loss never carries it — the red ring already says so. */
const RESULT_PREFIX: Record<string, string> = {
  win: "Won by ",
  draw: "Draw, ",
  nc: "No contest, ",
};


function FighterHero({
  side,
  align,
  bonuses,
  result,
  portrait,
  onPortraitError,
  past,
}: {
  side: MatchupSide;
  align: "left" | "right";
  bonuses: Matchup["bonuses"] | undefined;
  result?: ResultSummary | null;
  /** A full-body cut-out, or the bare headshot drawn to its size when only the
   *  other corner has one; both corners use small headshots when neither does. */
  portrait: "full" | "face" | "small";
  onPortraitError: () => void;
  /** A past bout shows the rank held going in, not today's. */
  past: boolean;
}) {
  const rank = side.ranking?.rank === "IC" || side.ranking?.rank === "I" ? "I" : rankLabel(side.ranking) || "NR";
  const rankingBadge = rank === "NR" ? null : <span className={`inline-flex h-5 min-w-7 shrink-0 items-center justify-center rounded border border-zinc-200 bg-zinc-50 px-1 text-[10px] font-medium leading-none tabular-nums ${rank === "C" ? "text-belt" : rank === "I" ? "text-belt-interim" : "text-zinc-500"}`} title={rankingTitle(side.ranking, past)}>{rank}</span>;
  const showResult = side.outcome ? RESULT_PREFIX[side.outcome] : undefined;
  const change = boutChange(side);
  const fotn = !!bonuses?.fotn;
  const perf = bonuses?.perf && side.outcome === "win" ? bonuses.perf_kind ?? "perf" : null;
  const className = `matchup-fighter matchup-fighter--${align} group flex min-w-0 flex-col items-center gap-3 text-center @[58rem]:gap-4 ${
    align === "right"
      ? "@[58rem]:flex-row-reverse @[58rem]:text-right"
      : "@[58rem]:flex-row @[58rem]:text-left"
  }`;
  const content = <>
      <div className="matchup-portrait flex shrink-0 flex-col items-center gap-1.5">
        {portrait === "full" ? (
          <FighterPortrait
            src={side.photo_full_url}
            headshot={side.photo_url}
            name={side.name}
            onUnavailable={onPortraitError}
            size="hero"
            corner={align === "left" ? "f1" : "f2"}
            outcome={side.outcome}
            glow={false}
          />
        ) : portrait === "face" ? (
          <span data-fighter-portrait="face" className="flex">
            <Avatar src={side.photo_url} name={side.name} size="fill" bare />
          </span>
        ) : (
          <Avatar src={side.photo_url} name={side.name} size="lg" outcome={side.outcome} />
        )}
      </div>
      <div className="matchup-identity min-w-0">
        {/* Rank and awards sit on their own line above the name, so a long
            name never pushes the badge onto a line of its own. */}
        <div className={`flex items-center justify-center gap-1.5 ${rankingBadge ? "mb-1.5" : ""}`}>{rankingBadge}</div>
        <div className={`matchup-name text-balance font-semibold transition-[filter] ${side.outcome === "loss" ? "text-zinc-400" : align === "left" ? "text-f1 group-hover:brightness-90" : "text-f2 group-hover:brightness-90"}`}>
          {side.name}
          {side.country_code || side.country ? <Flag code={side.country_code} name={side.country} className="ml-1.5 inline-block align-[-0.05em] text-[0.85em]" /> : null}
        </div>
        <div className="min-w-0">
          {side.nickname ? <div className="mt-0.5 text-xs text-zinc-400">“{side.nickname}”</div> : null}
          {/* The whole note opens the replaced fighter's profile, when they have one. */}
          {change ? <div className="mt-1 text-balance text-xs font-medium text-sky-700">
            {change.id ? <Link to={`/fighters/${change.id}`} className="pointer-events-auto relative transition hover:text-sky-900 dark:hover:text-sky-200">
              {change.full}{"\u00a0"}<span aria-hidden="true">↗</span>
            </Link> : change.full}
          </div> : null}
          {(result && showResult) || fotn || perf || side.weight_miss != null ? (
            <div className={`@container mt-2 flex flex-wrap items-center justify-center gap-1 ${align === "right" ? "@[58rem]:justify-end" : "@[58rem]:justify-start"}`}>
              {result && showResult ? (
                <HeroPill
                  className={outcomeClasses(side.outcome)}
                  srPrefix={showResult}
                  lead={result.method}
                  short={result.method.replace(/^(UNANIMOUS|SPLIT|MAJORITY)$/, (word) => `${word[0]}-DEC`)}
                  rest={result.when}
                />
              ) : null}
              {side.weight_miss != null ? (
                <HeroPill className="bg-rose-100 text-rose-700" lead="Missed weight" short="Missed wt" rest={side.weight_miss ? `${side.weight_miss} lb` : undefined} />
              ) : null}
              {/* Fight of the Night belongs to both corners, a performance award to the winner. */}
              {perf ? <span className={BONUS_TAG} title={`${PERF_AWARD[perf].full} bonus`}>{PERF_AWARD[perf].short}</span> : null}
              {fotn ? <span className={BONUS_TAG} title={`${FIGHT_BONUS.full} bonus`}>{FIGHT_BONUS.short}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
    </>;
  // The profile link covers the whole corner from underneath, so a link inside
  // it (the fighter they replaced) can sit on top without nesting links.
  return side.profile_eligible
    ? <div className={`${className} relative`}>
      <Link to={`/fighters/${side.id}`} aria-label={`View ${side.name}’s fighter profile`} className="absolute inset-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900" />
      <div className="pointer-events-none contents">{content}</div>
    </div>
    : <div className={className}>{content}</div>;
}

// ---------------------------------------------------------------------------
// Comparison panels. Tale of the tape, form, previous meetings and common
// opponents are the same object with different contents: a headed panel whose
// body is a divided stack of mirrored rows (f1 left, f2 right, the thing being
// compared between them). Everything shared lives in FightStats.

const FORM_LIMIT = 5;

function formOutcomeWord(outcome: HistoryRow["outcome"]): string {
  switch (outcome) {
    case "win":
      return "Win";
    case "loss":
      return "Loss";
    case "draw":
      return "Draw";
    case "nc":
      return "NC";
    default:
      return "Result";
  }
}

function OutcomePill({ outcome }: { outcome: HistoryRow["outcome"] }) {
  return (
    <span
      className={`${RESULT_PILL} ${outcomeClasses(outcome)}`}
    >
      {formOutcomeWord(outcome)}
    </span>
  );
}

type UfcHistoryRow = HistoryRow | ProfessionalHistoryRow;

/** The compact W/L badge used both in Tale of the Tape and Last Five. */
function CompactOutcomePill({ outcome, title }: { outcome: HistoryRow["outcome"]; title?: string }) {
  return (
    <span
      className={`inline-flex h-4 min-w-[1.125rem] shrink-0 items-center justify-center rounded px-1 text-[9px] font-bold leading-none ${outcomeClasses(outcome)}`}
      title={title ?? formOutcomeWord(outcome)}
    >
      {outcomeLabel(outcome) || "?"}
    </span>
  );
}

function FormMark({ row }: { row: UfcHistoryRow }) {
  const dot = resultDot({ outcome: row.outcome, method: row.method, ufc: row.promotion !== "outside" });
  return <CompactOutcomePill outcome={row.outcome} title={dot.label} />;
}

function FormTarget({ row, className, children }: { row: UfcHistoryRow; className: string; children: React.ReactNode }) {
  const result = formOutcomeWord(row.outcome);
  const method = row.method ?? "";
  const title = `${result} vs ${row.opponent.name}${method ? ` · ${method}` : ""} · ${formatDate(row.date)}`;
  const label = `${result} against ${row.opponent.name}${method ? `. ${method}` : ""}. ${formatDate(row.date)}`;
  if (row.fight_id) return <Link to={`/fights/${row.fight_id}`} title={title} aria-label={label} className={className}>{children}</Link>;
  const href = "source_url" in row ? row.source_url : null;
  if (href) return <a href={href} target="_blank" rel="noreferrer" title={title} aria-label={label} className={className}>{children}</a>;
  return <div title={title} className={className}>{children}</div>;
}

/** Marks a bout fought outside the UFC, in the violet the fighter page uses. */
function OutsideTag() {
  return <span className="whitespace-nowrap text-[10px] font-semibold leading-3 text-violet-600">Outside UFC</span>;
}

/** First name over everything after it, so "Rafael dos Anjos" keeps its
 *  particle with the surname. A single-word name sits on the surname line. */
function splitName(name: string): [string, string] {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return ["", parts[0] ?? name];
  return [parts[0], parts.slice(1).join(" ")];
}

/** One stop in a fighter's run into this bout. The opponent leads — that is
 *  what the eye hunts for — with how it ended under it and the date last.
 *  Colour never carries the result alone: the mark spells it out as W/L/D/NC
 *  and screen readers are given the whole word. */
function FormBout({ row }: { row: UfcHistoryRow }) {
  const method = resultDot(row).shortMethod ?? "";
  const [given, surname] = splitName(row.opponent.name);
  return (
    <FormTarget
      row={row}
      className="group flex h-full min-w-0 flex-col items-center gap-1 rounded-lg px-1.5 py-2 text-center transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-900"
    >
      <span className="flex w-full min-w-0 flex-col text-[11px] leading-4">
        <span className="block truncate font-medium text-zinc-500">{given || " "}</span>
        <span className="block truncate font-semibold text-zinc-800">{surname}</span>
      </span>
      <span className="flex max-w-full items-center justify-center gap-1">
        <FormMark row={row} />
        <span className="min-w-0 truncate text-[9px] font-semibold uppercase leading-4 tracking-[0.04em] text-zinc-500">
          {method || "—"}
        </span>
      </span>
      <span className={`block whitespace-nowrap leading-3 ${metaText}`}>
        {formatDateShortWithYear(row.date)}
      </span>
      {row.promotion === "outside" ? <OutsideTag /> : null}
    </FormTarget>
  );
}

/** One stop as a line of its own, for a panel too narrow for five columns:
 *  the result and opponent, and under them how it ended and when. */
function FormListBout({ row }: { row: UfcHistoryRow }) {
  const method = resultDot(row).shortMethod ?? "";
  return (
    <FormTarget
      row={row}
      className="flex min-w-0 items-start gap-1.5 rounded-lg px-1 py-1 transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-900"
    >
      <FormMark row={row} />
      <span className="min-w-0 flex-1">
        <span className={`block truncate ${CHART_TEXT} font-semibold leading-4 text-zinc-800`}>{row.opponent.name}</span>
        <span className="block truncate text-[10px] leading-3 text-zinc-400">
          <span className="font-semibold uppercase text-zinc-500">{method || "—"}</span> · {formatDateShortWithYear(row.date)}
        </span>
        {row.promotion === "outside" ? <span className="mt-0.5 block leading-3"><OutsideTag /></span> : null}
      </span>
    </FormTarget>
  );
}

/** One fighter's last five, oldest to newest. Side by side the second half
 *  is mirrored, name included, so both latest bouts meet at the centre; too narrow, it
 *  becomes a newest-first list. */
function FormHalf({ name, rows, side }: { name: string; rows: UfcHistoryRow[]; side: "f1" | "f2" }) {
  const chronological = [...rows].reverse();
  const cells: (UfcHistoryRow | null)[] = [
    ...Array<null>(Math.max(0, FORM_LIMIT - chronological.length)).fill(null),
    ...chronological,
  ];
  const mirror = side === "f2" ? "@[56rem]:flex-row-reverse" : "";
  return (
    <div className="min-w-0" aria-label={`${name}'s last five`}>
      <div className={`px-1 ${side === "f2" ? "@[56rem]:text-right" : ""}`}><SideName name={name} /></div>
      <div className="flex flex-col @[34rem]:hidden">
        {rows.length ? rows.map((row, index) => <FormListBout key={row.fight_id ?? `${row.date}-${row.opponent.name}-${index}`} row={row} />)
          : <p className={`px-1 py-1 ${CHART_TEXT} text-zinc-400`}>No earlier bouts available.</p>}
      </div>
      <div className={`hidden items-stretch @[34rem]:flex ${mirror}`}>
        {cells.map((row, index) =>
          row ? (
            <div key={row.fight_id ?? `${row.date}-${row.opponent.name}-${index}`} className="min-w-0 flex-1 basis-0">
              <FormBout row={row} />
            </div>
          ) : (
            <div
              key={`empty-${index}`}
              aria-hidden="true"
              className={`flex min-w-0 flex-1 basis-0 items-center justify-center ${CHART_TEXT} text-zinc-300`}
            >
              —
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function FormTimeline({ fight, f1, f2 }: { fight: Matchup; f1: UfcHistoryRow[]; f2: UfcHistoryRow[] }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)] gap-x-2 px-2 py-2 @[34rem]:grid-cols-1 @[34rem]:gap-y-4 @[34rem]:px-3 @[34rem]:py-3 @[56rem]:grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)] @[56rem]:gap-x-3 @[56rem]:gap-y-0">
      <FormHalf name={fight.f1.name} rows={f1} side="f1" />
      <div aria-hidden="true" className="bg-zinc-100 @[34rem]:hidden @[56rem]:block @[56rem]:bg-zinc-200" />
      <FormHalf name={fight.f2.name} rows={f2} side="f2" />
    </div>
  );
}

/** A number both sides carry into the bout, mirrored either side of its name.
 *  Values are computed from our own fight records as they stood on the night,
 *  so an old matchup never shows a fighter's present-day career totals. */
function EnteringRow({ label, f1, f2, note, action }: { label: React.ReactNode; f1: React.ReactNode; f2: React.ReactNode; note?: string; action?: React.ComponentProps<typeof CompareRow>["action"] }) {
  if (!f1 && !f2) return null;
  const value = (content: React.ReactNode) => <span className={compareValue}>
    {typeof content === "string" && /debut/i.test(content)
      ? <span className="text-sky-600">{content}</span>
      : content || "—"}
  </span>;
  return (
    <CompareRow
      f1={value(f1)}
      f2={value(f2)}
      center={<span className={`${compareLabel} whitespace-normal`} title={note}>{label}</span>}
      action={action}
    />
  );
}

function MatchupContext({ fight }: { fight: Matchup }) {
  const f1 = fight.f1.career_before;
  const f2 = fight.f2.career_before;

  const layoff = (days: number | null, record: string | null) => {
    if (days == null) return record ? "—" : "UFC debut";
    const months = Math.round(days / 30.4);
    return days < 60 ? `${days} days` : `${months} months`;
  };
  const f1Last = fight.f1.recent_history?.[0];
  const f2Last = fight.f2.recent_history?.[0];
  const lastFight = (row: UfcHistoryRow | undefined) => row ? (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <CompactOutcomePill outcome={row.outcome} />
      <span className="min-w-0 text-zinc-500" title={row.method ?? undefined}>{resultDot(row).shortMethod || "—"}</span>
    </span>
  ) : null;
  // Consecutive wins entering the bout; no contests neither extend nor end it.
  const winStreak = (side: Matchup["f1"], last: UfcHistoryRow | undefined) => {
    if (!side.streak) return last ? "0" : "";
    const count = side.streak.outcome === "win" ? side.streak.count : 0;
    return <span title={side.streak.complete ? "Across all promotions" : "From available history"}>{count}</span>;
  };

  // Text, so a fighter with none reads 0 rather than a missing value.
  const fiveRounders = (side: Matchup["f1"]) => side.ufc_five_round_fights_before == null ? "" : String(side.ufc_five_round_fights_before);

  if (!f1 && !f2 && !f1Last && !f2Last && !fight.f1.complete_record_before && !fight.f2.complete_record_before) return null;

  return (
    <div className="matchup-context mx-auto w-full max-w-md" aria-label="Matchup context entering the fight">
      <h3 className="sr-only">Career entering this fight</h3>
      <EnteringRow label="Record" f1={fight.f1.complete_record_before?.text ?? ""} f2={fight.f2.complete_record_before?.text ?? ""} note="Complete professional record entering this bout, reconstructed from verified dated history" />
      <EnteringRow label="UFC record" f1={fight.f1.ufc_record_before ?? "0-0"} f2={fight.f2.ufc_record_before ?? "0-0"} />
      {fight.scheduled_rounds === 5 ? <EnteringRow label="5-round fights" f1={fiveRounders(fight.f1)} f2={fiveRounders(fight.f2)} note="UFC bouts booked for five rounds before this one, however they ended" /> : null}
      <OppositionDetails key={fight.id} fighters={[fight.f1, fight.f2]} before={fight.potential ? undefined : fight.id}>
        {action => <EnteringRow action={action} label={<span className="inline-block border-b border-current pb-0.5 text-zinc-700">OPP. Record</span>} f1={fight.f1.ufc_opponents_record_before ?? "0-0"} f2={fight.f2.ufc_opponents_record_before ?? "0-0"} note="Combined UFC record of their UFC opponents on the night they fought them — view fighters" />}
      </OppositionDetails>
      <EnteringRow label="Time out" f1={layoff(fight.f1.ufc_days_since_before, fight.f1.ufc_record_before)} f2={layoff(fight.f2.ufc_days_since_before, fight.f2.ufc_record_before)} note="Days since their previous UFC bout" />
      <EnteringRow label="Last fight" f1={lastFight(f1Last)} f2={lastFight(f2Last)} note="Result and method in each fighter's previous professional bout, in any promotion" />
      <EnteringRow label="Win streak" f1={winStreak(fight.f1, f1Last)} f2={winStreak(fight.f2, f2Last)} note="Consecutive professional wins entering this bout" />
    </div>
  );
}

function OddsPanel({ fight }: { fight: Matchup }) {
  const props = fight.odds?.props;
  const { settings, update } = useSettings();
  if (!hasOddsMarkets(props, fight.f1.name, fight.f2.name) && !fight.odds?.f1.close && !fight.odds?.f2.close) return null;
  return (
    <section className={`${shell} @container flex flex-col overflow-hidden`}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-zinc-200 px-4 py-2 sm:py-3 dark:border-zinc-800">
        <div className="flex items-center gap-3">
          <h2 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Sportsbook odds</h2>
          <Link
            to={`/events/${fight.event.id}?odds=1`}
            className="text-[10px] text-zinc-500 transition hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            Full card odds <span aria-hidden="true">↗</span>
          </Link>
        </div>
        <OddsFormatTabs format={settings.oddsFormat} onChange={(oddsFormat) => update("oddsFormat", oddsFormat)} />
      </header>
      <OddsMarkets
        odds={props ?? { f1: {}, f2: {}, additional: [], source_url: "", fetched_at: 0, final: fight.status === "past" }}
        moneyline={fight.odds ? { f1: fight.odds.f1, f2: fight.odds.f2 } : null}
        books={fight.odds?.books}
        fightId={betFightId(fight)}
        f1Name={fight.f1.name}
        f2Name={fight.f2.name}
        format={settings.oddsFormat}
        compact
        result={{
          winner: fight.f1.outcome === "win" ? 1 : fight.f2.outcome === "win" ? 2 : null,
          method: fight.method,
          round: fight.round,
          time: fight.time,
        }}
      />
    </section>
  );
}

/** Keep the visited panel and chart controls mounted for this bout. Hidden
 * panels stop fetching; returning never replaces observations with a loader. */
function FightOdds({ fight, active }: { fight: Matchup; active: boolean }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  if (!active && !visited) return null;
  return <div hidden={!active}>
    <div className="flex flex-col gap-2 sm:gap-3">
      <OddsPanel fight={fight} />
      {!fight.potential ? <PolymarketPanel fightId={fight.id} active={active} past={fight.status === "past"} /> : null}
    </div>
  </div>;
}

function RecentForm({ fight }: { fight: Matchup }) {
  const f1 = fight.f1.recent_history ?? [];
  const f2 = fight.f2.recent_history ?? [];
  const rows = Math.max(f1.length, f2.length);
  return (
    <section className={`${shell} flex flex-col overflow-hidden`}>
      <PanelHeading title="Last five" />
      {rows === 0 ? (
        <PanelEmpty>No earlier professional bouts are available.</PanelEmpty>
      ) : (
        <FormTimeline key={fight.id} fight={fight} f1={f1} f2={f2} />
      )}
    </section>
  );
}

/** Their other bouts against each other, before this one or (for a past fight)
 *  after it. Oldest first, so a rivalry reads left to right in order. */
function meetingsOf(fight: Matchup, later: boolean): HistoryRow[] {
  return fight.head_to_head
    .filter((row) => later ? row.date > fight.event.date : !row.upcoming && (fight.potential || row.date <= fight.event.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Opponents both had faced before this bout. */
function sharedOpponents(fight: Matchup) {
  return fight.common_opponents.map((comparison) => ({
    ...comparison,
    f1_fights: comparison.f1_fights.filter((row) => !row.upcoming && (fight.potential || row.date <= fight.event.date)).sort((a, b) => b.date.localeCompare(a.date)),
    f2_fights: comparison.f2_fights.filter((row) => !row.upcoming && (fight.potential || row.date <= fight.event.date)).sort((a, b) => b.date.localeCompare(a.date)),
  })).filter((comparison) => comparison.f1_fights.length && comparison.f2_fights.length);
}

/** Earlier meetings, and later ones beside them on one row, each panel as
 *  wide as its share of the meetings. Too many for a phone's row stack there. */
function Meetings({ fight }: { fight: Matchup }) {
  const earlier = meetingsOf(fight, false).length;
  const later = fight.potential ? 0 : meetingsOf(fight, true).length;
  const both = earlier > 0 && later > 0;
  const panels = <>
    <HeadToHead fight={fight} paired={both} />
    {!fight.potential ? <HeadToHead fight={fight} later paired={both} /> : null}
  </>;
  if (!both) return panels;
  const row = earlier <= 3 && later <= 3 && earlier + later <= 4;
  return <div className={`grid gap-2 sm:gap-3 ${row ? "grid-cols-[minmax(8.5rem,var(--earlier))_minmax(8.5rem,var(--later))]" : "@[52rem]:grid-cols-2"}`}
    style={{ "--earlier": `${earlier}fr`, "--later": `${later}fr` } as React.CSSProperties}>{panels}</div>;
}

function HeadToHead({ fight, later = false, paired = false }: { fight: Matchup; later?: boolean; paired?: boolean }) {
  const meetings = meetingsOf(fight, later);
  if (!meetings.length) return null;

  const gridColumns =
    meetings.length === 1
      ? "grid-cols-1"
      : meetings.length === 2
        ? "grid-cols-2"
        : meetings.length === 3
          ? "grid-cols-3"
          : paired ? "grid-cols-2" : "grid-cols-2 @[52rem]:grid-cols-4";

  return (
    <section className={`${shell} flex flex-col overflow-hidden`}>
      <PanelHeading
        title={paired ? <>{later ? "Subsequent" : "Previous"}<span className="hidden @[40rem]:inline"> meetings</span></> : later ? "Subsequent meetings" : "Previous meetings"}
      />
      <div className={`grid flex-1 gap-px bg-zinc-100 ${gridColumns}`}>
        {meetings.map((row) => {
          const winner =
            row.outcome === "win"
              ? { label: lastName(fight.f1.name), tone: "bg-f1-soft text-f1-ink" }
              : row.outcome === "loss"
                ? { label: lastName(fight.f2.name), tone: "bg-f2-soft text-f2-ink" }
                : row.outcome === "draw"
                  ? { label: "Draw", tone: outcomeClasses("draw") }
                  : row.outcome === "nc"
                    ? { label: "No contest", tone: outcomeClasses("nc") }
                    : { label: row.upcoming ? "Scheduled" : "Result unavailable", tone: outcomeClasses(null) };

          return (
            <Link
              key={row.fight_id}
              to={`/fights/${row.fight_id}`}
              title={`${winner.label} · ${row.event_name} · ${formatDate(row.date)} · ${formatMethod(row.method, row.round, row.time)}`}
              className="group min-w-0 bg-white px-1 py-4 text-center @[30rem]:px-2 transition-colors hover:bg-zinc-50/80 focus-visible:relative focus-visible:z-10 focus-visible:rounded-xl focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-900"
            >
              <span
                className={`${RESULT_PILL} max-w-full ${winner.tone}`}
              >
                <span className="truncate group-hover:underline">{winner.label}</span>
              </span>
              <span className={`mt-1.5 block truncate ${CHART_TEXT} font-semibold text-zinc-600`}>
                {row.method || "Method unavailable"}
              </span>
              <span className={`mt-1 block whitespace-nowrap ${metaText}`}>
                {formatDateShortWithYear(row.date)}
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function CommonFight({ row, align }: { row: HistoryRow; align: "left" | "right" }) {
  const result = formOutcomeWord(row.outcome);
  const method = row.method || "Method unavailable";
  return (
    <Link
      to={`/fights/${row.fight_id}`}
      title={`${result} · ${method} · ${row.event_name} · ${formatDate(row.date)}`}
      aria-label={`${result} by ${method} on ${formatDate(row.date)}`}
      className={`group block min-w-0 rounded-xl px-2 py-1.5 transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 ${
        align === "right" ? "text-right" : "text-left"
      }`}
    >
      <span className={`flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 ${align === "right" ? "justify-end" : "justify-start"}`}>
        {align === "left" ? <OutcomePill outcome={row.outcome} /> : null}
        <span className={`whitespace-nowrap ${CHART_TEXT} font-semibold text-zinc-600 group-hover:underline`}>
          <span className="sr-only">{result}: </span>
          {method}
        </span>
        {align === "right" ? <OutcomePill outcome={row.outcome} /> : null}
      </span>
      <span className={`mt-0.5 block whitespace-nowrap ${metaText}`}>
        {formatDateShortWithYear(row.date)}
      </span>
    </Link>
  );
}

function CommonOpponents({ fight }: { fight: Matchup }) {
  const shared = sharedOpponents(fight);
  if (!shared.length) return null;

  return (
    <section className={`${shell} flex flex-col overflow-hidden`}>
      <PanelHeading title="Common opponents" />
      <div className="divide-y divide-zinc-100">
        {shared.map((comparison) => (
          // Too narrow for three columns, the opponent heads the row and the
          // two records sit under it, still first fighter left. Newest first
          // in each list; on one line they run from the newest beside the
          // opponent out to the oldest.
          <div
            key={comparison.opponent.id}
            className="grid grid-cols-2 items-center gap-x-2 px-4 py-2 @[30rem]:grid-cols-[minmax(0,1fr)_5.5rem_minmax(0,1fr)] @[30rem]:gap-x-0 @[40rem]:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)]"
          >
            <div className="col-start-1 row-start-2 min-w-0 space-y-0.5 @[30rem]:row-start-1 @[30rem]:pr-3 @[40rem]:flex @[40rem]:flex-row-reverse @[40rem]:justify-start @[40rem]:gap-1 @[40rem]:space-y-0">
              {comparison.f1_fights.map((row) => (
                <CommonFight key={row.fight_id} row={row} align="right" />
              ))}
            </div>
            <div className="col-span-2 col-start-1 row-start-1 min-w-0 border-zinc-100 px-2 py-1 text-center @[30rem]:col-span-1 @[30rem]:col-start-2 @[30rem]:border-x">
              <Link
                to={`/fighters/${comparison.opponent.id}`}
                title={comparison.opponent.name}
                className={`${CHART_TEXT} block truncate font-semibold text-zinc-900 underline-offset-2 hover:underline`}
              >
                {comparison.opponent.name}
              </Link>
            </div>
            <div className="col-start-2 row-start-2 min-w-0 space-y-0.5 @[30rem]:col-start-3 @[30rem]:row-start-1 @[30rem]:pl-3 @[40rem]:flex @[40rem]:justify-start @[40rem]:gap-1 @[40rem]:space-y-0">
              {comparison.f2_fights.map((row) => (
                <CommonFight key={row.fight_id} row={row} align="left" />
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

type MatchupTab = "fight" | "matchup" | "odds" | "score" | "predict" | "discussion";
const TAB_LABEL: Record<MatchupTab, string> = { fight: "Result", matchup: "Matchup", odds: "Odds", score: "Score", predict: "Predict", discussion: "Discussion" };
// The first card the Polymarket feed watched: older bouts on the Result tab would
// each start an outside market lookup. Their Odds tab can still open one.
const MARKET_FEED_START = "2026-10-28";

/** The matchup's sections, grouped by the question they answer. Arrow keys move
 *  between tabs the way a native tab control does. */
function MatchupTabs({ tabs, current, live, onSelect, preview }: { preview: boolean; tabs: MatchupTab[]; current: MatchupTab; live: boolean; onSelect: (tab: MatchupTab) => void }) {
  const refs = useRef(new Map<MatchupTab, HTMLButtonElement>());
  const tabList = useRef<HTMLDivElement>(null);
  const tabKeys = tabs.join(",");
  useEffect(() => {
    const list = tabList.current!;
    // An overflow container can take horizontal gestures even when all
    // tabs fit. Only reserve them for the strip when it can actually scroll.
    const observer = new ResizeObserver(() => {
      list.style.touchAction = list.scrollWidth > list.clientWidth ? "auto" : "pan-y pinch-zoom";
    });
    observer.observe(list);
    for (const tab of list.children) observer.observe(tab);
    return () => observer.disconnect();
  }, [tabKeys]);
  const move = (event: React.KeyboardEvent, index: number) => {
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
    if (next == null) return;
    event.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length];
    onSelect(tab);
    refs.current.get(tab)?.focus();
  };
  return (
    <div ref={tabList} role="tablist" aria-label="Matchup sections" className={`${segmentedGroup} scrollbar-none w-full overflow-x-auto overscroll-x-contain`}>
      {tabs.map((tab, index) => (
        <button
          key={tab}
          ref={(node) => { if (node) refs.current.set(tab, node); else refs.current.delete(tab); }}
          type="button"
          role="tab"
          id={preview ? undefined : `matchup-tab-${tab}`}
          aria-selected={tab === current}
          aria-controls="matchup-tabpanel"
          tabIndex={tab === current ? 0 : -1}
          onClick={() => onSelect(tab)}
          onKeyDown={(event) => move(event, index)}
          className={`${segmentedTab} ${tab === current ? segmentedSelected : segmentedIdle}`}
        >
          {tab === "fight" && live ? "Live" : TAB_LABEL[tab]}
        </button>
      ))}
    </div>
  );
}

/** Matchup view rendered inside the events layout: card rail + detail + close. */
export default function FightView({ fightId, eventIdHint: eventId }: { fightId: string; eventIdHint?: string | null }) {
  const { settings } = useSettings();
  const navigate = useNavigate();
  const location = useLocation();
  const eventReturnDepth = location.state != null
    && typeof location.state === "object"
    && "eventReturnDepth" in location.state
    && typeof location.state.eventReturnDepth === "number"
    && location.state.eventReturnDepth > 0
    ? location.state.eventReturnDepth
    : null;
  const reselect = useRef<() => void>(null);
  const { data: cardEvent } = useApi<EventDetail>(eventId ? withRanking(`/api/events/${eventId}`, settings.rankingSource) : null,
    data => data?.refreshing ? 5_000 : isFightDay(data?.date) ? 15_000 : data?.status === "past" && !data.results_pending ? 0 : 5 * 60_000);
  const closeFight = useCallback(() => {
    if (eventReturnDepth) navigate(-eventReturnDepth);
    else if (eventId) navigate(`/events/${eventId}`);
    else navigate(-1);
  }, [eventId, eventReturnDepth, navigate]);

  // Escape closes the matchup back to its event card (browser-back while the
  // matchup is still loading and the event isn't known yet).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A dialog closes itself first, and a field being typed in keeps its Escape.
      if (document.querySelector("dialog[open]")) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable='true']")) return;
      closeFight();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [closeFight]);

  // The arrow keys walk the card the same way the Prev/Next links do: Next
  // moves up toward the main event.
  const cardFights = cardEvent && cardEvent.id === eventId ? cardEvent.fights : [];
  const cardAt = cardFights.findIndex((entry) => entry.id === fightId);
  const step = (target?: EventFight) => target && eventId ? {
    id: target.id,
    warm: () => warmFight(target, settings.rankingSource),
    go: (scrollTop = true) => navigate(
      { pathname: `/fights/${target.id}`, search: cardFightSearch(location.search) },
      { state: { eventId, scrollTop, ...(eventReturnDepth ? { eventReturnDepth: eventReturnDepth + 1 } : {}) } },
    ),
  } : null;
  const prev = step(cardAt >= 0 ? cardFights[cardAt + 1] : undefined);
  const next = step(cardAt > 0 ? cardFights[cardAt - 1] : undefined);
  useShortcutNav(cardEvent && cardAt >= 0 ? {
    context: `fights on ${cardEvent.name}`,
    prevLabel: "previous fight, toward the opener",
    nextLabel: "next fight, toward the main event",
    prev: prev ? () => prev.go(false) : null,
    next: next ? () => next.go(false) : null,
  } : null);

  const navigation = (id: string, dock = false) => {
    if (!eventId) return null;
    const at = cardFights.findIndex(entry => entry.id === id);
    const search = cardFightSearch(location.search);
    return (
      <CardNavigation label="Card navigation" dock={dock}
        previous={<FightStepLink fight={at >= 0 ? cardFights[at + 1] ?? null : null} direction="prev" eventId={eventId} returnDepth={eventReturnDepth} search={search} className={NAV_STEP} />}
        center={<button type="button" onClick={closeFight} aria-keyshortcuts="Escape"
          className={`${NAV_STEP} text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950`}>
          <List className="h-3.5 w-3.5" aria-hidden="true" />Card
        </button>}
        next={<FightStepLink fight={at > 0 ? cardFights[at - 1] : null} direction="next" eventId={eventId} returnDepth={eventReturnDepth} search={search} className={NAV_STEP} />}
      />
    );
  };
  const pane = (id: string, preview = false) => (
    <FightPane fightId={id} navigation={navigation(id)} eventReturnDepth={eventReturnDepth} closeFight={closeFight}
      preview={preview} reselect={preview ? null : reselect} />
  );
  return (
    <div className="flex h-full min-h-0 gap-3">
      {eventId ? <FightRail eventId={eventId} currentId={fightId} returnDepth={eventReturnDepth}
        onReselect={() => reselect.current?.()} /> : <FightRailSkeleton />}
      <SwipePager id={fightId} prev={prev} next={next} renderPreview={id => pane(id, true)}>
        {pane(fightId)}
      </SwipePager>
      {navigation(fightId, true)}
    </div>
  );
}

function FightPane({ fightId, navigation, eventReturnDepth, closeFight, preview, reselect }: {
  fightId: string;
  navigation: React.ReactNode;
  eventReturnDepth: number | null;
  closeFight: () => void;
  preview: boolean;
  reselect: React.Ref<() => void>;
}) {
  const { settings } = useSettings();
  const navigate = useNavigate();
  const location = useLocation();
  const previousFight = useRef<Matchup | null>(null);
  const [failedPortraits, setFailedPortraits] = useState<string[]>([]);
  const { data: loadedFight, loading, error, notFound, retry } = useApi<Matchup>(withRanking(`/api/fights/${fightId}`, settings.rankingSource),
    preview ? 0 : data => data?.refreshing ? 5_000 : isFightDay(data?.event.date) ? 15_000 : data?.status === "past" ? 0 : 5 * 60_000);
  // A finished bout is drawn once its fans' card and picks are in too (the
  // card warms them with the matchup): drawn before them, the scorecard grid
  // grew a column and the tab bar a tab a moment later. The previous matchup
  // stays up meanwhile, as it does for the matchup itself; never for long.
  const finished = Boolean(loadedFight && !loadedFight.potential && (loadedFight.status === "past" || loadedFight.in_progress));
  const incomingScores = useApi<unknown>(finished ? `/api/fights/${fightId}/scores` : null);
  const incomingPicks = useApi<unknown>(finished && loadedFight?.status === "past" && loadedFight.prediction_available !== false
    ? `/api/fights/${fightId}/predictions` : null);
  const [releasedFor, setReleasedFor] = useState<string | null>(null);
  const waitingForExtras = finished && releasedFor !== fightId && (incomingScores.loading || incomingPicks.loading);
  useEffect(() => {
    if (!waitingForExtras) return;
    const timer = setTimeout(() => setReleasedFor(fightId), 1_500);
    return () => clearTimeout(timer);
  }, [waitingForExtras, fightId]);
  const ready = loadedFight && !waitingForExtras ? loadedFight : null;
  if (notFound) previousFight.current = null;
  else if (ready) previousFight.current = ready;
  const fight = ready ?? previousFight.current;
  // Finished fights need saved community picks to have a useful Predict tab.
  // Share the panel's cached public summary; no private pick request is needed.
  const { data: predictions, error: predictionError } = useApi<PredictionSummary>(
    fight?.status === "past" && fight.prediction_available !== false ? `/api/fights/${fight.id}/predictions` : null,
  );
  // Scoped to the fight, not the history entry: switching tabs replaces the
  // URL's `?tab=` search param, which mints a new location key and would
  // otherwise read as a brand-new page and reset the scroll to the top.
  const detailScroll = useRouteScrollRestoration<HTMLDivElement>("fight:detail", !preview && Boolean(fight), fightId);
  // Switching tabs keeps the tab bar where the reader had it.
  const tabBar = useRef<HTMLDivElement>(null);
  const tabAnchor = useTabBarAnchor(fightId, location.search);
  const toTop = () => { tabAnchor.release(); detailScroll.current?.scrollTo({ top: 0 }); };
  useImperativeHandle(reselect, () => toTop);
  const matchupTitle = loadedFight ? `${loadedFight.f1.name} vs ${loadedFight.f2.name}` : "UFC Matchup";
  const matchupDescription = loadedFight
    ? `${loadedFight.f1.name} vs ${loadedFight.f2.name} at ${loadedFight.event.name}: ${loadedFight.weight_class} odds, tale of the tape, fighter statistics${loadedFight.status === "past" ? " and result" : ""}.`
    : "Compare UFC matchup odds, fighter statistics and tale of the tape.";
  useSeo({
    enabled: !preview,
    title: matchupTitle,
    description: matchupDescription,
    path: `/fights/${fightId}`,
    structuredData: loadedFight && loadedFight.status !== "pending" && !loadedFight.potential
      ? {
          "@context": "https://schema.org",
          "@type": "SportsEvent",
          name: matchupTitle,
          sport: "Mixed Martial Arts",
          startDate: loadedFight.event.date,
          eventStatus:
            loadedFight.status === "past"
              ? "https://schema.org/EventCompleted"
              : "https://schema.org/EventScheduled",
          url: `${SITE_URL}/fights/${loadedFight.id}`,
          competitor: [
            { "@type": "Person", name: loadedFight.f1.name, ...(loadedFight.f1.profile_eligible ? { url: `${SITE_URL}/fighters/${loadedFight.f1.id}` } : {}) },
            { "@type": "Person", name: loadedFight.f2.name, ...(loadedFight.f2.profile_eligible ? { url: `${SITE_URL}/fighters/${loadedFight.f2.id}` } : {}) },
          ],
          superEvent: {
            "@type": "SportsEvent",
            name: loadedFight.event.name,
            url: `${SITE_URL}/events/${loadedFight.event.id}`,
          },
          ...(loadedFight.event.location ? { location: { "@type": "Place", name: loadedFight.event.location } } : {}),
        }
      : undefined,
  });

  if ((loading || waitingForExtras) && !fight) return <MatchupSkeleton />;
  if (!fight) {
    return (
      <div className={`flex h-full min-w-0 items-center justify-center ${shell}`}>
        <div className="text-sm text-zinc-400">
          {notFound ? "Matchup no longer available." : <button type="button" onClick={retry}>Couldn’t load matchup · Retry</button>}
        </div>
      </div>
    );
  }

  const detail: FightDetailBlock | null = fight.detail;
  const hasStats = detail?.type === "past" && Boolean(detail.totals || detail.sigStrikes);
  // No verdict yet: this bout is happening as the page is read.
  const live = fight.status === "upcoming";
  const result = fight.status === "past" ? resultSummary(fight) : null;
  // Each corner keeps its own full-body cut-out; one without stands in with
  // its headshot at the same size, so a single missing cut-out never shrinks
  // both corners. A fighter with no pictures at all gets the silhouette.
  const fullBody = (side: MatchupSide) => Boolean(side.photo_full_url || !side.photo_url)
    && !failedPortraits.includes(side.photo_full_url ?? "");
  const bigPortraits = fullBody(fight.f1) || fullBody(fight.f2);
  const portraitOf = (side: MatchupSide) => fullBody(side) ? "full" : bigPortraits ? "face" : "small";
  const portraitUnavailable = (side: MatchupSide) => () =>
    setFailedPortraits(failed => [...failed, side.photo_full_url ?? ""]);
  const referee = fight.detail?.methodInfo?.["Referee"];
  const labelled = Boolean(fight.weight_class || fight.scheduled_rounds || beltOf(fight));
  const changingMatchup = !ready && fight.id !== fightId;
  // Only tabs with something in them; a finished or live bout opens on what
  // happened, an upcoming one on the matchup. The choice lives in the URL.
  const requestedTab = new URLSearchParams(location.search).get("tab");
  const tabs: MatchupTab[] = [
    ...(fight.status === "past" || fight.in_progress || hasStats ? ["fight" as const] : []),
    "matchup",
    // A finished bout keeps the tab for its sportsbook prices; the archive
    // long predates Polymarket's UFC markets.
    ...((!fight.potential && live) || fight.odds?.f1.close || fight.odds?.f2.close || hasOddsMarkets(fight.odds?.props, fight.f1.name, fight.f2.name) ? ["odds" as const] : []),
    // The card's next bout and the one on now have their Score tab before a
    // round opens: the rounds wait for the feed or the admin panel, and a
    // streamer can copy the overlay in time.
    ...(scoreableRoundCount(fight) > 0 || fight.in_progress || fight.up_next ? ["score" as const] : []),
    ...(predictionTabVisible(fight, predictions, Boolean(predictionError)) ? ["predict" as const] : []),
    ...(!fight.potential ? ["discussion" as const] : []),
  ];
  const tab = tabs.find((candidate) => candidate === (requestedTab === "market" ? "odds" : requestedTab)) ?? tabs[0];
  // Only the tab panel below should change; the tab bar holds its place.
  const selectTab = (next: MatchupTab) => {
    if (tabBar.current) tabAnchor.keep(tabBar.current);
    navigate({ search: `?tab=${next}` }, { replace: true, state: location.state });
  };

  // Keys differ across the tab panel: React keeps stale copies of siblings that
  // share one, which stacked the community scorecard on a finished bout.
  const market = !preview && !fight.potential && fight.event.date >= MARKET_FEED_START
    ? <PolymarketPanel key={`market-${fight.id}`} fightId={fight.id} compact past={!live} /> : null;

  return (
      <div className="relative h-full min-h-0 min-w-0 flex-1">
        {changingMatchup ? (
          <div className="appear-late absolute inset-0 z-30 flex cursor-wait items-start justify-center bg-zinc-100/50 pt-6 backdrop-blur-[1px]">
            <span className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-500 shadow-sm">
              {error ? <button type="button" onClick={retry}>Couldn’t load matchup · Retry</button> : "Loading matchup…"}
            </span>
          </div>
        ) : null}
        <div ref={detailScroll} inert={changingMatchup} className="page-scroll [touch-action:pan-y_pinch-zoom] h-full overflow-y-auto pr-2 [scrollbar-gutter:stable]" aria-busy={changingMatchup}>
          <div className="@container flex min-h-full w-full flex-col gap-2 pb-[calc(env(safe-area-inset-bottom)+3.25rem)] sm:gap-3 sm:pb-8">
            {navigation}
            <div className="flex shrink-0 flex-col gap-2 sm:gap-3">
            <section className={`overflow-hidden ${shell}`}>
              <CardEventTitle
                name={fight.event.name}
                date={fight.event.date}
                location={fight.event.location}
                locationSlug={fight.event.location_slug}
                venue={fight.event.venue}
              >
                {fight.status === "pending" ? <span role="status" className="text-xs text-zinc-500">Result pending</span> : null}
                {fight.potential ? <span className="text-xs text-zinc-500">Unconfirmed fight</span> : null}
                {isFightDay(fight.event.date) && error && !changingMatchup ? <span role="status" className="text-xs text-zinc-500">Connection interrupted; retrying…</span> : null}
              </CardEventTitle>
            </section>
            {/* A phone browses the card from a row of bouts under its name. */}
            <FightStrip preview={preview} eventId={fight.event.id} currentId={fightId} returnDepth={eventReturnDepth} className="sm:hidden"
              onReselect={toTop} />

            <section data-photo-view={bigPortraits ? "full" : "face"} className={`matchup-top-card matchup-overview @container relative overflow-hidden ${shell}`}>
              <button type="button" onClick={closeFight} aria-label="Close matchup and return to card" title="Close matchup (Esc)" aria-keyshortcuts="Escape"
                className={`absolute right-2 top-2 z-10 max-sm:hidden ${CLOSE_BUTTON}`}>
                <X className={CLOSE_ICON} aria-hidden="true" />
              </button>

              <div className="matchup-body px-5 py-5">
                {/* The two heroes and the price sit on one line, the price
                    between them, at every width — narrow down to a compact
                    badge rather than dropping to a row of its own, so it
                    keeps the gap between the two portraits instead of
                    pushing the card taller. The panels that compare the
                    fighters run underneath at full width; keeping the
                    comparisons out of the middle column is what stops a long
                    name or "Former champion" from being clipped while the
                    space either side of the card goes unused. */}
                <div className="matchup-hero grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-1.5 @[58rem]:gap-6">
                  <div className="matchup-corner col-start-1 min-w-0">
                    <FighterHero side={fight.f1} align="left" bonuses={fight.bonuses} result={result} portrait={portraitOf(fight.f1)} onPortraitError={portraitUnavailable(fight.f1)} past={fight.status === "past"} />
                  </div>
                  {/* The centre column shares the portraits' padded height:
                      label, odds and Polymarket stack from the top, each 8px
                      apart like weight class and referee, whichever are
                      present; tall portraits leave their slack below. With no
                      label the stack centres between the portraits. */}
                  <div className={`matchup-market col-start-2 row-start-1 flex w-auto max-w-[8.5rem] flex-col items-center ${labelled || referee ? "justify-start" : "justify-center"} self-stretch text-center @[30rem]:max-w-[16rem] @[58rem]:max-w-[19rem]`}>
                    {labelled || referee ? (
                      <div className="flex flex-col items-center">
                        {labelled ? <div><WeightClassLabel fight={fight} /></div> : null}
                        {referee ? (
                          <div className={`${labelled ? "mt-2 " : ""}text-[10px] text-zinc-500`} title="Referee">
                            {fight.officials?.referee?.slug
                              ? <Link to={`/referees/${fight.officials.referee.slug}`} title="Referee: every bout they have worked" className="transition hover:text-zinc-900 dark:hover:text-zinc-100">{referee} <span aria-hidden="true">↗</span></Link>
                              : referee}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {fight.odds?.f1.close || fight.odds?.f2.close || fight.odds?.props ? (
                      <div className="matchup-prices">
                        <MatchupOdds key={fight.id} f1={fight.odds?.f1.close} f2={fight.odds?.f2.close}
                          f1Open={fight.odds?.f1.open} f2Open={fight.odds?.f2.open}
                          f1Name={fight.f1.name} f2Name={fight.f2.name}
                          props={fight.odds?.props}
                          kalshiLine={Boolean(fight.odds?.source_url?.startsWith("https://kalshi.com/"))}
                          fightId={betFightId(fight, fight.status !== "upcoming")} />
                      </div>
                    ) : null}
                    {!fight.potential && live && fight.f1.outcome == null && fight.f2.outcome == null
                      ? settings.predictionMarket === "kalshi"
                        // Kalshi is read up to the bell: no pill once the bout is on.
                        ? fight.in_progress ? null : <KalshiTeaser fightId={fight.id} kalshi={fight.odds?.kalshi} f1Name={fight.f1.name} f2Name={fight.f2.name} />
                        : <MarketTeaser active={!preview} fightId={fight.id} eventId={fight.event.id} /> : null}
                  </div>
                  <div className="matchup-corner col-start-3 min-w-0">
                    <FighterHero side={fight.f2} align="right" bonuses={fight.bonuses} result={result} portrait={portraitOf(fight.f2)} onPortraitError={portraitUnavailable(fight.f2)} past={fight.status === "past"} />
                  </div>
                </div>
                {/* Yearly awards honour the bout, so they sit under both corners,
                    drawn up into the hero's own bottom padding. */}
                {fight.awards?.length ? (
                  <div className="-mt-2 flex flex-wrap justify-center gap-1 pb-4">
                    {fight.awards.map((award) => (
                      <Link key={award.category} to="/awards" title="Sherdog Year-End Awards" className={BONUS_TAG.replace("cursor-default", "transition hover:bg-amber-300")}>{award.label} {award.period}</Link>
                    ))}
                  </div>
                ) : null}

              </div>
            </section>
            </div>

            {tabs.length > 1 ? (
              // The same segmented control the sidebar filters use, on the
              // same white panel it sits on there.
              <div ref={tabBar} className={`${shell} p-1.5`}>
                <MatchupTabs preview={preview} tabs={tabs} current={tab} live={live} onSelect={selectTab} />
              </div>
            ) : null}

            <div id={preview ? undefined : "matchup-tabpanel"} role={tabs.length > 1 ? "tabpanel" : undefined} aria-labelledby={tabs.length > 1 ? `matchup-tab-${tab}` : undefined} className="flex flex-col gap-2 sm:gap-3">
              {tab === "fight" ? <>
                {live ? market : null}
                <Scorecards fight={fight} />
                {!detail?.judges?.length ? <FightScoring key={fight.id} fight={fight} communityOnly preview={preview} /> : null}
                {hasStats ? <FightStatistics fight={fight} live={live} /> : fight.in_progress ? (
                  <div className={`${shell} flex items-center justify-center gap-2 px-5 py-10 text-sm text-zinc-500`} role="status">
                    <span className="live-dot h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                    Fight live, stats will appear soon
                  </div>
                ) : (
                  <div className={`${shell} px-5 py-4 text-xs text-zinc-500`} role="status">
                    Result confirmed. Detailed statistics are still being published{isFightDay(fight.event.date) ? " — checking automatically." : "."}
                  </div>
                )}
                {live ? null : market}
                <FightPay fight={fight} />
              </> : null}
              {tab === "matchup" ? <>
                <section className={`matchup-overview @container overflow-hidden ${shell}`}>
                  <PanelHeading title="Tale of the tape" />
                  <div className="matchup-comparisons grid min-w-0 content-start px-5 pb-3">
                    <TaleOfTape fight={fight} compact />
                    <MatchupContext fight={fight} />
                  </div>
                </section>
                {!preview ? <>
                  <RecentForm fight={fight} />
                  <CareerProfile fight={fight} />
                  <Meetings fight={fight} />
                  <CommonOpponents fight={fight} />
                </> : null}
              </> : null}
              {!preview ? <>
                <FightOdds key={`odds-${fight.id}`} fight={fight} active={tab === "odds"} />
                {tab === "score" ? <FightScoring key={`score-${fight.id}`} fight={fight} /> : null}
                {tab === "predict" ? <FightPredictions key={`predict-${fight.id}`} fight={fight} /> : null}
                {tab === "discussion" ? (
                  <FightDiscussion key={`discussion-${fight.id}`} fightId={fight.id} />
                ) : null}
              </> : null}
            </div>
          </div>
        </div>
      </div>
  );
}
