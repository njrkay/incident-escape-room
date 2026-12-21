/**
 * Integration tests against the real Worker in the Workers runtime: health check, HTTP edge cases,
 * origin validation, tool annotations, the dashboard resource, start limits, answer leaks in real
 * tool output, full games over /mcp (solo, team, facilitated, give-up, series), and deletion by
 * the end-time alarm.
 */

import { describe, expect, it } from "vitest";
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { DASHBOARD_URI, TOOL_NAMES } from "../src/server";
import { SCENARIOS } from "../src/scenarios";
import { FAULT_LABELS } from "../src/game/taxonomy";
import { allVersions } from "../src/game/variants";

const worker = (exports as unknown as { default: { fetch: (r: Request) => Promise<Response> } }).default;

async function rpc(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const res = await worker.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const body = await res.text();
  const data = body.split("\n").find((l) => l.startsWith("data: "));
  let json: any;
  try {
    json = data ? JSON.parse(data.slice(6)) : JSON.parse(body);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, body };
}

async function call(name: string, args: Record<string, unknown>, ip?: string) {
  const r = await rpc("tools/call", { name, arguments: args }, ip ? { "cf-connecting-ip": ip } : {});
  const result = r.json?.result;
  return { text: (result?.content?.[0]?.text ?? "") as string, sc: result?.structuredContent, isError: !!result?.isError };
}

