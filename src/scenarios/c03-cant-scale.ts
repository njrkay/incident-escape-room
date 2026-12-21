/**
 * Scenario: "The sale starts and new servers never arrive" (advanced, cloud pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional, vendor-neutral system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const c03: Scenario = {
  public: {
    id: "sale-starts-servers-never-arrive",
    version: 1,
    title: "The sale starts and new servers never arrive",
    difficulty: "advanced",
    pack: "cloud",
    topics: ["sale", "latency"],
    minutes: 25,
    alert:
      "PAGE (sev 1): flash sale started {{mins}} minutes ago. Shop p99 latency {{p99}} s and rising; CPU on shop servers at 97%. Autoscaling is on, but the server count has not changed.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "shop-web", type: "cluster", role: "Shop web servers; autoscaling group, 12 to 60 servers" },
      { id: "autoscaler", type: "service", role: "Adds and removes servers based on CPU" },
      { id: "cloud-account", type: "identity", role: "Cloud account settings, limits and billing alerts" },
      { id: "shop-db", type: "database", role: "Managed Postgres for the shop" },
      { id: "batch-jobs", type: "cluster", role: "Overnight data jobs on large servers" },
    ],
    links: [
      ["edge-lb", "shop-web"],
      ["autoscaler", "shop-web"],
      ["autoscaler", "cloud-account"],
      ["shop-web", "shop-db"],
      ["batch-jobs", "shop-db"],
    ],
    variables: {
      mins: { kind: "int", min: 11, max: 11 },
      p99: { kind: "pick", values: ["4.2", "4.8", "5.1"] },
      vcpus: { kind: "int", min: 384, max: 392 },
    },
    signals: {
      "shop-web:metrics": {
        lines: [
          "shop-web metrics, last 30 min (avg / max)",
          "servers: 12 / 12   (desired: 40)",
          "cpu 94% / 99%",
          "requests/s 9,800 / 14,200",
        ],
      },
      "autoscaler:logs": {
        clue: "launch-failed",
        lines: [
          "{{t:-11}} autoscaler INFO  shop-web cpu 91% > target 60%: desired 12 -> 28",
          "{{t:-11}} autoscaler ERROR launch 16 servers failed: QuotaExceeded: vCPU limit for this region would be exceeded",
          "{{t:-6}} autoscaler INFO  shop-web desired 28 -> 40",
          "{{t:-6}} autoscaler ERROR launch 28 servers failed: QuotaExceeded: vCPU limit for this region would be exceeded",
        ],
      },
      "cloud-account:config": {
        clue: "vcpu-limit",
        lines: [
          "cloud account limits, this region",
          "vCPUs for on-demand servers: {{vcpus}} in use / 400 limit",
          "load balancers: 6 / 50",
          "public addresses: 9 / 20",
        ],
      },
      "cloud-account:events": {
        clue: "limit-raise-expired",
        lines: [
          "5 days ago: temporary vCPU limit increase (to 1,200) for last month's sale expired; limit back to 400",
          "2 days ago: batch-jobs moved to larger servers (now 288 vCPUs)",
        ],
      },
      "batch-jobs:metrics": {
        lines: [
          "batch-jobs metrics, last 30 min",
          "servers: 9 (32 vCPUs each), idle since 06:10",
          "cpu 2% / 4%",
        ],
      },
      "shop-db:metrics": {
        distractor: true,
        lines: [
          "shop-db metrics, last 15 min (avg / max)",
          "cpu 71% / 78%   (sale traffic)",
          "connections 310 / 340 (limit 1,000)",
          "query p99 14 ms",
        ],
      },
      "edge-lb:metrics": {
        lines: [
          "edge-lb metrics, last 15 min (avg / max)",
          "requests/s 9,800 / 14,200",
          "backend latency p99 {{p99}} s",
          "5xx 1.9%",
        ],
      },
    },
    parSteps: 5,
    alertWindow: [12 * 60, 12 * 60 + 20],
  },
  answer: {
    component: "cloud-account",
    category: "quota_exceeded",
    spoilers: ["hit the limit", "over the limit"],
    hints: [
      { text: "Autoscaling wants more servers but none arrive. Ask the autoscaler what happens when it tries." },
      { text: "The cloud refuses to start servers. What account-level setting caps how much you can run in a region?" },
      { text: "Compare the account's vCPU limit with what is running, and what changed in the last week." },
    ],
    postmortem: {
      summary:
        "The account's regional vCPU limit had been raised temporarily for last month's sale and quietly reverted to 400. Two days ago the batch jobs moved to bigger servers that sat idle but still counted against the limit. When the sale began, the autoscaler asked for 28 more shop servers and every launch was refused, so 12 servers took the whole sale and slowed to a crawl.",
      timeline: [
        "5 days ago: temporary vCPU limit increase expires",
        "2 days ago: batch-jobs moves to larger servers, using 288 vCPUs",
        "T-11 min: sale starts; autoscaler launches fail with QuotaExceeded",
        "T-0: latency page fires",
        "Fix: stop idle batch servers, request a permanent limit increase, alert when vCPU use passes 70% of the limit, check limits in the sale runbook",
      ],
      contributingFactors: [
        "Temporary limit increases expired without a reminder",
        "Idle batch servers held capacity all day",
        "Database CPU rose with the sale and looked like a suspect",
      ],
      idealPath: [
        { component: "shop-web", action: "metrics" },
        { component: "autoscaler", action: "logs" },
        { component: "cloud-account", action: "config" },
        { component: "cloud-account", action: "events" },
      ],
    },
    response: {
      severity: "sev1",
      impact: "major",
      teams: ["platform", "vendor_support"],
      mitigations: {
        "batch-jobs:scale_out": { effect: "worse", text: "Tried to add batch servers. Launches fail with the same error, and the request queues ahead of shop-web's." },
        "batch-jobs:restart": { effect: "none", text: "Restarted the batch servers. They still hold the same vCPUs." },
        "edge-lb:shed_load": { effect: "helps", text: "Queued 30% of new visitors in a waiting room. Latency for shoppers already in falls to 1.5 s." },
        "shop-web:add_capacity": { effect: "none", text: "Asked for bigger shop servers. The launch is refused for the same reason." },
        "batch-jobs:rollback_deploy": { effect: "resolves", text: "Rolled batch-jobs back to its previous small servers, started only at night. About 250 vCPUs free up, the autoscaler launches 28 shop servers, and latency is back under 400 ms within 6 minutes." },
      },
    },
  },
};
