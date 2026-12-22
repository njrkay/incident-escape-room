/**
 * The MCP server: tool definitions for the Incident Escape Room.
 *
 * This file is the boundary between the MCP client (Claude or any other) and the game. It validates inputs, forwards each call
 * to the game's GameRoom (or a series' SeriesRoom) Durable Object, and formats replies as short,
 * token-frugal text. Every output is labelled SIMULATED, and nothing here can return a scenario's
 * root cause before the game has ended, except to the facilitator who holds the facilitator key.
 *
 * Three tools (start_incident, join_incident, get_game_status) also link to the in-chat dashboard,
 * an MCP App, for hosts that can show it; every tool still returns plain text for hosts that cannot.
 */

import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import * as z from "zod";
import { ACTIONS, DIFFICULTIES, EVENTS, FAULT_CATEGORIES, IMPACTS, MITIGATIONS, PACKS, SEVERITIES, STATUS_STATES, TEAMS } from "./game/taxonomy";
import { getScenario, listScenarios, SCENARIOS } from "./scenarios";
import { randomSeed, mulberry32 } from "./game/rng";
import { isGameCode, newGameCode } from "./game/code";
import { DEFAULT_LIFETIME_HOURS, MAX_ATTEMPTS, MAX_HINTS, MAX_LIFETIME_HOURS, MAX_MITIGATIONS, MAX_PLAYERS, MIN_LIFETIME_HOURS, type postmortem } from "./game/engine";
import { DEFAULT_SERIES_DAYS, MAX_SERIES_DAYS, MIN_SERIES_DAYS } from "./series-room";
import { allowStart } from "./limits";
import { PANEL_HTML } from "./ui/panel.generated";
import type { RoomResult } from "./game-room";
import type { SeriesResultOf } from "./series-room";

/** Name and version reported to MCP clients during initialisation. */
export const SERVER_INFO = { name: "incident-escape-room", title: "Incident Escape Room", version: "1.0.0" };

// Server-level instructions shown to the model. They describe the server only; they never steer its behaviour.
const INSTRUCTIONS =
  "Simulated incident-response training game for on-call engineers and SREs. Every tool output describes a fictional system; nothing here touches real infrastructure. " +
  "The server keeps each incident's root cause hidden until the game ends, so outputs never state the answer. Facilitator tools need the facilitator key from a facilitated start_incident.";

/** The in-chat dashboard resource (MCP App). */
export const DASHBOARD_URI = "ui://incident-escape-room/dashboard.html";

type Text = { type: "text"; text: string };
type ToolReply = { content: Text[]; structuredContent?: Record<string, unknown>; isError?: boolean };

/** A successful tool result: plain text for the model, plus structured data for clients and the dashboard. */
const reply = (text: string, structured?: Record<string, unknown>): ToolReply => ({
  content: [{ type: "text", text }],
  ...(structured ? { structuredContent: structured } : {}),
});
/** A tool error with a message that says what went wrong and what to do next (never a bare "Bad Request"). */
const fail = (text: string): ToolReply => ({ content: [{ type: "text", text }], isError: true });

const codeSchema = z.string().describe("The 22-character game code returned by start_incident.");
const keySchema = z.string().describe("The 22-character facilitator key returned by start_incident with facilitated set to true.");
const seriesSchema = z.string().describe("The 22-character series code returned by start_series.");
const seatSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_PLAYERS)
  .default(1)
  .describe("Your seat number, as given by start_incident (seat 1, unless the game is facilitated) or join_incident (the next free seat). Defaults to 1.");

export interface ServerDeps {
  env: Env;
  clientIp?: string;
}

/** The Durable Object stub for a game. idFromName makes the same code always reach the same room. */
function room(env: Env, code: string) {
  return env.GAME_ROOM.get(env.GAME_ROOM.idFromName(code));
}

/** The Durable Object stub for a practice series. */
function seriesRoom(env: Env, code: string) {
  return env.SERIES_ROOM.get(env.SERIES_ROOM.idFromName(code));
}

/** Turn a GameRoom result into a tool reply: format the value, or pass the room's error message through. */
function unwrap<T>(r: RoomResult<T> | SeriesResultOf<T>, fn: (v: T) => ToolReply): ToolReply {
  return r.ok ? fn(r.value) : fail(r.message);
}

/** Reject malformed codes before touching storage, so typos never create or probe a room. */
function badCode(code: string, what = "game code", from = "start_incident"): ToolReply | undefined {
  return isGameCode(code) ? undefined : fail(`That is not a valid ${what}. It should be 22 letters and digits, as returned by ${from}.`);
}

const typeLabel = (t: string) => t.replace("_", " ");
const componentLines = (id: string) =>
  getScenario(id)!.public.components.map((c) => `- ${c.id} (${typeLabel(c.type)}): ${c.role}`);
