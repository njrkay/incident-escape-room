/**
 * Scenario: "Orders time out after a security review" (beginner, networking pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const n01: Scenario = {
  public: {
    id: "orders-time-out-after-security-review",
    version: 1,
    title: "Orders time out after a security review",
    difficulty: "beginner",
    pack: "networking",
    topics: ["orders", "timeouts"],
    minutes: 15,
    alert:
      "PAGE (sev 1): order placement failing for {{mins}} minutes. orders-api returns 503 after 10 seconds. The database team says orders-db is up and idle.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "orders-api", type: "service", role: "Creates orders; runs in the app subnet 10.4.0.0/16" },
      { id: "db-firewall", type: "network", role: "Firewall between the app and data subnets" },
      { id: "orders-db", type: "database", role: "Postgres for orders, in the data subnet 10.8.0.0/16" },
      { id: "report-svc", type: "service", role: "Finance reports; runs in the analytics subnet 10.6.0.0/16" },
    ],
    links: [
      ["edge-lb", "orders-api"],
      ["orders-api", "db-firewall"],
      ["report-svc", "db-firewall"],
      ["db-firewall", "orders-db"],
    ],
    variables: {
      mins: { kind: "int", min: 9, max: 10 },
      ticket: { kind: "pick", values: ["SEC-4471", "SEC-4482", "SEC-4490"] },
      denies: { kind: "int", min: 18000, max: 26000, format: "comma" },
    },
    signals: {
      "orders-api:logs": {
        clue: "connect-timeouts",
        lines: [
          "{{t:-9}} orders-api ERROR db connect to 10.8.2.15:5432 timed out after 10000ms",
          "{{t:-9}} orders-api ERROR POST /orders 503 duration=10012ms",
          "{{t:-2}} orders-api ERROR db connect to 10.8.2.15:5432 timed out after 10000ms",
        ],
      },
      "orders-api:network": {
        lines: [
          "orders-api network, last 15 min",
          "TCP connects to 10.8.2.15:5432: 0 completed, 4,120 timed out (no reply, no reset)",
          "DNS lookups: p99 4 ms, failures 0",
          "packet loss to the internet: 0.0%",
        ],
      },
      "db-firewall:firewall_rules": {
        clue: "app-subnet-rule-gone",
        lines: [
          "db-firewall rules (changed 11 min ago, change {{ticket}})",
          "#  ACTION  FROM            TO              PORT      HITS (15 min)",
          "1  allow   10.6.0.0/16     10.8.0.0/16     5432/tcp  1,210",
          "2  deny    any             10.8.0.0/16     any       {{denies}}",
          "(rule removed in this change: allow 10.4.0.0/16 -> 10.8.0.0/16 5432/tcp, comment \"legacy app subnet\")",
        ],
      },
      "db-firewall:recent_deploys": {
        clue: "cleanup-change",
        lines: [
          "{{t:-11}} db-firewall change {{ticket}} applied: remove unused rules found by the quarterly security review",
          "  3 rules removed, 0 added; reviewed by 1 person",
        ],
      },
      "db-firewall:logs": {
        lines: [
          "{{t:-10}} db-firewall INFO  policy reloaded ({{ticket}})",
          "{{t:-9}} db-firewall INFO  deny 10.4.11.7 -> 10.8.2.15:5432 tcp (rule 2)",
          "{{t:-1}} db-firewall INFO  deny 10.4.12.3 -> 10.8.2.15:5432 tcp (rule 2)",
        ],
      },
      "orders-db:metrics": {
        lines: [
          "orders-db metrics, last 15 min (avg / max)",
          "connections 4 / 6 (limit 400)   (normally about 90)",
          "cpu 3% / 5%",
          "transactions/s 0.2   (normally 140)",
        ],
      },
      "orders-db:logs": {
        distractor: true,
        lines: [
          "{{t:-40}} orders-db LOG  automatic vacuum of table \"public.orders\": 2.1 s",
          "{{t:-30}} orders-db WARNING  checkpoints are occurring too frequently (24 seconds apart)",
        ],
      },
      "report-svc:logs": {
        lines: [
          "{{t:-8}} report-svc INFO  daily finance report: 4,210 orders read in 2.4 s",
        ],
      },
    },
    parSteps: 5,
    alertWindow: [10 * 60, 16 * 60],
  },
  answer: {
    component: "db-firewall",
    category: "firewall_rule_change",
    alsoAccept: ["bad_config_deploy"],
    spoilers: ["rule was removed", "blocked by the firewall"],
    hints: [
      { text: "The database is up and idle. Look at how orders-api's connections to it fail: refused, or no answer at all?" },
      { text: "Connections that get no reply at all are often dropped by something in between. What sits between the app and the database?" },
      { text: "Check db-firewall's rules and what changed in them recently." },
    ],
    postmortem: {
      summary:
        "A quarterly security review marked a firewall rule as unused and removed it. The rule let the app subnet (10.4.0.0/16) reach Postgres in the data subnet. Without it, db-firewall silently dropped every connection from orders-api, so connects timed out after 10 seconds and orders failed. Finance reports kept working because they come from a different subnet with its own rule.",
      timeline: [
        "T-11 min: change removes three rules flagged as unused, including the app subnet rule",
        "T-9 min: orders-api connections to orders-db start timing out",
        "T-0: order placement page fires",
        "Fix: restore the rule, then use hit counts over 90 days before calling a rule unused, and test changes against a list of required flows",
      ],
      contributingFactors: [
        "The rule's hit counter had been reset during a firmware upgrade, so it looked unused",
        "The change had one reviewer and no automated check of required connections",
        "Checkpoint warnings on orders-db looked suspicious but were normal",
      ],
      idealPath: [
        { component: "orders-api", action: "logs" },
        { component: "orders-api", action: "network" },
        { component: "db-firewall", action: "firewall_rules" },
        { component: "db-firewall", action: "recent_deploys" },
      ],
    },
    response: {
      severity: "sev1",
      impact: "critical",
      teams: ["network", "security"],
      mitigations: {
        "db-firewall:rollback_deploy": { effect: "resolves", text: "Reverted the last change on db-firewall. Connections from orders-api complete again and orders succeed within a minute." },
        "orders-db:restart": { effect: "worse", text: "orders-db restarted. Finance reports fail for 2 minutes; orders still time out." },
        "orders-api:restart": { effect: "none", text: "orders-api restarted. Its database connections still time out." },
        "orders-db:failover": { effect: "none", text: "Failed over to the standby, which sits behind the same firewall. Orders still time out." },
      },
    },
  },
};
