import type { CareerTotals } from "./careerMetrics";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { RequestCache, type ApiSnapshot } from "./requestCache";
import { readSnapshot, removeSnapshot, writeSnapshot } from "./snapshots";
import { PollCoordinator } from "./polling";

// ---------------------------------------------------------------------------
// types (mirror the server's JSON)

export type EventListItem = {
  potential?: boolean;
  id: string;
  name: string;
  date: string;
  location: string;
  status: "past" | "current" | "next" | "future";
  fight_count: number;
  /** A current card's first announced start, when known. */
  starts_at?: number | null;
};

/** `as_of` is set on a past bout: the date of the UFC list the rank comes from. */
export type FighterRanking = { division: string; rank: string; as_of?: string } | null;

type LiveFighter = {
  id: string;
  name: string;
  profile_eligible: boolean;
  nickname: string;
  record: string;
  country?: string | null;
  country_code?: string | null;
  photo_url: string | null;
  ranking: FighterRanking;
  record_verified?: boolean;
};

/** The bout the promotion is on right now; null on an ordinary day. */
export type LiveCard = {
  event: { id: string; name: string; date: string; location: string; status: EventListItem["status"] };
  schedule: CardSchedule;
  completed_fights: number;
  total_fights: number;
  /** The bout's place on the card counted from the opener; the main event is total_fights. */
  fight_number: number;
  /** Under way — its numbers are already out or a round was opened by hand. */
  live: boolean;
  starts_at: number | null;
  fight: {
    id: string;
    ord: number;
    segment: CardSegment | null;
    weight_class: string;
    title_fight: boolean;
    f1: LiveFighter;
    f2: LiveFighter;
  };
};

/** /api/live/odds: Polymarket's price for the bout on now (each side's
 *  implied chance, 0–1), and the bout that just ended, held a few minutes. */
export type LiveOddsAnswer = {
  fight_id: string | null;
  odds: { f1: number; f2: number; url: string; closed: boolean } | null;
  finished: {
    id: string;
    f1_name: string;
    f2_name: string;
    f1_outcome: string | null;
    f2_outcome: string | null;
    winner: 1 | 2 | null;
    method: string | null;
    round: string | null;
    time: string | null;
    fight_number: number | null;
    total_fights: number | null;
    remaining_ms: number;
  } | null;
};

export type FightSide = {
  /** Pounds as text, empty when unknown, null when made or unread. */
  weight_miss?: string | null;
  /** Whom this fighter replaced; "" when the source doesn't say, null when booked from the start. */
  replaced?: string | null;
  /** The replaced fighter's profile, when they have one. */
  replaced_id?: string | null;
  short_notice?: boolean;
  /** Notice as the source states it: "10 days", "under 2 weeks", "fight week", "hours". */
  notice?: string | null;
  id: string;
  name: string;
  /** False for a booked debutant who does not have a UFC profile yet. */
  profile_eligible: boolean;
  nickname: string;
  record: string;
  country?: string | null;
  country_code?: string | null;
  photo_url: string | null;
  /** Full-body cut-out. Null when ufc.com has no such picture for the fighter. */
  photo_full_url?: string | null;
  ranking: FighterRanking;
  outcome: "win" | "loss" | "draw" | "nc" | null;
  stats: { kd: string | null; str: string | null; td: string | null; sub: string | null };
  /** State entering this bout, present on event-card rows. */
  age?: number | null;
  form?: ("win" | "loss" | "draw" | "nc" | null)[];
  form_details?: import("./resultDots").FormResult[];
  run_form?: import("./resultDots").FormResult[];
  /** `complete` when the run includes verified professional history across promotions. */
  streak?: { count: number; outcome: "win" | "loss" | "draw" | "nc"; complete?: boolean } | null;
  ufc_record?: string | null;
  ufc_bouts?: number;
  days_since?: number | null;
  finish_rate?: number | null;
  career_record?: string | null;
  career_record_verified?: boolean;
  record_verified?: boolean;
};

/** Everything a card can be summarised by. The header picks the few of these
 *  that are actually worth reading for the card in front of it; the rest are
 *  the pool it picks from, so two cards rarely lead with the same line. */
/** How much of a card has been fought: what the results line reads, and what
 *  decides which bout the live view treats as the one on now. */
export type CardStats = {
  total_fights: number;
  completed_fights: number;
  finishes: number;
  underdog_wins: number;
};

/** A fighter's UFC record as it stood entering one bout. */
export type RecordBefore = {
  wins: number;
  losses: number;
  draws: number;
  ncs: number;
  text: string;
  streak: { count: number; outcome: "win" | "loss" } | null;
};

export type CompleteRecordBefore = {
  wins: number;
  losses: number;
  draws: number;
  ncs: number;
  text: string;
  verified: true;
};

/** A fighter's career totals as they stood entering a given bout. */
export type CareerBefore = CareerTotals & {
  bouts: number;
  wins: number;
  losses: number;
  draws: number;
  ncs: number;
  winStreak: number;
  lossStreak: number;
  durability: number;
  lastOutcome: "win" | "loss" | "draw" | "nc" | null;
  lastMethod: string | null;
  lastDate: string | null;
  daysSince: number | null;
  finishes: number;
  koWins: number;
  subWins: number;
  koLosses: number;
  subLosses: number;
  titleFights: number;
  titleWins: number;
  champion: boolean;
  interimChampion: boolean;
  formerChampion: boolean;
  meetings: number;
  meetingWins: number;
  meetingLosses: number;
};

