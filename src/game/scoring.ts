/**
 * Scoring and debrief.
 *
 * The diagnosis score rewards what makes a good investigator: an efficient investigation (few steps
 * over par), independence (few hints), care (few wrong calls) and evidence (citing the clues that
 * prove the diagnosis). The response score rewards what makes a good incident responder: stopping
 * customer impact, setting the right severity, escalating to the right people and keeping the
 * status page honest. The debrief explains where the time went.
 */

import type { Game, Scenario, ScenarioPublic } from "./types";

// Diagnosis: 1000 - 25 per step over par - 100 per hint - 150 per miss + 100 for citing 2+ key clues
export const BASE_SCORE = 1000;
export const STEP_PENALTY = 25;
export const HINT_PENALTY = 100;
export const WRONG_PENALTY = 150;
export const EVIDENCE_BONUS = 100;

// Response: up to 250 points on top of a solved diagnosis
export const MITIGATION_RESOLVES = 100;
export const MITIGATION_HELPS = 50;
export const MITIGATION_WORSE_PENALTY = 50;
export const SEVERITY_BONUS = 50;
export const STATUS_BONUS = 50;
export const ESCALATION_BONUS = 50;

export interface ScoreBreakdown {
  base: number;
  extraSteps: number;
  stepPenalty: number;
  hintPenalty: number;
  wrongPenalty: number;
  evidenceBonus: number;
  /** Diagnosis score: only a solved game scores above zero. */
  total: number;
}

export interface ResponseBreakdown {
  mitigation: number;
  harmfulMitigations: number;
  severity: number;
  statusPage: number;
  escalation: number;
  total: number;
}

/** The distinct key clues found in the steps the team cited as evidence. */
export function citedClues(game: Game, evidenceSteps: number[]): Set<string> {
  const clues = new Set<string>();
  for (const n of evidenceSteps) {
    const step = game.steps.find((s) => s.n === n);
    if (step?.clue) clues.add(step.clue);
  }
  return clues;
}

/** Diagnosis score for a finished game. Only a solved game scores above zero. */
export function scoreGame(game: Game, scenario: ScenarioPublic): ScoreBreakdown {
  const extraSteps = Math.max(0, game.steps.length - scenario.parSteps);
  const wrong = game.attempts.filter((a) => a.result !== "correct").length;
  const correct = game.attempts.find((a) => a.result === "correct");
  const evidence = correct && citedClues(game, correct.evidenceSteps).size >= 2 ? 1 : 0;
  const parts = {
    base: BASE_SCORE,
    extraSteps,
    stepPenalty: STEP_PENALTY * extraSteps,
    hintPenalty: HINT_PENALTY * game.hintsUsed,
    wrongPenalty: WRONG_PENALTY * wrong,
    evidenceBonus: EVIDENCE_BONUS * evidence,
  };
  const raw = parts.base - parts.stepPenalty - parts.hintPenalty - parts.wrongPenalty + parts.evidenceBonus;
  const total = game.state === "solved" ? Math.max(0, raw) : 0;
  return { ...parts, total };
}

/** Response score: mitigation, severity, status page and escalation, judged against the scenario. */
export function scoreResponse(game: Game, scenario: Scenario): ResponseBreakdown {
  const expected = scenario.answer.response;
  const effects = game.mitigations.map((m) => m.effect);
  const mitigation = effects.includes("resolves") ? MITIGATION_RESOLVES : effects.includes("helps") ? MITIGATION_HELPS : 0;
  const harmfulMitigations = MITIGATION_WORSE_PENALTY * effects.filter((e) => e === "worse").length;
  const severities = game.commands.filter((c) => c.kind === "severity");
  const lastSeverity = severities[severities.length - 1]?.severity;
  const severity = lastSeverity === expected.severity ? SEVERITY_BONUS : 0;
  // The latest severity and status update count, and the first team paged, so trying every option earns nothing.
  const statuses = game.commands.filter((c) => c.kind === "status");
  const lastImpact = statuses[statuses.length - 1]?.impact;
  const statusPage = lastImpact === expected.impact ? STATUS_BONUS : 0;
  const firstTeam = game.commands.find((c) => c.kind === "escalate")?.team;
  const escalation = firstTeam && expected.teams.includes(firstTeam) ? ESCALATION_BONUS : 0;
  const total = Math.max(0, mitigation - harmfulMitigations + severity + statusPage + escalation);
  return { mitigation, harmfulMitigations, severity, statusPage, escalation, total };
}