describe("worker", () => {
  it("answers health checks", async () => {
    const res = await worker.fetch(new Request("http://localhost/health"));
    expect(await res.json()).toMatchObject({ ok: true, name: "incident-escape-room" });
  });

  it("refuses other HTTP methods and oversized bodies on /mcp", async () => {
    expect((await worker.fetch(new Request("http://localhost/mcp", { method: "GET" }))).status).toBe(405);
    expect((await worker.fetch(new Request("http://localhost/mcp", { method: "DELETE" }))).status).toBe(405);
    const big = await worker.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(70_000) } }),
      }),
    );
    expect(big.status).toBe(413);
  });

  it("rejects browser requests from origins other than Claude's, including localhost pages", async () => {
    expect((await rpc("tools/list", {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await rpc("tools/list", {}, { origin: "http://localhost:3000" })).status).toBe(403);
    expect((await rpc("tools/list", {}, { origin: "https://claude.ai" })).status).toBe(200);
  });

  it("lists every tool with a title and safety hints; only give_up is destructive", async () => {
    const r = await rpc("tools/list");
    const tools = r.json.result.tools as { name: string; title?: string; annotations?: Record<string, unknown>; _meta?: any }[];
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe("boolean");
      expect(typeof t.annotations?.destructiveHint, t.name).toBe("boolean");
      expect(t.name.length).toBeLessThanOrEqual(64);
    }
    expect(tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name)).toEqual(["give_up"]);
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort();
    expect(readOnly).toEqual(["get_facilitator_view", "get_game_status", "get_postmortem", "get_series_report", "list_scenarios"]);
    const withUi = tools.filter((t) => t._meta?.ui?.resourceUri === DASHBOARD_URI).map((t) => t.name).sort();
    expect(withUi).toEqual(["get_game_status", "join_incident", "start_incident"]);
  });

  it("serves the dashboard as a self-contained MCP App resource", async () => {
    const r = await rpc("resources/read", { uri: DASHBOARD_URI });
    const c = r.json.result.contents[0];
    expect(c.mimeType).toBe("text/html;profile=mcp-app");
    expect(c.text).toContain("<!doctype html>");
    expect(c.text).not.toMatch(/<script[^>]+src=/);
    // Directory review reads the page: it must stay under 2 MB and its code must stay readable (not minified).
    expect(new TextEncoder().encode(c.text).length).toBeLessThan(200 * 1024);
    expect(c.text).toContain("function drawTopology(");
    // The page talks to the host with its own small client: no bundled schema library, no dynamic code.
    expect(c.text).toContain('"ui/initialize"');
    expect(c.text).not.toMatch(/\bzod\b|new Function|\beval\(/);
  });

  it("limits new games per network, but gives Claude's shared addresses their own higher limit", async () => {
    const other = "203.0.113.77";
    const results = [];
    for (let i = 0; i < 11; i++) results.push(await call("start_incident", { scenario_id: "payments-failing-after-lunch", lifetime_hours: 1 }, other));
    expect(results.slice(0, 10).every((r) => !r.isError)).toBe(true);
    expect(results[10]!.text).toContain("Too many new games");
    for (let i = 0; i < 12; i++) {
      const r = await call("start_incident", { scenario_id: "payments-failing-after-lunch", lifetime_hours: 1 }, "160.79.104.20");
      expect(r.isError, `start ${i + 1} from an Anthropic address`).toBe(false);
    }
  });

  it("never shows the answer in tool output before the game ends", async () => {
    const list = await call("list_scenarios", {});
    for (const scenario of SCENARIOS) {
      for (const version of allVersions(scenario)) {
        const a = version.answer;
        const banned = [a.category, a.category.replaceAll("_", " "), FAULT_LABELS[a.category], ...a.spoilers].map((s) => s.toLowerCase());
        const visible = (list.text + JSON.stringify(list.sc)).toLowerCase();
        for (const w of banned) expect(visible, `list_scenarios shows "${w}"`).not.toContain(w);
      }
    }
    // Every scenario, both versions where there are two: start, status and one check.
    for (const scenario of SCENARIOS) {
      for (const seed of [42, 43]) {
        const start = await call("start_incident", { scenario_id: scenario.public.id, seed, lifetime_hours: 1 });
        const code = start.sc.game_code as string;
        const status = await call("get_game_status", { game_code: code });
        const version = allVersions(scenario)[seed % allVersions(scenario).length]!;
        const first = version.answer.postmortem.idealPath[0]!;
        const inv = await call("investigate", { game_code: code, component: first.component, action: first.action });
        const visible = [start.text, JSON.stringify(start.sc), status.text, JSON.stringify(status.sc), inv.text, JSON.stringify(inv.sc)].join("\n").toLowerCase();
        const a = version.answer;
        for (const w of [a.category, a.category.replaceAll("_", " "), FAULT_LABELS[a.category], ...a.spoilers].map((s) => s.toLowerCase())) {
          expect(visible, `${scenario.public.id} seed ${seed} shows "${w}"`).not.toContain(w);
        }
        expect(JSON.stringify(start.sc)).not.toContain("facilitator");
      }
    }
  });

  it("plays a team game through the MCP endpoint, with response actions and a markdown postmortem", async () => {
    const start = await call("start_incident", { scenario_id: "checkout-errors-lunch-peak", seed: 42, max_players: 2 });
    const code = start.sc.game_code as string;
    expect(code).toMatch(/^[A-Za-z0-9]{22}$/);
    const join = await call("join_incident", { game_code: code });
    expect(join.text).toContain("Use seat 2 in every call");
    expect(join.sc.seat).toBe(2);
    expect((await call("investigate", { game_code: code, component: "orders-api", action: "logs" })).text).toMatch(/^SIMULATED · step 1/);
    expect((await call("investigate", { game_code: code, seat: 2, component: "orders-db", action: "disk" })).text).toContain("Player 2");
    expect((await call("mitigate", { game_code: code, component: "orders-db", action: "add_capacity" })).sc.effect).toBe("resolves");
    expect((await call("declare_severity", { game_code: code, severity: "sev2" })).isError).toBe(false);
    expect((await call("escalate", { game_code: code, seat: 2, team: "database" })).isError).toBe(false);
    expect((await call("update_status_page", { game_code: code, state: "identified", impact: "major" })).isError).toBe(false);
    const status = await call("get_game_status", { game_code: code });
    expect(status.sc.impactMitigated).toBe(true);
    expect(status.sc.timeline).toHaveLength(6);
    const d = await call("submit_diagnosis", { game_code: code, component: "orders-db", fault_category: "disk_full", evidence_steps: [1, 2] });
    expect(d.sc.score).toBe(1100);
    const md = await call("get_postmortem", { game_code: code, format: "markdown" });
    expect(md.text).toMatch(/^# Postmortem: Checkout errors at lunch peak/);
    expect(md.sc.totalScore).toBe(1350);
    expect((await call("get_game_status", { game_code: "nope" })).isError).toBe(true);
  });

  it("gives up over MCP and opens the postmortem", async () => {
    const start = await call("start_incident", { scenario_id: "emails-hours-late", lifetime_hours: 1 });
    const code = start.sc.game_code as string;
    expect((await call("get_postmortem", { game_code: code })).isError).toBe(true);
    const g = await call("give_up", { game_code: code });
    expect(g.text).toContain("Root cause:");
    expect((await call("get_postmortem", { game_code: code })).text).toContain("outcome: gave up");
  });

  it("runs a facilitated game: players never see the key, the facilitator sees the answer", async () => {
    const start = await call("start_incident", { scenario_id: "checkout-errors-lunch-peak", seed: 42, facilitated: true, max_players: 2 });
    const code = start.sc.game_code as string;
    const key = start.sc.facilitator_key as string;
    expect(key).toMatch(/^[A-Za-z0-9]{22}$/);
    const join = await call("join_incident", { game_code: code });
    expect(join.sc.seat).toBe(1);
    expect(JSON.stringify(join.sc)).not.toContain(key);
    expect((await call("get_facilitator_view", { game_code: code, facilitator_key: "A".repeat(22) })).isError).toBe(true);
    const view = await call("get_facilitator_view", { game_code: code, facilitator_key: key });
    expect(view.text).toContain("Answer: Disk full on orders-db");
    await call("inject_event", { game_code: code, facilitator_key: key, event: "misleading_tip" });
    const inv = await call("investigate", { game_code: code, component: "edge-lb", action: "logs" });
    expect(inv.text).toContain("NEW DEVELOPMENT");
    const status = await call("get_game_status", { game_code: code });
    expect(JSON.stringify(status.sc)).not.toContain(key);
  });

  it("collects results in a practice series", async () => {
    const series = await call("start_series", { scenario_ids: ["payments-failing-after-lunch", "emails-hours-late"], lifetime_days: 2 });
    const sc = series.sc.series_code as string;
    expect(sc).toMatch(/^[A-Za-z0-9]{22}$/);
    const start = await call("start_incident", { scenario_id: "payments-failing-after-lunch", seed: 2, series_code: sc, lifetime_hours: 1 });
    const code = start.sc.game_code as string;
    await call("investigate", { game_code: code, component: "payment-svc", action: "logs" });
    await call("investigate", { game_code: code, component: "payment-svc", action: "config" });
    await call("submit_diagnosis", { game_code: code, component: "payment-svc", fault_category: "bad_config_deploy", evidence_steps: [1, 2] });
    const report = await call("get_series_report", { series_code: sc });
    expect(report.sc.gamesStarted).toBe(1);
    expect(report.sc.gamesFinished).toBe(1);
    expect(report.text).toContain("1 of 2 scenarios played");
    expect(JSON.stringify(report.sc)).not.toContain(code);
    expect((await call("start_incident", { scenario_id: "emails-hours-late", series_code: "B".repeat(22) })).text).toContain("Unknown or expired series code");
  });

  it("deletes a game when its end-time alarm fires", async () => {
    const id = env.GAME_ROOM.idFromName("alarmtestcodeAAAAAAAAA");
    const stub = env.GAME_ROOM.get(id);
    const created = await stub.create({ scenarioId: "checkout-errors-lunch-peak", seed: 1, lifetimeHours: 1 });
    expect(created.ok).toBe(true);
    const alarmAt = await runInDurableObject(stub, (_obj, state) => state.storage.getAlarm());
    expect(alarmAt).toBeGreaterThan(Date.now());
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const after = await stub.status();
    expect(after.ok).toBe(false);
  });
});