export type CareerStatistics = {
  fighter_id: string; name: string;
  before: { fight_id: string; date: string } | null;
  bouts: number; totals: CareerTotals;
  rows: { fight_id: string; date: string; event_name: string; opponent: { id: string | null; name: string }; outcome: "win" | "loss" | "draw" | "nc" | null; method: string | null; totals: CareerTotals; takedowns: { scored: number; attempted: number | null } | null; control_seconds: number | null }[];
};

export type OppositionRecord = { wins: number; losses: number; draws: number; ncs: number };
/** Where someone stood going into a fight: rank on the last list before it,
 *  and any UFC belt then, before or to come. */
export type Standing = { rank: string | null; division: string | null; belt: "champion" | "interim" | "former" | "former-interim" | "future" | "future-interim" | null };
export type OppositionBout = {
  fight_id: string; date: string; outcome: "win" | "loss" | "draw" | "nc" | null; method: string | null;
  opponent: { id: string | null; name: string };
  /** UFC record going in, or today when asked for. */
  record: OppositionRecord;
  standing: Standing | null;
  /** The opponent's earlier UFC bouts, or every one when asked for, newest first. */
  history: EarlierBout[];
};
/** One of an opponent's earlier bouts: a profile here, else their Sherdog page. */
export type EarlierBout = {
  fight_id: string | null; date: string; outcome: "win" | "loss" | "draw" | "nc"; method: string | null;
  opponent: { id: string | null; name: string; source_url: string | null };
  standing: Standing | null;
  /** That opponent's UFC record on the night of the meeting, or today when
   *  asked for, when they have a profile here. */
  record: OppositionRecord | null;
};
export type Opposition = {
  fighter_id: string; name: string; before: { fight_id: string; date: string } | null;
  /** True when records and bouts are today's, not the night's. */
  current: boolean;
  record: OppositionRecord;
  rows: OppositionBout[];
};

export type RoundBout = { outcome: "win" | "loss" | "draw"; method: string | null; opponent: string };
export type RoundOutcome = { round: number; won: number; lost: number; past: number; bouts: RoundBout[] };
export type FightInsights = {
  rounds: { fights: number; rounds: RoundOutcome[]; decision: { won: number; lost: number; drawn: number; bouts: RoundBout[] } } | null;
  /** Mean significant strikes landed and absorbed in each round reached. */
  strikes?: RoundStrikes[] | null;
  /** Mean decision cards, by bout length. */
  decisions?: DecisionScores[] | null;
};
export type RoundStrikes = { round: number; fights: number; landed: number; absorbed: number };
export type DecisionScores = { rounds: number; fights: number; own: number; opponent: number; bouts: DecisionBout[] };
/** A decision's cards from the fighter's side, [theirs, the opponent's]. */
export type DecisionBout = {
  fight_id: string; date: string; outcome: "win" | "loss" | "draw"; method: string | null;
  opponent: { id: string; name: string };
  judges: [number, number][]; fans: [number, number] | null;
};

export type FightOdds = {
  f1: { open: string | null; close: string | null };
  f2: { open: string | null; close: string | null };
  source_url: string | null;
  props?: MethodOdds;
  /** Each sportsbook's own current price, from the card's board. */
  books?: { f1: OddsBookPrice[]; f2: OddsBookPrice[]; at: number };
  /** Kalshi's market: each side's chance (0–1, bid/ask middle) and contracts traded. */
  kalshi?: { f1: number | null; f2: number | null; volume: number; url: string; at: number };
} | null;

/** bookmaker is "Mean" where the source only kept its average closing price
 * (older cards whose sportsbooks no longer exist). */
export type OddsBookPrice = { bookmaker: string; line: string; move?: "up" | "down" };
export type OddsQuote = { label: string; prices: OddsBookPrice[] };
export type MethodOddsSide = {
  ko?: OddsQuote;
  submission?: OddsQuote;
  decision?: OddsQuote;
};
export type MethodOdds = {
  f1: MethodOddsSide;
  f2: MethodOddsSide;
  additional: OddsQuote[];
  source_url: string;
  fetched_at: number;
  final: boolean;
};

export type CardSegment = "main" | "prelims" | "early";

export type CardSchedule = {
  main_card_at: number | null;
  prelims_at: number | null;
  early_prelims_at: number | null;
};

export type EventFight = {
  potential?: boolean;
  /** The server takes bets on this bout now: still to be fought on its schedule. */
  bets_open?: boolean;
  id: string;
  ord: number;
  /** Which part of the card, once ufc.com has grouped it. */
  segment: CardSegment | null;
  /** Estimated start of a bout the card has not reached yet, in epoch ms. */
  starts_at?: number | null;
  weight_class: string;
  /** The agreed limit of a catchweight bout, in pounds, once known. */
  catch_weight?: number | null;
  title_fight: boolean;
  /** A belt, an interim belt, or a tournament/TUF final, which is not one. */
  title_type: "title" | "interim" | "tuf" | "tournament" | null;
  /** Rounds the bout is booked for; null for a format with no round count. */
  scheduled_rounds: number | null;
  method: string | null;
  method_details: string | null;
  round: string | null;
  time: string | null;
  f1: FightSide;
  f2: FightSide;
  odds: FightOdds;
  bonuses: { perf: boolean; fotn: boolean };
  /** The main reason the fans' cards make this decision controversial. */
  controversy?: "fans_other" | "rounds_total" | "close" | null;
};

/** Where a card is staged, once the promotion's feed or the event article has said. */
export type VenueRef = { slug: string; name: string; city: string | null; country: string | null; time_zone: string | null };

