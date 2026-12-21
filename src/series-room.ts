/**
 * SeriesRoom: the Durable Object that holds one practice series.
 *
 * A series is a set of scenarios that a class, bootcamp or team works through over days or weeks.
 * Games started with the series code report their results here when they end. A series keeps no
 * names and no game codes: only which scenario was played, how it ended and its scores. Everything
 * is deleted at the series' end time (1 to 30 days).
 */

import { DurableObject } from "cloudflare:workers";
import { getScenario } from "./scenarios";

export const MIN_SERIES_DAYS = 1;
export const MAX_SERIES_DAYS = 30;
export const DEFAULT_SERIES_DAYS = 14;
// Bounds on stored data, so a shared code cannot grow a series without limit.
const MAX_GAMES = 500;
const MAX_RESULTS = 500;
const DAY = 86_400_000;
const KEY = "series";

export interface SeriesResult {
  scenarioId: string;
  outcome: string;
  diagnosisScore: number;
  responseScore: number;
  steps: number;
  parSteps: number;
  hints: number;
  attempts: number;
  players: number;
  mitigated: boolean;
}

interface Series {
  createdAt: number;
  endsAt: number;
  plan: string[];
  gamesStarted: number;
  results: SeriesResult[];
}

type SeriesErr = { ok: false; message: string };
type SeriesOk<T> = { ok: true; value: T };
export type SeriesResultOf<T> = SeriesOk<T> | SeriesErr;

const UNKNOWN: SeriesErr = { ok: false, message: "Unknown or expired series code. Start a new series with start_series." };

export class SeriesRoom extends DurableObject<Env> {
  private async load(): Promise<Series | undefined> {
    const s = await this.ctx.storage.get<Series>(KEY);
    return s && Date.now() < s.endsAt ? s : undefined;
  }

  /** Create the series. Fails if the code is already in use. */
  async create(input: { plan: string[]; lifetimeDays: number }): Promise<SeriesResultOf<{ endsAt: string; plan: string[] }>> {
    if (await this.ctx.storage.get(KEY)) return { ok: false, message: "Series code already in use." };
    const days = Math.min(MAX_SERIES_DAYS, Math.max(MIN_SERIES_DAYS, Math.round(input.lifetimeDays)));
    const now = Date.now();
    const series: Series = { createdAt: now, endsAt: now + days * DAY, plan: input.plan, gamesStarted: 0, results: [] };
    await this.ctx.storage.put(KEY, series);
    await this.ctx.storage.setAlarm(series.endsAt);
    return { ok: true, value: { endsAt: new Date(series.endsAt).toISOString(), plan: series.plan } };
  }

  /** Count a game started in this series. Refused once the series has ended or is full. */
  async recordStart(scenarioId: string): Promise<SeriesResultOf<{ inPlan: boolean }>> {
    const s = await this.load();
    if (!s) return UNKNOWN;
    if (s.gamesStarted >= MAX_GAMES) return { ok: false, message: `This series has reached its limit of ${MAX_GAMES} games.` };
    s.gamesStarted++;
    await this.ctx.storage.put(KEY, s);
    return { ok: true, value: { inPlan: s.plan.includes(scenarioId) } };
  }

  /** Store the result of a finished game. Ignored when the series has ended or is full. */
  async recordResult(result: SeriesResult): Promise<void> {
    const s = await this.load();
    if (!s || s.results.length >= MAX_RESULTS) return;
    s.results.push(result);
    await this.ctx.storage.put(KEY, s);
  }

  /** Aggregate progress: per scenario in the plan, how many games finished and how well. */
  async report(): Promise<SeriesResultOf<ReturnType<typeof summarise>>> {
    const s = await this.load();
    if (!s) return UNKNOWN;
    return { ok: true, value: summarise(s) };
  }

  /** End time reached: delete the series. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

function avg(xs: number[]): number | undefined {
  return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : undefined;
}

function summarise(s: Series) {
  const ids = [...new Set([...s.plan, ...s.results.map((r) => r.scenarioId)])];
  const scenarios = ids.map((id) => {
    const rs = s.results.filter((r) => r.scenarioId === id);
    const solved = rs.filter((r) => r.outcome === "solved");
    return {
      id,
      title: getScenario(id)?.public.title ?? id,
      inPlan: s.plan.includes(id),
      finished: rs.length,
      solved: solved.length,
      averageDiagnosisScore: avg(solved.map((r) => r.diagnosisScore)),
      averageResponseScore: avg(solved.map((r) => r.responseScore)),
      averageStepsOverPar: avg(rs.map((r) => Math.max(0, r.steps - r.parSteps))),
      hintsUsed: rs.reduce((a, r) => a + r.hints, 0),
      mitigatedShare: rs.length ? Math.round((100 * rs.filter((r) => r.mitigated).length) / rs.length) : undefined,
    };
  });
  return {
    endsAt: new Date(s.endsAt).toISOString(),
    gamesStarted: s.gamesStarted,
    gamesFinished: s.results.length,
    planCoverage: `${s.plan.filter((id) => s.results.some((r) => r.scenarioId === id)).length} of ${s.plan.length} scenarios played`,
    scenarios,
  };
}
