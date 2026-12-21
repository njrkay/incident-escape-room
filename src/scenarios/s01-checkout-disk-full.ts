/**
 * Scenario: "Checkout errors at lunch peak" (beginner).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s01: Scenario = {
  public: {
    id: "checkout-errors-lunch-peak",
    version: 1,
    title: "Checkout errors at lunch peak",
    difficulty: "beginner",
    topics: ["checkout", "errors"],
    minutes: 15,
    alert:
      'PAGE (sev 2): checkout error rate above 2% for 6 minutes. Customers see "Something went wrong" when placing an order. Browsing the shop still works.',
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer for the shop" },
      { id: "checkout-web", type: "service", role: "Checkout pages and the place-order button" },
      { id: "orders-api", type: "service", role: "Creates and reads orders" },
      { id: "orders-db", type: "database", role: "Postgres primary that stores orders" },
      { id: "session-cache", type: "cache", role: "Redis for login sessions" },
    ],
    links: [
      ["edge-lb", "checkout-web"],
      ["checkout-web", "orders-api"],
      ["checkout-web", "session-cache"],
      ["orders-api", "orders-db"],
    ],
    variables: {
      errpct: { kind: "int", min: 14, max: 22 },
      retries: { kind: "int", min: 3, max: 4 },
      cpu: { kind: "int", min: 74, max: 83 },
      walfiles: { kind: "int", min: 25900, max: 26750, format: "comma" },
      walgb: { kind: "int", min: 405, max: 418 },
      evicted: { kind: "int", min: 900, max: 1500 },
      bucket: { kind: "pick", values: ["orders-wal-archive", "shop-db-wal", "orders-pitr"] },
    },
    signals: {
      "checkout-web:logs": {
        lines: [
          "{{t:-6}} checkout-web ERROR POST /api/orders -> orders-api 500 (attempt 1 of {{retries}})",
          "{{t:-6}} checkout-web ERROR POST /api/orders -> orders-api 500 (attempt 2 of {{retries}})",
          "{{t:-3}} checkout-web WARN  place-order failed for 312 sessions in the last 5 min",
          "{{t:-1}} checkout-web INFO  GET /cart 200 duration=44ms",
          "{{t:-1}} checkout-web INFO  GET /products/1182 200 duration=38ms",
        ],
      },
      "checkout-web:metrics": {
        lines: [
          "checkout-web metrics, last 15 min (avg / max)",
          "cpu 61% / {{cpu}}%   (rose 6 min ago)",
          "requests/s 640 / 1910   (retries count as requests)",
          "error rate 4% / {{errpct}}%   (all on POST /api/orders)",
          "latency p99 140 ms / 310 ms",
        ],
      },
      "orders-api:logs": {
        clue: "api-write-errors",
        lines: [
          '{{t:-6}} orders-api ERROR insert into orders failed: could not extend file "base/16384/24576": No space left on device',
          "{{t:-6}} orders-api ERROR POST /orders 500 duration=12ms",
          '{{t:-3}} orders-api ERROR insert into order_items failed: could not extend file "base/16384/24611": No space left on device',
          "{{t:-1}} orders-api INFO  GET /orders/88213 200 duration=9ms",
        ],
      },
      "orders-api:metrics": {
        lines: [
          "orders-api metrics, last 15 min (avg / max)",
          "cpu 22% / 25%",
          "reads (GET): 300/s, errors 0.0%, p99 18 ms",
          "writes (POST): 41/s, errors 100% since 6 min ago, p99 14 ms",
        ],
      },
      "orders-db:disk": {
        clue: "db-volume-at-100",
        lines: [
          "Filesystem      Size  Used Avail Use% Mounted on",
          "/dev/nvme0n1p1   50G   15G   35G  30% /",
          "/dev/nvme1n1    500G  500G     0 100% /var/lib/postgresql",
          "",
          "largest directories under /var/lib/postgresql/16/main:",
          "  pg_wal   {{walgb}}G   ({{walfiles}} WAL segment files of 16 MB)",
          "  base      86G",
        ],
      },
      "orders-db:logs": {
        clue: "db-no-space",
        lines: [
          "{{t:-7}} orders-db LOG  archive command failed with exit code 1",
          "{{t:-7}} orders-db DETAIL  The failed archive command was: wal-upload archive://{{bucket}}/",
          '{{t:-6}} orders-db ERROR  could not extend file "base/16384/24576": No space left on device',
          "{{t:-6}} orders-db HINT  Check free disk space.",
          "{{t:-2}} orders-db LOG  archive command failed with exit code 1",
        ],
      },
      "orders-db:metrics": {
        lines: [
          "orders-db metrics, last 15 min (avg / max)",
          "cpu 21% / 24%",
          "connections 74 / 80 (limit 400)",
          "write transactions/s: 41 -> 0 since 6 min ago",
          "volume /var/lib/postgresql used: 98% -> 100%",
        ],
      },
      "orders-db:events": {
        clue: "archive-failing",
        lines: [
          "{{t:-190}} secrets-rotator: rotated credentials for role wal-uploader",
          "{{t:-189}} backup-agent: WAL upload to archive://{{bucket}} failed: AccessDenied (repeats every minute)",
          "{{t:-30}} volume-monitor: /var/lib/postgresql at 94%",
        ],
      },
      "orders-db:config": {
        lines: [
          "config for orders-db (no changes in the last 24 h)",
          "archive_mode = on",
          "archive_command = 'wal-upload archive://{{bucket}}/'",
          "max_wal_size = 4GB",
          "max_connections = 400",
        ],
      },
      "session-cache:logs": {
        distractor: true,
        lines: [
          "{{t:-9}} session-cache WARNING  maxmemory reached, evicted {{evicted}} keys (policy allkeys-lru)",
          "{{t:-2}} session-cache NOTICE  clients connected: 214",
        ],
      },
      "edge-lb:metrics": {
        lines: [
          "edge-lb metrics, last 15 min (avg / max)",
          "requests/s 1850 / 3120",
          "5xx 1.8% / {{errpct}}%   (only path: POST /api/orders)",
          "backend latency p99 130 ms / 290 ms",
        ],
      },
    },
    parSteps: 5,
    alertWindow: [12 * 60, 13 * 60 + 30],
  },
  answer: {
    component: "orders-db",
    category: "disk_full",
    spoilers: ["out of disk", "disk is full", "filled up"],
    hints: [
      { text: "Follow the failing request: checkout-web gets 500s from another service. What does that service log when it fails?" },
      { text: "Reads still work but writes fail. Which component stores orders, and what do writes need that reads do not?" },
      { text: "Check the disk on orders-db, and what is taking up the space." },
    ],
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["database"],
      mitigations: {
        "orders-db:add_capacity": { effect: "resolves", text: "Grew the orders-db data volume by 100 GB. Inserts succeed again within a minute and the checkout error rate drops to 0.1%. Unless the cause is fixed, the new space will be used up within hours." },
        "orders-db:restart": { effect: "worse", text: "Postgres shut down cleanly but will not start again until it can write its startup files. Reads fail too: browsing the shop is down for 4 minutes until it comes back in the same state." },
        "orders-db:failover": { effect: "helps", text: "The standby took over and accepted writes for 12 minutes, then started failing inserts in the same way." },
        "checkout-web:restart": { effect: "none", text: "checkout-web restarted cleanly. Placing an order still fails with the same 500 from orders-api." },
      },
    },
    postmortem: {
      summary:
        "The orders-db data volume reached 100% because WAL files piled up after the WAL archiving job began failing with AccessDenied when its credentials were rotated about 3 hours earlier. With no space left, every insert failed, so placing an order returned errors while browsing kept working.",
      timeline: [
        "T-190 min: credentials for the WAL uploader are rotated; archive uploads start failing every minute",
        "T-190 to T-6 min: unarchived WAL files accumulate in pg_wal",
        "T-30 min: volume reaches 94%; the warning goes to a dashboard, not a pager",
        "T-6 min: volume reaches 100%; every insert fails with No space left on device",
        "T-0: checkout error-rate page fires",
        "Fix: restore the uploader's credentials, let archiving catch up, add 100 GB, page at 85% disk",
      ],
      contributingFactors: [
        "Archive failures were logged but never alerted on",
        "Disk usage paged only at 100%, with no earlier warning to on-call",
        "checkout-web retried each failed order up to 4 times, multiplying load",
      ],
      idealPath: [
        { component: "checkout-web", action: "logs" },
        { component: "orders-api", action: "logs" },
        { component: "orders-db", action: "disk" },
        { component: "orders-db", action: "logs" },
        { component: "orders-db", action: "events" },
      ],
    },
  },
  // Variant 2: same alert and system, but writes are stuck behind a schema change.
  variants: [
    {
      variables: {
        lockpid: { kind: "int", min: 47010, max: 47290 },
        idlemin: { kind: "int", min: 38, max: 46 },
        waiters: { kind: "int", min: 180, max: 260 },
      },
      removeSignals: ["orders-db:disk"],
      signals: {
        "orders-api:logs": {
          clue: "insert-lock-timeout",
          lines: [
            "{{t:-6}} orders-api ERROR insert into orders failed: canceling statement due to lock timeout",
            "{{t:-6}} orders-api ERROR POST /orders 500 duration=5004ms",
            "{{t:-3}} orders-api ERROR insert into orders failed: canceling statement due to lock timeout",
            "{{t:-1}} orders-api INFO  GET /orders/88213 200 duration=9ms",
          ],
        },
        "orders-db:logs": {
          clue: "waiting-for-lock",
          lines: [
            '{{t:-7}} orders-db LOG  process {{lockpid}} still waiting for AccessExclusiveLock on relation "orders" after 1000.112 ms',
            '{{t:-7}} orders-db STATEMENT  ALTER TABLE orders ADD COLUMN gift_note text NOT NULL DEFAULT \'\'',
            '{{t:-6}} orders-db LOG  process 48211 still waiting for RowExclusiveLock on relation "orders" after 5000.214 ms',
            "{{t:-6}} orders-db DETAIL  Process holding the lock: {{lockpid}}. Wait queue: 48211, 48230, 48244.",
            "{{t:-2}} orders-db LOG  checkpoint complete: wrote 1210 buffers",
          ],
        },
        "orders-db:processes": {
          clue: "idle-transaction-blocks-ddl",
          lines: [
            "orders-db sessions (pg_stat_activity), longest first",
            "PID     STATE                 RUNNING  WAITING ON  QUERY",
            "46990   idle in transaction   {{idlemin}} min   -           SELECT * FROM orders WHERE created_at > now() - interval '1 day' (application_name=finance-notebook)",
            "{{lockpid}}   active                7 min    46990       ALTER TABLE orders ADD COLUMN gift_note ...",
            "48211   active                5 s      {{lockpid}}       INSERT INTO orders ...",
            "... {{waiters}} more sessions waiting on {{lockpid}}, all INSERT INTO orders or order_items",
          ],
        },
        "orders-db:metrics": {
          lines: [
            "orders-db metrics, last 15 min (avg / max)",
            "cpu 9% / 12%",
            "connections 196 / {{waiters}} (limit 400)   (rising since 7 min ago)",
            "write transactions/s: 41 -> 0 since 7 min ago",
            "sessions waiting on a lock: 0 -> {{waiters}}",
          ],
        },
        "orders-db:events": {
          clue: "migration-started",
          lines: [
            "{{t:-41}} finance-notebook: session opened by the analytics team (read-only role)",
            "{{t:-7}} schema-migrator: started migration 0142_add_gift_note on orders-db (release 2026.12.20-2)",
            "{{t:-7}} schema-migrator: lock_timeout not set for this migration",
          ],
        },
      },
      answer: {
        component: "orders-db",
        category: "db_lock_contention",
        spoilers: ["lock contention", "lock pile-up", "lock queue"],
        hints: [
          { text: "Follow the failing request: checkout-web gets 500s from another service. What does that service say when an insert fails?" },
          { text: "Inserts are not failing on space or errors: they wait and give up. What are they waiting for inside orders-db?" },
          { text: "List the sessions on orders-db. Which one holds things up, and what is it waiting for in turn?" },
        ],
        postmortem: {
          summary:
            "A release ran a schema change on the orders table (adding a column) with no lock timeout. The change needs an exclusive lock, so it queued behind an analytics notebook that had left a transaction open for about 40 minutes. Every new insert then queued behind the schema change and gave up after 5 seconds, so placing an order failed while reads kept working.",
          timeline: [
            "T-41 min: an analytics notebook opens a transaction on orders and leaves it idle",
            "T-7 min: release starts migration 0142, which waits for an exclusive lock on orders",
            "T-7 min: every insert into orders queues behind the migration",
            "T-6 min: inserts hit the 5 s lock timeout; checkout errors rise",
            "T-0: checkout error-rate page fires",
            "Fix: cancel the migration, end the idle session, rerun the migration with lock_timeout and retries, close idle transactions after 5 minutes",
          ],
          contributingFactors: [
            "Migrations ran without a lock timeout",
            "Idle-in-transaction sessions were allowed to stay open indefinitely",
            "The session cache evicting keys looked suspicious but was normal",
          ],
          idealPath: [
            { component: "checkout-web", action: "logs" },
            { component: "orders-api", action: "logs" },
            { component: "orders-db", action: "logs" },
            { component: "orders-db", action: "processes" },
            { component: "orders-db", action: "events" },
          ],
        },
        response: {
          severity: "sev2",
          impact: "major",
          teams: ["database"],
          mitigations: {
            "orders-db:restart": { effect: "resolves", text: "Restarting orders-db ended every session, including the stuck schema change and the idle one. After 2 minutes of downtime, inserts work again." },
            "orders-db:failover": { effect: "resolves", text: "The standby was promoted with no open sessions. Inserts work again after 40 seconds; the schema change will need to be run again." },
            "orders-db:add_capacity": { effect: "none", text: "Added CPU and memory to orders-db. Inserts still wait and time out." },
            "orders-api:restart": { effect: "none", text: "orders-api restarted. Its new inserts queue and time out like before." },
          },
        },
      },
    },
  ],
};