export type EventDetail = {
  potential?: boolean;
  refreshing?: boolean;
  id: string;
  name: string;
  date: string;
  location: string;
  /** The location's page, grouping every card in its city. */
  location_slug?: string | null;
  venue?: VenueRef | null;
  /** Broadcaster per card segment, as the promotion lists them. */
  broadcasters?: Partial<Record<CardSegment, string>> | null;
  status: "past" | "current" | "next" | "future";
  live?: boolean;
  results_updated_at?: number | null;
  results_pending?: boolean;
  schedule?: CardSchedule;
  card_stats: CardStats;
  /** When this card's prices last reached the local database. */
  odds_freshness?: { updated_at: number | null; final: boolean; priced: number; sources?: string[] };
  fights: EventFight[];
  /** Bouts announced for this card that never happened on it. */
  cancelled?: CancelledBout[];
  /** The bout on now, as the header's pill calls it: the one after the last
   *  result, the opener from the card's start, or one with evidence it has begun. */
  live_fight_id?: string | null;
};

export type CancelledBout = {
  f1: Omit<FightSide, "id"> & { id: string | null };
  f2: Omit<FightSide, "id"> & { id: string | null };
  division: string | null;
  reason: string | null;
};

export type HistoryRow = {
  promotion?: "ufc";
  fight_id: string;
  event_id: string;
  event_name: string;
  date: string;
  weight_class: string;
  /** The agreed limit of a catchweight bout, in pounds, once known. */
  catch_weight?: number | null;
  /** Rounds the bout was booked for; UFC rows only. */
  scheduled_rounds?: number | null;
  title_fight: boolean;
  title_type: "title" | "interim" | "tuf" | "tournament" | null;
  title_narrative: string | null;
  outcome: "win" | "loss" | "draw" | "nc" | null;
  method: string | null;
  /** How a finish came, as UFCStats words it ("Knee to Head In Clinch"); UFC
   *  bouts that didn't go to the judges only. */
  method_detail?: string | null;
  round: string | null;
  time: string | null;
  opponent: { id: string; name: string };
  /** Each side's rank going into the bout; null when unranked. */
  rank?: FighterRanking;
  opponent_rank?: FighterRanking;
  /** Both fighters' UFC records as they stood entering this bout. */
  record_before?: RecordBefore | null;
  opponent_record_before?: RecordBefore | null;
  career_record_before?: CompleteRecordBefore | null;
  opponent_career_record_before?: CompleteRecordBefore | null;
  closing_odds?: { fighter: string | null; opponent: string | null } | null;
  /** The latest line for a scheduled bout; it can still move. */
  current_odds?: { fighter: string | null; opponent: string | null } | null;
  opponent_form?: { date: string; outcome: "win" | "loss" | "draw" | "nc" | null; method: string | null; ufc?: boolean; opponent: { id: string; name: string } }[];
  /** perf is set only when this fighter won the award: Performance, or the
   * pre-2014 Knockout / Submission of the Night. perf_against is set when the
   * opponent won it in this fight. */
  bonuses?: { perf: "perf" | "ko" | "sub" | null; perf_against?: "perf" | "ko" | "sub" | null; fotn: boolean } | null;
  /** Pounds as text, "" when the weight is unknown, null when made or unread. */
  weight_miss?: { fighter: string | null; opponent: string | null };
  upcoming: boolean;
};

export type ProfessionalHistoryRow = Omit<HistoryRow, "promotion" | "fight_id" | "event_id" | "opponent"> & {
  promotion: "ufc" | "outside";
  fight_id: string | null;
  event_id: string | null;
  event_url: string | null;
  source_url: string | null;
  opponent: { id: string; name: string; source_url?: string | null };
};

export type MatchupSide = FightSide & {
  height: string;
  weight: string;
  reach: string;
  stance: string;
  birth_date: string | null;
  age: number | null;
  career_before: CareerBefore | null;
  /** UFC record entering this bout, including verified source-only UFC rows. */
  ufc_record_before: string | null;
  /** Days since the previous merged UFC-history bout. */
  ufc_days_since_before: number | null;
  /** UFC bouts booked for five rounds before this one, however they ended. */
  ufc_five_round_fights_before: number | null;
  /** UFC opponents' UFC records on the nights they met, summed; null before a UFC bout. */
  ufc_opponents_record_before: string | null;
  complete_record_before: CompleteRecordBefore | null;
  /** UFC bouts before this one: how they ended, by round. */
  insights: FightInsights | null;
  history: (HistoryRow | ProfessionalHistoryRow)[];
  /** Last five professional bouts before this matchup, newest first. */
  recent_history: (HistoryRow | ProfessionalHistoryRow)[];
};

export type ComparisonBlock = { labels: string[]; f1: string[]; f2: string[] };
export type RoundBlock = { labels: string[]; rounds: { f1: string[]; f2: string[] }[] };

/** One journalist's card: `name` can be empty when only the outlet is credited. */
export type MediaCard = { name: string; outlet: string; url: string; f1Score: number; f2Score: number };

