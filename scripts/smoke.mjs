// End-to-end smoke test against a running server.
// Usage: node scripts/smoke.mjs [url]   (default http://127.0.0.1:8787/mcp)
// Plays scenario 1 with a fixed seed over both protocol eras (2025 legacy and 2026-07-28):
// a team game with a mitigation, a severity, a correct diagnosis and the postmortem, plus the dashboard resource.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const url = new URL(process.argv[2] ?? "http://127.0.0.1:8787/mcp");
const text = (r) => r.content.map((c) => c.text).join("\n");

async function play(mode) {
  const client = new Client(
    { name: "smoke", version: "1.0.0" },
    mode === "modern" ? { versionNegotiation: { mode: "auto" } } : {},
  );
  await client.connect(new StreamableHTTPClientTransport(url));
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  console.log(`[${mode}] ${tools.length} tools: ${names.join(", ")}`);
  for (const t of tools) {
    const a = t.annotations ?? {};
    if (!t.title || (a.readOnlyHint === undefined && a.destructiveHint === undefined)) throw new Error(`missing title/annotations: ${t.name}`);
  }
  const start = await client.callTool({ name: "start_incident", arguments: { scenario_id: "checkout-errors-lunch-peak", seed: 42, max_players: 2 } });
  const code = start.structuredContent.game_code;
  console.log(`[${mode}] started ${code}`);
  const join = await client.callTool({ name: "join_incident", arguments: { game_code: code } });
  if (join.structuredContent.seat !== 2) throw new Error("join failed: " + text(join));
  const path = [["checkout-web", "logs", 1], ["orders-api", "logs", 2], ["orders-db", "disk", 1], ["orders-db", "logs", 2], ["orders-db", "events", 1]];
  for (const [component, action, seat] of path) {
    const r = await client.callTool({ name: "investigate", arguments: { game_code: code, seat, component, action } });
    if (r.isError) throw new Error(text(r));
  }
  const m = await client.callTool({ name: "mitigate", arguments: { game_code: code, component: "orders-db", action: "add_capacity" } });
  if (m.structuredContent.effect !== "resolves") throw new Error("expected the mitigation to stop customer impact: " + text(m));
  await client.callTool({ name: "declare_severity", arguments: { game_code: code, seat: 2, severity: "sev2" } });
  const ui = await client.readResource({ uri: "ui://incident-escape-room/dashboard.html" });
  const page = ui.contents[0]?.text ?? "";
  if (!page.includes("<title>Incident room</title>")) throw new Error("dashboard resource missing");
  // The directory reads this page: it must be small and readable (not minified, no bundled libraries).
  const readable = page.includes("function drawTopology(") && !/\bzod\b/.test(page);
  console.log(`[${mode}] dashboard page: ${Math.round(Buffer.byteLength(page) / 1024)} KB, ${readable ? "readable build" : "OLD BUILD - deploy again"}`);
  if (!readable) throw new Error("the live dashboard is the old build; run npm run deploy");
  const again = await client.callTool({ name: "investigate", arguments: { game_code: code, seat: 2, component: "orders-db", action: "disk" } });
  if (again.structuredContent.new_step !== false) throw new Error("repeat check should be free");
  const early = await client.callTool({ name: "get_postmortem", arguments: { game_code: code } });
  if (!early.isError) throw new Error("postmortem must be closed while the game is active");
  const d = await client.callTool({
    name: "submit_diagnosis",
    arguments: { game_code: code, seat: 1, component: "orders-db", fault_category: "disk_full", evidence_steps: [3, 4] },
  });
  console.log(`[${mode}] ${text(d)}`);
  if (d.structuredContent.result !== "correct") throw new Error("expected a correct diagnosis");
  const pm = await client.callTool({ name: "get_postmortem", arguments: { game_code: code } });
  console.log(`[${mode}] postmortem: ${text(pm).split("\n").at(-1)}`);
  await client.close();
}

await play("legacy");
await play("modern");
console.log("smoke test passed");
