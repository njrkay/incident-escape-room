/**
 * Scenario: "A third of requests fail and recover at random" (beginner, cloud pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional, vendor-neutral system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const c01: Scenario = {
  public: {
    id: "a-third-of-requests-fail",
    version: 1,
    title: "A third of requests fail and recover at random",
    difficulty: "beginner",
    pack: "cloud",
    topics: ["errors", "web"],
    minutes: 15,
    alert:
      "PAGE (sev 2): web 5xx rate {{pct}}% for 8 minutes. Retries usually work. The app runs in three availability zones (a, b, c) behind one load balancer.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Load balancer spreading traffic across zones a, b and c" },
      { id: "web-zone-a", type: "cluster", role: "Web servers in zone a" },
      { id: "web-zone-b", type: "cluster", role: "Web servers in zone b" },
      { id: "web-zone-c", type: "cluster", role: "Web servers in zone c" },
      { id: "app-db", type: "database", role: "Managed Postgres, primary in zone a, replica in zone c" },
    ],
    links: [
      ["edge-lb", "web-zone-a"],
      ["edge-lb", "web-zone-b"],
      ["edge-lb", "web-zone-c"],
      ["web-zone-a", "app-db"],
      ["web-zone-b", "app-db"],
      ["web-zone-c", "app-db"],
    ],
    variables: {
      pct: { kind: "int", min: 29, max: 34 },
    },
    signals: {
      "edge-lb:metrics": {
        clue: "zone-b-errors",
        lines: [
          "edge-lb metrics by zone, last 15 min",
          "zone a: requests 33%, 5xx 0.1%",
          "zone b: requests 33%, 5xx 98%   (502: no response from backend)",
          "zone c: requests 34%, 5xx 0.1%",
        ],
      },
      "edge-lb:config": {
        clue: "health-check-too-lax",
        lines: [
          "config for edge-lb (no changes in the last 30 days)",
          "health check: TCP connect to port 443 every 60 s; unhealthy after 10 failures in a row",
          "cross-zone balancing: on",
        ],
      },
      "web-zone-b:events": {
        clue: "zone-impaired",
        lines: [
          "{{t:-9}} cloud provider status: zone b, 'increased network errors for instances'",
          "{{t:-9}} web-zone-b: 8 of 8 hosts unreachable from the control plane",
          "{{t:-2}} cloud provider status: zone b, 'investigating'",
        ],
      },
      "web-zone-b:metrics": {
        lines: [
          "web-zone-b metrics, last 15 min",
          "hosts reporting: 0 / 8 since 9 min ago",
          "(no data)",
        ],
      },
      "web-zone-a:metrics": {
        lines: [
          "web-zone-a metrics, last 15 min (avg / max)",
          "hosts reporting: 8 / 8",
          "cpu 41% / 47%",
          "requests/s 610",
        ],
      },
      "app-db:events": {
        distractor: true,
        lines: [
          "{{t:-55}} app-db: automated backup completed",
          "{{t:-20}} app-db: minor version upgrade scheduled for next Sunday",
        ],
      },
    },
    parSteps: 4,
    alertWindow: [9 * 60, 18 * 60],
  },
  answer: {
    component: "web-zone-b",
    category: "zone_outage",
    spoilers: ["zone b is down", "zone went down"],
    hints: [
      { text: "Failures are random but retries work. Is the failing third of traffic random, or always the same third?" },
      { text: "Break the load balancer's errors down by where the requests went." },
      { text: "Look at the platform events for the servers in zone b." },
    ],
    postmortem: {
      summary:
        "The cloud provider had a network fault in availability zone b, making every web server there unreachable. The load balancer kept sending a third of traffic to zone b because its health check only tested a TCP connect every 60 seconds and needed ten failures in a row, so it would take ten minutes to notice and the failed hosts kept getting traffic.",
      timeline: [
        "T-9 min: network fault in zone b; hosts there stop answering",
        "T-9 to T-0 min: edge-lb keeps sending a third of requests to zone b",
        "T-0: 5xx page fires",
        "Fix: take zone b out of rotation, then use an HTTP health check every 5 s with 2 failures, and test zone loss in game days",
      ],
      contributingFactors: [
        "Slow, shallow health checks",
        "No alert on errors per zone",
        "A scheduled database upgrade notice drew attention",
      ],
      idealPath: [
        { component: "edge-lb", action: "metrics" },
        { component: "web-zone-b", action: "events" },
        { component: "edge-lb", action: "config" },
      ],
    },
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["platform", "vendor_support"],
      mitigations: {
        "web-zone-b:failover": { effect: "resolves", text: "Took zone b out of the load balancer and shifted its traffic to zones a and c. Errors drop to 0.1% within a minute." },
        "edge-lb:shed_load": { effect: "helps", text: "Shed 20% of traffic. Errors fall a little but a third of the rest still goes to zone b." },
        "web-zone-b:restart": { effect: "none", text: "Restart requests to zone b time out: the hosts cannot be reached." },
        "web-zone-a:scale_out": { effect: "none", text: "Added hosts in zone a. The load balancer still sends a third of traffic to zone b." },
        "app-db:failover": { effect: "worse", text: "Failed the database over to zone c. Every request errors for 40 seconds; the zone b errors continue." },
      },
    },
  },
};