export type FightDetailBlock = {
  type: "past" | "future";
  bonuses: { perf: boolean; fotn: boolean };
  titleBout?: "title" | "interim" | "tuf" | "tournament";
  methodInfo?: Record<string, string>;
  judges?: {
    judge: string; f1Score: number; f2Score: number;
    rounds?: { round: number; f1Score: number; f2Score: number }[];
  }[];
  scorecardSource?: { name: string; url: string };
  /** Points taken by the referee, as MMA Decisions (else Wikipedia or Verdict MMA) states them; only sent when they fit every judge's round card. */
  deductions?: { side: "f1" | "f2"; round: number; points: number; reason: string }[];
  /** Journalists' cards, as MMA Decisions lists them. */
  media?: { name: string; url: string; cards: MediaCard[] };
  detailsText?: string;
  totals?: ComparisonBlock;
  sigStrikes?: ComparisonBlock;
  totalsRounds?: RoundBlock;
  sigStrikesRounds?: RoundBlock;
  taleOfTape?: { label: string; f1: string; f2: string }[];
  recentFights?: { f1: string[]; f2: string[] };
};

export type OfficialRef = { name: string; slug: string | null };

export type PaySource = { label: string; url: string };
export type FightPaySide = {
  /** The purse a commission disclosed: its total, and its parts only when the source names them. */
  purse: { total: number; show: number | null; win: number | null; note: string | null; source: number; also: string | null } | null;
  bonuses: { label: string; amount: number | null; note: string | null }[];
  /** Fight-week (compliance) pay: always an estimate from UFC's tiers. */
  compliance: { amount: number; tier: string; bouts: number; ufc: number; wec: number; strikeforce: number; role: "champion" | "challenger" | null } | null;
  compliance_gap: string | null;
};
export type FightPay = {
  f1: FightPaySide;
  f2: FightPaySide;
  purse_sources: (PaySource & { commission: string | null; caveat: string | null; cited: PaySource | null; archive?: PaySource })[];
  bonus_source: (PaySource & { cited: PaySource | null }) | null;
  compliance_source: PaySource | null;
  read: boolean;
};

export type Matchup = {
  potential?: boolean;
  /** The server takes bets on this bout now: still to be fought on its schedule. */
  bets_open?: boolean;
  refreshing?: boolean;
  id: string;
  event: { id: string; name: string; date: string; location: string; location_slug?: string | null; venue?: VenueRef | null };
  /** Profile addresses for the named officials; judges in scorecard order. */
  officials?: { referee: (OfficialRef & { assigned: boolean }) | null; judges: (string | null)[] };
  status: "past" | "upcoming" | "pending";
  /** False when an upcoming card is outside the three-event prediction horizon. */
  prediction_available?: boolean;
  live?: boolean;
  /** This bout is the one being fought right now. */
  in_progress?: boolean;
  /** The card's next bout, not started yet. */
  up_next?: boolean;
  stats_updated_at?: number | null;
  /** Rounds an administrator has released for scoring, ahead of the live feed. */
  rounds_open?: number | null;
  weight_class: string;
  /** The agreed limit of a catchweight bout, in pounds, once known. */
  catch_weight?: number | null;
  /** The division's median career rates walking into this bout. */
  division_medians?: DivisionMedians | null;
  /** Rounds the bout is booked for; null for a format with no round count. */
  scheduled_rounds: number | null;
  title_fight: boolean;
  /** A belt, an interim belt, or a tournament/TUF final, which is not one. */
  title_type: "title" | "interim" | "tuf" | "tournament" | null;
  method: string | null;
  method_details: string | null;
  round: string | null;
  time: string | null;
  f1: MatchupSide;
  f2: MatchupSide;
  odds: FightOdds;
  /** perf_kind names the award: Performance, or the pre-2014 Knockout / Submission of the Night. */
  bonuses: { perf: boolean; perf_kind?: "perf" | "ko" | "sub"; fotn: boolean };
  /** Yearly awards this bout won. */
  awards?: { category: string; label: string; period: string }[];
  /** A finished bout's pay, as published; null when nothing is known. */
  pay?: FightPay | null;
  /** On a decision: the stats card, the fans' controversy and each judge's leanings, judges in card order. */
  judging?: {
    stats: StatsCard | null;
    numbers: FightNumbers | null;
    controversy: ControversyRow | null;
    home: { side: "f1" | "f2"; country: string | null } | null;
    judges: ({ name: string; slug: string | null; bouts: number; notes: JudgeNote[];
      worst: { fight_id: string; event_name: string; date: string; f1: string; f2: string; card: { f1: number; f2: number }; fans: { avg1: number; avg2: number } } | null } | null)[];
  } | null;
  detail: FightDetailBlock | null;
  common_opponents: { opponent: { id: string; name: string }; f1_fights: HistoryRow[]; f2_fights: HistoryRow[] }[];
  head_to_head: HistoryRow[];
};

/** A fighter's official rank on every list where it changed, per division;
 *  a null rank is a stretch off the list. `through` is the newest list. */
export type RankingTimeline = {
  divisions: { division: string; points: { date: string; rank: string | null }[] }[];
  through: string | null;
  /** The first meta list when meta was asked for; media lists stand in before it. */
  meta_since: string | null;
  /** Pound-for-pound rank on every list where it changed. */
  p4p?: { date: string; rank: string | null }[];
};

/** Shared division archive: names/identities appear once, lists only when changed. */
export type RankingArchive = {
  dates: string[];
  fighters: [name: string, id: string | null][];
  lists: { date: string; entries: [rank: string, fighter: number][] }[];
};

export type CareerRosterEvent = {
  date: string;
  kind: "signed" | "released" | "retired" | "departed";
  reason: string | null;
  source_url: string;
  observed: boolean;
};

export type ProfileCancelledBout = {
  key: string;
  date: string;
  event_name: string;
  /** The card it was booked for, when it went ahead without the bout. */
  event_id: string | null;
  weight_class: string;
  /** id only when the opponent has a profile. */
  opponent: { id: string | null; name: string };
  reason: string | null;
  /** The same two fighters' bout within a year after: the booking moved there. */
  moved_to: { fight_id: string; date: string; event_name: string } | null;
  source_url: string;
};

