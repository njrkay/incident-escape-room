/**
 * Game rules, as pure functions over a Game record.
 *
 * No storage, clock or network here: callers pass the current time in, which keeps the rules easy
 * to test. The GameRoom Durable Object loads a game, calls these functions, and saves the result.
 * The rules mirror a real on-call shift: every check costs time (steps), asking for help costs
 * points (hints), a wrong call is expensive (attempts), and a good responder stops customer
 * impact, sets the severity, escalates and keeps customers informed.
 *
 * Every function here receives the scenario as played, with its variant already applied.
 */

import type { Attempt, Game, MitigationEffect, Scenario, Step } from "./types";
import { FAULT_LABELS, MITIGATIONS_BY_TYPE, type Action, type FaultCategory, type GameEvent, type Impact, type Mitigation, type Severity, type StatusState, type Team } from "./taxonomy";
import { alertMinute, render, renderAlert } from "./render";
import { debrief, grade, scoreGame, scoreResponse, type ScoreBreakdown } from "./scoring";
import { pickVariant } from "./variants";

// Game limits. Lifetime bounds how long any game data exists; the call budget stops runaway loops.
export const MIN_LIFETIME_HOURS = 1;
export const MAX_LIFETIME_HOURS = 168;
export const DEFAULT_LIFETIME_HOURS = 24;
export const MAX_PLAYERS = 6;
export const MAX_HINTS = 3;
export const MAX_ATTEMPTS = 3;
export const MAX_MITIGATIONS = 5;
export const MAX_COMMANDS = 20;
export const MAX_EVENTS = 10;
export const CALLS_PER_HOUR = 300;
const HOUR = 3_600_000;

/** A rule violation with a stable code and a message written for the player. */
export class GameError extends Error {
  constructor(
    readonly code:
      | "unknown_game"
      | "game_over"
      | "game_active"
      | "bad_seat"
      | "seats_full"
      | "unknown_component"
      | "bad_evidence"
      | "no_hints_left"
      | "limit_reached"
      | "not_allowed"
      | "rate_limited",
    message: string,
  ) {
    super(message);
  }
}

/** Clamp an optional numeric option into range, rounding it, or use the default. */
export function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * A new game: no steps, all hints and attempts available, and an end time. Seat 1 goes to the
 * person who started it, unless they started it as a facilitator, who watches and does not play.
 * `scenario` is the base scenario; the seed picks which variant is played.
 */
export function createGame(
  scenario: Scenario,
  opts: { seed: number; now: number; maxPlayers?: number; lifetimeHours?: number; facilitatorKey?: string; seriesCode?: string },
): Game {
  const hours = clamp(opts.lifetimeHours, MIN_LIFETIME_HOURS, MAX_LIFETIME_HOURS, DEFAULT_LIFETIME_HOURS);
  return {
    scenarioId: scenario.public.id,
    scenarioVersion: scenario.public.version,
    variant: pickVariant(scenario, opts.seed),
    seed: opts.seed,
    createdAt: opts.now,
    endsAt: opts.now + hours * HOUR,
    maxPlayers: clamp(opts.maxPlayers, 1, MAX_PLAYERS, 1),
    seats: opts.facilitatorKey ? [] : [1],
    state: "active",
    steps: [],
    turn: 0,
    mitigations: [],
    commands: [],
    events: [],
    hintsUsed: 0,
    attempts: [],
    callWindowStart: opts.now,
    callsInWindow: 0,
    ...(opts.facilitatorKey ? { facilitatorKey: opts.facilitatorKey } : {}),
    ...(opts.seriesCode ? { seriesCode: opts.seriesCode } : {}),
  };
}

/** Count a call against the per-game budget (300 per hour, shared by the team). */
export function countCall(game: Game, now: number): void {
  if (now - game.callWindowStart >= HOUR) {
    game.callWindowStart = now;
    game.callsInWindow = 0;
  }
  if (game.callsInWindow >= CALLS_PER_HOUR) {
    const waitMin = Math.ceil((game.callWindowStart + HOUR - now) / 60_000);
    throw new GameError("rate_limited", `This game has used its ${CALLS_PER_HOUR} calls for this hour. Try again in about ${waitMin} minutes.`);
  }
  game.callsInWindow++;
}

