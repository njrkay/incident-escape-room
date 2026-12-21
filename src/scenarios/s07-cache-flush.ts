/**
 * Scenario: "The database melts down mid-afternoon" (advanced).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s07: Scenario = {
  public: {
    id: "afternoon-database-meltdown",
    version: 1,
    title: "The database melts down mid-afternoon",
    difficulty: "advanced",
    topics: ["product-pages", "latency"],
    minutes: 25,
    alert:
      "PAGE (sev 1): product pages timing out. product-db CPU at {{dbcpu}}% for 10 minutes and connections near the limit. Checkout is slow too.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "product-web", type: "service", role: "Product pages" },
      { id: "product-api", type: "service", role: "Product details and prices" },
      { id: "product-cache", type: "cache", role: "Redis in front of product-db" },
      { id: "product-db", type: "database", role: "Postgres for products and prices" },
      { id: "ops-console", type: "service", role: "Internal admin tool and scheduled maintenance jobs" },
      { id: "report-job", type: "service", role: "Merchandising reports" },
    ],
    links: [
      ["edge-lb", "product-web"],
      ["product-web", "product-api"],
      ["product-api", "product-cache"],
      ["product-api", "product-db"],
      ["ops-console", "product-cache"],
      ["ops-console", "product-db"],
      ["report-job", "product-db"],
    ],
    variables: {
      dbcpu: { kind: "int", min: 96, max: 99 },
      conns: { kind: "int", min: 371, max: 394 },
      concurrent: { kind: "int", min: 1400, max: 2300 },
      keysafter: { kind: "int", min: 31000, max: 52000, format: "comma" },
      opsip: { kind: "pick", values: ["10.4.2.17", "10.4.2.31", "10.4.3.9"] },
      cachecpu: { kind: "int", min: 68, max: 79 },
      reportms: { kind: "int", min: 11000, max: 14800 },
    },
    signals: {
      "product-web:logs": {
        lines: [
          "{{t:-10}} product-web WARN  GET /p/77812 product-api timeout after 3000ms",
          "{{t:-6}} product-web WARN  GET /p/1203 product-api timeout after 3000ms",
          "{{t:-1}} product-web INFO  GET /p/554 200 duration=2810ms",
        ],
      },
      "product-api:logs": {
        clue: "same-key-misses",
        lines: [
          "{{t:-12}} product-api INFO  cache miss product:77812 -> loading from product-db",
          "{{t:-12}} product-api INFO  cache miss product:77812 -> loading from product-db",
          "{{t:-12}} product-api INFO  cache miss product:77812 -> loading from product-db",
          "{{t:-11}} product-api WARN  {{concurrent}} concurrent loads from product-db for the same 200 product ids",
          "{{t:-3}} product-api WARN  product-db query timeout after 2500ms (product:1203)",
        ],
      },
      "product-api:metrics": {
        lines: [
          "product-api metrics, last 15 min (avg / max)",
          "latency p99 2.6 s / 3.0 s",
          "cache hit rate 41% / 96%   (fell 12 min ago)",
          "queries to product-db per second: 3,900 / 21,000   (normally about 800)",
        ],
      },
      "product-api:config": {
        lines: [
          "config for product-api (no changes in the last 24 h)",
          "cache.ttl_seconds = 3600 (same for every key)",
          "cache.on_miss = load from product-db, then write to cache",
          "db.pool.max = 50 per replica, 8 replicas",
        ],
      },
      "product-cache:metrics": {
        clue: "hit-rate-cliff",
        lines: [
          "product-cache metrics, last 30 min (per 5 min)",
          "time        keys   hit rate   cpu",
          "{{tm:-25}}  2,104,880     96.4%   14%",
          "{{tm:-20}}  2,105,112     96.3%   14%",
          "{{tm:-15}}  2,105,407     96.5%   15%",
          "{{tm:-10}}     {{keysafter}}      3.1%   {{cachecpu}}%",
          "{{tm:-5}}    612,930     38.0%   44%",
        ],
      },
      "product-cache:logs": {
        clue: "flushall",
        lines: [
          "{{t:-12}} product-cache NOTICE  FLUSHALL received from {{opsip}} (client name: ops-console)",
          "{{t:-12}} product-cache NOTICE  DB 0: 0 keys",
          "{{t:-9}} product-cache NOTICE  clients connected: 1,604 (normally about 400)",
        ],
      },
      "product-cache:events": {
        lines: ["{{t:-12}} scheduler: maintenance job clear-stale-prices started by ops-console (weekly, first run since an update)"],
      },
      "ops-console:logs": {
        clue: "job-flushes-everything",
        lines: [
          "{{t:-12}} ops-console INFO  job clear-stale-prices v2 started",
          "{{t:-12}} ops-console INFO  clear-stale-prices: clearing cache scope=ALL (expected scope=price:*)",
          "{{t:-12}} ops-console INFO  job clear-stale-prices finished in 41 ms",
        ],
      },
      "ops-console:recent_deploys": {
        lines: [
          "{{t:-2880}} ops-console v5.2.0 deployed",
          "  change: maintenance jobs read their cache scope from the new jobs config format",
        ],
      },
      "product-db:metrics": {
        lines: [
          "product-db metrics, last 15 min (avg / max)",
          "cpu 88% / {{dbcpu}}%",
          "connections 352 / {{conns}} (limit 400)",
          "queries/s 3,900 / 21,000   (normally about 800, mostly the same SELECT by id)",
          "query p99 900 ms / 2.4 s",
        ],
      },
      "product-db:logs": {
        lines: [
          "{{t:-11}} product-db LOG  duration: 1840 ms  statement: SELECT * FROM products WHERE id = $1",
          "{{t:-11}} product-db LOG  duration: 1912 ms  statement: SELECT * FROM products WHERE id = $1",
          "{{t:-8}} product-db LOG  duration: {{reportms}} ms  statement: SELECT category, avg(price) FROM products GROUP BY category (application_name=report-job)",
          "{{t:-2}} product-db LOG  duration: 640 ms  statement: SELECT * FROM products WHERE id = $1",
        ],
      },
      "report-job:logs": {
        distractor: true,
        lines: [
          "{{t:-8}} report-job INFO  merchandising report started (scheduled, daily)",
          "{{t:-8}} report-job INFO  report finished in {{reportms}} ms",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [14 * 60, 16 * 60],
  },
  answer: {
    component: "product-cache",
    category: "cache_stampede",
    spoilers: ["stampede", "thundering herd", "dog-pile", "dogpile"],
    hints: [
      { text: "The database is overloaded, but is it doing new kinds of work, or far more of the same simple query?" },
      { text: "Something in front of the database stopped absorbing reads about 12 minutes before the page." },
      { text: "Look at product-cache's metrics and logs around the moment its hit rate changed, and who caused it." },
    ],
    response: {
      severity: "sev1",
      impact: "major",
      teams: ["database", "application"],
      mitigations: {
        "product-api:shed_load": { effect: "resolves", text: "Rejected 40% of product page requests early. product-db CPU falls to 70%, the cache refills, and pages recover within 8 minutes; then the limit is lifted." },
        "product-db:add_capacity": { effect: "helps", text: "Doubled product-db's CPU. Timeouts fall by half while the cache slowly refills." },
        "product-cache:flush_cache": { effect: "worse", text: "Flushed product-cache. Every request misses at once and product-db CPU pins at 100% for another 10 minutes." },
        "product-cache:restart": { effect: "worse", text: "product-cache restarted empty. The few keys that had been refilled are gone and database load climbs again." },
        "product-db:failover": { effect: "worse", text: "Failed over to the standby, whose memory holds none of the hot rows. Queries get even slower for 5 minutes." },
      },
    },
    postmortem: {
      summary:
        "A maintenance job in ops-console, changed by a deploy two days earlier, flushed the whole product cache instead of only price keys. Every product page then missed the cache at once, and thousands of identical loads for the same products hit product-db together, pushing its CPU close to 100% until the cache slowly refilled.",
      timeline: [
        "T-2 days: ops-console v5.2.0 changes how maintenance jobs read their cache scope",
        "T-12 min: weekly job clear-stale-prices runs with scope ALL and flushes product-cache",
        "T-12 to T-10 min: hit rate falls from 96% to 3%; identical product loads pile onto product-db",
        "T-10 min: product-db CPU passes 95%; product pages time out",
        "T-0: page fires",
        "Fix: fix the job's scope, add request coalescing (one load per key) and TTL jitter, protect FLUSHALL behind an admin role",
      ],
      contributingFactors: [
        "No request coalescing: each cache miss triggered its own database query",
        "Every key had the same TTL, so the cache could not refill gradually",
        "The daily report query was slow but unrelated, and looked like a suspect",
      ],
      idealPath: [
        { component: "product-db", action: "metrics" },
        { component: "product-api", action: "logs" },
        { component: "product-api", action: "metrics" },
        { component: "product-cache", action: "metrics" },
        { component: "product-cache", action: "logs" },
        { component: "ops-console", action: "logs" },
      ],
    },
  },
};
