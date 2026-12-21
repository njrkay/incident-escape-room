/**
 * Scenario: "Outbound calls fail at peak" (advanced, networking pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const n03: Scenario = {
  public: {
    id: "outbound-calls-fail-at-peak",
    version: 1,
    title: "Outbound calls fail at peak",
    difficulty: "advanced",
    pack: "networking",
    topics: ["partners", "timeouts"],
    minutes: 25,
    alert:
      "PAGE (sev 2): {{pct}}% of calls to outside partners (tax, maps, fraud checks) time out at connect, only during the evening peak. Internal calls are fine. Every partner reports healthy.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "checkout-svc", type: "service", role: "Calls the tax and fraud partners during checkout" },
      { id: "geo-svc", type: "service", role: "Calls the maps partner" },
      { id: "nat-gateway", type: "network", role: "Shared outbound gateway for every call leaving the private network; one public address" },
      { id: "fraud-api", type: "external_api", role: "Fraud-check partner" },
      { id: "maps-api", type: "external_api", role: "Maps partner" },
    ],
    links: [
      ["edge-lb", "checkout-svc"],
      ["edge-lb", "geo-svc"],
      ["checkout-svc", "nat-gateway"],
      ["geo-svc", "nat-gateway"],
      ["nat-gateway", "fraud-api"],
      ["nat-gateway", "maps-api"],
    ],
    variables: {
      pct: { kind: "int", min: 14, max: 22 },
      conns: { kind: "int", min: 52000, max: 60000, format: "comma" },
      geover: { kind: "pick", values: ["2.8.0", "2.8.1"] },
    },
    signals: {
      "checkout-svc:logs": {
        lines: [
          "{{t:-14}} checkout-svc WARN  connect to fraud-api.example:443 timed out after 3000ms",
          "{{t:-9}} checkout-svc WARN  connect to tax-api.example:443 timed out after 3000ms",
          "{{t:-3}} checkout-svc INFO  connect to inventory.internal:8080 ok in 1ms",
        ],
      },
      "nat-gateway:metrics": {
        clue: "ports-full",
        lines: [
          "nat-gateway metrics, last 30 min (avg / max)",
          "public addresses: 1",
          "source ports in use: 61,200 / 64,512 (max)   (yesterday at peak: 21,000)",
          "connections dropped, no free port: 0 -> {{conns}} in the last 15 min",
          "throughput 380 Mb/s / 410 Mb/s   (well under the 10 Gb/s limit)",
        ],
      },
      "nat-gateway:logs": {
        clue: "allocation-errors",
        lines: [
          "{{t:-16}} nat-gateway WARN  port allocation failed for 10.4.12.9 -> 198.51.100.17:443 (no free source port)",
          "{{t:-8}} nat-gateway WARN  port allocation failed for 10.4.17.2 -> 198.51.100.40:443 (no free source port)",
        ],
      },
      "nat-gateway:config": {
        lines: [
          "config for nat-gateway (no changes in the last 90 days)",
          "public addresses: 1 (203.0.113.40)",
          "idle TCP timeout: 350 s",
          "ports per address: 64,512",
        ],
      },
      "geo-svc:recent_deploys": {
        clue: "no-keepalive",
        lines: [
          "3 days ago: geo-svc v{{geover}} deployed to 6/6 replicas",
          "  change: new maps client library; it opens a new connection for each request (connection reuse off by default)",
        ],
      },
      "geo-svc:metrics": {
        clue: "connections-per-request",
        lines: [
          "geo-svc metrics, last 30 min (avg / max)",
          "requests/s 410 / 690",
          "new outbound connections/s 410 / 690   (before v{{geover}}: about 6)",
          "cpu 31% / 38%",
        ],
      },
      "fraud-api:metrics": {
        lines: [
          "fraud-api, as seen from our account, last 30 min",
          "partner status page: operational",
          "requests that reached the partner: success 99.9%, p99 210 ms",
        ],
      },
      "maps-api:metrics": {
        lines: [
          "maps-api, as seen from our account, last 30 min",
          "partner status page: operational",
          "requests that reached the partner: success 99.8%",
        ],
      },
      "edge-lb:logs": {
        distractor: true,
        lines: [
          "{{t:-20}} edge-lb WARN  TLS certificate for api.shop.example renews in 29 days",
          "{{t:-2}} edge-lb INFO  health checks: all backends healthy",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [18 * 60, 21 * 60],
  },
  answer: {
    component: "nat-gateway",
    category: "nat_port_exhaustion",
    spoilers: ["ran out of ports", "out of source ports"],
    hints: [
      { text: "Every partner is healthy and internal calls work. What do all outbound calls pass through on their way out?" },
      { text: "Connections to the outside each need something from a limited pool on the way out. How full is it at peak, compared with yesterday?" },
      { text: "Look at which service suddenly opens far more outbound connections than before, and why." },
    ],
    postmortem: {
      summary:
        "Every outbound call leaves through nat-gateway, which has one public address and about 64,000 source ports. geo-svc's new maps client opened a fresh connection for every request, and each closed connection held its port for minutes. At the evening peak the gateway ran out of free ports, so new connections to all partners, not just maps, were dropped and timed out at connect.",
      timeline: [
        "3 days ago: geo-svc deploys a maps client that does not reuse connections",
        "Each evening peak: ports in use climb higher",
        "T-16 min: nat-gateway starts failing port allocations",
        "T-0: partner timeout page fires",
        "Fix: turn on connection reuse in geo-svc, add public addresses to nat-gateway, alert on port usage above 70%",
      ],
      contributingFactors: [
        "One public address for all outbound traffic",
        "No alert on gateway port usage",
        "An edge-lb certificate warning was noise",
      ],
      idealPath: [
        { component: "checkout-svc", action: "logs" },
        { component: "nat-gateway", action: "metrics" },
        { component: "nat-gateway", action: "logs" },
        { component: "geo-svc", action: "metrics" },
        { component: "geo-svc", action: "recent_deploys" },
      ],
    },
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["network", "application"],
      mitigations: {
        "nat-gateway:add_capacity": { effect: "resolves", text: "Added three public addresses to nat-gateway. Free ports quadruple and outbound timeouts stop within a minute." },
        "geo-svc:rollback_deploy": { effect: "resolves", text: "Rolled geo-svc back. New outbound connections fall from hundreds a second to a handful, and ports free up over the next 6 minutes." },
        "geo-svc:scale_out": { effect: "worse", text: "Added geo-svc replicas. Each opens its own connections, so even more ports are taken and timeouts rise." },
        "nat-gateway:restart": { effect: "worse", text: "nat-gateway restarted. Every open outbound connection dropped at once, then ports filled up again within minutes." },
        "nat-gateway:failover": { effect: "none", text: "Failed over to the standby gateway, which has the same single address. Timeouts return within minutes." },
      },
    },
  },
};
