/**
 * GameRoom: the Durable Object that holds one game.
 *
 * Each game code maps to exactly one room, so all teammates' moves are applied one at a time
 * and in order, with no race conditions. The room stores the game in its own SQLite-backed
 * storage, applies the rules from ./game/engine, and sets an alarm that deletes everything at
 * the game's end time (1 hour to 7 days). No personal data is stored: seats are numbers only.
 */

import { DurableObject } from "cloudflare:workers";
import type { Game, Scenario } from "./game/types";
import type { Action, FaultCategory, GameEvent, Impact, Mitigation, Severity, StatusState, Team } from "./game/taxonomy";
import { getScenario } from "./scenarios";
import { resolveScenario } from "./game/variants";
import * as engine from "./game/engine";
import { GameError } from "./game/engine";
import { scoreGame, scoreResponse } from "./game/scoring";

// Results cross the Durable Object RPC boundary as plain objects, because thrown errors lose their type.
type Ok<T> = { ok: true; value: T };
type Err = { ok: false; code: GameError["code"]; message: string };
export type RoomResult<T> = Ok<T> | Err;

// The whole game is one small record under one key; a game is a few kilobytes at most.
const KEY = "game";

export class GameRoom extends DurableObject<Env> {
  private async load(): Promise<Game | undefined> {
    return this.ctx.storage.get<Game>(KEY);
  }

  private async save(game: Game): Promise<void> {
    await this.ctx.storage.put(KEY, game);
  }

  /** Run an engine call against the stored game, translating GameErrors into plain results (RPC-safe). */
  private async withGame<T>(fn: (game: Game, now: number) => T, opts: { mutate: boolean }): Promise<RoomResult<T>> {
    const game = await this.load();
    if (!game) return { ok: false, code: "unknown_game", message: "Unknown or expired game code. Start a new incident with start_incident." };
    const now = Date.now();
    const wasActive = game.state === "active";
    try {
      engine.assertNotExpired(game, now);
      engine.countCall(game, now);
      const value = fn(game, now);
      await this.save(game);
      if (wasActive && game.state !== "active") await this.recordOutcome(game);
      return { ok: true, value };
    } catch (e) {
      if (opts.mutate || e instanceof GameError) await this.save(game).catch(() => undefined);
      if (e instanceof GameError) return { ok: false, code: e.code, message: e.message };
      throw e;
    }
  }

  /** The scenario as played in this game, with its variant applied. */
  private scenarioFor(game: Game): Scenario {
    const s = getScenario(game.scenarioId);
    if (!s) throw new GameError("unknown_game", "This game's scenario is no longer available. Start a new incident.");
    return resolveScenario(s, game.variant);
  }

  /** Create the game in this room. Fails if the room already holds a game. */
  async create(input: { scenarioId: string; seed: number; maxPlayers?: number; lifetimeHours?: number; facilitatorKey?: string; seriesCode?: string }) {
    if (await this.load()) return { ok: false as const, code: "game_active" as const, message: "Game code already in use." };
    const base = getScenario(input.scenarioId);
    if (!base) return { ok: false as const, code: "unknown_game" as const, message: `Unknown scenario "${input.scenarioId}".` };
    const game = engine.createGame(base, { ...input, now: Date.now() });
    await this.save(game);
    await this.ctx.storage.setAlarm(game.endsAt);
    return { ok: true as const, value: engine.status(game, this.scenarioFor(game), Date.now()) };
  }

  /** Give a teammate the next free seat. */
  async join() {
    return this.withGame((g, now) => {
      const seat = engine.joinGame(g);
      return { seat, status: engine.status(g, this.scenarioFor(g), now) };
    }, { mutate: true });
  }

  /** Run one action on one component and record it as a team step. */
  async investigate(input: { seat: number; component: string; action: Action }) {
    return this.withGame((g) => engine.investigate(g, this.scenarioFor(g), input.seat, input.component, input.action), { mutate: true });
  }