export type FighterProfile = {
  refreshing?: boolean;
  id: string;
  name: string;
  nickname: string;
  height: string;
  weight: string;
  reach: string;
  stance: string;
  birth_date: string | null;
  age: number | null;
  /** Nationality from the verified professional history; null when unknown. */
  country: string | null;
  country_code: string | null;
  birthplace: string | null;
  record: string;
  record_verified: boolean;
  ufc_record: string;
  outside_ufc_record: string | null;
  career_source_url: string | null;
  photo_url: string | null;
  photo_full_url: string | null;
  ranking: { division: string; rank: string; rank_change: string | null } | null;
  ranking_history?: RankingTimeline;
  records: FighterRecord[];
  career_stats: CareerTotals;
  /** Their current division's median career rates over the last three years. */
  division_medians?: DivisionMedians | null;
  insights: FightInsights;
  /** Every verified professional bout; UFC rows retain their richer local data. */
  pro_history: ProfessionalHistoryRow[];
  /** UFC bookings that fell through, newest first. */
  cancelled?: ProfileCancelledBout[];
  roster_events?: CareerRosterEvent[];
  /** Yearly awards, newest first. */
  awards?: FighterAward[];
  /** Anti-doping test sessions by year, oldest first. */
  antidoping?: AntidopingYear[];
  /** UFC-only history, including verified source-only UFC rows. */
  history: (HistoryRow | ProfessionalHistoryRow)[];
};

export type AntidopingYear = { year: number; tests: number };

export type RankingEntry = {
  rank: string;
  is_interim_champion: boolean;
  name: string;
  fighter_id: string | null;
  rank_change: string | null;
  photo_url: string | null;
  record: string;
  activity: {
    status: "scheduled" | "active" | "normal" | "unknown";
    last_fight_date?: string | null;
    last_fight_opponent?: string | null;
    last_fight_outcome?: "win" | "loss" | "draw" | "nc" | null;
    days_since?: number | null;
    next_fight?: { date: string; event_name: string; event_id: string; fight_id: string; opponent: string; opponent_id: string | null } | null;
    current_streak?: { count: number; outcome: "win" | "loss" | "draw" | "nc"; label: string } | null;
    form?: import("./resultDots").FormResult[];
    /** Distinct results against each ranked opponent, latest last. */
    opponent_history?: Record<string, ("win" | "loss" | "draw" | "nc")[]>;
    top15_record?: { wins: number; losses: number; draws: number } | null;
    /** UFC-branded bouts only, as on the profile; null before a UFC debut. */
    ufc_record?: { wins: number; losses: number; draws: number; ncs: number; text: string } | null;
    ranked_record?: { wins: number; losses: number; draws: number };
  };
};

export type Division = {
  division: string;
  weight_limit: string;
  /** Publication date when browsing the archive. */
  as_of?: string | null;
  /** The published view this list came from. Only a pound-for-pound list
   * borrowed into the meta view or a list from before meta began differs. */
  source: "meta" | "media";
  entries: RankingEntry[];
};

export type FighterPreviewFight = {
  fight_id: string | null;
  event_id: string | null;
  event_name: string;
  date: string;
  weight_class: string;
  outcome: "win" | "loss" | "draw" | "nc" | null;
  method: string | null;
  opponent: { id: string; name: string };
  upcoming: boolean;
  source_url?: string | null;
  ufc: boolean;
};

export type FighterPreview = {
  id: string;
  name: string;
  nickname: string;
  record: string;
  photo_url: string | null;
  upcoming: FighterPreviewFight[];
  recent: FighterPreviewFight[];
};

/** A named part of a leaderboard row: an opponent, a division, a belt. */
export type StatChip = {
  label: string;
  outcome: "win" | "loss" | "draw" | "nc" | null;
  fight_id: string;
  note?: string;
};

export type StatsLeader = {
  fighter_id: string;
  name: string;
  photo_url: string | null;
  division: string;
  value: number;
  detail: string;
  rank: number | null;
  tied: boolean;
  chips: StatChip[];
  /** Where a row leads when it is a bout or an official rather than a fighter. */
  href?: string;
  /** A bout's other corner: "A def. B". */
  opponent?: { name: string; photo_url: string | null; verb: string };
};

/** A place at or near the top of the sport, shown on a fighter's profile. */
export type FighterRecord = {
  key: string;
  label: string;
  value: number;
  format: "number" | "percent" | "decimal" | "time" | "signedTime" | "years" | "age" | "odds" | "signed" | "currency";
  rank: number;
  tied: boolean;
  field: number;
  scope: string;
  detail: string;
};

export type FighterStat = FighterRecord & {
  category: string;
  category_order: number;
};

/** One ranked reading on a fighter's full statistics board. */
export type BoardStat = FighterStat & {
  /** Qualifying fighters strictly ahead. */
  ahead: number;
  /** First place here means "most", which is not a compliment (most absorbed). */
  unwanted: boolean;
};

export type FighterBoard = {
  fighter_id: string;
  scope: string;
  scope_label: string;
  scopes: { key: string; label: string; bouts: number }[];
  bouts: number;
  minimum_bouts: number;
  stats: BoardStat[];
  unqualified: { key: string; label: string; category: string }[];
};

