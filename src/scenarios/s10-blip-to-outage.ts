/**
 * Scenario: "A small blip becomes a full outage" (capstone).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s10: Scenario = {
  public: {
    id: "small-blip-full-outage",
    version: 1,
    title: "A small blip becomes a full outage",
    difficulty: "capstone",
    topics: ["mobile", "outage"],
    minutes: 30,
    alert:
      "PAGE (sev 1): mobile app cart and checkout failing for {{mins}} minutes. inventory-db had a {{blip}}-second failover {{since}} minutes ago and has been healthy since.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "mobile-api", type: "service", role: "Backend for the mobile app" },
      { id: "cart-svc", type: "service", role: "Carts; checks stock for every item" },
      { id: "inventory-svc", type: "service", role: "Stock levels" },
      { id: "inventory-db", type: "database", role: "Postgres for stock, with a standby replica" },
      { id: "autoscaler", type: "service", role: "Adds and removes pods based on load" },
    ],
    links: [
      ["edge-lb", "mobile-api"],
      ["mobile-api", "cart-svc"],
      ["cart-svc", "inventory-svc"],
      ["inventory-svc", "inventory-db"],
      ["autoscaler", "inventory-svc"],
    ],
    variables: {
      mins: { kind: "int", min: 21, max: 23 },
      blip: { kind: "int", min: 17, max: 21 },
      since: { kind: "int", min: 24, max: 25 },
      load: { kind: "int", min: 14200, max: 15600, format: "comma" },
      ratio: { kind: "pick", values: ["4.7", "4.8", "4.9"] },
      version: { kind: "pick", values: ["9.3.0", "9.3.1"] },
    },
    signals: {
      "inventory-db:events": {
        lines: [
          "{{t:-25}} inventory-db: primary unreachable; replica promoted, failover complete in {{blip}} s",
          "{{t:-1}} inventory-db: healthy, replication to the new standby in sync",
        ],
      },
      "inventory-db:metrics": {
        lines: [
          "inventory-db metrics, last 30 min (avg / max)",
          "cpu 46% / 52%",
          "connections 400 / 400 (limit), all from inventory-svc",
          "query p99 9 ms / 14 ms",
        ],
      },
      "inventory-svc:metrics": {
        clue: "load-far-above-normal",
        lines: [
          "inventory-svc metrics, last 30 min (avg / max)",
          "requests/s {{load}}   (normal at this hour: about 1,050)",
          "timeouts 61%   cpu 97% / 99%",
          "pods 12 (scaled from 6), new pods not ready",
        ],
      },
      "inventory-svc:logs": {
        lines: [
          "{{t:-24}} inventory-svc WARN  request queue full (2,000), rejecting with 503",
          "{{t:-12}} inventory-svc WARN  request queue full (2,000), rejecting with 503",
          "{{t:-1}} inventory-svc WARN  request queue full (2,000), rejecting with 503",
        ],
      },
      "inventory-svc:dependencies": {
        lines: [
          "inventory-svc -> dependencies, last 15 min",
          "inventory-db       OK   p99 9 ms     errors 0.0%",
        ],
      },
      "cart-svc:metrics": {
        clue: "calls-multiplied",
        lines: [
          "cart-svc metrics, last 30 min (avg / max)",
          "incoming requests/s 1,020   (normal)",
          "calls to inventory-svc per incoming request: {{ratio}}   (normally 1.0)",
          "error rate 58%",
        ],
      },
      "cart-svc:logs": {
        clue: "immediate-repeats",
        lines: [
          "{{t:-2}} cart-svc WARN  request 7731: inventory-svc timed out after 300 ms; tried again at +0.3 s, +0.6 s, +0.9 s, +1.2 s, +1.5 s (no delay between tries)",
          "{{t:-2}} cart-svc ERROR request 7731: giving up after 6 attempts, inventory-svc unavailable",
          "{{t:-1}} cart-svc WARN  request 7790: inventory-svc timed out after 300 ms; tried again 5 times (no delay between tries)",
        ],
      },
      "cart-svc:config": {
        clue: "no-backoff-no-breaker",
        lines: [
          "config for cart-svc (no changes in 90 days)",
          "inventory.timeout_ms = 300",
          "inventory.retries = 5",
          "inventory.retry_delay_ms = 0",
          "inventory.circuit_breaker = disabled",
        ],
      },
      "mobile-api:config": {
        lines: [
          "config for mobile-api (no changes in 30 days)",
          "cart.timeout_ms = 2000",
          "cart.retries = 2, delay 200-800 ms with jitter",
        ],
      },
      "mobile-api:recent_deploys": {
        distractor: true,
        lines: [
          "{{t:-190}} mobile-api v{{version}} deployed to 8/8 pods",
          "  change: new cart screen layout",
        ],
      },
      "autoscaler:logs": {
        distractor: true,
        lines: [
          "{{t:-22}} autoscaler INFO  inventory-svc cpu 98%, scaling 6 -> 12 pods",
          "{{t:-17}} autoscaler WARN  inventory-svc new pods failing readiness (warming stock cache)",
          "{{t:-5}} autoscaler WARN  inventory-svc at max pods (12)",
        ],
      },
    },
    parSteps: 7,
  },
  answer: {
    component: "cart-svc",
    category: "retry_storm",
    spoilers: ["storm", "thundering"],
    hints: [
      { text: "The database recovered long ago, yet inventory-svc is still drowning. Where is all that extra traffic coming from?" },
      { text: "Compare how many calls cart-svc makes to inventory-svc for each request it receives, now and normally." },
      { text: "Read cart-svc's settings for calling inventory-svc: how many times it tries, how long it waits between tries, and what stops it." },
    ],
    response: {
      severity: "sev1",
      impact: "critical",
      teams: ["application"],
      mitigations: {
        "cart-svc:disable_feature": { effect: "resolves", text: "Turned off cart-svc's automatic repeats of failed stock checks. Calls to inventory-svc drop to normal; within 3 minutes inventory-svc recovers and carts work again." },
        "cart-svc:shed_load": { effect: "helps", text: "Rejected half of all cart requests early. inventory-svc load falls and about half of carts work." },
        "inventory-svc:scale_out": { effect: "worse", text: "New inventory-svc pods join cold and fail their first requests, which cart-svc repeats at once. Load per pod rises." },
        "inventory-db:failover": { effect: "worse", text: "inventory-db failed over again. The pause starts a fresh wave of repeated calls." },
        "cart-svc:restart": { effect: "none", text: "cart-svc restarted. Within a minute it is sending the same flood of calls." },
      },
    },
    postmortem: {
      summary:
        "A brief inventory-db failover (about 20 seconds) made inventory-svc slow for a moment. cart-svc then repeated every failed call up to 5 more times with no delay and no circuit breaker, multiplying the load on inventory-svc by about five. inventory-svc could never catch up, so it kept timing out, which caused even more repeats, long after the database had recovered. New pods could not help because they were still warming up.",
      timeline: [
        "T-190 min: mobile-api deploys a new cart screen (unrelated)",
        "T-25 min: inventory-db fails over in about 20 seconds",
        "T-24 min: inventory-svc slows; cart-svc starts repeating calls with no delay",
        "T-22 min: autoscaler doubles inventory-svc; new pods are not ready in time",
        "T-0: page fires; database healthy for over 20 minutes",
        "Fix: shed load (pause cart-svc repeats), then add exponential delay with jitter, a retry budget and a circuit breaker",
      ],
      contributingFactors: [
        "Retries with no delay turned a short slowdown into a lasting overload",
        "No circuit breaker or retry budget in cart-svc",
        "Autoscaling added pods that needed warm-up time under full load",
      ],
      idealPath: [
        { component: "inventory-db", action: "events" },
        { component: "inventory-svc", action: "metrics" },
        { component: "inventory-svc", action: "dependencies" },
        { component: "cart-svc", action: "metrics" },
        { component: "cart-svc", action: "config" },
        { component: "cart-svc", action: "logs" },
      ],
    },
  },
};