  /** Take a mitigation action on the fictional system. */
  async mitigate(input: { seat: number; component: string; action: Mitigation }) {
    return this.withGame((g) => engine.mitigate(g, this.scenarioFor(g), input.seat, input.component, input.action), { mutate: true });
  }

  /** Declare or change the severity. */
  async severity(input: { seat: number; severity: Severity }) {
    return this.withGame((g) => engine.declareSeverity(g, input.seat, input.severity), { mutate: true });
  }

  /** Page another team into the incident. */
  async escalate(input: { seat: number; team: Team }) {
    return this.withGame((g) => engine.escalate(g, input.seat, input.team), { mutate: true });
  }

  /** Post a status page update. */
  async statusUpdate(input: { seat: number; state: StatusState; impact: Impact }) {
    return this.withGame((g) => engine.updateStatusPage(g, input.seat, input.state, input.impact), { mutate: true });
  }

  /** Reveal the next shared hint. */
  async hint(input: { seat: number }) {
    return this.withGame((g) => engine.getHint(g, this.scenarioFor(g), input.seat), { mutate: true });
  }

  /** Check a diagnosis against the hidden answer. */
  async diagnose(input: { seat: number; component: string; category: FaultCategory; evidenceSteps: number[] }) {
    return this.withGame(
      (g) => engine.submitDiagnosis(g, this.scenarioFor(g), input.seat, input.component, input.category, input.evidenceSteps),
      { mutate: true },
    );
  }

  /** End the game for the team and reveal the answer. */
  async giveUp(input: { seat: number; key?: string }) {
    return this.withGame((g) => engine.giveUp(g, this.scenarioFor(g), input.seat, input.key), { mutate: true });
  }

  /** Read-only team view of the game. */
  async status() {
    return this.withGame((g, now) => engine.status(g, this.scenarioFor(g), now), { mutate: false });
  }

  /** Root cause, timeline, debrief and scores; only after the game has ended. */
  async postmortem() {
    return this.withGame((g) => engine.postmortem(g, this.scenarioFor(g)), { mutate: false });
  }

  /** The facilitator's view, including the answer. Requires the facilitator key. */
  async facilitatorView(input: { key: string }) {
    return this.withGame((g, now) => engine.facilitatorView(g, this.scenarioFor(g), input.key, now), { mutate: false });
  }

  /** A facilitator's curveball for the team. Requires the facilitator key. */
  async injectEvent(input: { key: string; event: GameEvent }) {
    return this.withGame((g) => engine.injectEvent(g, input.key, input.event), { mutate: true });
  }

  /**
   * When a game ends: aggregate counts to Analytics Engine (no game code, no IP, nothing a player
   * typed) and, for a game in a practice series, its result to the series.
   */
  private async recordOutcome(g: Game): Promise<void> {
    const scenario = this.scenarioFor(g);
    const diagnosis = scoreGame(g, scenario.public).total;
    const response = g.state === "solved" ? scoreResponse(g, scenario).total : 0;
    try {
      this.env.ANALYTICS?.writeDataPoint({
        blobs: [g.scenarioId, g.state],
        doubles: [g.steps.length, g.hintsUsed, g.attempts.length, diagnosis, g.seats.length, response, g.variant],
        indexes: [g.scenarioId],
      });
    } catch {
      // Analytics must never break a game.
    }
    if (g.seriesCode && this.env.SERIES_ROOM) {
      try {
        const series = this.env.SERIES_ROOM.get(this.env.SERIES_ROOM.idFromName(g.seriesCode));
        await series.recordResult({
          scenarioId: g.scenarioId,
          outcome: g.state,
          diagnosisScore: diagnosis,
          responseScore: response,
          steps: g.steps.length,
          parSteps: scenario.public.parSteps,
          hints: g.hintsUsed,
          attempts: g.attempts.length,
          players: g.seats.length,
          mitigated: g.mitigatedAtTurn !== undefined,
        });
      } catch {
        // A series that has ended or is unreachable must never break a game.
      }
    }
  }

  /** End time reached: delete the game, whatever state it is in. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