export type StatsDashboard = {
  selectedFighters: { id: string; name: string; photo_url: string | null }[];
  division: string;
  divisions: string[];
  years: number[];
  limit: number;
  coverage: { age_percent: number; fights: number; pending_details: number; fighters: number };
  leaderboards: {
    group: string;
    key: string;
    title: string;
    description: string;
    format: "number" | "percent" | "decimal" | "signed" | "time" | "signedTime" | "currency" | "odds" | "years";
    rows: StatsLeader[];
    order?: "high" | "low";
  }[];
};

/** `approximate` marks a close-spelling suggestion rather than a match as typed. */
export type SearchResults = {
  fighters: { id: string; name: string; nickname: string; record: string; photo_url: string | null; ufc_fights: number; approximate?: boolean }[];
  events: { id: string; name: string; date: string; approximate?: boolean }[];
  /** meeting is this bout's place among every meeting of the pair (1-based). */
  fights: { id: string; f1_name: string; f2_name: string; event_name: string; date: string; meeting: number; meetings: number; approximate?: boolean }[];
  officials?: { kind: "judge" | "referee"; slug: string; name: string; n: number }[];
  venues?: { slug: string; name: string; city: string | null; events: number }[];
  locations?: { slug: string; name: string; city: string; events: number; approximate?: boolean }[];
};

// ---------------------------------------------------------------------------
// context, officials and venues

export type OfficialFilters = { from: number | null; to: number | null; division: string | null; q: string; result: string | null; view: string | null; offset: number; limit: number };
type Outcome = "win" | "loss" | "draw" | "nc" | null;
type FighterRef = { id: string; name: string; outcome: Outcome; photo_url: string | null };
type Facets = { years: { first: number; last: number } | null; divisions: { division: string; n: number }[] };
export type YearCount = { year: number; n: number; marked: number };
type MethodCounts = Record<"ko" | "sub" | "dec" | "other", number>;

export type JudgeSummary = {
    cards: number; panels: number; dissents: number; dissent_rate: number | null;
    split_panels: number; dissents_in_splits: number; panel_agreement: { both: number; one: number; none: number };
    with_result: number; agreed_result: number; agreed_result_rate: number | null;
    round_cards: number; rounds_scored: number; ten_eights: number; ten_eight_rate: number | null;
    ten_tens: number; ten_ten_rate: number | null; rounds_compared: number; round_agreement_rate: number | null;
    lone_rounds: number; fan_cards: number; fan_pick_differs: number; fan_pick_differ_rate: number | null;
    fan_rounds: number; fan_rounds_differ: number; fan_round_differ_rate: number | null;
    missing_round_cards: number;
};

/** A rate beside the other judges' on the same rounds or bouts; `notable`
 *  when the gap is large and unlikely to be chance. */
export type Leaning = { n: number; rate: number | null; others_rate: number | null; diff: number | null; z: number; notable: boolean };
export type JudgeNote = { key: string; title: string; detail: string };

/** What a judge rewards when the numbers pull two ways, and how they compare. */
export type JudgeDna = {
  rounds: number;
  bouts: number;
  tiebreaks: (Leaning & { key: string; x: string; y: string; about: string; clash: string; field_rate: number | null })[];
  stats: Leaning;
  strikes: Leaning;
  control: Leaning;
  home: Leaning & { fans_rate: number | null; fans_n: number };
  fans: Leaning;
  notes: JudgeNote[];
};

/** The card an average UFC judge would give each round from its numbers: `p`
 *  is the chance it goes to the first corner. */
/** A division's median career rates, by metric key, over its active fighters:
 *  everyone with 3+ UFC bouts with statistics in it from `from` up to `to`. */
export type DivisionMedians = { division: string; from: string; to: string; fighters: number; values: Record<string, number | null> };

export type StatsCard = { rounds: { round: number; p: number }[]; f1: number; f2: number; pick: number };

type RoundScore = { round: number; f1: number; f2: number };

/** Each corner's significant strikes landed and control seconds, by round and
 *  in all; control is null where it wasn't recorded. */
export type FightNumbers = {
  rounds: { round: number; seconds: number; sig: [number, number]; ctrl: [number, number] | null }[];
  sig: [number, number];
  ctrl: [number, number] | null;
  seconds: number;
};

/** A decision the fans' cards make controversial, with every card beside them. */
export type ControversyRow = {
  fight_id: string; event_id: string; event_name: string; date: string; division: string; title: boolean; scheduled_rounds: number;
  verdict: "unanimous" | "split" | "majority" | "draw" | "other"; method: string | null;
  f1: FighterRef; f2: FighterRef;
  cards: { judge: string; slug: string | null; f1: number; f2: number; rounds: RoundScore[] }[];
  fans: { cards: number; avg1: number; avg2: number; rounds: { round: number; avg1: number; avg2: number }[] };
  stats: StatsCard | null;
  numbers: FightNumbers | null;
  margin: number;
  fan_rounds: [number, number];
  signals: { close: boolean; fans_other: boolean; rounds_total: boolean; stats_other: boolean };
  /** On a judge's list: which card is theirs, and whether it went against the fans. */
  mine: number | null;
  against_fans: boolean | null;
};

export type ControversialShow = "all" | "close" | "fans-other" | "rounds-total" | "stats-other" | "against-fans";
export type ControversialSort = "closest" | "widest" | "newest";

export type ControversialList = {
  judge: { slug: string; name: string } | null;
  filters: OfficialFilters & { show: ControversialShow; sort: ControversialSort };
  facets: Facets;
  counts: Partial<Record<ControversialShow, number>>;
  min_crowd: number;
  close_margin: number;
  model: { rounds: number; accuracy: number; worth: { head: number; kd: number; td: number; ctrl: number; sub: number } };
  total: number;
  offset: number;
  limit: number;
  rows: ControversyRow[];
};

