/**
 * Scenario: "Pods keep restarting overnight" (intermediate).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s05: Scenario = {
  public: {
    id: "pods-restarting-overnight",
    version: 1,
    title: "Pods keep restarting overnight",
    difficulty: "intermediate",
    topics: ["recommendations", "restarts"],
    minutes: 20,
    alert:
      "PAGE (sev 3): recommend-svc containers restarted {{restarts}} times in the last 3 hours. Shop pages fall back to \"Popular now\" instead of personal picks while pods restart.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "shop-web", type: "service", role: "Shop pages" },
      { id: "recommend-svc", type: "service", role: "Personal product picks; 6 pods on Kubernetes" },
      { id: "feature-store", type: "cache", role: "Redis with per-user features" },
      { id: "catalog-db", type: "database", role: "Postgres for products" },
      { id: "model-refresh", type: "service", role: "Nightly job that retrains the recommendation model" },
    ],
    links: [
      ["edge-lb", "shop-web"],
      ["shop-web", "recommend-svc"],
      ["recommend-svc", "feature-store"],
      ["recommend-svc", "catalog-db"],
      ["model-refresh", "catalog-db"],
    ],
    variables: {
      restarts: { kind: "int", min: 38, max: 47 },
      version: { kind: "pick", values: ["4.2.0", "4.2.1"] },
      entries: { kind: "int", min: 1800000, max: 2400000, format: "comma" },
      kubelet: { kind: "int", min: 84, max: 88 },
    },
    signals: {
      "recommend-svc:events": {
        clue: "killed-at-limit",
        lines: [
          "{{t:-168}} pod recommend-svc-7f9c-2  container recommend  OOMKilled (exit 137)  restarting",
          "{{t:-141}} pod recommend-svc-7f9c-5  container recommend  OOMKilled (exit 137)  restarting",
          "{{t:-117}} pod recommend-svc-7f9c-2  container recommend  OOMKilled (exit 137)  restarting",
          "{{t:-30}} pod recommend-svc-7f9c-1  container recommend  OOMKilled (exit 137)  restarting",
          "{{t:-6}} pod recommend-svc-7f9c-4  Back-off restarting failed container",
        ],
      },
      "recommend-svc:metrics": {
        clue: "sawtooth-memory",
        lines: [
          "recommend-svc memory per pod, last 2 h (limit 2048 Mi)",
          "pod -2:  410 Mi -> 1 210 Mi -> 2 046 Mi -> restart -> 420 Mi -> 1 190 Mi",
          "pod -5:  980 Mi -> 1 760 Mi -> 2 041 Mi -> restart -> 430 Mi",
          "cpu 31% / 38%   requests/s 380 / 410",
          "memory climbs about 32 Mi per minute per pod, under steady traffic",
        ],
      },
      "recommend-svc:recent_deploys": {
        clue: "in-process-cache-added",
        lines: [
          "yesterday 17:42 recommend-svc v{{version}} rolled out to 6/6 pods",
          "  change: keep user features in memory to cut calls to feature-store by 80%",
        ],
      },
      "recommend-svc:config": {
        clue: "no-size-limit",
        lines: [
          "config for recommend-svc (changed yesterday by v{{version}})",
          "resources.limits.memory = 2048Mi",
          "local_feature_cache.enabled = true",
          "local_feature_cache.max_entries = 0   (0 means no limit)",
          "local_feature_cache.ttl_seconds = 0   (0 means never expire)",
        ],
      },
      "recommend-svc:processes": {
        lines: [
          "recommend-svc pod -3 (up 19 min)",
          "PID  CPU%  RSS       COMMAND",
          "1    34.0  1 402 Mi  java -Xmx1800m -jar recommend.jar",
          "in-memory feature entries: {{entries}}",
        ],
      },
      "recommend-svc:logs": {
        lines: [
          "{{t:-31}} recommend-svc WARN  GC pause 1.9 s (old generation 96% full)",
          "{{t:-30}} recommend-svc INFO  starting v{{version}}",
          "{{t:-29}} recommend-svc INFO  ready, serving",
        ],
      },
      "recommend-svc:disk": {
        lines: [
          "node pool-b-14 (runs 2 recommend-svc pods)",
          "/var/lib/kubelet  {{kubelet}}% used   (disk-pressure threshold 90%)",
          "warning raised 3 days ago; trend flat",
        ],
      },
      "model-refresh:recent_deploys": {
        distractor: true,
        lines: [
          "today 01:10 model-refresh image 2026.12.19 rolled out",
          "  change: retrained model with December data",
        ],
      },
      "model-refresh:logs": {
        distractor: true,
        lines: [
          "01:12:04 model-refresh INFO  training started",
          "01:48:51 model-refresh INFO  new model published, size 212 MB (previous 208 MB)",
        ],
      },
      "feature-store:metrics": {
        lines: [
          "feature-store metrics, last 2 h (avg / max)",
          "ops/s 3.1k / 19k   (falls after each recommend-svc restart, then rises)",
          "memory 41% / 41%",
          "hit rate 99.2%",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [4 * 60, 5 * 60 + 30],
  },
  answer: {
    component: "recommend-svc",
    category: "memory_leak_oom",
    spoilers: ["leak", "unbounded", "grows forever"],
    hints: [
      { text: "Find out why the containers stop. Kubernetes records the reason each time." },
      { text: "Memory rises steadily under steady traffic, then drops at each restart. What did the latest change start keeping in memory?" },
      { text: "Compare recommend-svc's memory limit with how big its new in-memory store is allowed to grow." },
    ],
    response: {
      severity: "sev3",
      impact: "minor",
      teams: ["application"],
      mitigations: {
        "recommend-svc:rollback_deploy": { effect: "resolves", text: "Rolled recommend-svc back to the previous release. Memory stays flat at about 700 MiB per pod and the restarts stop." },
        "recommend-svc:restart": { effect: "helps", text: "All pods restarted fresh. Personal picks return for about 30 minutes, then pods start being killed again." },
        "recommend-svc:add_capacity": { effect: "helps", text: "Raised the pod memory limit to 4 GiB. Pods now last about twice as long before being killed." },
        "model-refresh:rollback_deploy": { effect: "none", text: "Rolled model-refresh back to last week's image. recommend-svc pods keep restarting on the same schedule." },
      },
    },
    postmortem: {
      summary:
        "Yesterday's recommend-svc release started keeping user features in an in-process store with no size limit and no expiry. Each pod's memory grew by about 32 MiB a minute until it hit the 2 GiB container limit and Kubernetes killed it, so pods restarted roughly every 25-50 minutes all night.",
      timeline: [
        "Yesterday 17:42: recommend-svc release adds an in-memory feature store with no size limit",
        "Evening: daytime traffic fills memory fast; first kills go unnoticed in the dashboards",
        "Overnight: each pod is killed at the 2 GiB limit and restarts every 25-50 minutes",
        "01:10: model-refresh rolls out a new image (unrelated)",
        "T-0: restart-count page fires",
        "Fix: cap the store (max entries plus TTL), roll out, alert on restarts per hour and memory slope",
      ],
      contributingFactors: [
        "Load tests ran for 10 minutes, too short to show steady memory growth",
        "The kubelet disk warning had been flat for days and was unrelated",
        "The nightly model refresh changed at the same time and looked suspicious",
      ],
      idealPath: [
        { component: "recommend-svc", action: "events" },
        { component: "recommend-svc", action: "metrics" },
        { component: "recommend-svc", action: "recent_deploys" },
        { component: "recommend-svc", action: "config" },
      ],
    },
  },
};