/** Games past their end time behave as deleted, even if the alarm has not fired yet. */
export function assertNotExpired(game: Game, now: number): void {
  if (now >= game.endsAt) throw new GameError("unknown_game", "This game has reached its end time and is being deleted. Start a new incident.");
}

function assertActive(game: Game): void {
  if (game.state !== "active") {
    throw new GameError("game_over", `This game is over (${game.state.replace("_", " ")}). Read the postmortem with get_postmortem, or start a new incident.`);
  }
}

function assertSeat(game: Game, seat: number): void {
  if (!game.seats.includes(seat)) {
    const inUse = game.seats.length ? `Seats in use: ${game.seats.join(", ")}.` : "No one has joined yet: players take a seat with join_incident.";
    throw new GameError("bad_seat", `Seat ${seat} is not in this game. ${inUse}`);
  }
}

function assertComponent(scenario: Scenario, componentId: string): void {
  if (!scenario.public.components.some((c) => c.id === componentId)) {
    throw new GameError(
      "unknown_component",
      `Unknown component "${componentId}". Components are: ${scenario.public.components.map((c) => c.id).join(", ")}.`,
    );
  }
}

/** Compare two secrets in constant time, so response timing cannot reveal a facilitator key. */
function sameSecret(a: string | undefined, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function assertFacilitator(game: Game, key: string): void {
  if (!sameSecret(game.facilitatorKey, key)) {
    throw new GameError("not_allowed", "That facilitator key does not match this game. Only the person who started a facilitated game has it.");
  }
}

/** Seat the next teammate. No names: players are known only by seat number. */
export function joinGame(game: Game): number {
  assertActive(game);
  if (game.seats.length >= game.maxPlayers) {
    throw new GameError("seats_full", `This game is full (${game.maxPlayers} of ${game.maxPlayers} seats taken).`);
  }
  const seat = (game.seats[game.seats.length - 1] ?? 0) + 1;
  game.seats.push(seat);
  return seat;
}

/** Facilitator events not yet shown to the team; marks them as shown. */
function takeNewEvents(game: Game): string[] {
  const fresh = game.events.filter((e) => !e.announced);
  for (const e of fresh) e.announced = true;
  return fresh.map((e) => e.text);
}

export interface InvestigateResult {
  step: number;
  seat: number;
  component: string;
  action: Action;
  lines: string[];
  available: boolean;
  repeatOf?: { step: number; seat: number };
  /** Facilitator events announced with this reply. */
  events: string[];
  /** True once customer impact has been mitigated. */
  mitigated: boolean;
}

/**
 * Run one investigation step. A new check costs one step; repeating a check the team already ran
 * is free, and a check that does not apply to that kind of component (a DNS server has no disk)
 * returns a short note and costs nothing.
 */
export function investigate(game: Game, scenario: Scenario, seat: number, componentId: string, action: Action): InvestigateResult {
  assertActive(game);
  assertSeat(game, seat);
  assertComponent(scenario, componentId);
  const out = render(scenario.public, game.seed, componentId, action);
  const base = { seat, component: componentId, action, lines: out.lines, available: out.available, mitigated: game.mitigatedAtTurn !== undefined };
  const earlier = game.steps.find((s) => s.component === componentId && s.action === action);
  if (earlier) return { ...base, step: earlier.n, repeatOf: { step: earlier.n, seat: earlier.seat }, events: takeNewEvents(game) };
  // Not-applicable checks cost nothing and are not recorded.
  if (!out.available) return { ...base, step: 0, events: takeNewEvents(game) };
  game.turn++;
  const step: Step = {
    n: game.steps.length + 1,
    turn: game.turn,
    seat,
    component: componentId,
    action,
    ...(out.clue ? { clue: out.clue } : {}),
    ...(out.distractor ? { distractor: true } : {}),
  };
  game.steps.push(step);
  return { ...base, step: step.n, events: takeNewEvents(game) };
}

/** Next shared hint, from vague to specific, each costing points. */
export function getHint(game: Game, scenario: Scenario, seat: number): { number: number; text: string; cost: number } {
  assertActive(game);
  assertSeat(game, seat);
  if (game.hintsUsed >= MAX_HINTS) throw new GameError("no_hints_left", "All 3 hints for this game have been used.");
  const hint = scenario.answer.hints[game.hintsUsed];
  game.hintsUsed++;
  return { number: game.hintsUsed, text: hint?.text ?? "", cost: 100 };
}

const NO_EFFECT: Record<Mitigation, string> = {
  rollback_deploy: "Rolled back to the previous version. After 5 minutes the alert's numbers have not changed.",
  restart: "Restarted. It came back healthy, but after 5 minutes the alert's numbers have not changed.",
  scale_out: "Added replicas. They are healthy, but after 5 minutes the alert's numbers have not changed.",
  add_capacity: "Added capacity. After 5 minutes the alert's numbers have not changed.",
  failover: "Failed over to the standby. After 5 minutes the alert's numbers have not changed.",
  flush_cache: "Cache flushed. After 5 minutes the alert's numbers have not changed.",
  disable_feature: "Turned off the newest feature flag. After 5 minutes the alert's numbers have not changed.",
  shed_load: "Shed 20% of non-essential traffic. After 5 minutes the alert's numbers have not changed.",
  rotate_credentials: "Rotated credentials and secrets. After 5 minutes the alert's numbers have not changed.",
};

export interface MitigationResult {
  turn: number;
  component: string;
  action: Mitigation;
  effect: MitigationEffect["effect"] | "not_applicable" | "repeat";
  text: string;
  mitigated: boolean;
  mitigationsLeft: number;
}

/**
 * Take a mitigation action on one component of the fictional system. The scenario decides whether
 * it stops customer impact, helps a little, does nothing or makes things worse. Mitigations do not
 * count as investigation steps, but each takes a turn and a game allows five.
 */
export function mitigate(game: Game, scenario: Scenario, seat: number, componentId: string, action: Mitigation): MitigationResult {
  assertActive(game);
  assertSeat(game, seat);
  assertComponent(scenario, componentId);
  const component = scenario.public.components.find((c) => c.id === componentId)!;
  const left = () => MAX_MITIGATIONS - game.mitigations.length;
  const mitigated = () => game.mitigatedAtTurn !== undefined;
  if (!MITIGATIONS_BY_TYPE[component.type].includes(action)) {
    return {
      turn: game.turn, component: componentId, action, effect: "not_applicable", mitigated: mitigated(), mitigationsLeft: left(),
      text: `Not available: "${action}" does not apply to ${componentId} (${component.type.replace("_", " ")}). Nothing changed and no turn was used.`,
    };
  }
  const earlier = game.mitigations.find((m) => m.component === componentId && m.action === action);
  if (earlier) {
    return {
      turn: earlier.turn, component: componentId, action, effect: "repeat", mitigated: mitigated(), mitigationsLeft: left(),
      text: `Already done at turn ${earlier.turn}. Doing it again changes nothing.`,
    };
  }
  if (game.mitigations.length >= MAX_MITIGATIONS) {
    throw new GameError("limit_reached", `This game allows ${MAX_MITIGATIONS} mitigations and all have been used.`);
  }
  const outcome = scenario.answer.response.mitigations[`${componentId}:${action}`] ?? { effect: "none", text: NO_EFFECT[action] };
  game.turn++;
  game.mitigations.push({ turn: game.turn, seat, component: componentId, action, effect: outcome.effect });
  if (outcome.effect === "resolves" && game.mitigatedAtTurn === undefined) game.mitigatedAtTurn = game.turn;
  return { turn: game.turn, component: componentId, action, effect: outcome.effect, text: outcome.text, mitigated: mitigated(), mitigationsLeft: left() };
}

function assertCommandRoom(game: Game): void {
  if (game.commands.length >= MAX_COMMANDS) {
    throw new GameError("limit_reached", `This game allows ${MAX_COMMANDS} severity, escalation and status page actions, and all have been used.`);
  }
}

/** Declare or change the incident's severity. Recorded for the response score. */
export function declareSeverity(game: Game, seat: number, severity: Severity): { turn: number; text: string } {
  assertActive(game);
  assertSeat(game, seat);
  assertCommandRoom(game);
  game.turn++;
  game.commands.push({ turn: game.turn, seat, kind: "severity", severity });
  return { turn: game.turn, text: `Severity set to ${severity.toUpperCase()} at turn ${game.turn}. The incident channel and on-call schedule are updated.` };
}

const TEAM_NAMES: Record<Team, string> = {
  database: "database",
  network: "network",
  platform: "platform and infrastructure",
  application: "application owners'",
  security: "security",
  vendor_support: "vendor support",
};

/** Page another team into the incident. The reply never says whether it was the right team. */
export function escalate(game: Game, seat: number, team: Team): { turn: number; text: string } {
  assertActive(game);
  assertSeat(game, seat);
  assertCommandRoom(game);
  game.turn++;
  game.commands.push({ turn: game.turn, seat, kind: "escalate", team });
  return {
    turn: game.turn,
    text: `The ${TEAM_NAMES[team]} on-call acknowledged the page at turn ${game.turn} and is joining the incident channel. They will look at whatever you ask them to.`,
  };
}

/** Post a customer-facing status page update: a state and an impact level from fixed lists. */
export function updateStatusPage(game: Game, seat: number, state: StatusState, impact: Impact): { turn: number; text: string } {
  assertActive(game);
  assertSeat(game, seat);
  assertCommandRoom(game);
  game.turn++;
  game.commands.push({ turn: game.turn, seat, kind: "status", state, impact });
  return { turn: game.turn, text: `Status page updated at turn ${game.turn}: ${state}, ${impact} impact. Customers and support can see it now.` };
}

export interface DiagnosisResult {
  result: Attempt["result"];
  attemptsLeft: number;
  state: Game["state"];
  score?: ScoreBreakdown;
  grade?: string;
}

/**
 * Compare a diagnosis with the hidden answer. Right component and cause solves the game; a partly
 * correct answer says which half was right but still counts as a miss. The third miss ends the game.
 */
export function submitDiagnosis(
  game: Game,
  scenario: Scenario,
  seat: number,
  componentId: string,
  category: FaultCategory,
  evidenceSteps: number[],
): DiagnosisResult {
  assertActive(game);
  assertSeat(game, seat);
  assertComponent(scenario, componentId);
  const badStep = evidenceSteps.find((n) => !game.steps.some((s) => s.n === n));
  if (badStep !== undefined) {
    throw new GameError(
      "bad_evidence",
      game.steps.length === 0
        ? `Step ${badStep} does not exist: no checks have been run yet. Run investigate first, then cite its step numbers.`
        : `Step ${badStep} does not exist. Steps so far: 1 to ${game.steps.length}.`,
    );
  }
  const rightComponent = componentId === scenario.answer.component;
  // Some faults fit more than one category (a bad firewall change is also a bad config change); those count too.
  const rightCategory = category === scenario.answer.category || (scenario.answer.alsoAccept ?? []).includes(category);
  const result: Attempt["result"] =
    rightComponent && rightCategory ? "correct" : rightComponent ? "partial_component" : rightCategory ? "partial_category" : "wrong";
  game.turn++;
  game.attempts.push({ turn: game.turn, seat, component: componentId, category, result, evidenceSteps: [...new Set(evidenceSteps)] });
  if (result === "correct") game.state = "solved";
  else if (game.attempts.length >= MAX_ATTEMPTS) game.state = "failed";
  const attemptsLeft = game.state === "active" ? MAX_ATTEMPTS - game.attempts.length : 0;
  if (game.state === "active") return { result, attemptsLeft, state: game.state };
  const score = scoreGame(game, scenario.public);
  game.score = score.total + (game.state === "solved" ? scoreResponse(game, scenario).total : 0);
  return { result, attemptsLeft, state: game.state, score, grade: grade(score.total) };
}

/** End the game with no score and reveal the root cause. A facilitator may do it with the key instead of a seat. */
export function giveUp(game: Game, scenario: Scenario, seat: number, key?: string) {
  assertActive(game);
  if (key !== undefined) assertFacilitator(game, key);
  else assertSeat(game, seat);
  game.state = "gave_up";
  game.score = 0;
  return revealAnswer(scenario);
}

/** The root cause text. Only called once a game has ended, or for the facilitator. */
export function revealAnswer(scenario: Scenario) {
  return {
    component: scenario.answer.component,
    category: scenario.answer.category,
    label: FAULT_LABELS[scenario.answer.category],
    summary: scenario.answer.postmortem.summary,
  };
}

const EVENT_TEXT: Record<GameEvent, string> = {
  second_page: "PAGE (sev 3): customer support tickets about this problem are up fourfold in the last 30 minutes.",
  stakeholder_asks_for_update: 'Message from the head of customer support: "Customers keep asking what is going on. Can you post a status update with an ETA?"',
  severity_upgrade: "The incident manager on duty says impact is growing and asks the team to re-check the severity.",
  misleading_tip: 'A colleague from another team writes: "We saw a short network blip on our side about an hour ago. Could that be it?"',
  teammate_pulled_away: "Your most experienced teammate has been pulled into another incident for the next 30 minutes. Carry on without them.",
};

/** A facilitator's curveball. The team sees it in its next investigate reply and in the status view. */
export function injectEvent(game: Game, key: string, event: GameEvent): { turn: number; text: string } {
  assertFacilitator(game, key);
  assertActive(game);
  if (game.events.length >= MAX_EVENTS) throw new GameError("limit_reached", `This game allows ${MAX_EVENTS} injected events and all have been used.`);
  const text = EVENT_TEXT[event];
  game.events.push({ turn: game.turn, event, text, announced: false });
  return { turn: game.turn, text };
}

export type TimelineKind = "check" | "mitigation" | "severity" | "escalate" | "status" | "diagnosis";

/** The team's actions in order. Diagnosis attempts show only the component until the game ends. */
function timeline(game: Game) {
  const over = game.state !== "active";
  type Item = { turn: number; seat: number; kind: TimelineKind; text: string; component?: string };
  const items: Item[] = [
    ...game.steps.map((s): Item => ({ turn: s.turn, seat: s.seat, kind: "check", component: s.component, text: `step ${s.n}: ${s.component} ${s.action}` })),
    ...game.mitigations.map((m): Item => ({ turn: m.turn, seat: m.seat, kind: "mitigation", component: m.component, text: `mitigation: ${m.action} on ${m.component}` })),
    ...game.commands.map((c): Item => ({
      turn: c.turn,
      seat: c.seat,
      kind: c.kind,
      text: c.kind === "severity" ? `severity ${c.severity}` : c.kind === "escalate" ? `escalated to ${c.team}` : `status page: ${c.state}, ${c.impact} impact`,
    })),
    ...game.attempts.map((a): Item => ({
      turn: a.turn,
      seat: a.seat,
      kind: "diagnosis",
      component: a.component,
      text: over ? `diagnosis attempt: ${a.component} / ${a.category} (${RESULT_TEXT[a.result]})` : `diagnosis attempt: ${a.component} / ${a.category} (${a.result === "correct" ? "correct" : "missed"})`,
    })),
  ];
  return items.sort((x, y) => x.turn - y.turn);
}

const clockTime = (minuteOfDay: number) =>
  `${String(Math.floor(minuteOfDay / 60) % 24).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`;

/** Team status: alert, steps with who ran them, response actions, hints and attempts left, time left. */
export function status(game: Game, scenario: Scenario, now: number) {
  const severities = game.commands.filter((c) => c.kind === "severity");
  const statuses = game.commands.filter((c) => c.kind === "status");
  return {
    scenario: { id: scenario.public.id, title: scenario.public.title, difficulty: scenario.public.difficulty },
    state: game.state,
    alert: renderAlert(scenario.public, game.seed),
    alertAt: clockTime(alertMinute(scenario.public, game.seed)),
    components: scenario.public.components,
    links: scenario.public.links,
    facilitated: game.facilitatorKey !== undefined,
    seats: game.seats.length,
    maxPlayers: game.maxPlayers,
    steps: game.steps.map(({ n, turn, seat, component, action }) => ({ n, turn, seat, component, action })),
    timeline: timeline(game),
    impactMitigated: game.mitigatedAtTurn !== undefined,
    severity: severities[severities.length - 1]?.severity,
    statusPage: statuses.length ? { state: statuses[statuses.length - 1]!.state, impact: statuses[statuses.length - 1]!.impact } : undefined,
    events: game.events.map((e) => e.text),
    hintsUsed: game.hintsUsed,
    hintsLeft: MAX_HINTS - game.hintsUsed,
    attemptsLeft: game.state === "active" ? MAX_ATTEMPTS - game.attempts.length : 0,
    mitigationsLeft: MAX_MITIGATIONS - game.mitigations.length,
    parSteps: scenario.public.parSteps,
    minutesLeft: Math.max(0, Math.ceil((game.endsAt - now) / 60_000)),
    endsAt: new Date(game.endsAt).toISOString(),
    score: game.state === "active" ? undefined : game.score,
  };
}

/**
 * The facilitator's view of a running game: the answer, the hints, which checks found evidence or
 * hit a red herring, and how far the team is from the ideal path. Requires the facilitator key.
 */
export function facilitatorView(game: Game, scenario: Scenario, key: string, now: number) {
  assertFacilitator(game, key);
  const ideal = scenario.answer.postmortem.idealPath;
  return {
    status: status(game, scenario, now),
    answer: revealAnswer(scenario),
    hints: scenario.answer.hints.map((h, i) => ({ number: i + 1, used: i < game.hintsUsed, text: h.text })),
    idealPath: ideal.map((p) => ({ check: `${p.component}: ${p.action}`, done: game.steps.some((s) => s.component === p.component && s.action === p.action) })),
    steps: game.steps.map((s) => ({ n: s.n, seat: s.seat, check: `${s.component}: ${s.action}`, finding: s.clue ? "key evidence" : s.distractor ? "red herring" : "nothing useful" })),
    attempts: game.attempts.map((a) => ({ seat: a.seat, diagnosis: `${a.component} / ${FAULT_LABELS[a.category]}`, result: RESULT_TEXT[a.result] })),
    expectedResponse: {
      severity: scenario.answer.response.severity,
      impact: scenario.answer.response.impact,
      teams: scenario.answer.response.teams,
      mitigationsThatWork: Object.entries(scenario.answer.response.mitigations)
        .filter(([, m]) => m.effect === "resolves" || m.effect === "helps")
        .map(([k, m]) => `${k.replace(":", ": ")} (${m.effect})`),
    },
    events: game.events.map((e) => ({ turn: e.turn, event: e.event })),
  };
}

/** The blameless postmortem, available only after the game ends. */
export function postmortem(game: Game, scenario: Scenario) {
  if (game.state === "active") {
    throw new GameError("game_active", "The postmortem opens when the game ends: a correct diagnosis, the third wrong attempt, or giving up.");
  }
  const score = scoreGame(game, scenario.public);
  const response = scoreResponse(game, scenario);
  const pm = scenario.answer.postmortem;
  return {
    outcome: game.state,
    scenario: { id: scenario.public.id, title: scenario.public.title, difficulty: scenario.public.difficulty },
    rootCause: revealAnswer(scenario),
    timeline: pm.timeline,
    contributingFactors: pm.contributingFactors,
    idealPath: pm.idealPath.map((p, i) => `${i + 1}. ${p.component}: ${p.action}`),
    yourSteps: game.steps.map(
      (s) => `${s.n}. Player ${s.seat}: ${s.component} ${s.action}${s.clue ? " (key evidence)" : s.distractor ? " (red herring)" : ""}`,
    ),
    response: timeline(game)
      .filter((t) => !t.text.startsWith("step "))
      .map((t) => `turn ${t.turn}, Player ${t.seat}: ${t.text}`),
    attempts: game.attempts.map((a, i) => `${i + 1}. Player ${a.seat}: ${a.component} / ${FAULT_LABELS[a.category]} -> ${RESULT_TEXT[a.result]}`),
    expectedResponse: {
      severity: scenario.answer.response.severity,
      impact: scenario.answer.response.impact,
      teams: scenario.answer.response.teams,
      mitigationsThatWork: Object.entries(scenario.answer.response.mitigations)
        .filter(([, m]) => m.effect === "resolves" || m.effect === "helps")
        .map(([k, m]) => `${k.replace(":", ": ")} (${m.effect})`),
    },
    debrief: debrief(game, scenario),
    score,
    responseScore: game.state === "solved" ? response : { ...response, total: 0 },
    totalScore: game.score ?? 0,
    grade: grade(score.total),
  };
}

const RESULT_TEXT: Record<Attempt["result"], string> = {
  correct: "correct",
  partial_component: "right component, wrong cause",
  partial_category: "right cause, wrong component",
  wrong: "wrong",
};
