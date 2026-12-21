/**
 * Scenario: "Partner orders silently failing" (beginner).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s03: Scenario = {
  public: {
    id: "partner-orders-silently-failing",
    version: 1,
    title: "Partner orders silently failing",
    difficulty: "beginner",
    topics: ["partners", "orders"],
    minutes: 15,
    alert:
      "TICKET (sev 2): the warehouse partner says it has received no orders from us for about 2 hours. Our own order pages look normal and customers can still place orders.",
    components: [
      { id: "partner-api", type: "service", role: "Receives orders from shops and puts them on a queue" },
      { id: "order-queue", type: "queue", role: "Orders waiting to be sent to the warehouse" },
      { id: "dispatch-worker", type: "service", role: "Takes orders off the queue and sends them to the warehouse" },
      { id: "egress-proxy", type: "service", role: "Outbound proxy for every call that leaves our network" },
      { id: "warehouse-api", type: "external_api", role: "The warehouse partner's order API" },
      { id: "orders-db", type: "database", role: "Postgres for orders" },
    ],
    links: [
      ["partner-api", "orders-db"],
      ["partner-api", "order-queue"],
      ["dispatch-worker", "order-queue"],
      ["dispatch-worker", "egress-proxy"],
      ["egress-proxy", "warehouse-api"],
    ],
    variables: {
      depth: { kind: "int", min: 3200, max: 3900, format: "comma" },
      rejected: { kind: "int", min: 1800, max: 2100, format: "comma" },
      mem: { kind: "int", min: 88, max: 92 },
      ticket: { kind: "pick", values: ["OPS-2291", "OPS-2304", "OPS-2317"] },
    },
    signals: {
      "partner-api:logs": {
        lines: [
          "{{t:-30}} partner-api INFO  POST /orders 202 accepted, queued for warehouse",
          "{{t:-4}} partner-api INFO  POST /orders 202 accepted, queued for warehouse",
        ],
      },
      "order-queue:metrics": {
        lines: [
          "order-queue metrics, last 3 h",
          "depth: 12 -> {{depth}} (rising since about 2 h ago)",
          "publish rate 0.4/s   consume rate 0.0/s since about 2 h ago",
          "consumers connected: 4",
          "redeliveries: {{rejected}}",
        ],
      },
      "dispatch-worker:logs": {
        clue: "handshake-rejected",
        lines: [
          "{{t:-124}} dispatch-worker ERROR POST https://orders.warehouse.example/v1/orders via egress-proxy: 502 upstream TLS handshake failed (alert 42: bad certificate)",
          "{{t:-124}} dispatch-worker WARN  order 55012 requeued (attempt 1)",
          "{{t:-3}} dispatch-worker ERROR POST https://orders.warehouse.example/v1/orders via egress-proxy: 502 upstream TLS handshake failed (alert 42: bad certificate)",
          "{{t:-3}} dispatch-worker WARN  order 55871 requeued (attempt 31)",
        ],
      },
      "dispatch-worker:metrics": {
        distractor: true,
        lines: [
          "dispatch-worker metrics, last 3 h (avg / max)",
          "memory {{mem}}% / {{mem}}%   (steady for 9 days)",
          "cpu 6% / 9%",
          "orders sent: 0 in the last 2 h",
        ],
      },
      "egress-proxy:logs": {
        clue: "client-cert-past-validity",
        lines: [
          "{{t:-125}} egress-proxy WARN  mTLS client certificate for orders.warehouse.example: validity ended {{tm:-125}} UTC (notAfter)",
          "{{t:-124}} egress-proxy ERROR upstream orders.warehouse.example: peer sent alert 42 (bad certificate)",
          "{{t:-2}} egress-proxy INFO  upstream api.mapsvc.example: 200 (no client certificate needed)",
        ],
      },
      "egress-proxy:config": {
        clue: "renewal-disabled",
        lines: [
          "config for egress-proxy (no changes in the last 24 h)",
          "upstream orders.warehouse.example: mTLS client cert /etc/egress/certs/shop-warehouse.pem (notAfter: today, about 2 h ago)",
          "certificate auto-renewal: disabled during proxy migration, ticket {{ticket}}",
          "upstream api.mapsvc.example: plain TLS",
        ],
      },
      "egress-proxy:network": {
        lines: [
          "egress-proxy network, last 15 min",
          "packet loss: 0.0%",
          "TLS handshakes to orders.warehouse.example: 0 ok, 42 rejected by peer",
          "TLS handshakes to other upstreams: 1,118 ok",
        ],
      },
      "warehouse-api:metrics": {
        lines: [
          "warehouse-api, as seen from our account, last 3 h",
          "partner status page: operational",
          "requests from us: {{rejected}} attempted, 0 reached the API (closed during TLS setup)",
        ],
      },
    },
    parSteps: 5,
    alertWindow: [10 * 60, 11 * 60 + 30],
  },
  answer: {
    component: "egress-proxy",
    category: "expired_certificate",
    spoilers: ["cert expired", "expired cert", "certificate expired"],
    hints: [
      { text: "Orders are accepted but never leave. Find the step where they stop moving, then look at what that worker reports." },
      { text: "The failing calls break during the connection setup, before any request is sent. Which component handles those connections for us?" },
      { text: "Look at the outbound proxy's logs and settings for the warehouse connection, especially dates." },
    ],
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["platform", "security"],
      mitigations: {
        "egress-proxy:rotate_credentials": { effect: "resolves", text: "Issued and installed a new client certificate for the warehouse connection. Handshakes succeed, dispatch-worker starts sending, and the queue drains over the next 40 minutes." },
        "dispatch-worker:restart": { effect: "none", text: "dispatch-worker restarted and immediately hit the same rejected connections. Orders keep being requeued." },
        "dispatch-worker:scale_out": { effect: "none", text: "Added 4 more dispatch-worker pods. Every one hits the same rejected connections; nothing reaches the warehouse." },
        "egress-proxy:restart": { effect: "none", text: "egress-proxy restarted in 20 seconds. Connections to the warehouse are still rejected during setup." },
      },
    },
    postmortem: {
      summary:
        "The client certificate the egress proxy presents to the warehouse reached the end of its validity about 2 hours before the ticket. Automatic renewal had been switched off during a proxy migration and never switched back on, so the warehouse rejected every connection during the TLS handshake and orders piled up on the queue.",
      timeline: [
        "Weeks before: certificate auto-renewal disabled for the proxy migration",
        "T-125 min: client certificate for the warehouse connection passes its notAfter date",
        "T-124 min: warehouse rejects the handshake; dispatch-worker starts requeueing orders",
        "T-120 to T-0 min: queue depth grows from 12 to several thousand",
        "T-0: warehouse partner opens a ticket",
        "Fix: issue and install a new certificate, re-enable auto-renewal, alert 30 days before notAfter and on queue age",
      ],
      contributingFactors: [
        "No alert on certificate validity dates",
        "No alert on queue age or on zero orders sent",
        "Worker memory looked high but had been steady for days",
      ],
      idealPath: [
        { component: "order-queue", action: "metrics" },
        { component: "dispatch-worker", action: "logs" },
        { component: "egress-proxy", action: "logs" },
        { component: "egress-proxy", action: "config" },
      ],
    },
  },
};
