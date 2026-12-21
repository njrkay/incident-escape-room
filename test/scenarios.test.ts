/**
 * Content checks run against every version of every scenario (base and variants) and 50 seeds:
 * well-formed data, no unfilled placeholders, logs in time order, deterministic output, no answer
 * leaks before the game ends (in outputs, topics, mitigation results and facilitator events),
 * outputs within the line budget, a sensible expected response, and solvable along the ideal path
 * within par.
 */

import { describe, expect, it } from "vitest";
import { SCENARIOS } from "../src/scenarios";
import { ACTIONS, ACTIONS_BY_TYPE, EVENTS, FAULT_LABELS, MITIGATIONS, MITIGATIONS_BY_TYPE, TEAMS } from "../src/game/taxonomy";
import { alertMinute, render, renderAlert, MAX_OUTPUT_LINES } from "../src/game/render";
import { allVersions, pickVariant } from "../src/game/variants";
import * as engine from "../src/game/engine";

const SEEDS = Array.from({ length: 50 }, (_, i) => i * 7919 + 3);

/** Every text a player can see before the game ends that does not depend on the scenario. */
function genericVisibleText(): string[] {
  const g = engine.createGame(SCENARIOS[0]!, { seed: 1, now: 0, facilitatorKey: "k".repeat(22) });
  const texts = EVENTS.map((e) => engine.injectEvent(g, "k".repeat(22), e).text);
  return texts;
}

