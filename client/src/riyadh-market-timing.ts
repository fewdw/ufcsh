import type { MarketFight, MarketPoint } from "./polymarket-types.ts";

// UFC FightNightTracking, in UTC (fight_complete followed by round_start times).
// https://d29dxerjsp82wz.cloudfront.net/api/v3/event/live/1352.json
// The feed switched to the delayed broadcast between Andrusca's final bell
// and the result. Only timestamps from that point need the ten minutes removed.
export function arenaTime(fight: MarketFight, at: number) {
  return fight.eventId === "a1bf037613180253" && at > Date.parse("2026-12-05T16:04:39Z")
    ? at - 10 * 60_000
    : at;
}

const utc = (time: string) => Date.parse(`2026-12-05T${time}Z`);

function bout(complete: string, ...starts: string[]) {
  return {
    complete: utc(complete),
    rounds: starts.map((time, i) => ({ round: i + 1, at: utc(time) })),
  };
}

const bouts: Record<string, ReturnType<typeof bout>> = {
  "2845a7f09fd15062": bout("15:13:29", "14:53:17", "14:59:38", "15:05:46"),
  "6c09b1accf47db44": bout("15:40:13", "15:20:04", "15:26:20", "15:32:34"),
  "51fbfbf4cf03da44": bout("16:17:12", "15:47:17", "15:53:28", "15:59:37"),
  c9ebf0a49e7c2d75: bout("16:31:04", "16:23:30"),
  eff0e421e0dd4096: bout("16:58:28", "16:38:28", "16:44:48", "16:50:59"),
  "35d00e4a77a19584": bout("17:18:41", "17:03:24", "17:09:34"),
  "7cd50b27802ceefd": bout("17:45:29", "17:26:08", "17:32:20", "17:38:31"),
  "0e287c6363802ad6": bout("18:07:00", "17:52:23", "17:58:38"),
  "4f2e049d02f26379": bout("18:45:32", "18:24:56", "18:31:12", "18:37:28"),
  dc9ec2aea2e29241: bout("19:12:16", "18:58:34", "19:04:59"),
  "9c85598e900044bd": bout("19:46:14", "19:24:13", "19:30:23", "19:36:36"),
  c66e44b14d9e423e: bout("20:17:35", "19:56:42", "20:02:53", "20:09:03"),
  "31241b65fa0fe5a4": bout("20:59:18", "20:29:51", "20:36:00", "20:42:11", "20:48:24"),
  "87d213d3fe0bfe05": bout("21:47:04", "21:12:45", "21:18:56", "21:25:05", "21:31:15", "21:37:32"),
};

export function riyadhMarketTiming(
  fight: MarketFight,
  valid: MarketPoint[],
  leadIn: number,
) {
  if (fight.eventId !== "a1bf037613180253" || fight.state !== "finished") return;
  const timing = bouts[fight.id];
  if (!timing) return;

  const rounds = timing.rounds.map(({ round, at }) => ({ round, at: arenaTime(fight, at) }));
  const from = rounds[0].at - leadIn;
  const to = arenaTime(fight, timing.complete);
  // Some bouts were already underway when capture switched to live. Include
  // observed prices from those minutes and keep later captures for navigation.
  const points = valid.filter(
    (p) =>
      p.source === "observed" &&
      (p.phase === "live" || (p.at >= from && p.at <= to)),
  );
  if (!points.some((p) => p.at >= from && p.at <= to)) return;
  return { rounds, points, from, to };
}