/** A fighter who won 2+ rounds and was ahead on the fans' average card who got finished. */
export type ComebackRow = {
  fight_id: string; event_id: string; event_name: string; date: string; division: string; title: boolean; scheduled_rounds: number;
  method: string | null; method_details: string | null; round: number | null; time: string | null;
  f1: FighterRef; f2: FighterRef;
  leader: "f1" | "f2";
  /** Completed rounds the fans gave the fighter who was ahead, and the winner. */
  rounds_won: [number, number];
  /** Points the fans had the fighter who was ahead up by, over those rounds. */
  lead: number;
  fans: { cards: number; avg1: number; avg2: number; rounds: { round: number; avg1: number; avg2: number }[] };
  numbers: FightNumbers | null;
  stats: StatsCard | null;
};

export type ComebacksList = {
  view: "comebacks";
  filters: OfficialFilters & { title: boolean; rounds: 3 | 5 | null };
  facets: Facets;
  min_crowd: number;
  total: number;
  offset: number;
  limit: number;
  rows: ComebackRow[];
};

/** Fighters from a country at events held in it: decisions they won, and
 *  how often the fans and the stats had them winning the same bouts. */
export type HomeRecord = {
  country: string; names: string[]; decisions: number; won: number; rate: number;
  fans: { n: number; home: number; rate: number | null; judges_rate: number | null; won_against_fans: number };
  stats: { n: number; home: number; rate: number | null; judges_rate: number | null };
  odds: { n: number; favourites: number; underdogs: number; rate: number | null; favourite_rate: number | null; judges_rate: number | null };
};

export type JudgeProfile = {
  kind: "judge";
  slug: string;
  name: string;
  career: { cards: number } & Facets;
  filters: OfficialFilters;
  decision_counts: Record<string, number>;
  summary: JudgeSummary;
  baseline: JudgeSummary;

  by_year: YearCount[];
  verdict_split: Record<"unanimous" | "split" | "majority" | "draw", { with: number; against: number }>;
  score_lines: { score: string; n: number }[];
  colleagues: { name: string; slug: string | null; together: number; agreed: number; rate: number | null }[];
  total: number;
  offset: number;
  limit: number;
  rows: {
    fight_id: string; event_id: string; event_name: string; date: string; division: string; title: boolean; scheduled_rounds: number;
    verdict: "unanimous" | "split" | "majority" | "draw" | "other"; method: string | null;
    f1: FighterRef; f2: FighterRef;
    card: { f1: number; f2: number; rounds: { round: number; f1: number; f2: number }[] };
    others: { judge: string; slug: string | null; f1: number; f2: number; rounds: { round: number; f1: number; f2: number }[] }[];
    fans: { cards: number; avg1: number; avg2: number; rounds: { round: number; avg1: number; avg2: number }[] } | null;
    dissent: boolean; agreed_result: boolean | null; ten_eights: number;
    numbers: FightNumbers | null; stats: StatsCard | null;
  }[];
  dna: JudgeDna;
  /** Their bouts on the Controversial tab under the same filters. */
  controversial: number;
};

export type RefereeTally = {
  fights: number; events: number; title_fights: number;
  counts: Record<"ko" | "sub" | "dec" | "dq" | "nc" | "draw" | "other", number>;
  finish_rate: number | null; ko_rate: number | null; sub_rate: number | null; decision_rate: number | null;
  average_stoppage_seconds: number | null;
  stoppage_rounds: { round: number; n: number }[];
  deductions: number;
};

export type RefereeProfile = {
  kind: "referee";
  slug: string;
  name: string;
  career: { fights: number } & Facets;
  filters: OfficialFilters;
  result_counts: Record<string, number>;
  summary: RefereeTally;
  baseline: RefereeTally & { label: string };
  by_year: YearCount[];
  /** Point deductions a year (n), every year they worked; empty without any. */
  deductions_by_year: (YearCount & { bouts: number })[];
  regulars: { id: string; name: string; n: number; wins: number }[];
  incidents: { fight_id: string; date: string; event_name: string; f1: FighterRef; f2: FighterRef; kind: string; details: string | null }[];
  total: number;
  offset: number;
  limit: number;
  rows: {
    fight_id: string; event_id: string; event_name: string; date: string; division: string; title: boolean;
    f1: FighterRef; f2: FighterRef; result: string; method: string | null; method_details: string | null;
    round: number | null; time: string | null; details: string | null;
    /** Recorded point deductions, "R2 −1 Name: reason; …". */
    deductions: string | null;
  }[];
};

export type RosterMove = {
  date: string | null;
  name: string;
  nickname: string | null;
  country: string | null;
  division: string | null;
  reason: string | null;
  record: string | null;
  ufc_record: string | null;
  photo_url: string | null;
  fighter_id: string | null;
};
export type RosterMoves = { updated_at: number | null; signed: RosterMove[]; cut: RosterMove[] };

export type OfficialsDirectory = {
  judges: { slug: string; name: string; n: number; first: string | null; last: string | null; fan_cards: number; agree_all: number | null; agree_judges: number | null; agree_fans: number | null }[];
  referees: { slug: string; name: string; n: number; first: string | null; last: string | null }[];
};

export type VenueEvent = {
  id: string; name: string; date: string; complete: boolean; starts_at: number | null;
  name_then: string | null; attendance: number | null; gate: string | null;
  broadcasters: Record<string, string> | null; time_zone: string | null; fights: number; title_fights: number;
  /** KO/TKO and submissions; only on completed cards. */
  finishes?: number;
  /** On a location's cards: the venue, by its name that night. */
  venue?: { slug: string; name: string } | null;
};