const timeLeft = (min: number) => `${Math.floor(min / 60)} h ${min % 60} min`;

/**
 * Build the MCP server and register the game tools and the dashboard resource.
 *
 * Every tool carries a title and safety annotations. Read-only tools (list_scenarios,
 * get_game_status, get_postmortem, get_facilitator_view, get_series_report) change nothing. Tools
 * that change a game are marked as writes; give_up, the only one that ends a game irreversibly, is
 * marked destructive so clients such as Claude ask first. Inputs are validated by zod schemas built from
 * fixed enums, so no free text from the conversation reaches the server.
 */
export function createServer({ env, clientIp }: ServerDeps): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  // The dashboard HTML: bundled at build time, no external scripts, so it needs no CSP exceptions.
  registerAppResource(server, "Incident dashboard", DASHBOARD_URI, { description: "Live view of a game: alert, system map, team timeline and response." }, async () => ({
    contents: [{ uri: DASHBOARD_URI, mimeType: RESOURCE_MIME_TYPE, text: PANEL_HTML }],
  }));

  // Catalogue of scenarios: titles, levels and symptom topics only, never the root cause.
  server.registerTool(
    "list_scenarios",
    {
      title: "List incident scenarios",
      description:
        "List the simulated incident scenarios available to play, optionally filtered by pack (applications, networking, cloud, kubernetes), difficulty or topic. Returns each scenario's id, title, pack, difficulty, topics, typical minutes to solve and how many different root causes it can have. Never returns a scenario's root cause.",
      inputSchema: z.object({
        pack: z.enum(PACKS).optional().describe("Only scenarios from this pack."),
        difficulty: z.enum(DIFFICULTIES).optional().describe("Only scenarios of this difficulty."),
        topic: z.string().max(40).optional().describe('Only scenarios whose topics or pack contain this word, e.g. "checkout" or "networking".'),
      }),
      annotations: { title: "List incident scenarios", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ pack, difficulty, topic }) => {
      const scenarios = listScenarios({ pack, difficulty, topic });
      if (scenarios.length === 0) return reply("No scenarios match that filter.", { scenarios: [] });
      const lines = scenarios.map(
        (s) => `- ${s.id}: "${s.title}" (${s.pack}, ${s.difficulty}, about ${s.minutes} min; ${s.topics.join(", ")}${s.versions > 1 ? `; ${s.versions} possible root causes` : ""})`,
      );
      return reply(`${scenarios.length} simulated scenario(s):\n${lines.join("\n")}`, { scenarios });
    },
  );

  // Create a game: picks a scenario, mints an unguessable game code, and opens its GameRoom.
  // Limited per network (see limits.ts) so the service cannot be flooded with games.
  registerAppTool(
    server,
    "start_incident",
    {
      title: "Start an incident",
      description:
        "Start a new simulated incident and get its game code, the alert that opens it, the components you can investigate and the rules. Pick a scenario by id, or by pack, difficulty and topic for a random one. Set max_players above 1 for a team game. Set facilitated to true to run the game for others: you get a facilitator key that shows the answer and lets you add events, and you do not take a seat. Add series_code to count the game in a practice series. The game is deleted when its time is up (lifetime_hours, 1 to 168, default 24).",
      inputSchema: z.object({
        scenario_id: z.string().max(60).optional().describe("A scenario id from list_scenarios. Omit for a random scenario."),
        pack: z.enum(PACKS).optional().describe("When no scenario_id: pick a random scenario from this pack."),
        difficulty: z.enum(DIFFICULTIES).optional().describe("When no scenario_id: pick a random scenario of this difficulty."),
        topic: z.string().max(40).optional().describe("When no scenario_id: pick a random scenario with this topic."),
        seed: z.number().int().min(0).max(999_999).optional().describe("Fixes names, numbers and the root cause, for repeatable games. Omit for a random seed."),
        max_players: z.number().int().min(1).max(MAX_PLAYERS).optional().describe("Seats for players, 1 to 6. Default 1."),
        lifetime_hours: z.number().int().min(MIN_LIFETIME_HOURS).max(MAX_LIFETIME_HOURS).optional().describe(`Hours until the game is deleted, 1 to 168. Default ${DEFAULT_LIFETIME_HOURS}.`),
        facilitated: z.boolean().optional().describe("Run the game as a facilitator for a team. Default false."),
        series_code: z.string().optional().describe("A series code from start_series, to count this game in that series."),
      }),
      annotations: { title: "Start an incident", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_URI } },
    },
    async ({ scenario_id, pack, difficulty, topic, seed, max_players, lifetime_hours, facilitated, series_code }) => {
      if (series_code !== undefined) {
        const bad = badCode(series_code, "series code", "start_series");
        if (bad) return bad;
      }
      if (!(await allowStart(env, clientIp))) return fail("Too many new games from this network in the last minute. Wait a minute and try again.");
      const chosenSeed = seed ?? randomSeed();
      let scenarioId = scenario_id;
      if (scenarioId) {
        if (!getScenario(scenarioId)) return fail(`Unknown scenario "${scenarioId}". Available: ${SCENARIOS.map((s) => s.public.id).join(", ")}.`);
      } else {
        const pool = listScenarios({ pack, difficulty, topic });
        if (pool.length === 0) return fail("No scenario matches that pack, difficulty and topic. Use list_scenarios to see what is available.");
        scenarioId = pool[Math.floor(mulberry32(chosenSeed)() * pool.length)]!.id;
      }
      if (series_code) {
        const s = await seriesRoom(env, series_code).recordStart(scenarioId);
        if (!s.ok) return fail(s.message);
      }
      const code = newGameCode();
      const facilitatorKey = facilitated ? newGameCode() : undefined;
      const r = await room(env, code).create({
        scenarioId,
        seed: chosenSeed,
        maxPlayers: max_players,
        lifetimeHours: lifetime_hours,
        ...(facilitatorKey ? { facilitatorKey } : {}),
        ...(series_code ? { seriesCode: series_code } : {}),
      });
      if (!r.ok) return fail(r.message);
      const s = r.value;
      const text = [
        `SIMULATED INCIDENT: "${s.scenario.title}" (${s.scenario.difficulty})`,
        facilitatorKey
          ? `Game code: ${code}   Facilitated game for up to ${s.maxPlayers} players.   Ends: ${s.endsAt}`
          : `Game code: ${code}   You are Player 1 of up to ${s.maxPlayers}: use seat 1.   Ends: ${s.endsAt}`,
        facilitatorKey ? `Facilitator key: ${facilitatorKey}   Keep it to yourself: it shows the answer. Share only the game code with players.` : "",
        series_code ? "Counted in your practice series." : "",
        "",
        "ALERT",
        s.alert,
        "",
        "COMPONENTS",
        ...componentLines(scenarioId),
        "",
        `CHECKS: ${ACTIONS.join(", ")}`,
        `MITIGATIONS: ${MITIGATIONS.join(", ")} (${MAX_MITIGATIONS} per game)`,
        `RULES: par is ${s.parSteps} checks (-25 points per extra check); ${MAX_HINTS} hints (-100 each); ${MAX_ATTEMPTS} diagnosis attempts (-150 per miss). Repeating a check the team already ran is free. Up to 250 more points for the response: mitigation, severity, escalation and status page.`,
        facilitatorKey
          ? "TEAM: players join with join_incident and the game code. Use get_facilitator_view and inject_event with your key."
          : s.maxPlayers > 1
            ? "TEAM: share the game code; teammates join with join_incident and get the next seat."
            : "",
      ].filter((l, i, a) => l !== "" || (a[i - 1] !== "" && i > 0));
      return reply(text.join("\n").trim(), { game_code: code, seat: facilitatorKey ? undefined : 1, facilitator_key: facilitatorKey, ...s });
    },
  );

  // Team play: a teammate in their own chat takes the next anonymous seat.
  registerAppTool(
    server,
    "join_incident",
    {
      title: "Join a team incident",
      description:
        "Join a running team game with its game code and get the next free seat number, the alert, the components and the team's actions so far. Refused when all seats are taken or the game has ended. No name is asked for or stored.",
      inputSchema: z.object({ game_code: codeSchema }),
      annotations: { title: "Join a team incident", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_URI } },
    },
    async ({ game_code }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      const r = await room(env, game_code).join();
      return unwrap(r, ({ seat, status }) =>
        reply(
          [
            `You joined as Player ${seat} of ${status.maxPlayers}. Use seat ${seat} in every call you make for this game. Ends: ${status.endsAt}`,
            "",
            "ALERT",
            status.alert,
            "",
            "COMPONENTS",
            ...componentLines(status.scenario.id),
            "",
            status.timeline.length ? `TEAM SO FAR\n${status.timeline.map((t) => `turn ${t.turn}, Player ${t.seat}: ${t.text}`).join("\n")}` : "No actions taken yet.",
          ].join("\n"),
          { game_code, seat, ...status },
        ),
      );
    },
  );

  // The core loop of the game: run one diagnostic check on one component and read simulated output.
  server.registerTool(
    "investigate",
    {
      title: "Investigate a component",
      description:
        "Run one check (logs, metrics, config, recent_deploys, processes, disk, network, dependencies, events, traces, metrics_yesterday, routes, firewall_rules or packet_capture; not every check fits every component type) on one component of the simulated system and get its output, at most 40 lines, labelled SIMULATED. Each new check is recorded as a team step and counts toward par; repeating a check the team already ran is free. Nothing outside the game changes.",
      inputSchema: z.object({
        game_code: codeSchema,
        seat: seatSchema,
        component: z.string().max(40).describe("A component id from the game's component list, e.g. orders-db."),
        action: z.enum(ACTIONS).describe("What to look at."),
      }),
      annotations: { title: "Investigate a component", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, seat, component, action }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      const r = await room(env, game_code).investigate({ seat, component, action });
      return unwrap(r, (v) => {
        const head = !v.available
          ? `SIMULATED · ${v.component} · ${v.action} · no step used`
          : v.repeatOf
            ? `SIMULATED · step ${v.repeatOf.step} (already run by Player ${v.repeatOf.seat}, no extra step) · ${v.component} · ${v.action}`
            : `SIMULATED · step ${v.step} · Player ${v.seat} · ${v.component} · ${v.action}`;
        const events = v.events.length ? ["", "NEW DEVELOPMENT", ...v.events] : [];
        const note = v.mitigated && v.available ? ["(Customer impact was mitigated earlier; this output is from before the mitigation.)"] : [];
        return reply([head, ...note, ...v.lines, ...events].join("\n"), {
          step: v.repeatOf ? v.repeatOf.step : v.step,
          new_step: v.available && !v.repeatOf,
          component: v.component,
          action: v.action,
          output: v.lines,
          events: v.events,
        });
      });
    },
  );

  // Stop the bleeding: act on the fictional system to reduce customer impact before or after diagnosis.
  server.registerTool(
    "mitigate",
    {
      title: "Mitigate customer impact",
      description:
        "Take one mitigation action (rollback_deploy, restart, scale_out, add_capacity, failover, flush_cache, disable_feature, shed_load or rotate_credentials) on one component of the simulated system and see what happens: it may stop customer impact, help a little, do nothing or make things worse. Five per game; mitigations are not investigation steps. Only the fictional system changes.",
      inputSchema: z.object({
        game_code: codeSchema,
        seat: seatSchema,
        component: z.string().max(40).describe("A component id from the game's component list."),
        action: z.enum(MITIGATIONS).describe("What to do."),
      }),
      annotations: { title: "Mitigate customer impact", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, seat, component, action }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      const r = await room(env, game_code).mitigate({ seat, component, action });
      return unwrap(r, (m) => {
        const effect = { resolves: "Customer impact stopped.", helps: "Partial improvement.", none: "No change.", worse: "Things got worse.", not_applicable: "", repeat: "" }[m.effect];
        return reply(
          [
            m.effect === "not_applicable" ? `SIMULATED MITIGATION · ${m.action} on ${m.component}` : `SIMULATED MITIGATION · turn ${m.turn} · ${m.action} on ${m.component}`,
            m.text,
            effect,
            `Mitigations left: ${m.mitigationsLeft}.`,
          ].filter(Boolean).join("\n"),
          { turn: m.turn, component: m.component, action: m.action, effect: m.effect, impact_mitigated: m.mitigated, mitigations_left: m.mitigationsLeft },
        );
      });
    },
  );

  // Incident command: severity, escalation and customer communication, each from a fixed list.
  server.registerTool(
    "declare_severity",
    {
      title: "Declare the incident severity",
      description: "Declare or change the severity of the simulated incident (sev1 is the most severe). Recorded in the team timeline and judged in the postmortem.",
      inputSchema: z.object({ game_code: codeSchema, seat: seatSchema, severity: z.enum(SEVERITIES).describe("sev1 (worst) to sev4.") }),
      annotations: { title: "Declare the incident severity", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_code, seat, severity }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      return unwrap(await room(env, game_code).severity({ seat, severity }), (c) => reply(`SIMULATED · ${c.text}`, { turn: c.turn, severity }));
    },
  );

  server.registerTool(
    "escalate",
    {
      title: "Escalate to another team",
      description: "Page another (fictional) team into the simulated incident: database, network, platform, application, security or vendor_support. Recorded in the team timeline and judged in the postmortem.",
      inputSchema: z.object({ game_code: codeSchema, seat: seatSchema, team: z.enum(TEAMS).describe("The team to page.") }),
      annotations: { title: "Escalate to another team", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_code, seat, team }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      return unwrap(await room(env, game_code).escalate({ seat, team }), (c) => reply(`SIMULATED · ${c.text}`, { turn: c.turn, team }));
    },
  );

  server.registerTool(
    "update_status_page",
    {
      title: "Update the status page",
      description: "Post a customer-facing status update for the simulated incident: a state (investigating, identified, monitoring, resolved) and an impact level (none, minor, major, critical). Recorded in the team timeline and judged in the postmortem.",
      inputSchema: z.object({
        game_code: codeSchema,
        seat: seatSchema,
        state: z.enum(STATUS_STATES).describe("Where the response stands."),
        impact: z.enum(IMPACTS).describe("How badly customers are affected."),
      }),
      annotations: { title: "Update the status page", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_code, seat, state, impact }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      return unwrap(await room(env, game_code).statusUpdate({ seat, state, impact }), (c) => reply(`SIMULATED · ${c.text}`, { turn: c.turn, state, impact }));
    },
  );

  // Hints go from vague to specific and cost points, like asking a senior engineer for help.
  server.registerTool(
    "get_hint",
    {
      title: "Get a hint",
      description: "Get the team's next hint, from vague to specific. Each hint costs 100 points; a game has 3 hints, shared by the team.",
      inputSchema: z.object({ game_code: codeSchema, seat: seatSchema }),
      annotations: { title: "Get a hint", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_code, seat }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      const r = await room(env, game_code).hint({ seat });
      return unwrap(r, (h) => reply(`Hint ${h.number} of ${MAX_HINTS} (-${h.cost} points): ${h.text}`, { number: h.number, hint: h.text, cost: h.cost }));
    },
  );

  // Checked on the server against the hidden answer. The model never sees the answer before the game ends.
  server.registerTool(
    "submit_diagnosis",
    {
      title: "Submit a diagnosis",
      description:
        "Submit the team's diagnosis: the component at fault and the fault category, citing the step numbers that show it. Answers are correct, partly correct (right component or right cause) or wrong. The team has 3 attempts; a correct answer or the third miss ends the game and opens the postmortem.",
      inputSchema: z.object({
        game_code: codeSchema,
        seat: seatSchema,
        component: z.string().max(40).describe("The component you believe is at fault."),
        fault_category: z.enum(FAULT_CATEGORIES).describe("The kind of fault."),
        evidence_steps: z.array(z.number().int().min(1)).max(20).default([]).describe("Step numbers whose output supports the diagnosis. Two or more key pieces of evidence earn a bonus."),
      }),
      annotations: { title: "Submit a diagnosis", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_code, seat, component, fault_category, evidence_steps }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      const r = await room(env, game_code).diagnose({ seat, component, category: fault_category, evidenceSteps: evidence_steps });
      return unwrap(r, (d) => {
        const verdict = {
          correct: "Correct: right component and right cause.",
          partial_component: "Partly correct: right component, wrong cause.",
          partial_category: "Partly correct: right cause, wrong component.",
          wrong: "Not correct.",
        }[d.result];
        const tail =
          d.state === "solved"
            ? `Incident solved. Diagnosis score ${d.score?.total} (${d.grade}). The postmortem is now open, with the response score and a debrief.`
            : d.state === "failed"
              ? "That was the last attempt. The game is over and the postmortem is now open."
              : `${d.attemptsLeft} attempt(s) left.`;
        return reply(`${verdict} ${tail}`, { result: d.result, state: d.state, attempts_left: d.attemptsLeft, score: d.score?.total, grade: d.grade });
      });
    },
  );

  // Ends the game for the whole team and reveals the answer: the one destructive tool.
  server.registerTool(
    "give_up",
    {
      title: "Give up and reveal the answer",
      description: "End the game for the whole team and reveal the root cause. The score is 0. This cannot be undone. A facilitator can end a facilitated game with the facilitator key instead of a seat.",
      inputSchema: z.object({ game_code: codeSchema, seat: seatSchema, facilitator_key: keySchema.optional() }),
      annotations: { title: "Give up and reveal the answer", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_code, seat, facilitator_key }) => {
      const bad = badCode(game_code) ?? (facilitator_key !== undefined ? badCode(facilitator_key, "facilitator key") : undefined);
      if (bad) return bad;
      const r = await room(env, game_code).giveUp({ seat, ...(facilitator_key ? { key: facilitator_key } : {}) });
      return unwrap(r, (a) => reply(`Game over. Root cause: ${a.label} on ${a.component}.\n${a.summary}`, { root_cause: a }));
    },
  );

  // Shared team view: alert, who did what, response so far, hints and attempts left, time left.
  registerAppTool(
    server,
    "get_game_status",
    {
      title: "Check a game's status",
      description:
        "Show a game's alert, state, the team's timeline (checks, mitigations and command actions, with who did each), severity, status page, any new developments, hints, attempts and mitigations left, and time left. Works for open and finished games until the game's time is up.",
      inputSchema: z.object({ game_code: codeSchema }),
      annotations: { title: "Check a game's status", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_URI } },
    },
    async ({ game_code }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      const r = await room(env, game_code).status();
      return unwrap(r, (s) =>
        reply(
          [
            `"${s.scenario.title}" (${s.scenario.difficulty}) · state: ${s.state.replace("_", " ")} · players ${s.seats}/${s.maxPlayers}`,
            `Checks ${s.steps.length} (par ${s.parSteps}) · hints left ${s.hintsLeft} · attempts left ${s.attemptsLeft} · mitigations left ${s.mitigationsLeft} · time left ${timeLeft(s.minutesLeft)}`,
            `Customer impact: ${s.impactMitigated ? "mitigated" : "ongoing"} · severity: ${s.severity ?? "not declared"} · status page: ${s.statusPage ? `${s.statusPage.state}, ${s.statusPage.impact}` : "no update"}`,
            s.score !== undefined ? `Final score: ${s.score}` : "",
            "",
            "ALERT",
            s.alert,
            ...(s.events.length ? ["", "DEVELOPMENTS", ...s.events] : []),
            "",
            s.timeline.length ? `TIMELINE\n${s.timeline.map((t) => `turn ${t.turn}, Player ${t.seat}: ${t.text}`).join("\n")}` : "No actions taken yet.",
          ]
            .filter((l, i) => l !== "" || i > 3)
            .join("\n"),
          { game_code, ...s },
        ),
      );
    },
  );

  // The learning moment: a blameless postmortem with a debrief and both scores.
  // Refused until the game has ended, so it cannot be used to peek at the answer.
  server.registerTool(
    "get_postmortem",
    {
      title: "Read the postmortem",
      description:
        "Read the postmortem of a finished game: root cause, timeline, contributing factors, the ideal investigation path, the team's checks and response actions, a debrief of where time went, and the diagnosis and response scores. Only available after the game ends. Set format to markdown for a version to paste into a wiki or retro.",
      inputSchema: z.object({
        game_code: codeSchema,
        format: z.enum(["text", "markdown"]).default("text").describe("text (default) or markdown."),
      }),
      annotations: { title: "Read the postmortem", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, format }) => {
      const bad = badCode(game_code);
      if (bad) return bad;
      const r = await room(env, game_code).postmortem();
      return unwrap(r, (p) => reply(format === "markdown" ? postmortemMarkdown(p) : postmortemText(p), p as unknown as Record<string, unknown>));
    },
  );

  // Facilitator mode ("Wheel of Misfortune"): the person running a drill sees the answer and progress.
  server.registerTool(
    "get_facilitator_view",
    {
      title: "Facilitator view",
      description:
        "For the facilitator of a facilitated game only: show the root cause, the hints, each team check marked as key evidence, red herring or nothing useful, progress along the ideal path, the response so far and what a good response looks like. Requires the facilitator key.",
      inputSchema: z.object({ game_code: codeSchema, facilitator_key: keySchema }),
      annotations: { title: "Facilitator view", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, facilitator_key }) => {
      const bad = badCode(game_code) ?? badCode(facilitator_key, "facilitator key");
      if (bad) return bad;
      const r = await room(env, game_code).facilitatorView({ key: facilitator_key });
      return unwrap(r, (f) =>
        reply(
          [
            `FACILITATOR VIEW (do not share) · "${f.status.scenario.title}" · state: ${f.status.state.replace("_", " ")} · players ${f.status.seats}/${f.status.maxPlayers}`,
            `Answer: ${f.answer.label} on ${f.answer.component}. ${f.answer.summary}`,
            "",
            "IDEAL PATH",
            ...f.idealPath.map((p, i) => `${i + 1}. ${p.check}${p.done ? " (done)" : ""}`),
            "",
            "TEAM CHECKS",
            ...(f.steps.length ? f.steps.map((s) => `${s.n}. Player ${s.seat}: ${s.check} -> ${s.finding}`) : ["(none yet)"]),
            "",
            "ATTEMPTS",
            ...(f.attempts.length ? f.attempts.map((a) => `Player ${a.seat}: ${a.diagnosis} -> ${a.result}`) : ["(none yet)"]),
            "",
            "HINTS",
            ...f.hints.map((h) => `${h.number}${h.used ? " (used)" : ""}: ${h.text}`),
            "",
            "GOOD RESPONSE",
            `severity ${f.expectedResponse.severity}; status page impact ${f.expectedResponse.impact}; escalate to ${f.expectedResponse.teams.join(" or ")}`,
            `mitigations that work: ${f.expectedResponse.mitigationsThatWork.join("; ") || "none"}`,
            "",
            `Events injected: ${f.events.length ? f.events.map((e) => e.event).join(", ") : "none"}`,
          ].join("\n"),
          f as unknown as Record<string, unknown>,
        ),
      );
    },
  );

  server.registerTool(
    "inject_event",
    {
      title: "Inject an event",
      description:
        "For the facilitator of a facilitated game only: add a curveball for the team from a fixed list (second_page, stakeholder_asks_for_update, severity_upgrade, misleading_tip, teammate_pulled_away). Players see it in their next check and in the game status. Requires the facilitator key.",
      inputSchema: z.object({ game_code: codeSchema, facilitator_key: keySchema, event: z.enum(EVENTS).describe("The event to add.") }),
      annotations: { title: "Inject an event", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_code, facilitator_key, event }) => {
      const bad = badCode(game_code) ?? badCode(facilitator_key, "facilitator key");
      if (bad) return bad;
      const r = await room(env, game_code).injectEvent({ key: facilitator_key, event });
      return unwrap(r, (e) => reply(`Event added for the team: ${e.text}`, { event, text: e.text }));
    },
  );

  // Practice series: a set of scenarios a class or team works through, with an anonymous report.
  server.registerTool(
    "start_series",
    {
      title: "Start a practice series",
      description:
        "Start a practice series for a class, bootcamp or team: a list of scenarios to work through over 1 to 30 days. Returns a series code; games started with it report their results to the series. The series stores no names and no game codes, and is deleted at its end time.",
      inputSchema: z.object({
        scenario_ids: z.array(z.string().max(60)).max(30).optional().describe("Scenarios in the series. Omit to use every scenario of the chosen pack and difficulty, or all of them."),
        pack: z.enum(PACKS).optional().describe("When no scenario_ids: use every scenario of this pack."),
        difficulty: z.enum(DIFFICULTIES).optional().describe("When no scenario_ids: use every scenario of this difficulty."),
        lifetime_days: z.number().int().min(MIN_SERIES_DAYS).max(MAX_SERIES_DAYS).optional().describe(`Days until the series is deleted, 1 to 30. Default ${DEFAULT_SERIES_DAYS}.`),
      }),
      annotations: { title: "Start a practice series", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ scenario_ids, pack, difficulty, lifetime_days }) => {
      if (!(await allowStart(env, clientIp))) return fail("Too many new games from this network in the last minute. Wait a minute and try again.");
      const unknown = (scenario_ids ?? []).filter((id) => !getScenario(id));
      if (unknown.length) return fail(`Unknown scenario(s): ${unknown.join(", ")}. Use list_scenarios to see the ids.`);
      const plan = scenario_ids?.length ? [...new Set(scenario_ids)] : listScenarios({ pack, difficulty }).map((s) => s.id);
      if (!plan.length) return fail("No scenarios match that pack and difficulty.");
      const code = newGameCode();
      const r = await seriesRoom(env, code).create({ plan, lifetimeDays: lifetime_days ?? DEFAULT_SERIES_DAYS });
      return unwrap(r, (s) =>
        reply(
          [
            `PRACTICE SERIES · code ${code} · ends ${s.endsAt}`,
            "Share the code. Each person starts games with start_incident and this series_code; results are reported here anonymously.",
            "",
            "SCENARIOS",
            ...s.plan.map((id, i) => `${i + 1}. ${id}: "${getScenario(id)!.public.title}"`),
          ].join("\n"),
          { series_code: code, ...s },
        ),
      );
    },
  );

  server.registerTool(
    "get_series_report",
    {
      title: "Practice series report",
      description:
        "Show a practice series' progress: games started and finished, and for each scenario how many games were solved, average diagnosis and response scores, checks over par, hints used and how often customer impact was mitigated. Anonymous: no names or game codes.",
      inputSchema: z.object({ series_code: seriesSchema }),
      annotations: { title: "Practice series report", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ series_code }) => {
      const bad = badCode(series_code, "series code", "start_series");
      if (bad) return bad;
      const r = await seriesRoom(env, series_code).report();
      return unwrap(r, (rep) =>
        reply(
          [
            `PRACTICE SERIES REPORT · ${rep.gamesFinished} of ${rep.gamesStarted} games finished · ${rep.planCoverage} · ends ${rep.endsAt}`,
            "",
            ...rep.scenarios.map(
              (s) =>
                `- ${s.title}${s.inPlan ? "" : " (not in plan)"}: ${s.finished} finished, ${s.solved} solved` +
                (s.averageDiagnosisScore !== undefined ? `; avg diagnosis ${s.averageDiagnosisScore}, avg response ${s.averageResponseScore}` : "") +
                (s.averageStepsOverPar !== undefined ? `; avg checks over par ${s.averageStepsOverPar}; hints used ${s.hintsUsed}; impact mitigated in ${s.mitigatedShare}%` : ""),
            ),
          ].join("\n"),
          rep as unknown as Record<string, unknown>,
        ),
      );
    },
  );

  return server;
}

