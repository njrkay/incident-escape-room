/**
 * Scenario variants. A variant keeps the scenario's title, alert and components but changes the
 * root cause and the signals that point to it, so a scenario can be replayed with a new answer.
 * The seed picks the variant, which keeps a seeded game fully repeatable.
 */

import type { Scenario } from "./types";

/** Number of playable versions of a scenario: the base plus its variants. */
export function variantCount(scenario: Scenario): number {
  return 1 + (scenario.variants?.length ?? 0);
}

/**
 * The variant a seed selects: 0 for the base scenario, 1 and up for variants. Simply the seed modulo
 * the number of versions, so documented seeds stay easy to reason about (seed 42 plays the base
 * version of a two-version scenario). Random seeds spread games evenly across versions.
 */
export function pickVariant(scenario: Scenario, seed: number): number {
  return seed % variantCount(scenario);
}

/** The scenario as played: base data with the chosen variant's signals, variables and answer applied. */
export function resolveScenario(scenario: Scenario, variant: number): Scenario {
  if (variant === 0) return scenario;
  const v = scenario.variants?.[variant - 1];
  if (!v) return scenario;
  const signals = { ...scenario.public.signals };
  for (const key of v.removeSignals ?? []) delete signals[key];
  Object.assign(signals, v.signals);
  return {
    public: {
      ...scenario.public,
      signals,
      variables: { ...scenario.public.variables, ...(v.variables ?? {}) },
      parSteps: v.parSteps ?? scenario.public.parSteps,
    },
    answer: v.answer,
  };
}

/** Every playable version of a scenario, for tests and the catalogue. */
export function allVersions(scenario: Scenario): Scenario[] {
  return Array.from({ length: variantCount(scenario) }, (_, i) => resolveScenario(scenario, i));
}