/** A grade named after on-call roles, from Shadowing up to Incident commander. Based on the diagnosis score. */
export function grade(score: number): string {
  if (score >= 900) return "Incident commander";
  if (score >= 700) return "Senior on-call";
  if (score >= 500) return "On-call";
  return "Shadowing";
}

export interface Debrief {
  /** Step at which the team first found real evidence, or undefined if it never did. */
  firstClueStep?: number;
  /** Where the first clue sits on the ideal path (1-based). */
  idealFirstClueStep?: number;
  cluesFound: number;
  cluesTotal: number;
  /** Checks that hit a known red herring. */
  distractorSteps: number[];
  /** Checks that found no evidence and are not on the ideal path. */
  offPathSteps: number[];
  /** Ideal-path checks the team never ran. */
  missedIdealChecks: string[];
  /** Turn at which customer impact stopped, relative to the first diagnosis attempt. */
  mitigatedAtTurn?: number;
  firstAttemptTurn?: number;
  notes: string[];
}

/** Explain where the team's time went, compared with the ideal investigation. */
export function debrief(game: Game, scenario: Scenario): Debrief {
  const p = scenario.public;
  const ideal = scenario.answer.postmortem.idealPath;
  const onIdeal = (c: string, a: string) => ideal.some((x) => x.component === c && x.action === a);
  const allClues = new Set(Object.values(p.signals).map((s) => s.clue).filter((c): c is string => !!c));
  const found = new Set(game.steps.map((s) => s.clue).filter((c): c is string => !!c));
  const firstClueStep = game.steps.find((s) => s.clue)?.n;
  const idealIndex = ideal.findIndex((x) => p.signals[`${x.component}:${x.action}`]?.clue);
  const distractorSteps = game.steps.filter((s) => s.distractor).map((s) => s.n);
  const offPathSteps = game.steps.filter((s) => !s.clue && !s.distractor && !onIdeal(s.component, s.action)).map((s) => s.n);
  const missedIdealChecks = ideal
    .filter((x) => !game.steps.some((s) => s.component === x.component && s.action === x.action))
    .map((x) => `${x.component}: ${x.action}`);
  const firstAttemptTurn = game.attempts[0]?.turn;

  const notes: string[] = [];
  if (firstClueStep === undefined) notes.push("No check found key evidence. Start from the alert and follow the failing request.");
  else if (idealIndex >= 0 && firstClueStep > idealIndex + 1)
    notes.push(`The first key clue came at step ${firstClueStep}; the ideal path finds one at step ${idealIndex + 1}.`);
  else notes.push(`The first key clue came at step ${firstClueStep}, as early as the ideal path.`);
  if (distractorSteps.length) notes.push(`${distractorSteps.length} check(s) followed a red herring: step(s) ${distractorSteps.join(", ")}.`);
  if (offPathSteps.length) notes.push(`${offPathSteps.length} check(s) found nothing useful: step(s) ${offPathSteps.join(", ")}.`);
  notes.push(`Key clues found: ${found.size} of ${allClues.size}.`);
  if (game.mitigatedAtTurn !== undefined) {
    notes.push(
      firstAttemptTurn === undefined || game.mitigatedAtTurn < firstAttemptTurn
        ? "Customer impact was stopped before the diagnosis: good practice."
        : "Customer impact was stopped after the first diagnosis attempt. Mitigate first when a safe action exists.",
    );
  } else {
    notes.push("Customer impact was never mitigated. In a real incident, look for a safe rollback, failover or load shed early.");
  }
  if (game.mitigations.some((m) => m.effect === "worse")) notes.push("At least one mitigation made things worse. Check what an action will do before taking it.");
  if (!game.commands.some((c) => c.kind === "severity")) notes.push("No severity was declared.");
  if (!game.commands.some((c) => c.kind === "status")) notes.push("Customers got no status page update.");
  return {
    firstClueStep,
    idealFirstClueStep: idealIndex >= 0 ? idealIndex + 1 : undefined,
    cluesFound: found.size,
    cluesTotal: allClues.size,
    distractorSteps,
    offPathSteps,
    missedIdealChecks,
    mitigatedAtTurn: game.mitigatedAtTurn,
    firstAttemptTurn,
    notes,
  };
}
