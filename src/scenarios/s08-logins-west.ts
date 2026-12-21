/**
 * Scenario: "Logins fail in one data centre" (advanced).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s08: Scenario = {
  public: {
    id: "logins-fail-one-datacentre",
    version: 1,
    title: "Logins fail in one data centre",
    difficulty: "advanced",
    topics: ["logins", "errors"],
    minutes: 25,
    alert:
      "PAGE (sev 2): login success {{rate}}% (normally 99.5%). Only users served from the west data centre are affected: they sign in, then are logged out on their next click.",
    components: [
      { id: "global-lb", type: "load_balancer", role: "Sends each user to the east or west data centre" },
      { id: "auth-svc", type: "service", role: "Signs login tokens; runs in the east data centre" },
      { id: "app-api-east", type: "service", role: "API servers in the east data centre" },
      { id: "app-api-west", type: "service", role: "API servers in the west data centre" },
      { id: "time-west", type: "service", role: "Time servers (NTP) for the west data centre" },
      { id: "feature-flags", type: "service", role: "Feature flag service" },
      { id: "session-db", type: "database", role: "Postgres for sessions" },
    ],
    links: [
      ["global-lb", "app-api-east"],
      ["global-lb", "app-api-west"],
      ["app-api-east", "auth-svc"],
      ["app-api-west", "auth-svc"],
      ["app-api-west", "time-west"],
      ["app-api-east", "session-db"],
      ["app-api-west", "session-db"],
      ["app-api-west", "feature-flags"],
    ],
    variables: {
      rate: { kind: "int", min: 49, max: 55 },
      offset: { kind: "int", min: 88, max: 97 },
      days: { kind: "int", min: 5, max: 7 },
      fw: { kind: "pick", values: ["FW-318", "FW-322", "FW-327"] },
    },
    signals: {
      "app-api-west:logs": {
        clue: "tokens-from-the-future",
        lines: [
          "{{t:-13}} app-api-west WARN  rejected token for user 71102: issued-at is {{offset}} s after this server's time (allowed 30 s)",
          "{{t:-8}} app-api-west WARN  rejected token for user 40381: issued-at is {{offset}} s after this server's time (allowed 30 s)",
          "{{t:-2}} app-api-west INFO  GET /catalog 200 duration=31ms (no login needed)",
        ],
      },
      "app-api-west:events": {
        clue: "host-time-unsynced",
        lines: [
          "{{t:-60}} chrony on app-api-west-1..8: no selectable time sources, last good sync {{days}} days ago",
          "{{t:-60}} chrony on app-api-west-1..8: system time is {{offset}} s behind the last known reference",
        ],
      },
      "app-api-west:metrics": {
        lines: [
          "app-api-west metrics, last 30 min (avg / max)",
          "requests/s 1,180 / 1,240",
          "401 responses: 47% of authenticated calls (were 0.3% 2 days ago, rising daily)",
          "cpu 42% / 47%",
        ],
      },
      "app-api-east:logs": {
        lines: [
          "{{t:-6}} app-api-east INFO  POST /cart 200 duration=48ms user=55102",
          "{{t:-2}} app-api-east INFO  GET /orders 200 duration=33ms user=71450",
        ],
      },
      "auth-svc:logs": {
        lines: [
          "{{t:-14}} auth-svc INFO  issued token user=71102 (issued-at = signing time, expires in 15 min)",
          "{{t:-9}} auth-svc INFO  issued token user=40381 (issued-at = signing time, expires in 15 min)",
        ],
      },
      "time-west:logs": {
        clue: "time-server-isolated",
        lines: [
          "{{days}} days ago: time-west-1 WARN  upstream pool.ntp.example unreachable (udp/123 timed out)",
          "{{days}} days ago: time-west-2 WARN  upstream pool.ntp.example unreachable (udp/123 timed out)",
          "{{t:-1}} time-west-1 WARN  no upstream for {{days}} days, refusing to serve unsynchronised time",
        ],
      },
      "time-west:config": {
        lines: [
          "config for time-west (no changes in 30 days)",
          "upstream = pool.ntp.example (udp/123)",
          "serve time only when synchronised = yes",
        ],
      },
      "time-west:recent_deploys": {
        clue: "firewall-change",
        lines: [
          "{{days}} days ago: network change {{fw}} applied to the west data centre",
          "  change: tighten outbound rules; allow tcp/443 and tcp/80 only",
        ],
      },
      "feature-flags:logs": {
        distractor: true,
        lines: [
          "2 days ago: feature-flags INFO  flag strict-session-check enabled for all users (stale, owner left the team)",
          "{{t:-1}} feature-flags INFO  evaluations/s 4,200",
        ],
      },
      "global-lb:logs": {
        distractor: true,
        lines: [
          "{{t:-12}} global-lb WARN  rate limit applied to 3 client addresses on /login (credential stuffing rule)",
          "{{t:-4}} global-lb INFO  health checks: east ok, west ok",
        ],
      },
    },
    parSteps: 6,
  },
  answer: {
    component: "time-west",
    category: "clock_skew",
    spoilers: ["skew", "drift"],
    hints: [
      { text: "East users are fine and every token comes from the same auth-svc. What does west say when it rejects a token?" },
      { text: "A token that looks like it was issued in the future means two machines disagree about the time. Which machines keep time in the west?" },
      { text: "Look at the west time servers' logs and what changed on the west network around when they lost their upstream." },
    ],
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["network", "platform"],
      mitigations: {
        "global-lb:failover": { effect: "resolves", text: "Sent all users to the east data centre. Logins work for everyone again; east runs at 85% capacity." },
        "app-api-west:restart": { effect: "none", text: "The west API servers restarted and are healthy, but they reject new tokens the same way." },
        "time-west:restart": { effect: "none", text: "The west time servers restarted and still cannot reach any upstream." },
        "auth-svc:rotate_credentials": { effect: "worse", text: "Rotated the token signing key. Every user in both data centres is logged out once, and the west still rejects new tokens." },
      },
    },
    postmortem: {
      summary:
        "A firewall change in the west data centre blocked outbound NTP (udp/123), so the west time servers lost their upstream and the west API hosts stopped syncing. Their clocks fell further behind each day; once they were more than 30 seconds behind the east, tokens signed by auth-svc looked like they were issued in the future and west servers rejected them.",
      timeline: [
        "About a week ago: firewall change allows only tcp/80 and tcp/443 outbound in the west",
        "Same day: west time servers lose their upstream; hosts stop syncing",
        "Daily: west clocks fall further behind; 401s rise a little each day",
        "Today: the gap passes the 30 s token tolerance for most requests; logins fail in the west",
        "T-0: login success page fires",
        "Fix: allow udp/123 to the NTP pool, resync hosts, alert on clock offset and on time servers without an upstream",
      ],
      contributingFactors: [
        "No alert on host clock offset",
        "Time servers kept no record in monitoring when they lost their upstream",
        "A stale feature flag and a rate-limit rule drew attention away from time",
      ],
      idealPath: [
        { component: "app-api-west", action: "logs" },
        { component: "auth-svc", action: "logs" },
        { component: "app-api-west", action: "events" },
        { component: "time-west", action: "logs" },
        { component: "time-west", action: "recent_deploys" },
      ],
    },
  },
};