for (const scenario of SCENARIOS) {
  allVersions(scenario).forEach((version, v) => {
    const p = version.public;
    const a = version.answer;
    const ids = p.components.map((c) => c.id);
    const label = v === 0 ? p.id : `${p.id} (variant ${v})`;

    describe(`scenario ${label}`, () => {
      it("is well formed", () => {
        expect(new Set(ids).size).toBe(ids.length);
        for (const [from, to] of p.links) {
          expect(ids).toContain(from);
          expect(ids).toContain(to);
        }
        for (const [key, signal] of Object.entries(p.signals)) {
          const [comp, action] = key.split(":") as [string, string];
          const c = p.components.find((x) => x.id === comp);
          expect(c, `signal ${key} names an unknown component`).toBeDefined();
          expect(ACTIONS as readonly string[]).toContain(action);
          expect(ACTIONS_BY_TYPE[c!.type] as readonly string[], `signal ${key} uses an action its component type cannot run`).toContain(action);
          expect(!!(signal.clue && signal.distractor), `signal ${key} cannot be both evidence and a red herring`).toBe(false);
        }
        expect(ids).toContain(a.component);
        expect(a.hints).toHaveLength(3);
        expect(a.postmortem.idealPath.length).toBeLessThanOrEqual(p.parSteps);
        const clues = new Set(Object.values(p.signals).map((s) => s.clue).filter(Boolean));
        expect(clues.size, "needs at least two clues").toBeGreaterThanOrEqual(2);
        const plain = Object.values(p.signals).filter((s) => !s.clue).length;
        expect(plain, "needs at least two red herrings or neutral signals").toBeGreaterThanOrEqual(2);
        expect(Object.values(p.signals).some((s) => s.distractor), "needs at least one tagged red herring for the debrief").toBe(true);
      });

      it("has a sensible expected response", () => {
        const r = a.response;
        expect(r.teams.length).toBeGreaterThan(0);
        for (const t of r.teams) expect(TEAMS as readonly string[]).toContain(t);
        for (const key of Object.keys(r.mitigations)) {
          const [comp, action] = key.split(":") as [string, string];
          const c = p.components.find((x) => x.id === comp);
          expect(c, `mitigation ${key} names an unknown component`).toBeDefined();
          expect(MITIGATIONS as readonly string[]).toContain(action);
          expect(MITIGATIONS_BY_TYPE[c!.type] as readonly string[], `mitigation ${key} is not allowed for a ${c!.type}`).toContain(action);
        }
        expect(Object.values(r.mitigations).some((m) => m.effect === "resolves"), "needs a mitigation that stops customer impact").toBe(true);
      });

      it("fills every placeholder for every seed", () => {
        for (const seed of SEEDS) {
          expect(renderAlert(p, seed)).not.toMatch(/\{\{/);
          for (const comp of ids) {
            for (const action of ACTIONS) {
              for (const line of render(p, seed, comp, action).lines) expect(line, `${comp}:${action}`).not.toMatch(/\{\{|\}\}/);
            }
          }
        }
      });

      it("prints log lines in time order and fires the alert inside its window", () => {
        const toSec = (t: string) => {
          const [h, m, sec] = t.split(":").map(Number) as [number, number, number?];
          return h * 3600 + m * 60 + (sec ?? 0);
        };
        for (const seed of SEEDS) {
          const at = alertMinute(p, seed);
          const [from, to] = p.alertWindow ?? [540, 1079];
          expect(at).toBeGreaterThanOrEqual(from);
          expect(at).toBeLessThanOrEqual(to);
          for (const comp of ids) {
            for (const action of ACTIONS) {
              const times = render(p, seed, comp, action)
                .lines.map((l) => /^(\d\d:\d\d(?::\d\d)?)\s/.exec(l)?.[1])
                .filter((t): t is string => !!t)
                .map(toSec);
              for (let i = 1; i < times.length; i++) expect(times[i]!, `${comp}:${action} seed ${seed}`).toBeGreaterThanOrEqual(times[i - 1]!);
            }
          }
        }
      });

      it("renders deterministically", () => {
        for (const seed of SEEDS.slice(0, 10)) {
          for (const comp of ids) {
            for (const action of ACTIONS) expect(render(p, seed, comp, action)).toEqual(render(p, seed, comp, action));
          }
        }
      });

      it("never leaks the answer before the game ends", () => {
        const banned = [a.category, a.category.replaceAll("_", " "), FAULT_LABELS[a.category], ...a.spoilers].map((s) => s.toLowerCase());
        const visible: string[] = [
          p.id.replaceAll("-", " "),
          p.title,
          ...p.topics,
          ...p.components.map((c) => c.role),
          ...Object.values(a.response.mitigations).map((m) => m.text),
          ...genericVisibleText(),
        ];
        for (const seed of SEEDS) {
          visible.push(renderAlert(p, seed));
          for (const comp of ids) for (const action of ACTIONS) visible.push(...render(p, seed, comp, action).lines);
        }
        const corpus = visible.join("\n").toLowerCase();
        for (const word of banned) expect(corpus, `visible text contains "${word}"`).not.toContain(word);
      });

      it("keeps every output within the token budget", () => {
        for (const comp of ids) {
          for (const action of ACTIONS) {
            const out = render(p, 1, comp, action).lines;
            expect(out.length).toBeLessThanOrEqual(MAX_OUTPUT_LINES);
            expect(out.join("\n").length).toBeLessThanOrEqual(6000);
          }
        }
      });

      it("is solvable within par along its ideal path, for every seed", () => {
        for (const seed of SEEDS) {
          const g = engine.createGame(scenario, { seed, now: 0 });
          g.variant = v;
          for (const step of a.postmortem.idealPath) {
            const r = engine.investigate(g, version, 1, step.component, step.action);
            expect(r.available).toBe(true);
          }
          const evidence = g.steps.filter((s) => s.clue).map((s) => s.n);
          expect(evidence.length).toBeGreaterThanOrEqual(2);
          const d = engine.submitDiagnosis(g, version, 1, a.component, a.category, evidence);
          expect(d.state).toBe("solved");
          expect(g.steps.length).toBeLessThanOrEqual(p.parSteps);
          expect(d.score?.evidenceBonus).toBe(100);
        }
      });
    });
  });
}

describe("catalogue", () => {
  it("covers every fault category at least once", () => {
    const used = new Set(SCENARIOS.flatMap((s) => allVersions(s).map((v) => v.answer.category)));
    expect([...used].sort()).toEqual(Object.keys(FAULT_LABELS).sort());
  });

  it("plays the documented reviewer game (checkout-errors-lunch-peak, seed 42) as the base version", () => {
    const s = SCENARIOS.find((x) => x.public.id === "checkout-errors-lunch-peak")!;
    expect(pickVariant(s, 42)).toBe(0);
  });

  it("has unique scenario ids", () => {
    const ids = SCENARIOS.map((s) => s.public.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
