/**
 * Scenario: "Half the requests cannot find the service" (intermediate).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s06: Scenario = {
  public: {
    id: "half-requests-cannot-find-service",
    version: 1,
    title: "Half the requests cannot find the service",
    difficulty: "intermediate",
    topics: ["api", "errors"],
    minutes: 20,
    alert:
      "PAGE (sev 2): api-gateway 502 rate {{pct}}% for 8 minutes. Failures look random: the same request usually works on a retry.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "api-gateway", type: "service", role: "Routes API calls to internal services by name" },
      { id: "user-svc", type: "service", role: "Accounts and profiles" },
      { id: "billing-svc", type: "service", role: "Invoices and plans" },
      { id: "internal-resolvers", type: "dns", role: "Two internal name servers, 10.0.0.2 and 10.0.0.3" },
      { id: "user-db", type: "database", role: "Postgres for accounts" },
    ],
    links: [
      ["edge-lb", "api-gateway"],
      ["api-gateway", "internal-resolvers"],
      ["api-gateway", "user-svc"],
      ["api-gateway", "billing-svc"],
      ["user-svc", "user-db"],
    ],
    variables: {
      pct: { kind: "int", min: 44, max: 52 },
      change: { kind: "pick", values: ["CHG-4471", "CHG-4486", "CHG-4502"] },
      newfwd: { kind: "pick", values: ["10.0.5.99", "10.0.5.98"] },
      servfail: { kind: "int", min: 95, max: 99 },
    },
    signals: {
      "api-gateway:logs": {
        clue: "lookups-fail-on-one-server",
        lines: [
          "{{t:-8}} api-gateway ERROR upstream user-svc.internal: lookup user-svc.internal on 10.0.0.3:53: server misbehaving",
          "{{t:-8}} api-gateway INFO  upstream user-svc.internal resolved via 10.0.0.2:53 -> 10.4.1.20, 200",
          "{{t:-5}} api-gateway ERROR upstream billing-svc.internal: lookup billing-svc.internal on 10.0.0.3:53: server misbehaving",
          "{{t:-1}} api-gateway INFO  upstream billing-svc.internal resolved via 10.0.0.2:53 -> 10.4.2.11, 200",
        ],
      },
      "api-gateway:metrics": {
        lines: [
          "api-gateway metrics, last 15 min (avg / max)",
          "502 rate {{pct}}% / 55%   (all routes, since 8 min ago)",
          "latency p99 220 ms",
          "cpu 36% / 41%",
        ],
      },
      "api-gateway:config": {
        lines: [
          "config for api-gateway (no changes in the last 24 h)",
          "resolvers = 10.0.0.2, 10.0.0.3 (round robin)",
          "name cache ttl = 5 s",
        ],
      },
      "user-svc:metrics": {
        lines: [
          "user-svc metrics, last 15 min (avg / max)",
          "requests/s 310 / 640   (about half of normal since 8 min ago)",
          "error rate 0.1%",
          "latency p99 40 ms",
        ],
      },
      "internal-resolvers:metrics": {
        clue: "one-server-servfail",
        lines: [
          "internal-resolvers metrics, last 15 min",
          "10.0.0.2: queries/s 2,100   SERVFAIL 0.0%   p99 3 ms",
          "10.0.0.3: queries/s 2,080   SERVFAIL {{servfail}}% since 8 min ago   p99 2,000 ms",
        ],
      },
      "internal-resolvers:logs": {
        clue: "forwarder-unreachable",
        lines: [
          "{{t:-9}} 10.0.0.3 INFO  config reloaded ({{change}})",
          "{{t:-8}} 10.0.0.3 WARN  forwarding .internal to {{newfwd}}:53 timed out",
          "{{t:-8}} 10.0.0.3 INFO  answering SERVFAIL for user-svc.internal",
          "{{t:-1}} 10.0.0.2 INFO  queries/s 2,100, all ok",
        ],
      },
      "internal-resolvers:config": {
        clue: "forwarders-differ",
        lines: [
          "config for internal-resolvers",
          "10.0.0.2: zone .internal forwarded to 10.0.5.10   (unchanged)",
          "10.0.0.3: zone .internal forwarded to {{newfwd}}   (changed 9 min ago by {{change}})",
        ],
      },
      "internal-resolvers:recent_deploys": {
        lines: [
          "{{t:-9}} config push {{change}}: move zone .internal to the new name servers",
          "  applied to: 10.0.0.3 (10.0.0.2 scheduled for tomorrow)",
        ],
      },
      "billing-svc:events": {
        distractor: true,
        lines: ["{{t:-31}} cert-manager: renewed TLS certificate for billing-svc.internal (valid 90 days)"],
      },
      "edge-lb:network": {
        distractor: true,
        lines: [
          "edge-lb network, last 30 min",
          "{{tm:-15}} packet loss 0.4% on one transit link for 2 minutes, then cleared",
          "packet loss now: 0.0%",
        ],
      },
    },
    parSteps: 5,
  },
  answer: {
    component: "internal-resolvers",
    category: "dns_failure",
    spoilers: ["name resolution is broken", "decommissioned"],
    hints: [
      { text: "Failures are random but retries work. Look at how api-gateway finds the services it calls." },
      { text: "Compare the two internal name servers. Do they behave the same?" },
      { text: "Check what each name server forwards .internal names to, and what changed recently." },
    ],
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["network"],
      mitigations: {
        "internal-resolvers:rollback_deploy": { effect: "resolves", text: "Reverted the last config push on both name servers. SERVFAIL answers stop and api-gateway 502s fall to 0.1% within a minute." },
        "internal-resolvers:failover": { effect: "helps", text: "Took 10.0.0.3 out of rotation, so every lookup goes to 10.0.0.2. 502s drop to 0.2%, but there is no spare name server left." },
        "internal-resolvers:restart": { effect: "none", text: "Both name servers restarted in seconds. 10.0.0.3 goes straight back to the same answers." },
        "api-gateway:restart": { effect: "none", text: "api-gateway restarted. The same requests keep failing at random." },
      },
    },
    postmortem: {
      summary:
        "A config push moved the .internal zone to new name servers but was applied to only one of the two internal resolvers, and the forwarder address it used did not answer. That resolver returned SERVFAIL for every internal name, and because api-gateway alternates between the two, about half of all requests failed and retries usually worked.",
      timeline: [
        "T-31 min: billing-svc certificate renewed (unrelated)",
        "T-15 min: brief packet loss on one transit link (unrelated)",
        "T-9 min: config push changes 10.0.0.3's forwarder for .internal",
        "T-8 min: 10.0.0.3 starts answering SERVFAIL; api-gateway 502s rise to about half",
        "T-0: page fires",
        "Fix: revert the forwarder on 10.0.0.3, validate forwarders before a push, alert per resolver on SERVFAIL",
      ],
      contributingFactors: [
        "The push changed one resolver of two, so failures looked random",
        "The new forwarder address was never checked before the change",
        "Resolver health was only monitored in total, not per server",
      ],
      idealPath: [
        { component: "api-gateway", action: "logs" },
        { component: "internal-resolvers", action: "metrics" },
        { component: "internal-resolvers", action: "logs" },
        { component: "internal-resolvers", action: "config" },
      ],
    },
  },
};
