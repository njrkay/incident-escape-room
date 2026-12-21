/**
 * Renders simulated tool outputs: logs, metrics, configs, deploys and so on.
 *
 * Rendering is deterministic: the same scenario, seed and check always give the same text, which
 * makes games repeatable for reviewers and teams. This module only ever sees the public half of a
 * scenario (ScenarioPublic), so it cannot leak the answer even by mistake.
 */

import type { ScenarioPublic, Signal } from "./types";
import { ACTIONS_BY_TYPE, type Action } from "./taxonomy";
import { hash32, mulberry32 } from "./rng";
import { baselineSignal } from "./baseline";

// Outputs stay short, like a terminal screen, and keep token use low.
export const MAX_OUTPUT_LINES = 40;

export interface RenderedOutput {
  lines: string[];
  clue?: string;
  distractor?: boolean;
  available: boolean;
}

/** Pick this game's names and numbers (versions, counts, hostnames) from the seed. */
export function resolveVariables(scenario: ScenarioPublic, seed: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of Object.keys(scenario.variables).sort()) {
    const v = scenario.variables[name]!;
    const rand = mulberry32(hash32(`${scenario.id}:${seed}:${name}`));
    if (v.kind === "int") {
      const n = v.min + Math.floor(rand() * (v.max - v.min + 1));
      out[name] = v.format === "comma" ? n.toLocaleString("en-US") : String(n);
    } else {
      out[name] = v.values[Math.floor(rand() * v.values.length)] ?? v.values[0] ?? "";
    }
  }
  return out;
}

/** The time of day the page fired, inside the scenario's story window (for example lunch peak). */
export function alertMinute(scenario: ScenarioPublic, seed: number): number {
  const [from, to] = scenario.alertWindow ?? [9 * 60, 17 * 60 + 59];
  const rand = mulberry32(hash32(`${scenario.id}:${seed}:alert`));
  return from + Math.floor(rand() * (to - from + 1));
}

function clock(minuteOfDay: number, second?: number): string {
  const m = ((minuteOfDay % 1440) + 1440) % 1440;
  const hh = String(Math.floor(m / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  return second === undefined ? `${hh}:${mm}` : `${hh}:${mm}:${String(second).padStart(2, "0")}`;
}

/**
 * Fill {{var}}, {{t:-N}} (HH:MM:SS) and {{tm:-N}} (HH:MM) placeholders in one output line. Unknown
 * placeholders stay visible so tests catch them. Seconds rise with the line index so logs stay in order.
 */
export function fill(line: string, vars: Record<string, string>, alertAt: number, lineSeed: number, lineIndex = 0): string {
  const rand = mulberry32(lineSeed);
  return line.replace(/\{\{\s*([a-zA-Z0-9_:+-]+)\s*\}\}/g, (whole, key: string) => {
    if (key.startsWith("t:") || key.startsWith("tm:")) {
      const withSeconds = key.startsWith("t:");
      const offset = Number(key.slice(withSeconds ? 2 : 3));
      if (Number.isNaN(offset)) return whole;
      if (!withSeconds) return clock(alertAt + offset);
      const second = Math.min(59, 2 + lineIndex * 8 + Math.floor(rand() * 6));
      return clock(alertAt + offset, second);
    }
    return vars[key] ?? whole;
  });
}

/** Whether an action makes sense for this component's type (a load balancer has no disk). */
export function isAvailable(scenario: ScenarioPublic, componentId: string, action: Action): boolean {
  const c = scenario.components.find((x) => x.id === componentId);
  if (!c) return false;
  return ACTIONS_BY_TYPE[c.type].includes(action);
}

/** The output of one check: the scenario's signal if it has one, otherwise healthy baseline output. Never sees the answer. */
export function render(scenario: ScenarioPublic, seed: number, componentId: string, action: Action): RenderedOutput {
  const component = scenario.components.find((x) => x.id === componentId);
  if (!component) return { lines: [], available: false };
  if (!isAvailable(scenario, componentId, action)) {
    return {
      available: false,
      lines: [`Not available: "${action}" does not apply to ${componentId} (${component.type.replace("_", " ")}).`],
    };
  }
  const signal: Signal = scenario.signals[`${componentId}:${action}`] ?? baselineSignal(scenario, component, action);
  const vars = resolveVariables(scenario, seed);
  const alertAt = alertMinute(scenario, seed);
  const lines = signal.lines
    .slice(0, MAX_OUTPUT_LINES)
    .map((line, i) => fill(line, vars, alertAt, hash32(`${scenario.id}:${seed}:${componentId}:${action}:${i}`), i));
  return { lines, clue: signal.clue, distractor: signal.distractor, available: true };
}

/** The pager alert text that opens the game. */
export function renderAlert(scenario: ScenarioPublic, seed: number): string {
  return fill(scenario.alert, resolveVariables(scenario, seed), alertMinute(scenario, seed), hash32(`${scenario.id}:${seed}:alert-text`));
}
