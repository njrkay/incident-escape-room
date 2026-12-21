/**
 * Shared types. A Scenario has two halves: `public` (alert, components, signals) is all the
 * renderer and players ever see, while `answer` (root cause, hints, postmortem) stays on the
 * server and is revealed only when the game ends.
 */

import type { Action, ComponentType, Difficulty, FaultCategory, GameEvent, Impact, Mitigation, Pack, Severity, StatusState, Team } from "./taxonomy";

export interface Component {
  id: string;
  type: ComponentType;
  /** One line shown to the player, e.g. "Postgres primary for orders". */
  role: string;
}

/** A variable the seed fills in, referenced in templates as {{name}}. */
export type Variable =
  | { kind: "int"; min: number; max: number; format?: "comma" }
  | { kind: "pick"; values: string[] };

/**
 * Output for one component + action. Lines may use {{var}}, {{t:-N}} (HH:MM:SS, N minutes before the alert)
 * and {{tm:-N}} (HH:MM, for per-minute tables). Seconds increase line by line, so logs read in order.
 */
export interface Signal {
  lines: string[];
  /** Set when this output is real evidence of the fault. */
  clue?: string;
  /** Set when this output is a red herring: plausible-looking but unrelated. Used in the debrief. */
  distractor?: boolean;
}

export interface Hint {
  text: string;
}

export interface Postmortem {
  summary: string;
  timeline: string[];
  contributingFactors: string[];
  idealPath: { component: string; action: Action }[];
}

/** Data the output renderer may use. Signal clue ids are internal and never sent to players. */
export interface ScenarioPublic {
  id: string;
  version: number;
  title: string;
  difficulty: Difficulty;
  /** Which pack the scenario belongs to. Defaults to "applications". */
  pack?: Pack;
  topics: string[];
  minutes: number;
  alert: string;
  components: Component[];
  /** Directed links "from -> to" used by the dependencies action. */
  links: [string, string][];
  variables: Record<string, Variable>;
  signals: Record<string, Signal>;
  parSteps: number;
  /** Minutes past midnight [from, to] when the alert may fire, so times match the story. Default 09:00-17:59. */
  alertWindow?: [number, number];
}

/** What a mitigation does to the fictional system. The text is shown to players, so it must not name the fault. */
export interface MitigationEffect {
  effect: "resolves" | "helps" | "none" | "worse";
  text: string;
}

/** What a good incident response looks like for this scenario. Used for the response score. */
export interface ExpectedResponse {
  severity: Severity;
  impact: Impact;
  /** Teams it makes sense to escalate to. */
  teams: Team[];
  /** Keyed "component:mitigation". Anything not listed has no visible effect. */
  mitigations: Record<string, MitigationEffect>;
}

/** Hidden until the game ends. Kept in a separate object the renderer never receives. */
export interface ScenarioAnswer {
  component: string;
  category: FaultCategory;
  /** Other categories that also describe this fault fairly, accepted as correct. */
  alsoAccept?: FaultCategory[];
  /** Extra words that would give the answer away; leak tests check outputs never contain them. */
  spoilers: string[];
  hints: [Hint, Hint, Hint];
  postmortem: Postmortem;
  response: ExpectedResponse;
}

/**
 * A variant shares the scenario's title, alert and components but has a different root cause.
 * The seed picks the variant, so a solved scenario can be replayed with a different answer.
 */
export interface Variant {
  /** Signals added or replaced for this variant. */
  signals: Record<string, Signal>;
  /** Base signals that do not exist in this variant. */
  removeSignals?: string[];
  variables?: Record<string, Variable>;
  parSteps?: number;
  answer: ScenarioAnswer;
}

export interface Scenario {
  public: ScenarioPublic;
  answer: ScenarioAnswer;
  variants?: Variant[];
}

export type GameState = "active" | "solved" | "failed" | "gave_up";

export interface Step {
  n: number;
  /** Position in the team's overall timeline (checks, mitigations and command actions). */
  turn: number;
  seat: number;
  component: string;
  action: Action;
  clue?: string;
  distractor?: boolean;
}

export interface MitigationRecord {
  turn: number;
  seat: number;
  component: string;
  action: Mitigation;
  effect: MitigationEffect["effect"];
}

export interface CommandRecord {
  turn: number;
  seat: number;
  kind: "severity" | "escalate" | "status";
  severity?: Severity;
  team?: Team;
  state?: StatusState;
  impact?: Impact;
}

export interface EventRecord {
  turn: number;
  event: GameEvent;
  text: string;
  /** Shown to players in the next investigate reply once, then only in the status view. */
  announced: boolean;
}

export interface Attempt {
  turn: number;
  seat: number;
  component: string;
  category: FaultCategory;
  result: "correct" | "partial_component" | "partial_category" | "wrong";
  evidenceSteps: number[];
}

export interface Game {
  scenarioId: string;
  scenarioVersion: number;
  /** 0 is the base scenario; 1 and up are its variants. */
  variant: number;
  seed: number;
  createdAt: number;
  endsAt: number;
  maxPlayers: number;
  seats: number[];
  state: GameState;
  steps: Step[];
  /** Counter for the team timeline: every check, mitigation and command action takes one turn. */
  turn: number;
  mitigations: MitigationRecord[];
  /** Turn at which customer impact stopped, if a mitigation resolved it. */
  mitigatedAtTurn?: number;
  commands: CommandRecord[];
  events: EventRecord[];
  hintsUsed: number;
  attempts: Attempt[];
  score?: number;
  /** Present when someone started the game as a facilitator. Never shown to players. */
  facilitatorKey?: string;
  /** Present when the game belongs to a practice series. */
  seriesCode?: string;
  callWindowStart: number;
  callsInWindow: number;
}
