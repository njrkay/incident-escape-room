/**
 * Scenario catalogue.
 *
 * Each scenario is a fictional incident modelled on a common real-world failure mode (full disks,
 * bad config deploys, expired certificates, retry storms and so on). Each file has a `public` half
 * with the alert, the components and the signals players can find, and an `answer` half with the
 * root cause, hints and postmortem. See "Writing a scenario" in the README.
 */

import type { Scenario } from "../game/types";
import type { Difficulty, Pack } from "../game/taxonomy";
import { variantCount } from "../game/variants";
import { s01 } from "./s01-checkout-disk-full";
import { s02 } from "./s02-payments-after-lunch";
import { s03 } from "./s03-partner-orders";
import { s04 } from "./s04-slow-db-fine";
import { s05 } from "./s05-pods-restarting";
import { s06 } from "./s06-half-requests";
import { s07 } from "./s07-cache-flush";
import { s08 } from "./s08-logins-west";
import { s09 } from "./s09-emails-late";
import { s10 } from "./s10-blip-to-outage";
import { s11 } from "./s11-search-crawl";
import { s12 } from "./s12-shipping-quotes";
import { n01 } from "./n01-db-blocked";
import { n02 } from "./n02-uploads-hang";
import { n03 } from "./n03-outbound-peak";
import { n04 } from "./n04-region-unreachable";
import { c01 } from "./c01-zone-dark";
import { c02 } from "./c02-uploads-denied";
import { c03 } from "./c03-cant-scale";
import { k01 } from "./k01-evicted";
import { k02 } from "./k02-rollout-stuck";

/** Every playable scenario, in catalogue order. Ships with the Worker; add new ones here and the tests check each one. */
export const SCENARIOS: readonly Scenario[] = [
  // Applications
  s01, s02, s03, s04, s05, s11, s06, s07, s08, s09, s12, s10,
  // Networking
  n01, n04, n02, n03,
  // Cloud infrastructure
  c01, c02, c03,
  // Kubernetes
  k01, k02,
];

/** Look up a scenario by its public id. */
export function getScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.public.id === id);
}

export interface ScenarioSummary {
  id: string;
  title: string;
  difficulty: Difficulty;
  pack: Pack;
  topics: string[];
  minutes: number;
  /** How many different root causes this scenario can have; the seed picks one. */
  versions: number;
}

/** Public summaries for list_scenarios, optionally filtered. Never includes the answer. */
export function listScenarios(filter: { difficulty?: Difficulty; topic?: string; pack?: Pack } = {}): ScenarioSummary[] {
  const topic = filter.topic?.trim().toLowerCase();
  return SCENARIOS.filter((s) => !filter.difficulty || s.public.difficulty === filter.difficulty)
    .filter((s) => !filter.pack || (s.public.pack ?? "applications") === filter.pack)
    // A topic also matches the pack name, so "networking" or "kubernetes" works as a topic too.
    .filter((s) => !topic || s.public.topics.some((t) => t.includes(topic)) || (s.public.pack ?? "applications").includes(topic))
    .map((s) => {
      const { id, title, difficulty, topics, minutes } = s.public;
      return { id, title, difficulty, pack: s.public.pack ?? "applications", topics, minutes, versions: variantCount(s) };
    });
}
