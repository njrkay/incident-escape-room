/**
 * Healthy default output for every component type and action. A scenario only describes what is
 * broken; every other check returns believable "nothing wrong here" output from this file, so
 * players have to tell signal from noise.
 */

import type { Component, ScenarioPublic, Signal } from "./types";
import type { Action } from "./taxonomy";

/**
 * Healthy-looking output for any component + action a scenario does not override.
 * Keeps every allowed investigation plausible, so a player cannot find the fault
 * just by noticing which outputs were hand-written.
 */
export function baselineSignal(scenario: ScenarioPublic, c: Component, action: Action): Signal {
  const id = c.id;
  switch (action) {
    case "logs":
      return { lines: logsFor(c) };
    case "metrics":
      return { lines: metricsFor(c) };
    case "config":
      return {
        lines: [
          `config for ${id} (no changes in the last 24 h)`,
          ...configFor(c),
        ],
      };
    case "recent_deploys":
      return { lines: [`No deploys to ${id} in the last 24 h. Last deploy: 3 days ago, healthy since.`] };
    case "processes":
      return {
        lines: [
          `${id}: 4 processes, all running`,
          "PID   CPU%  MEM%  UPTIME   COMMAND",
          `1201  11.2   18.4  3d 04h   ${processName(c)}`,
          `1202   9.8   17.9  3d 04h   ${processName(c)}`,
          `1203  10.5   18.1  3d 04h   ${processName(c)}`,
          "1190   0.3    0.6  3d 04h   node_exporter",
        ],
      };
    case "disk":
      return {
        lines: [
          "Filesystem      Size  Used Avail Use% Mounted on",
          "/dev/nvme0n1p1   50G   14G   36G  28% /",
          `/dev/nvme1n1    200G   71G  129G  36% /var/lib/${id}`,
        ],
      };
    case "network":
      return {
        lines: [
          `${id} network, last 15 min`,
          "packet loss: 0.0%   retransmits: 0.02%",
          "DNS lookups: p50 1 ms, p99 4 ms, failures 0",
          "TLS handshakes: 0 errors",
        ],
      };
    case "dependencies": {
      const outgoing = scenario.links.filter(([from]) => from === id).map(([, to]) => to);
      if (outgoing.length === 0) return { lines: [`${id} has no outgoing dependencies.`] };
      return {
        lines: [
          `${id} -> dependencies, last 15 min`,
          ...outgoing.map((to) => `${to.padEnd(18)} OK   p99 14 ms   errors 0.0%`),
        ],
      };
    }
    case "events":
      return { lines: [`No platform events for ${id} in the last 6 h.`] };
    case "metrics_yesterday":
      // Yesterday was a normal day, so the same healthy numbers, labelled for comparison.
      return { lines: [`${id} metrics, same 15 min yesterday (avg / max)`, ...metricsFor(c).slice(1)] };
    case "traces":
      return { lines: traceFor(scenario, c) };
    case "routes":
      return {
        lines: [
          `${id} routing table (no changes in the last 24 h)`,
          "DESTINATION       NEXT HOP      VIA        STATE",
          "0.0.0.0/0         edge-uplink   bgp        up, 4d 2h",
          "10.0.0.0/8        core          static     up",
          "BGP sessions: 2 of 2 established",
        ],
      };
    case "firewall_rules":
      return {
        lines: [
          `${id} firewall rules (no changes in the last 24 h)`,
          "#  ACTION  FROM            TO              PORT      HITS (15 min)",
          "1  allow   10.0.0.0/8      any             any       1.2M",
          "2  allow   any             any             443/tcp   880k",
          "3  deny    any             any             any       41",
        ],
      };
    case "packet_capture":
      return {
        lines: [
          `${id} packet capture, 60 s sample`,
          "TCP handshakes: 4,212 completed, 0 timed out",
          "retransmissions: 0.02%   resets: 3",
          "largest packet seen: 1,448 bytes payload; no fragmentation errors",
        ],
      };
  }
}

/** A healthy sample request trace following the component's outgoing links, two levels deep. */
function traceFor(scenario: ScenarioPublic, c: Component): string[] {
  const out = (from: string) => scenario.links.filter(([f]) => f === from).map(([, to]) => to);
  const lines = [`slowest of 100 sampled requests through ${c.id}, last 15 min`, `${c.id.padEnd(22)} total 84 ms`];
  for (const child of out(c.id).slice(0, 4)) {
    lines.push(`  -> ${child.padEnd(18)} 21 ms`);
    for (const grandchild of out(child).slice(0, 3)) lines.push(`     -> ${grandchild.padEnd(15)} 6 ms`);
  }
  if (lines.length === 2) lines.push("  (no downstream calls: all time spent in the service itself)");
  return lines;
}

function processName(c: Component): string {
  switch (c.type) {
    case "database":
      return "postgres: writer";
    case "cache":
      return "redis-server";
    case "queue":
      return "broker";
    default:
      return `${c.id} worker`;
  }
}

