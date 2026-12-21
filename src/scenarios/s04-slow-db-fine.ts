/**
 * Scenario: "Slow, but the database looks fine" (intermediate).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s04: Scenario = {
  public: {
    id: "slow-but-database-fine",
    version: 1,
    title: "Slow, but the database looks fine",
    difficulty: "intermediate",
    topics: ["storefront", "latency"],
    minutes: 20,
    alert:
      "PAGE (sev 2): storefront p99 latency above 1.5 s for 10 minutes (now {{p99s}} s). Error rate is normal. The database team says inventory-db is healthy.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "storefront", type: "service", role: "Product and stock pages" },
      { id: "inventory-api", type: "service", role: "Stock levels and reservations" },
      { id: "pricing-api", type: "service", role: "Prices and discounts" },
      { id: "inventory-db", type: "database", role: "Postgres for stock data" },
      { id: "report-job", type: "service", role: "Nightly and on-demand stock reports" },
    ],
    links: [
      ["edge-lb", "storefront"],
      ["storefront", "inventory-api"],
      ["storefront", "pricing-api"],
      ["inventory-api", "inventory-db"],
      ["inventory-api", "pricing-api"],
      ["report-job", "inventory-db"],
    ],
    variables: {
      p99s: { kind: "pick", values: ["5.8", "6.1", "6.4"] },
      waiting: { kind: "int", min: 140, max: 220 },
      version: { kind: "pick", values: ["2.14.0", "2.14.1", "2.15.0"] },
      pricingp99: { kind: "int", min: 880, max: 990 },
      reportms: { kind: "int", min: 7800, max: 9400 },
      dbconns: { kind: "int", min: 38, max: 52 },
    },
    signals: {
      "storefront:logs": {
        lines: [
          "{{t:-9}} storefront WARN  GET /product/5521 slow: inventory-api took 5012ms",
          "{{t:-6}} storefront WARN  GET /product/1934 slow: inventory-api took 4987ms",
          "{{t:-2}} storefront INFO  GET /product/7720 200 duration=5106ms (inventory-api 5003ms, pricing-api 41ms)",
        ],
      },
      "storefront:metrics": {
        lines: [
          "storefront metrics, last 15 min (avg / max)",
          "latency p99 3.9 s / {{p99s}} s",
          "error rate 0.3% / 0.4%",
          "cpu 29% / 33%",
          "time spent waiting on inventory-api: 92% of request time",
        ],
      },
      "inventory-api:logs": {
        clue: "pool-wait",
        lines: [
          "{{t:-11}} inventory-api WARN  db pool: waiting for a connection (active=20, idle=0, waiting=63)",
          "{{t:-7}} inventory-api WARN  db pool: waiting for a connection (active=20, idle=0, waiting={{waiting}})",
          "{{t:-7}} inventory-api WARN  db pool: acquire took 4810ms",
          "{{t:-3}} inventory-api ERROR db pool: acquire timed out after 5000ms (request served from fallback stock estimate)",
          "{{t:-1}} inventory-api INFO  POST /reserve 200 duration=5340ms",
        ],
      },
      "inventory-api:metrics": {
        clue: "pool-saturated",
        lines: [
          "inventory-api metrics, last 15 min (avg / max)",
          "cpu 17% / 21%",
          "db pool in use: 20 / 20 (max) for 11 min",
          "requests waiting for a db connection: 96 / {{waiting}}",
          "latency p99 4.1 s / 5.3 s",
        ],
      },
      "inventory-api:config": {
        lines: [
          "config for inventory-api (no changes in the last 24 h)",
          "db.pool.max = 20",
          "db.pool.acquire_timeout_ms = 5000",
          "pricing.timeout_ms = 2000",
        ],
      },
      "inventory-api:recent_deploys": {
        clue: "deploy-holds-connection",
        lines: [
          "{{t:-41}} inventory-api v{{version}} deployed to 3/3 replicas (healthy checks passed)",
          "  change: reserve stock at add-to-cart instead of at checkout",
          "  change: /reserve now opens a database transaction, then calls pricing-api for the final price, then commits",
        ],
      },
      "inventory-api:processes": {
        lines: [
          "inventory-api: 3 replicas, 64 request threads each",
          "threads blocked waiting for a db connection: 58 / 64 (replica 1), 60 / 64 (replica 2), 57 / 64 (replica 3)",
          "threads running: 6 / 64",
        ],
      },
      "inventory-api:dependencies": {
        lines: [
          "inventory-api -> dependencies, last 15 min",
          "inventory-db       OK   p99 11 ms    errors 0.0%",
          "pricing-api        OK   p99 {{pricingp99}} ms   errors 0.1%",
        ],
      },
      "pricing-api:metrics": {
        lines: [
          "pricing-api metrics, last 15 min (avg / max)",
          "latency p99 {{pricingp99}} ms / 1020 ms   (normal for full price calculation)",
          "error rate 0.1%",
          "cpu 44% / 49%",
        ],
      },
      "inventory-db:metrics": {
        lines: [
          "inventory-db metrics, last 15 min (avg / max)",
          "cpu 58% / 66%",
          "connections {{dbconns}} / 61 (limit 400)",
          "query p99 11 ms / 19 ms",
          "transactions open longer than 500 ms: 60 (were 0 before 41 min ago)",
        ],
      },
      "inventory-db:logs": {
        distractor: true,
        lines: [
          "{{t:-20}} inventory-db LOG  duration: {{reportms}} ms  statement: SELECT sku, sum(qty) FROM stock_movements GROUP BY sku (application_name=report-job)",
          "{{t:-4}} inventory-db LOG  checkpoint complete: wrote 912 buffers",
        ],
      },
      "report-job:logs": {
        distractor: true,
        lines: [
          "{{t:-20}} report-job INFO  on-demand stock report requested by finance",
          "{{t:-20}} report-job INFO  report finished in {{reportms}} ms, 18,204 rows",
        ],
      },
      "report-job:metrics": {
        lines: ["report-job metrics, last 15 min", "runs: 1", "cpu 3% / 61% (during the run)"],
      },
    },
    parSteps: 6,
    alertWindow: [12 * 60, 13 * 60 + 30],
  },
  answer: {
    component: "inventory-api",
    category: "connection_pool_exhausted",
    spoilers: ["exhausted", "pool is full", "pool exhaustion"],
    hints: [
      { text: "The database answers queries in milliseconds. Look at what happens inside the calling service before a query is even sent." },
      { text: "Compare how many database connections inventory-api may hold with how many requests are waiting for one." },
      { text: "Something changed in inventory-api about 40 minutes ago that makes each request keep its connection much longer." },
    ],
    response: {
      severity: "sev2",
      impact: "minor",
      teams: ["application"],
      mitigations: {
        "inventory-api:rollback_deploy": { effect: "resolves", text: "Rolled back inventory-api. Each request holds its database connection for milliseconds again, and storefront p99 drops below 400 ms within 3 minutes." },
        "inventory-api:add_capacity": { effect: "helps", text: "Raised inventory-api's database connections from 20 to 40 per replica. Latency halves but stays above the alert line." },
        "inventory-api:scale_out": { effect: "helps", text: "Added 3 inventory-api replicas. Waiting requests fall and p99 drops to about 2 s, still above the alert line." },
        "inventory-db:restart": { effect: "worse", text: "inventory-db restarted and dropped every open connection. Errors spike for 90 seconds, then latency returns to where it was." },
      },
    },
    postmortem: {
      summary:
        "inventory-api's 20-connection database pool ran out. A deploy 41 minutes earlier made /reserve open a transaction and then call pricing-api (about 900 ms) before committing, so each request held a connection roughly 50 times longer. Requests queued for a connection and storefront slowed to about 6 seconds, while the database itself stayed fast.",
      timeline: [
        "T-41 min: inventory-api deploys the reserve-at-add-to-cart change",
        "T-30 min: lunchtime traffic rises; connections are held for about 1 s each",
        "T-11 min: pool reaches 20/20; requests start queueing",
        "T-10 min: storefront p99 crosses 1.5 s",
        "T-0: latency page fires",
        "Fix: roll back, then move the pricing call before the transaction and add a pool-wait alert",
      ],
      contributingFactors: [
        "A network call was made while a database transaction was open",
        "No alert on pool wait time; only on end-user latency",
        "The on-demand report query was slow but unrelated, and drew attention to the database",
      ],
      idealPath: [
        { component: "storefront", action: "logs" },
        { component: "inventory-api", action: "logs" },
        { component: "inventory-api", action: "metrics" },
        { component: "inventory-db", action: "metrics" },
        { component: "inventory-api", action: "recent_deploys" },
        { component: "inventory-api", action: "config" },
      ],
    },
  },
  // Variant 2: same alert and system, but the time goes into a slow outside service behind pricing-api.
  variants: [
    {
      variables: {
        timeouts: { kind: "int", min: 27, max: 36 },
        fxcalls: { kind: "int", min: 410, max: 520 },
      },
      removeSignals: [
        "inventory-api:logs",
        "inventory-api:metrics",
        "inventory-api:recent_deploys",
        "inventory-api:processes",
        "inventory-api:dependencies",
        "inventory-db:metrics",
      ],
      signals: {
        "storefront:logs": {
          clue: "pricing-slow",
          lines: [
            "{{t:-9}} storefront WARN  GET /product/5521 slow: pricing-api took 5021ms",
            "{{t:-6}} storefront WARN  GET /product/1934 slow: pricing-api took 5007ms",
            "{{t:-2}} storefront INFO  GET /product/7720 200 duration=5098ms (inventory-api 38ms, pricing-api 5011ms)",
          ],
        },
        "storefront:metrics": {
          lines: [
            "storefront metrics, last 15 min (avg / max)",
            "latency p99 3.8 s / {{p99s}} s",
            "error rate 0.3% / 0.4%",
            "cpu 27% / 31%",
            "time spent waiting on pricing-api: 91% of request time",
          ],
        },
        "pricing-api:logs": {
          clue: "rates-wait",
          lines: [
            "{{t:-12}} pricing-api WARN  currency-rates GET https://rates.fx.example/v1/latest timed out after 5000ms, using last known rates",
            "{{t:-8}} pricing-api WARN  currency-rates GET https://rates.fx.example/v1/latest timed out after 5000ms, using last known rates",
            "{{t:-3}} pricing-api WARN  currency-rates GET https://rates.fx.example/v1/latest timed out after 5000ms, using last known rates",
            "{{t:-1}} pricing-api INFO  GET /price/7720 200 duration=5006ms",
          ],
        },
        "pricing-api:metrics": {
          lines: [
            "pricing-api metrics, last 15 min (avg / max)",
            "latency p99 4.9 s / 5.1 s   (normal: 120 ms)",
            "error rate 0.1%",
            "cpu 8% / 11%   (threads mostly waiting)",
          ],
        },
        "pricing-api:dependencies": {
          clue: "rates-provider-timeouts",
          lines: [
            "pricing-api -> dependencies, last 15 min",
            "currency-rates (rates.fx.example)   SLOW  p99 5000 ms (timeout)   timeouts {{timeouts}}%   calls {{fxcalls}}/min",
            "discount-rules (in process)          OK    p99 2 ms",
          ],
        },
        "pricing-api:config": {
          clue: "rates-on-every-request",
          lines: [
            "config for pricing-api (no changes in the last 24 h)",
            "currency_rates.url = https://rates.fx.example/v1/latest",
            "currency_rates.timeout_ms = 5000",
            "currency_rates.refresh = on every request (cache disabled since the last incident review)",
          ],
        },
        "pricing-api:events": {
          lines: [
            "{{t:-13}} status-watch: rates.fx.example reports degraded performance in one region",
          ],
        },
        "inventory-api:dependencies": {
          lines: [
            "inventory-api -> dependencies, last 15 min",
            "inventory-db       OK   p99 9 ms     errors 0.0%",
            "pricing-api        SLOW p99 5010 ms  errors 0.1%",
          ],
        },
      },
      answer: {
        component: "pricing-api",
        category: "dependency_timeout",
        spoilers: ["timeout on a dependency", "dependency is slow"],
        hints: [
          { text: "The database is fine. Find which service storefront spends its time waiting for." },
          { text: "That service is not busy: its threads are waiting. What is it waiting for, and how long does it wait each time?" },
          { text: "Look at pricing-api's dependencies and its settings for calling them." },
        ],
        postmortem: {
          summary:
            "The outside currency-rates provider slowed down in one region. pricing-api fetched rates on every request and waited up to 5 seconds before falling back to the last known rates, so every product page waited about 5 seconds for prices. Nothing in our own system was overloaded.",
          timeline: [
            "Weeks before: the rates cache was turned off after an incident review, so rates are fetched on every request",
            "T-13 min: the rates provider reports degraded performance in one region",
            "T-12 min: pricing-api calls start taking the full 5 s before falling back",
            "T-10 min: storefront p99 passes 1.5 s",
            "T-0: latency page fires",
            "Fix: cache rates for 60 seconds, cut the timeout to 300 ms with a fallback, alert on dependency latency",
          ],
          contributingFactors: [
            "A slow optional dependency sat on the critical path of every page",
            "The timeout was far longer than the time users will wait",
            "The slow report query on inventory-db looked suspicious but was unrelated",
          ],
          idealPath: [
            { component: "storefront", action: "logs" },
            { component: "pricing-api", action: "logs" },
            { component: "pricing-api", action: "dependencies" },
            { component: "pricing-api", action: "config" },
          ],
        },
        response: {
          severity: "sev2",
          impact: "minor",
          teams: ["application", "vendor_support"],
          mitigations: {
            "pricing-api:disable_feature": { effect: "resolves", text: "Turned off live currency rates. pricing-api uses the last known rates and answers in 40 ms; storefront p99 falls below 400 ms." },
            "pricing-api:scale_out": { effect: "none", text: "Added 3 pricing-api replicas. Each request still waits just as long." },
            "inventory-api:rollback_deploy": { effect: "none", text: "Rolled back inventory-api. Pages are as slow as before." },
            "inventory-db:restart": { effect: "worse", text: "inventory-db restarted and dropped every open connection. Errors spike for 90 seconds, then pages are as slow as before." },
          },
        },
      },
    },
  ],
};
