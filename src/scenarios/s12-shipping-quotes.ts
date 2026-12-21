/**
 * Scenario: "Shipping quotes fail for bigger carts" (advanced).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s12: Scenario = {
  public: {
    id: "shipping-quotes-fail-bigger-carts",
    version: 1,
    title: "Shipping quotes fail for bigger carts",
    difficulty: "advanced",
    topics: ["checkout", "shipping"],
    minutes: 25,
    alert:
      'PAGE (sev 2): {{failpct}}% of checkouts show "Shipping unavailable, try again later" in the last 15 minutes. Carts with one item usually work; carts with several items mostly fail.',
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "checkout-web", type: "service", role: "Checkout pages" },
      { id: "shipping-svc", type: "service", role: "Gets delivery options and prices from the carrier" },
      { id: "carrier-api", type: "external_api", role: "Third-party carrier's rates API" },
      { id: "quotes-cache", type: "cache", role: "Redis that caches carrier quotes for 10 minutes" },
      { id: "address-svc", type: "service", role: "Validates delivery addresses" },
    ],
    links: [
      ["edge-lb", "checkout-web"],
      ["checkout-web", "shipping-svc"],
      ["checkout-web", "address-svc"],
      ["shipping-svc", "quotes-cache"],
      ["shipping-svc", "carrier-api"],
    ],
    variables: {
      failpct: { kind: "int", min: 31, max: 39 },
      rejectpct: { kind: "int", min: 44, max: 48 },
      calls: { kind: "int", min: 1850, max: 2150, format: "comma" },
      version: { kind: "pick", values: ["3.0.0", "3.0.1"] },
      items: { kind: "pick", values: ["3.4", "3.6", "3.8"] },
    },
    signals: {
      "checkout-web:logs": {
        lines: [
          "{{t:-12}} checkout-web ERROR POST /checkout/shipping-options -> shipping-svc 503 (cart items: 4)",
          "{{t:-7}} checkout-web ERROR POST /checkout/shipping-options -> shipping-svc 503 (cart items: 3)",
          "{{t:-2}} checkout-web INFO  POST /checkout/shipping-options 200 duration=210ms (cart items: 1)",
        ],
      },
      "shipping-svc:logs": {
        clue: "carrier-429",
        lines: [
          "{{t:-13}} shipping-svc WARN  carrier-api POST /rates -> 429 Too Many Requests (Retry-After: 60)",
          "{{t:-13}} shipping-svc WARN  carrier-api POST /rates -> 429 Too Many Requests (Retry-After: 60)",
          "{{t:-13}} shipping-svc ERROR quote failed for cart 77120: 3 of 4 item quotes rejected; returning 503",
          "{{t:-4}} shipping-svc WARN  carrier-api POST /rates -> 429 Too Many Requests (Retry-After: 58)",
        ],
      },
      "shipping-svc:metrics": {
        clue: "calls-above-quota",
        lines: [
          "shipping-svc metrics, last 15 min (avg / max)",
          "calls to carrier-api: {{calls}} per minute   (yesterday at this hour: 690)",
          "carrier-api answered 429 Too Many Requests to {{rejectpct}}% of calls",
          "carrier calls per quote request: {{items}}   (was 1.0 until the last deploy)",
          "cpu 22% / 26%",
        ],
      },
      "shipping-svc:recent_deploys": {
        clue: "per-item-quotes",
        lines: [
          "{{t:-55}} shipping-svc v{{version}} deployed to 3/3 replicas",
          "  change: split shipping: ask the carrier for a quote for each item separately, so items can ship from different warehouses",
        ],
      },
      "shipping-svc:config": {
        lines: [
          "config for shipping-svc (changed 55 min ago by deploy v{{version}})",
          "carrier.rates_url = https://api.carrier.example/v4/rates",
          "carrier.retry = 2 times on 429, honours Retry-After",
          "feature.split_shipping = on",
        ],
      },
      "carrier-api:metrics": {
        clue: "carrier-quota",
        lines: [
          "carrier-api, as seen from our account, last 15 min",
          "carrier status page: all systems operational",
          "account plan: 1,200 rate requests per minute",
          "our requests: {{calls}} per minute; over-limit responses (429): {{rejectpct}}%",
        ],
      },
      "quotes-cache:metrics": {
        lines: [
          "quotes-cache metrics, last 15 min (avg / max)",
          "hit rate 22% / 25%   (was 61% before 55 min ago: keys now include the item)",
          "memory 31% / 31%",
          "ops/s 4.1k / 4.6k",
        ],
      },
      "address-svc:logs": {
        distractor: true,
        lines: [
          "{{t:-20}} address-svc WARN  postcode lookup slow for region NE: 1.2 s",
          "{{t:-3}} address-svc WARN  12 addresses flagged as possibly undeliverable in the last 15 min",
        ],
      },
      "edge-lb:metrics": {
        lines: [
          "edge-lb metrics, last 15 min (avg / max)",
          "requests/s 1,310 / 1,480",
          "5xx 0.9% / 1.4%   (only path: POST /checkout/shipping-options)",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [17 * 60, 19 * 60 + 30],
  },
  answer: {
    component: "shipping-svc",
    category: "upstream_rate_limited",
    spoilers: ["too many requests for the plan", "over its quota", "over quota"],
    hints: [
      { text: "Single-item carts work and bigger ones fail. Follow a failing quote to the service that asks the carrier." },
      { text: "The carrier says it is healthy. What is it answering, and how many requests are we sending compared with yesterday?" },
      { text: "Look at what shipping-svc's last deploy changed about how many carrier calls one checkout makes, and the account's limit." },
    ],
    postmortem: {
      summary:
        "shipping-svc's split-shipping release asked the carrier for a separate quote for every item instead of one per cart, and the cache keys changed so most quotes missed the cache. Calls to the carrier rose from about 690 to about 2,000 a minute, past the account's limit of 1,200. The carrier answered the excess with 429, and any cart that had one rejected item quote failed, which hit multi-item carts hardest.",
      timeline: [
        "T-55 min: shipping-svc deploys split shipping (one quote per item)",
        "T-55 min onward: cache hit rate falls from 61% to about 22%",
        "Evening peak: carrier calls pass 1,200 a minute; 429 responses begin",
        "T-13 min: multi-item checkouts start failing",
        "T-0: checkout shipping page fires",
        "Fix: turn split shipping off, batch item quotes into one carrier call, cache per cart, raise the carrier plan, alert on 429 rate",
      ],
      contributingFactors: [
        "Load tests used a carrier stub with no rate limit",
        "No alert on 429 responses from the carrier",
        "Slow postcode lookups in address-svc looked related but were not",
      ],
      idealPath: [
        { component: "checkout-web", action: "logs" },
        { component: "shipping-svc", action: "logs" },
        { component: "shipping-svc", action: "metrics" },
        { component: "carrier-api", action: "metrics" },
        { component: "shipping-svc", action: "recent_deploys" },
      ],
    },
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["application", "vendor_support"],
      mitigations: {
        "shipping-svc:disable_feature": { effect: "resolves", text: "Turned off split shipping. One carrier call per cart again: calls fall to about 700 a minute, 429s stop, and checkouts work within 2 minutes." },
        "shipping-svc:rollback_deploy": { effect: "resolves", text: "Rolled shipping-svc back to the previous version. Carrier calls fall to about 700 a minute and checkouts work again." },
        "shipping-svc:scale_out": { effect: "worse", text: "Added 3 shipping-svc replicas. They send carrier calls in parallel, so more requests are rejected and failures rise to about half of checkouts." },
        "quotes-cache:flush_cache": { effect: "worse", text: "Flushed quotes-cache. Every quote misses at once; carrier calls spike and nearly all multi-item checkouts fail for 10 minutes." },
        "shipping-svc:restart": { effect: "none", text: "shipping-svc restarted. The same share of checkouts keep failing." },
      },
    },
  },
};
