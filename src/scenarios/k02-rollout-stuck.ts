/**
 * Scenario: "A rollout halves capacity and never finishes" (advanced, Kubernetes pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional, vendor-neutral system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const k02: Scenario = {
  public: {
    id: "rollout-halves-capacity",
    version: 1,
    title: "A rollout halves capacity and never finishes",
    difficulty: "advanced",
    pack: "kubernetes",
    topics: ["kubernetes", "latency"],
    minutes: 25,
    alert:
      "PAGE (sev 2): checkout p99 {{p99}} s for 12 minutes and some 503s. A checkout-svc rollout started {{mins}} minutes ago and is still in progress.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Ingress load balancer" },
      { id: "checkout-svc", type: "service", role: "Checkout API; deployment with 10 replicas" },
      { id: "k8s-control", type: "cluster", role: "Cluster control plane: deployments, rollouts, scheduling" },
      { id: "payments-svc", type: "service", role: "Payments" },
      { id: "checkout-db", type: "database", role: "Postgres for checkout" },
    ],
    links: [
      ["edge-lb", "checkout-svc"],
      ["k8s-control", "checkout-svc"],
      ["checkout-svc", "payments-svc"],
      ["checkout-svc", "checkout-db"],
    ],
    variables: {
      p99: { kind: "pick", values: ["2.9", "3.4", "3.8"] },
      mins: { kind: "int", min: 27, max: 27 },
      version: { kind: "pick", values: ["5.12.0", "5.12.1"] },
    },
    signals: {
      "checkout-svc:metrics": {
        lines: [
          "checkout-svc metrics, last 30 min (avg / max)",
          "ready replicas: 10 -> 5 since the rollout started",
          "cpu per ready replica 92% / 99%",
          "requests/s 1,900 (unchanged)",
          "latency p99 {{p99}} s",
        ],
      },
      "k8s-control:events": {
        clue: "new-pods-not-ready",
        lines: [
          "{{t:-27}} deployment checkout-svc: rolling update to v{{version}} started (maxUnavailable 50%, maxSurge 0)",
          "{{t:-26}} pod checkout-svc-v{{version}}-a Readiness probe failed: HTTP probe failed with statuscode: 404",
          "{{t:-17}} deployment checkout-svc: ProgressDeadlineExceeded (600 s); rollout not progressing, 5 old pods ready, 5 new pods not ready",
          "{{t:-1}} pod checkout-svc-v{{version}}-c Readiness probe failed: HTTP probe failed with statuscode: 404",
        ],
      },
      "checkout-svc:config": {
        clue: "probe-path",
        lines: [
          "deployment checkout-svc (changed {{mins}} min ago by v{{version}})",
          "readinessProbe: GET /healthz on port 8080 every 5 s",
          "strategy: RollingUpdate, maxUnavailable 50%, maxSurge 0",
        ],
      },
      "checkout-svc:recent_deploys": {
        clue: "health-route-renamed",
        lines: [
          "{{t:-27}} checkout-svc v{{version}} rollout started",
          "  change: move health endpoint to /health (standard name across services)",
          "  change: update shared HTTP router",
        ],
      },
      "checkout-svc:logs": {
        lines: [
          "{{t:-20}} checkout-svc[v{{version}}] INFO  GET /healthz 404 duration=1ms",
          "{{t:-20}} checkout-svc[v{{version}}] INFO  GET /health 200 duration=1ms",
          "{{t:-2}} checkout-svc[v{{version}}] INFO  GET /healthz 404 duration=1ms",
        ],
      },
      "payments-svc:metrics": {
        distractor: true,
        lines: [
          "payments-svc metrics, last 30 min (avg / max)",
          "latency p99 340 ms / 410 ms   (higher than usual: card network slow today)",
          "errors 0.2%",
        ],
      },
      "checkout-db:metrics": {
        lines: [
          "checkout-db metrics, last 15 min (avg / max)",
          "cpu 33% / 38%",
          "query p99 8 ms",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [11 * 60, 15 * 60],
  },
  answer: {
    component: "checkout-svc",
    category: "probe_misconfiguration",
    alsoAccept: ["bad_config_deploy"],
    spoilers: ["wrong probe path", "probe points to the old"],
    hints: [
      { text: "Half the replicas stopped serving when the rollout began. Ask the cluster why the new ones never take traffic." },
      { text: "The new pods run and answer requests, but Kubernetes does not consider them ready. What does it check?" },
      { text: "Compare the path the readiness check calls with the health route in the new version." },
    ],
    postmortem: {
      summary:
        "checkout-svc v5.12 renamed its health route from /healthz to /health, but the deployment's readiness probe still called /healthz. New pods answered 404 to the probe and never became ready. With maxUnavailable 50% and no surge, the rollout removed half of the old pods first and could go no further, leaving 5 overloaded replicas to carry all traffic. Kubernetes reported the stalled rollout but does not undo it by itself.",
      timeline: [
        "T-27 min: rollout of v5.12 starts; 5 old pods are removed immediately",
        "T-26 min: new pods fail readiness with 404",
        "T-17 min: rollout passes its 600 s progress deadline and is reported as not progressing",
        "T-12 min: latency crosses the alert threshold",
        "T-0: page fires",
        "Fix: roll back, keep /healthz as an alias, set maxUnavailable 0 with surge, alert on stalled rollouts",
      ],
      contributingFactors: [
        "Rollout settings removed capacity before new pods were proven ready",
        "No alert on a stalled rollout",
        "Payments latency was a little high and drew attention",
      ],
      idealPath: [
        { component: "checkout-svc", action: "metrics" },
        { component: "k8s-control", action: "events" },
        { component: "checkout-svc", action: "config" },
        { component: "checkout-svc", action: "recent_deploys" },
      ],
    },
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["application", "platform"],
      mitigations: {
        "checkout-svc:rollback_deploy": { effect: "resolves", text: "Rolled checkout-svc back to the previous version. 10 replicas are ready within 2 minutes and latency returns to normal." },
        "checkout-svc:scale_out": { effect: "helps", text: "Raised replicas to 20. Five more old-version pods start and become ready; latency improves, but new-version pods still never become ready." },
        "checkout-svc:restart": { effect: "worse", text: "Restarted all checkout-svc pods. The old ones briefly drop out too; 503s spike for a minute, then the same 5 come back." },
        "k8s-control:add_capacity": { effect: "none", text: "Added worker nodes. Nothing was waiting for room to run; the new pods still never become ready." },
      },
    },
  },
};