function logsFor(c: Component): string[] {
  switch (c.type) {
    case "load_balancer":
      return [
        `{{t:-3}} ${c.id} INFO  health checks: all backends healthy`,
        `{{t:-2}} ${c.id} INFO  requests/s 1840, 2xx 99.8%`,
        `{{t:-1}} ${c.id} INFO  health checks: all backends healthy`,
      ];
    case "database":
      return [
        `{{t:-9}} ${c.id} LOG  checkpoint complete: wrote 1822 buffers`,
        `{{t:-4}} ${c.id} LOG  automatic vacuum of table "public.sessions" done`,
        `{{t:-1}} ${c.id} LOG  checkpoint starting: time`,
      ];
    case "cache":
      return [
        `{{t:-6}} ${c.id} NOTICE  background save completed`,
        `{{t:-2}} ${c.id} NOTICE  clients connected: 212`,
      ];
    case "queue":
      return [
        `{{t:-5}} ${c.id} INFO  consumers connected: 6`,
        `{{t:-1}} ${c.id} INFO  messages in flight: 120`,
      ];
    case "dns":
      return [
        `{{t:-4}} ${c.id} INFO  zone reload ok, serial unchanged`,
        `{{t:-1}} ${c.id} INFO  queries/s 4200, SERVFAIL 0`,
      ];
    case "network":
      return [`{{t:-6}} ${c.id} INFO  interface health: all links up`, `{{t:-1}} ${c.id} INFO  throughput 2.1 Gb/s, drops 0`];
    case "storage":
      return [`{{t:-5}} ${c.id} INFO  requests/s 3,100, 5xx 0.0%`, `{{t:-1}} ${c.id} INFO  replication healthy`];
    case "cluster":
      return [`{{t:-7}} ${c.id} INFO  all nodes Ready`, `{{t:-2}} ${c.id} INFO  scheduler: 0 pending pods`];
    case "identity":
      return [`{{t:-8}} ${c.id} INFO  token issued for role app-runtime`, `{{t:-2}} ${c.id} INFO  policy evaluation: 0 denials in the last 5 min`];
    case "external_api":
      return ["Logs are not available for an external API."];
    case "service":
      return [
        `{{t:-5}} ${c.id} INFO  request completed status=200 duration=38ms`,
        `{{t:-3}} ${c.id} INFO  request completed status=200 duration=41ms`,
        `{{t:-1}} ${c.id} INFO  request completed status=200 duration=36ms`,
      ];
  }
}

function metricsFor(c: Component): string[] {
  const head = `${c.id} metrics, last 15 min (avg / max)`;
  switch (c.type) {
    case "database":
      return [head, "cpu 34% / 41%", "memory 61% / 62%", "connections 88 / 96 (limit 400)", "query p99 9 ms / 14 ms"];
    case "cache":
      return [head, "cpu 12% / 15%", "memory 48% / 48%", "hit rate 96.1% / 96.8%", "ops/s 22k / 25k"];
    case "queue":
      return [head, "depth 120 / 180", "publish rate 310/s", "consume rate 312/s", "oldest message age 2 s"];
    case "load_balancer":
      return [head, "requests/s 1840 / 2010", "5xx 0.1% / 0.2%", "backend latency p99 120 ms / 140 ms"];
    case "dns":
      return [head, "queries/s 4200 / 4600", "SERVFAIL 0.0%", "p99 resolve time 3 ms / 5 ms"];
    case "external_api":
      return [head, "request success 99.9%", "latency p99 180 ms / 210 ms", "HTTP 429 responses 0"];
    case "service":
      return [head, "cpu 38% / 44%", "memory 52% / 53%", "requests/s 620 / 690", "error rate 0.1% / 0.2%", "latency p99 95 ms / 120 ms"];
    case "network":
      return [head, "throughput 2.1 Gb/s / 2.6 Gb/s", "packet drops 0.00%", "active connections 18k / 21k", "cpu 22% / 26%"];
    case "storage":
      return [head, "requests/s 3,100 / 3,600", "errors 0.0%", "latency p99 42 ms / 60 ms", "throttled requests 0"];
    case "cluster":
      return [head, "nodes ready 12 / 12", "cpu requested 61%   memory requested 58%", "pending pods 0", "evictions 0"];
    case "identity":
      return [head, "policy evaluations/s 900", "denials 0.0%"];
  }
}

function configFor(c: Component): string[] {
  switch (c.type) {
    case "database":
      return ["max_connections = 400", "shared_buffers = 8GB", "wal_level = replica"];
    case "cache":
      return ["maxmemory = 6gb", "maxmemory-policy = allkeys-lru"];
    case "service":
      return ["replicas = 3", "timeout_ms = 2000", "retries = 2 (exponential backoff)"];
    case "load_balancer":
      return ["health check: GET /healthz every 10 s", "idle timeout: 60 s"];
    case "queue":
      return ["max queue length = 100000", "ack timeout = 30 s"];
    case "dns":
      return ["upstream resolvers: 10.0.0.2, 10.0.0.3", "cache ttl cap: 300 s"];
    case "external_api":
      return ["(no config available)"];
    case "network":
      return ["interfaces: 2 x 10 Gb/s, bonded", "MTU 1500", "BGP: 2 neighbours"];
    case "storage":
      return ["versioning: on", "replication: 2 zones", "request limit: 5,500 writes/s per prefix"];
    case "cluster":
      return ["nodes: 12 across 3 zones", "autoscaler: min 9, max 18 nodes"];
    case "identity":
      return ["roles: 14", "policy changes require review by 2 people"];
  }
}