export type VenuePage = {
  slug: string; name: string; former_names: string[];
  /** The city of its latest card. */
  location_slug: string | null;
  city: string | null; state: string | null; country: string | null; time_zone: string | null; map_url: string;
  events: VenueEvent[];
  notes: { label: string; detail: string }[];
  results: MethodCounts;
  ufc_results: MethodCounts;
  title_bouts: {
    fight_id: string; event_id: string; event_name: string; date: string; division: string; interim: boolean;
    f1: FighterRef; f2: FighterRef; method: string | null; round: number | null; time: string | null; result: keyof MethodCounts;
  }[];
  top_winners: { id: string; name: string; wins: number; losses: number; draws: number }[];
  summary: {
    events: number; upcoming: number; fights: number; title_fights: number; first: string | null; last: string | null;
    attendance_known: number; average_attendance: number | null;
    attendance_record: { event_id: string; event_name: string; date: string; attendance: number } | null;
  };
};

export type LocationPage = Omit<VenuePage, "former_names" | "location_slug"> & {
  city: string;
  home: HomeRecord | null;
  venues: { slug: string; name: string; events: number; upcoming: number }[];
};

export type LocationDirectory = {
  locations: { slug: string; name: string; city: string; state: string | null; country: string | null; events: number; upcoming: number; last: string | null }[];
};

/** A yearly award (Sherdog Year-End Awards): `id` opens a profile, `org`
 *  names the promotion when the award was won outside the UFC. */
export type AwardPerson = { name: string; id: string | null; photo: string | null };
export type AwardEntry = {
  period: string;
  winner: AwardPerson;
  opponent: AwardPerson | null;
  org: string | null;
  /** How a bout on record ended. */
  method: string | null;
  round: string | null;
  event: { name: string; id: string | null } | null;
  fight_id: string | null;
};
export type AwardsDirectory = {
  source: { name: string; url: string };
  /** `shared` honours both fighters of the bout. */
  categories: { id: string; label: string; shared: boolean; awards: AwardEntry[] }[];
};
export type FighterAward = { category: string; label: string; period: string; opponent: string | null; org: string | null; fight_id: string | null };

export type VenueDirectory = {
  venues: { slug: string; name: string; former_names: string[]; city: string | null; state: string | null; country: string | null; events: number; upcoming: number; last: string | null }[];
  coverage: { events: number; with_venue: number };
};

// ---------------------------------------------------------------------------
// fetching with an in-memory cache: cached pages render instantly and refresh
// in the background (stale-while-revalidate).

/** Responses the page started in `index.html` before this bundle loaded,
 *  each taken once by the first request for its URL. */
type Preload = { at: number; responses: Record<string, Promise<Response | null> | undefined> };
const preload = typeof window === "undefined" ? undefined : (window as { __ufcPreload?: Preload }).__ufcPreload;

function preloaded(url: string): Promise<Response | null> | null {
  const response = preload?.responses[url];
  if (!preload || !response) return null;
  delete preload.responses[url];
  return Date.now() - preload.at < 30_000 ? response : null;
}

export const apiCache = new RequestCache(150, (input, init) => {
  const early = typeof input === "string" ? preloaded(input) : null;
  return early ? early.then(response => response ?? fetch(input, init)) : fetch(input, init);
}, {
  read: url => url === "/api/live" ? null : readSnapshot(url),
  write: (url, text) => { if (url !== "/api/live") writeSnapshot(url, text); },
  remove: removeSnapshot,
});
const polling = new PollCoordinator(async url => {
  await apiCache.load(url, 5_000);
  return !apiCache.read(url).error;
});
const IDLE: ApiSnapshot = { data: null, loading: false, refreshing: false, error: false };

/**
 * Warm a request the reader is about to make. A matchup opened cold replaces
 * the page with a loading state; a hover or a press is enough notice to have
 * the answer in hand by the time the click lands.
 */
export function prefetch(url: string | null): void {
  if (url) void apiCache.load(url, 30_000);
}

export function useApi<T>(url: string | null, pollMs?: number | ((data: T | null) => number)) {
  const subscribe = useCallback((listener: () => void) => url ? apiCache.subscribe(url, listener) : () => {}, [url]);
  const snapshot = useCallback(() => url ? apiCache.read(url) : IDLE, [url]);
  const state = useSyncExternalStore(subscribe, snapshot);
  const intervalMs = typeof pollMs === "function" ? pollMs(state.data as T | null) : pollMs;
  const retry = useCallback(() => { if (url) void apiCache.load(url); }, [url]);
  useEffect(() => {
    if (!url) return;
    void apiCache.load(url, 5_000);
  }, [url]);
  useEffect(() => {
    if (url && intervalMs) return polling.watch(url, intervalMs);
  }, [url, intervalMs]);
  return { ...state, data: state.data as T | null, retry };
}

/** A story as told by the first outlet the reader keeps on; `also` are the others that ran it. */
export type NewsStory = {
  url: string; source: string; title: string; summary: string; published_at: number;
  fighters: { id: string; name: string; photo_url: string | null }[];
  event: { id: string; name: string } | null;
  also: { source: string; url: string; title: string }[];
};

/** One page of /news, newest first. */
export type NewsPage = {
  updated_at: number | null;
  sources: { name: string; ok: boolean }[];
  latest: NewsStory[];
  total: number;
  pageSize: number;
};
