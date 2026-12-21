/**
 * Scenario: "Search slows to a crawl" (intermediate).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s11: Scenario = {
  public: {
    id: "search-slows-to-a-crawl",
    version: 1,
    title: "Search slows to a crawl",
    difficulty: "intermediate",
    topics: ["search", "latency"],
    minutes: 20,
    alert:
      "PAGE (sev 2): search p99 latency {{p99}} s for 9 minutes (normally 0.3 s). Some searches time out with an error. Product pages and checkout are fine.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer and API gateway" },
      { id: "web-frontend", type: "service", role: "Shop pages, including the search box" },
      { id: "search-svc", type: "service", role: "Parses queries and ranks results; 8 pods" },
      { id: "search-index", type: "database", role: "Search index cluster" },
      { id: "autoscaler", type: "service", role: "Adds and removes pods based on load" },
      { id: "recs-svc", type: "service", role: "Recommendations shown next to results" },
    ],
    links: [
      ["edge-lb", "web-frontend"],
      ["edge-lb", "search-svc"],
      ["web-frontend", "search-svc"],
      ["web-frontend", "recs-svc"],
      ["search-svc", "search-index"],
    ],
    variables: {
      p99: { kind: "pick", values: ["7.2", "7.9", "8.4"] },
      share: { kind: "int", min: 41, max: 48 },
      partnerqps: { kind: "int", min: 380, max: 460 },
      key: { kind: "pick", values: ["pk_feed_7c1e", "pk_feed_19ab", "pk_feed_e402"] },
      recsver: { kind: "pick", values: ["4.2.0", "4.2.1"] },
    },
    signals: {
      "web-frontend:logs": {
        lines: [
          "{{t:-8}} web-frontend WARN  GET /search?q=red+shoes slow: search-svc took 6912ms",
          "{{t:-5}} web-frontend ERROR GET /search?q=garden+hose -> search-svc timeout after 8000ms",
          "{{t:-1}} web-frontend INFO  GET /product/3381 200 duration=61ms",
        ],
      },
      "search-svc:metrics": {
        clue: "cpu-pinned",
        lines: [
          "search-svc metrics, last 15 min (avg / max)",
          "cpu 97% / 100% on all 8 pods   (normally 35%)",
          "cpu throttled time: 62% of each period",
          "requests/s 1,020 / 1,090   (normally about 600)",
          "latency p99 {{p99}} s",
          "memory 48% / 49%",
        ],
      },
      "search-svc:processes": {
        lines: [
          "search-svc (pod 3 of 8): 32 worker threads",
          "threads running query parsing: 31 / 32",
          "top frames: QueryParser.expandWildcards (71%), Ranker.score (14%)",
        ],
      },
      "search-svc:logs": {
        clue: "expensive-queries-one-client",
        lines: [
          '{{t:-10}} search-svc WARN  slow query 4210ms client={{key}} q="*a*" page=812',
          '{{t:-7}} search-svc WARN  slow query 3988ms client={{key}} q="*e*" page=1044',
          '{{t:-3}} search-svc WARN  slow query 4502ms client={{key}} q="*o*" page=1310',
          '{{t:-1}} search-svc INFO  query 212ms client=web q="desk lamp"',
        ],
      },
      "edge-lb:logs": {
        clue: "one-key-floods-search",
        lines: [
          "{{t:-11}} edge-lb INFO  top API keys on /api/search, last 10 min: {{key}} {{share}}% of requests ({{partnerqps}}/s), web 52%",
          "{{t:-11}} edge-lb INFO  {{key}} belongs to: partner product-feed integration (no per-key rate limit configured)",
          "{{t:-2}} edge-lb INFO  health checks: all backends healthy",
        ],
      },
      "autoscaler:logs": {
        clue: "at-max-replicas",
        lines: [
          "{{t:-9}} autoscaler INFO  search-svc cpu 96% > target 60%: scale 6 -> 8 pods",
          "{{t:-6}} autoscaler WARN  search-svc wants 14 pods but maxReplicas = 8",
          "{{t:-1}} autoscaler WARN  search-svc wants 15 pods but maxReplicas = 8",
        ],
      },
      "search-index:metrics": {
        lines: [
          "search-index metrics, last 15 min (avg / max)",
          "cpu 41% / 47%",
          "query p99 38 ms / 55 ms",
          "heap 58% / 60%",
        ],
      },
      "recs-svc:recent_deploys": {
        distractor: true,
        lines: [
          "{{t:-14}} recs-svc v{{recsver}} deployed to 4/4 replicas",
          "  change: new ranking model for 'similar items'",
        ],
      },
      "recs-svc:metrics": {
        distractor: true,
        lines: [
          "recs-svc metrics, last 15 min (avg / max)",
          "cpu 58% / 66%   (new model is heavier)",
          "latency p99 140 ms / 180 ms",
          "error rate 0.1%",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [10 * 60, 16 * 60],
  },
  answer: {
    component: "search-svc",
    category: "cpu_saturation",
    spoilers: ["out of cpu", "cpu-bound", "cpu bound"],
    hints: [
      { text: "The index answers in milliseconds. Look at the service in front of it: what is it short of?" },
      { text: "Something about the requests changed, not the code. Who is sending search traffic, and what kind of queries?" },
      { text: "Compare search-svc's CPU with its pod limit, and look at which client's queries are slow." },
    ],
    postmortem: {
      summary:
        "A partner's product-feed integration started paging through search with leading-wildcard queries such as \"*a*\", about 400 a second. Each one is costly to parse and expand, so search-svc's CPU hit 100% on every pod. The autoscaler wanted twice as many pods but was capped at 8, so all searches queued and slowed to 7-8 seconds.",
      timeline: [
        "T-14 min: recs-svc deploys a new model (unrelated)",
        "T-11 min: the partner feed starts paging through search with wildcard queries",
        "T-9 min: search-svc CPU passes 95%; autoscaler scales to its 8-pod cap",
        "T-6 min: autoscaler wants 14 pods but is capped",
        "T-0: search latency page fires",
        "Fix: rate-limit the partner key, reject leading wildcards from API clients, give partners a bulk export instead of search paging",
      ],
      contributingFactors: [
        "No per-key rate limit on the public search API",
        "Leading-wildcard queries were allowed from API clients",
        "The pod cap hid the true demand; a heavier recs-svc model drew attention",
      ],
      idealPath: [
        { component: "web-frontend", action: "logs" },
        { component: "search-svc", action: "metrics" },
        { component: "search-svc", action: "logs" },
        { component: "edge-lb", action: "logs" },
        { component: "autoscaler", action: "logs" },
      ],
    },
    response: {
      severity: "sev2",
      impact: "minor",
      teams: ["application", "platform"],
      mitigations: {
        "edge-lb:shed_load": { effect: "resolves", text: "Rate-limited the heaviest API key on /api/search to 20 requests a second. search-svc CPU falls to 40% and search p99 is back to 0.3 s within 2 minutes." },
        "search-svc:scale_out": { effect: "helps", text: "Raised search-svc to 16 pods. CPU per pod falls to 70% and p99 drops to about 1.5 s, still well above normal." },
        "search-svc:restart": { effect: "none", text: "search-svc pods restarted. They are busy again within a minute." },
        "search-index:add_capacity": { effect: "none", text: "Added nodes to search-index. Index queries were already fast; search is just as slow." },
        "recs-svc:rollback_deploy": { effect: "none", text: "Rolled recs-svc back. Search is just as slow." },
      },
    },
  },
};