type Postmortem = ReturnType<typeof postmortem>;

function postmortemText(p: Postmortem): string {
  const sc = p.score;
  const rs = p.responseScore;
  return [
    `POSTMORTEM (simulated) · "${p.scenario.title}" · outcome: ${p.outcome.replace("_", " ")}`,
    `Root cause: ${p.rootCause.label} on ${p.rootCause.component}`,
    p.rootCause.summary,
    "",
    "TIMELINE",
    ...p.timeline.map((t) => `- ${t}`),
    "",
    "CONTRIBUTING FACTORS",
    ...p.contributingFactors.map((t) => `- ${t}`),
    "",
    "IDEAL PATH",
    ...p.idealPath,
    "",
    "YOUR CHECKS",
    ...(p.yourSteps.length ? p.yourSteps : ["(none)"]),
    "",
    "YOUR RESPONSE",
    ...(p.response.length ? p.response : ["(no mitigations, severity, escalation or status updates)"]),
    `Good response: severity ${p.expectedResponse.severity}; status page impact ${p.expectedResponse.impact}; escalate to ${p.expectedResponse.teams.join(" or ")}; mitigations that work: ${p.expectedResponse.mitigationsThatWork.join("; ") || "none"}`,
    "",
    "ATTEMPTS",
    ...(p.attempts.length ? p.attempts : ["(none)"]),
    "",
    "DEBRIEF",
    ...p.debrief.notes.map((n) => `- ${n}`),
    ...(p.debrief.missedIdealChecks.length ? [`- Ideal-path checks not run: ${p.debrief.missedIdealChecks.join(", ")}.`] : []),
    "",
    `DIAGNOSIS SCORE ${sc.total} (${p.grade}): base ${sc.base}, extra checks -${sc.stepPenalty}, hints -${sc.hintPenalty}, misses -${sc.wrongPenalty}, evidence +${sc.evidenceBonus}${p.outcome === "solved" ? "" : " (only solved games score)"}`,
    `RESPONSE SCORE ${rs.total}: mitigation +${rs.mitigation}, harmful mitigations -${rs.harmfulMitigations}, severity +${rs.severity}, status page +${rs.statusPage}, escalation +${rs.escalation}${p.outcome === "solved" ? "" : " (only solved games score)"}`,
    `TOTAL ${p.totalScore}`,
  ].join("\n");
}

