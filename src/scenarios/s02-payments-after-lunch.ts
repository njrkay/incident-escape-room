/**
 * Scenario: "Payments failing after lunch" (beginner).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s02: Scenario = {
  public: {
    id: "payments-failing-after-lunch",
    version: 1,
    title: "Payments failing after lunch",
    difficulty: "beginner",
    topics: ["payments", "errors"],
    minutes: 15,
    alert:
      "PAGE (sev 1): card payment success rate 0% for {{mins}} minutes. Every payment fails; customers can still browse and fill their carts.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "web-shop", type: "service", role: "Shop pages, cart and checkout screens" },
      { id: "payment-svc", type: "service", role: "Charges cards through the card processor" },
      { id: "card-processor", type: "external_api", role: "Third-party card processor" },
      { id: "feature-flags", type: "service", role: "Feature flag service" },
      { id: "orders-db", type: "database", role: "Postgres for orders" },
    ],
    links: [
      ["edge-lb", "web-shop"],
      ["web-shop", "payment-svc"],
      ["web-shop", "feature-flags"],
      ["web-shop", "orders-db"],
      ["payment-svc", "card-processor"],
      ["payment-svc", "orders-db"],
    ],
    variables: {
      mins: { kind: "int", min: 14, max: 17 },
      version: { kind: "pick", values: ["3.8.0", "3.8.1", "3.9.0"] },
      rejected: { kind: "int", min: 1100, max: 1450, format: "comma" },
      rollout: { kind: "pick", values: ["25%", "50%"] },
    },
    signals: {
      "web-shop:logs": {
        lines: [
          "{{t:-17}} web-shop ERROR POST /checkout/pay -> payment-svc 502 payment_failed",
          "{{t:-12}} web-shop ERROR POST /checkout/pay -> payment-svc 502 payment_failed",
          "{{t:-2}} web-shop INFO  GET /cart 200 duration=51ms",
        ],
      },
      "web-shop:recent_deploys": {
        distractor: true,
        lines: [
          "{{t:-25}} web-shop v12.1.0 deployed to 4/4 replicas",
          "  change: new checkout layout behind flag new-checkout-ui (off by default)",
        ],
      },
      "feature-flags:logs": {
        distractor: true,
        lines: [
          "{{t:-24}} feature-flags INFO  flag new-checkout-ui rollout set to {{rollout}} by product team",
          "{{t:-1}} feature-flags INFO  evaluations/s 2,310",
        ],
      },
      "payment-svc:logs": {
        clue: "processor-rejects-key",
        lines: [
          "{{t:-18}} payment-svc INFO  started v{{version}}, card processor endpoint https://sandbox.cardproc.example/v2",
          '{{t:-17}} payment-svc ERROR POST /v2/charges -> 401 {"error":"invalid_api_key","message":"live key not valid for this endpoint"}',
          '{{t:-9}} payment-svc ERROR POST /v2/charges -> 401 {"error":"invalid_api_key","message":"live key not valid for this endpoint"}',
          "{{t:-1}} payment-svc INFO  GET /healthz 200",
        ],
      },
      "payment-svc:metrics": {
        lines: [
          "payment-svc metrics, last 30 min (avg / max)",
          "charges attempted/s 6.1 / 9.4",
          "charge success 100% until 18 min ago, 0% since",
          "latency p99 180 ms / 240 ms",
          "cpu 14% / 17%",
        ],
      },
      "payment-svc:recent_deploys": {
        clue: "deploy-before-failures",
        lines: [
          "{{t:-18}} payment-svc v{{version}} deployed to 3/3 replicas (health checks passed)",
          "  change: read card processor settings from environment config instead of code",
        ],
      },
      "payment-svc:config": {
        clue: "endpoint-points-to-sandbox",
        lines: [
          "config for payment-svc (changed 18 min ago by deploy v{{version}})",
          "CARD_PROCESSOR_URL = https://sandbox.cardproc.example/v2    (before: https://api.cardproc.example/v2)",
          "CARD_PROCESSOR_KEY = live_************************4f2a     (unchanged)",
          "CHARGE_TIMEOUT_MS = 3000",
        ],
      },
      "card-processor:metrics": {
        lines: [
          "card-processor, as seen from your account, last 30 min",
          "status page: all systems operational",
          "requests from your account: {{rejected}}, all answered 401 since 18 min ago",
          "latency p99 160 ms",
        ],
      },
      "edge-lb:metrics": {
        lines: [
          "edge-lb metrics, last 15 min (avg / max)",
          "requests/s 1,420 / 1,610",
          "5xx 0.6% / 0.9%   (only path: POST /checkout/pay)",
        ],
      },
    },
    parSteps: 5,
    alertWindow: [14 * 60, 14 * 60 + 40],
  },
  answer: {
    component: "payment-svc",
    category: "bad_config_deploy",
    spoilers: ["misconfigured", "wrong environment", "config mistake"],
    hints: [
      { text: "Payments fail but browsing works. Follow the payment request to the service that talks to the card processor." },
      { text: "The card processor says it is healthy and is answering. What changed on our side just before the failures started?" },
      { text: "Compare the card processor address payment-svc uses now with the one it used before its last deploy." },
    ],
    response: {
      severity: "sev1",
      impact: "critical",
      teams: ["application"],
      mitigations: {
        "payment-svc:rollback_deploy": { effect: "resolves", text: "Rolled payment-svc back to the previous version. Charges succeed again within 2 minutes and payment success is back to 99%." },
        "payment-svc:rotate_credentials": { effect: "worse", text: "Issued a new card processor key. Every charge still fails the same way, and the old key is now revoked, so a rollback will need the new key copied into the old settings first." },
        "web-shop:rollback_deploy": { effect: "none", text: "Rolled web-shop back. The checkout layout changed back, but every payment still fails." },
        "feature-flags:disable_feature": { effect: "none", text: "Turned off the new-checkout-ui flag. Checkout looks like it did before, but every payment still fails." },
      },
    },
    postmortem: {
      summary:
        "The latest payment-svc deploy moved the card processor settings into environment config, and the production config pointed at the processor's sandbox address while still sending the live API key. The processor rejected every charge with 401, so all payments failed from the moment the deploy finished.",
      timeline: [
        "T-25 min: web-shop deploys a new checkout layout behind a flag (unrelated)",
        "T-24 min: product team rolls the flag out to part of the traffic (unrelated)",
        "T-18 min: payment-svc deploys with CARD_PROCESSOR_URL set to the sandbox",
        "T-17 min: first 401 invalid_api_key from the card processor",
        "T-0: payment success page fires",
        "Fix: roll back payment-svc, correct the production config, add a startup check that the key matches the endpoint",
      ],
      contributingFactors: [
        "Health checks passed because they never made a real charge",
        "Production and sandbox settings lived in the same config file",
        "Two other changes landed in the same half hour and drew attention",
      ],
      idealPath: [
        { component: "web-shop", action: "logs" },
        { component: "payment-svc", action: "logs" },
        { component: "payment-svc", action: "recent_deploys" },
        { component: "payment-svc", action: "config" },
      ],
    },
  },
};