function postmortemMarkdown(p: Postmortem): string {
  const sc = p.score;
  const rs = p.responseScore;
  const list = (xs: string[], empty: string) => (xs.length ? xs.map((x) => `- ${x}`) : [`- ${empty}`]);
  return [
    `# Postmortem: ${p.scenario.title} (simulated)`,
    "",
    `**Outcome:** ${p.outcome.replace("_", " ")}  `,
    `**Root cause:** ${p.rootCause.label} on \`${p.rootCause.component}\``,
    "",
    "## Summary",
    "",
    p.rootCause.summary,
    "",
    "## Timeline",
    "",
    ...list(p.timeline, "(none)"),
    "",
    "## Contributing factors",
    "",
    ...list(p.contributingFactors, "(none)"),
    "",
    "## Investigation",
    "",
    "| Ideal path | Team checks |",
    "| --- | --- |",
    ...Array.from({ length: Math.max(p.idealPath.length, p.yourSteps.length) }, (_, i) => `| ${p.idealPath[i] ?? ""} | ${p.yourSteps[i] ?? ""} |`),
    "",
    "## Response",
    "",
    ...list(p.response, "No mitigations, severity, escalation or status updates."),
    "",
    `A good response: severity **${p.expectedResponse.severity}**, status page impact **${p.expectedResponse.impact}**, escalate to **${p.expectedResponse.teams.join(" or ")}**. Mitigations that work: ${p.expectedResponse.mitigationsThatWork.join("; ") || "none"}.`,
    "",
    "## Diagnosis attempts",
    "",
    ...list(p.attempts, "(none)"),
    "",
    "## Debrief",
    "",
    ...list(p.debrief.notes, "(none)"),
    ...(p.debrief.missedIdealChecks.length ? [`- Ideal-path checks not run: ${p.debrief.missedIdealChecks.join(", ")}.`] : []),
    "",
    "## Scores",
    "",
    "| Part | Points |",
    "| --- | --- |",
    `| Diagnosis base | ${sc.base} |`,
    `| Extra checks | -${sc.stepPenalty} |`,
    `| Hints | -${sc.hintPenalty} |`,
    `| Missed diagnoses | -${sc.wrongPenalty} |`,
    `| Evidence bonus | +${sc.evidenceBonus} |`,
    `| **Diagnosis score** (${p.grade}) | **${sc.total}** |`,
    `| Mitigation | +${rs.mitigation} |`,
    `| Harmful mitigations | -${rs.harmfulMitigations} |`,
    `| Severity | +${rs.severity} |`,
    `| Status page | +${rs.statusPage} |`,
    `| Escalation | +${rs.escalation} |`,
    `| **Response score** | **${rs.total}** |`,
    `| **Total** | **${p.totalScore}** |`,
    "",
    "_Generated by Incident Escape Room. All systems and events are fictional._",
  ].join("\n");
}

/** All tool names, used by tests to check that every tool is registered with annotations. */
export const TOOL_NAMES = [
  "list_scenarios",
  "start_incident",
  "join_incident",
  "investigate",
  "mitigate",
  "declare_severity",
  "escalate",
  "update_status_page",
  "get_hint",
  "submit_diagnosis",
  "give_up",
  "get_game_status",
  "get_postmortem",
  "get_facilitator_view",
  "inject_event",
  "start_series",
  "get_series_report",
] as const;
