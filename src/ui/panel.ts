/**
 * The incident room: an MCP App that the host (Claude or another MCP Apps client) shows inside the conversation for start_incident,
 * join_incident and get_game_status.
 *
 * What it shows, all from the same public game status the tools return as text (never the answer
 * before the game ends):
 * - the pager: severity, alert text, when it fired and whether customer impact is still ongoing;
 * - vital signs: checks against par, hints, attempts and mitigations left, players and time left;
 * - the incident commander's checklist: mitigate, declare severity, escalate, update the status
 *   page, find the root cause;
 * - a map of the system, shaded by where the team has looked; select a component to see what was
 *   checked there and to ask the assistant to run a check or a mitigation on it;
 * - new developments from a facilitator, and the team timeline with each player's colour.
 *
 * Buttons that "ask the assistant" post an ordinary chat message on the user's behalf, so the assistant stays in
 * the loop and every action still goes through the tools. Built into one inline script by
 * scripts/build-ui.mjs; no network requests at run time.
 */

import * as host from "./bridge";
import { ACTIONS_BY_TYPE, MITIGATIONS_BY_TYPE, type ComponentType } from "../game/taxonomy";

interface Component {
  id: string;
  type: string;
  role: string;
}
type Kind = "check" | "mitigation" | "severity" | "escalate" | "status" | "diagnosis";
interface Status {
  game_code?: string;
  scenario: { title: string; difficulty: string };
  state: string;
  alert: string;
  alertAt?: string;
  components: Component[];
  links: [string, string][];
  facilitated?: boolean;
  seats: number;
  maxPlayers: number;
  steps: { n: number; seat: number; component: string; action: string }[];
  timeline: { turn: number; seat: number; kind?: Kind; text: string; component?: string }[];
  impactMitigated: boolean;
  severity?: string;
  statusPage?: { state: string; impact: string };
  events: string[];
  hintsLeft: number;
  attemptsLeft: number;
  mitigationsLeft: number;
  parSteps: number;
  minutesLeft: number;
  score?: number;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const SVG = "http://www.w3.org/2000/svg";
const svg = (tag: string, attrs: Record<string, string | number>) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

let gameCode: string | undefined;
let current: Status | undefined;
let selected: string | undefined;
let canMessage = false;
// The facilitator's dashboard shows the game but offers no player actions: those would act as a seat.
let facilitatorView = false;
const canAsk = () => canMessage && !facilitatorView;

/** One colour per seat, distinct in light and dark themes. */
const SEAT_COLOURS = ["#1f6feb", "#b3261e", "#2f7d4f", "#8250df", "#bf5b04", "#0e7c86"];
const seatColour = (seat: number) => SEAT_COLOURS[(seat - 1) % SEAT_COLOURS.length]!;

/** Small line icons, drawn on a 16 x 16 grid. */
const ICONS: Record<string, string> = {
  check: "M7 2a5 5 0 1 0 3.2 8.8L14 14.6 15.4 13.2 11.6 9.4A5 5 0 0 0 7 2zm0 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6z",
  mitigation: "M10.5 1.5a4 4 0 0 0-3.8 5.3L1.5 12a1.4 1.4 0 0 0 2 2l5.2-5.2a4 4 0 0 0 5.3-3.8l-2.3 2.3-2-.5-.5-2 2.3-2.3z",
  severity: "M8 1 1 14h14L8 1zm-.9 4.5h1.8v4.5H7.1V5.5zm0 5.8h1.8v1.8H7.1v-1.8z",
  escalate: "M3 2h3l1.5 3.5-2 1.3a8 8 0 0 0 3.7 3.7l1.3-2L14 10v3a1 1 0 0 1-1 1A11 11 0 0 1 2 3a1 1 0 0 1 1-1z",
  status: "M2 3h12v8H6l-3 3v-3H2V3zm2 2v1.5h8V5H4zm0 3v1.5h6V8H4z",
  diagnosis: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
};
function icon(name: string, cls = "icon"): SVGSVGElement {
  const s = svg("svg", { viewBox: "0 0 16 16", width: 16, height: 16, class: cls, "aria-hidden": "true" }) as SVGSVGElement;
  s.appendChild(svg("path", { d: ICONS[name] ?? ICONS.check! }));
  return s;
}

/** A small glyph for each component type, drawn inside the map boxes. */
function glyph(type: string, x: number, y: number): SVGGElement {
  const g = svg("g", { class: "glyph", transform: `translate(${x},${y})`, "aria-hidden": "true" }) as SVGGElement;
  const shapes: Record<string, [string, Record<string, string | number>][]> = {
    database: [["ellipse", { cx: 7, cy: 3, rx: 6, ry: 2.5 }], ["path", { d: "M1 3v9c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V3" }], ["path", { d: "M1 7.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5" }]],
    cache: [["path", { d: "M8 1 3 9h4l-1 6 6-9H8l1-5z" }]],
    queue: [["rect", { x: 1, y: 3, width: 3, height: 10, rx: 1 }], ["rect", { x: 5.5, y: 3, width: 3, height: 10, rx: 1 }], ["rect", { x: 10, y: 3, width: 3, height: 10, rx: 1 }]],
    load_balancer: [["circle", { cx: 7, cy: 8, r: 2.2 }], ["path", { d: "M1 3l4.5 3.5M1 13l4.5-3.5M9.2 8H14" }]],
    dns: [["circle", { cx: 7, cy: 8, r: 6 }], ["path", { d: "M1 8h12M7 2c2 2 2 10 0 12M7 2c-2 2-2 10 0 12" }]],
    external_api: [["path", { d: "M3 10a3 3 0 0 1 .5-6 4 4 0 0 1 7.5 1.5A2.5 2.5 0 0 1 11 10H3z" }]],
    service: [["rect", { x: 1, y: 2, width: 12, height: 5, rx: 1.5 }], ["rect", { x: 1, y: 9, width: 12, height: 5, rx: 1.5 }]],
    network: [["rect", { x: 1, y: 9, width: 12, height: 5, rx: 1 }], ["path", { d: "M4 9V5M10 9V5M2 5h10M7 5V2" }]],
    storage: [["path", { d: "M2 4h10l-1 10H3L2 4zM1 2h12v2H1z" }]],
    cluster: [["path", { d: "M7 1l5.5 3v6L7 13 1.5 10V4z" }], ["circle", { cx: 7, cy: 7, r: 2 }]],
    identity: [["circle", { cx: 5, cy: 7, r: 3 }], ["path", { d: "M8 7h5v3M11 7v2" }]],
  };
  for (const [tag, attrs] of shapes[type] ?? shapes.service!) g.appendChild(svg(tag, attrs));
  return g;
}

function isStatus(x: unknown): x is Status {
  return !!x && typeof x === "object" && "alert" in x && "components" in x && "links" in x;
}

/** Post a chat message to the assistant on the user's behalf, if the host allows it. */
async function ask(text: string, button?: HTMLButtonElement): Promise<void> {
  if (!canMessage) return;
  if (button) button.disabled = true;
  try {
    await host.sendMessage(text);
    toast(`Asked in the chat: "${text}"`);
  } catch {
    toast("Could not send that to the chat. Type it in the chat instead.");
  } finally {
    if (button) button.disabled = false;
  }
}

function toast(text: string): void {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  window.setTimeout(() => (t.hidden = true), 3500);
}

function askButton(label: string, prompt: string, cls = "chip-btn"): HTMLButtonElement {
  const b = el("button", label, cls) as HTMLButtonElement;
  b.type = "button";
  b.disabled = !canAsk();
  b.title = facilitatorView
    ? "You are facilitating: players take actions from their own chats."
    : canMessage
      ? `Ask in the chat: ${prompt}`
      : "This app cannot take requests from the dashboard. Type it in the chat.";
  b.addEventListener("click", () => ask(prompt, b));
  return b;
}

/** Columns by longest path from an entry point, so requests read left to right. */
function layers(components: Component[], links: [string, string][]): Map<string, number> {
  const depth = new Map(components.map((c) => [c.id, 0]));
  for (let i = 0; i < components.length; i++) {
    for (const [from, to] of links) depth.set(to, Math.max(depth.get(to) ?? 0, (depth.get(from) ?? 0) + 1));
  }
  return depth;
}

function drawTopology(s: Status): void {
  const host = $("topology");
  host.replaceChildren();
  const depth = layers(s.components, s.links);
  const nLayers = Math.max(...s.components.map((c) => depth.get(c.id) ?? 0)) + 1;
  const groups: Component[][] = Array.from({ length: nLayers }, () => []);
  for (const c of s.components) groups[depth.get(c.id) ?? 0]!.push(c);

  // Order boxes in each layer by the average position of linked boxes (three sweeps).
  const orderOf = new Map<string, number>();
  const index = () => groups.forEach((g) => g.forEach((c, i) => orderOf.set(c.id, i)));
  index();
  const neighbours = (id: string, dir: -1 | 1) =>
    s.links.filter(([a, b]) => (dir === -1 ? b === id : a === id)).map(([a, b]) => (dir === -1 ? a : b));
  for (const dir of [-1, 1, -1] as const) {
    for (const g of groups) {
      const score = (c: Component) => {
        const ns = neighbours(c.id, dir).map((n) => orderOf.get(n) ?? 0);
        return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : (orderOf.get(c.id) ?? 0);
      };
      g.sort((a, b) => score(a) - score(b));
    }
    index();
  }

  const checks = new Map<string, number>();
  for (const st of s.steps) checks.set(st.component, (checks.get(st.component) ?? 0) + 1);
  const metaText = (c: Component) => {
    const n = checks.get(c.id) ?? 0;
    return `${c.type.replace("_", " ")}${n ? `, ${n} check${n > 1 ? "s" : ""}` : ""}`;
  };
  const longest = Math.max(...s.components.map((c) => Math.max(c.id.length * 7.4, metaText(c).length * 6)));
  const W = Math.max(124, Math.ceil(longest) + 44); // label, padding and the type glyph
  const H = 46;
  const PAD = 16;
  const LANE = 14;
  const maxPerLayer = Math.max(...groups.map((g) => g.length));
  const skip = s.links.filter(([a, b]) => (depth.get(b) ?? 0) - (depth.get(a) ?? 0) !== 1);
  const lanesExtent = skip.length ? 12 + skip.length * LANE : 0;

  // Horizontal if it fits the panel at full size, otherwise vertical.
  const GL_H = 64, GO_H = 22; // horizontal: gap between layers (columns), between boxes in a column
  const GL_V = 56, GO_V = 18; // vertical: gap between layers (rows), between boxes in a row
  const widthH = PAD * 2 + nLayers * W + (nLayers - 1) * GL_H;
  const available = Math.max(280, host.clientWidth - 2);
  const vertical = widthH * 0.85 > available; // horizontal may shrink to 85% to fit
  const GL = vertical ? GL_V : GL_H;
  const GO = vertical ? GO_V : GO_H;
  const along = vertical ? H : W; // box size along the layer axis
  const across = vertical ? W : H; // box size across it
  const crossExtent = maxPerLayer * (across + GO) - GO;

  // Layout in layer/order coordinates, then map to x/y for the chosen direction.
  const pos = new Map<string, { x: number; y: number }>();
  groups.forEach((g, layer) => {
    const offset = (crossExtent - (g.length * (across + GO) - GO)) / 2;
    g.forEach((c, i) => {
      const l = PAD + layer * (along + GL);
      const o = PAD + offset + i * (across + GO);
      pos.set(c.id, vertical ? { x: o, y: l } : { x: l, y: o });
    });
  });
  const boxesEnd = PAD + crossExtent; // far edge of the boxes on the cross axis
  const width = vertical ? boxesEnd + lanesExtent + PAD : PAD * 2 + nLayers * W + (nLayers - 1) * GL;
  const height = vertical ? PAD * 2 + nLayers * H + (nLayers - 1) * GL : boxesEnd + lanesExtent + PAD;

  // Ports: outgoing links leave the far side of a box, incoming links arrive on the near side,
  // each at its own point spread evenly along that side, sorted to avoid crossings.
  const port = new Map<string, number>();
  const cross = (id: string) => (vertical ? pos.get(id)!.x : pos.get(id)!.y);
  const spread = (id: string, edges: [string, string][], side: "out" | "in") => {
    const sorted = [...edges].sort((e1, e2) => cross(side === "out" ? e1[1] : e1[0]) - cross(side === "out" ? e2[1] : e2[0]));
    sorted.forEach((e, i) => port.set(`${side}:${e[0]}>${e[1]}`, cross(id) + (across * (i + 1)) / (sorted.length + 1)));
  };
  for (const c of s.components) {
    spread(c.id, s.links.filter(([a]) => a === c.id), "out");
    spread(c.id, s.links.filter(([, b]) => b === c.id), "in");
  }

  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, width: "100%", role: "img", "aria-label": "System map: components and how requests flow between them" });
  // Fit the panel, never scaling up and never below 85% so labels stay readable.
  root.setAttribute("style", `min-width:${Math.round(width * 0.85)}px;max-width:${width}px;height:auto`);
  const defs = svg("defs", {});
  const marker = svg("marker", { id: "arrow", viewBox: "0 0 10 10", refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto", markerUnits: "userSpaceOnUse" });
  marker.appendChild(svg("path", { d: "M0,0 L10,5 L0,10 z", class: "edge-head" }));
  defs.appendChild(marker);
  root.appendChild(defs);

  // Edges first, so boxes sit on top of any line ends.
  let lane = 0;
  const outTracks = new Map<number, number>();
  const inTracks = new Map<number, number>();
  const track = (m: Map<number, number>, layer: number) => {
    const k = m.get(layer) ?? 0;
    m.set(layer, k + 1);
    return 12 + k * 7;
  };
  const r = 5;
  for (const [from, to] of s.links) {
    if (!pos.has(from) || !pos.has(to)) continue;
    const lf = depth.get(from) ?? 0, lt = depth.get(to) ?? 0;
    const c1 = port.get(`out:${from}>${to}`)!, c2 = port.get(`in:${from}>${to}`)!;
    // Positions along the layer axis where the link leaves and enters.
    const a1 = (vertical ? pos.get(from)!.y : pos.get(from)!.x) + along;
    const a2 = (vertical ? pos.get(to)!.y : pos.get(to)!.x) - 1;
    const P = (a: number, c: number) => (vertical ? `${c},${a}` : `${a},${c}`);
    let d: string;
    if (lt - lf === 1) {
      const mid = (a1 + a2) / 2;
      d = `M${P(a1, c1)} C${P(mid, c1)} ${P(mid, c2)} ${P(a2, c2)}`;
    } else {
      // Skip link: out, across to its own lane beyond every box, along the lane, back, and in.
      const lc = boxesEnd + 12 + lane++ * LANE + LANE / 2;
      const o = a1 + track(outTracks, lf);
      const i = a2 - track(inTracks, lt);
      d = [
        `M${P(a1, c1)}`,
        `L${P(o - r, c1)}`,
        `Q${P(o, c1)} ${P(o, c1 + r)}`,
        `L${P(o, lc - r)}`,
        `Q${P(o, lc)} ${P(o + r, lc)}`,
        `L${P(i - r, lc)}`,
        `Q${P(i, lc)} ${P(i, lc - r)}`,
        `L${P(i, c2 + r)}`,
        `Q${P(i, c2)} ${P(i + r, c2)}`,
        `L${P(a2, c2)}`,
      ].join(" ");
    }
    root.appendChild(svg("path", { d, class: "edge", fill: "none", "marker-end": "url(#arrow)" }));
  }

  for (const c of s.components) {
    const p = pos.get(c.id)!;
    const n = checks.get(c.id) ?? 0;
    const g = svg("g", {
      class: `node heat-${Math.min(3, n)}${selected === c.id ? " selected" : ""}`,
      tabindex: 0,
      role: "button",
      "aria-label": `${c.id}, ${c.type.replace("_", " ")}: ${c.role}. Checked ${n} time(s). Open details.`,
    });
    const title = svg("title", {});
    title.textContent = `${c.id}: ${c.role}`;
    g.appendChild(title);
    g.appendChild(svg("rect", { x: p.x, y: p.y, width: W, height: H, rx: 5 }));
    g.appendChild(glyph(c.type, p.x + W - 22, p.y + 9));
    const name = svg("text", { x: p.x + 10, y: p.y + 19, class: "node-name" });
    name.textContent = c.id;
    const meta = svg("text", { x: p.x + 10, y: p.y + 35, class: "node-meta" });
    meta.textContent = metaText(c);
    g.append(name, meta);
    const open = () => selectComponent(c.id);
    g.addEventListener("click", open);
    g.addEventListener("keydown", (e) => {
      const k = (e as KeyboardEvent).key;
      if (k === "Enter" || k === " ") {
        e.preventDefault();
        open();
      }
    });
    root.appendChild(g);
  }
  host.appendChild(root);
}

function selectComponent(id: string | undefined): void {
  selected = selected === id ? undefined : id;
  if (current) {
    drawTopology(current);
    drawDetail(current);
  }
}

/** The details card for the selected component: role, what was done there, and actions to ask for. */
function drawDetail(s: Status): void {
  const box = $("detail");
  box.replaceChildren();
  const c = s.components.find((x) => x.id === selected);
  box.hidden = !c;
  if (!c) return;
  const head = el("div", undefined, "detail-head");
  head.append(el("strong", c.id), el("span", `${c.type.replace("_", " ")}: ${c.role}`, "muted"));
  const close = el("button", "Close", "link-btn") as HTMLButtonElement;
  close.type = "button";
  close.addEventListener("click", () => selectComponent(c.id));
  head.appendChild(close);
  box.appendChild(head);
  const done = s.steps.filter((st) => st.component === c.id);
  const doneActions = new Set(done.map((st) => st.action));
  if (done.length) {
    const p = el("p", undefined, "detail-done");
    p.append(el("span", "Checked: ", "muted"));
    done.forEach((st, i) => {
      const tag = el("span", `${st.action} (step ${st.n})`, "seat-tag");
      tag.style.setProperty("--seat", seatColour(st.seat));
      p.append(tag);
      if (i < done.length - 1) p.append(" ");
    });
    box.appendChild(p);
  } else box.appendChild(el("p", "Not checked yet.", "muted detail-done"));
  if (s.state !== "active") return;
  const type = c.type as ComponentType;
  const checks = (ACTIONS_BY_TYPE[type] ?? []).filter((a) => !doneActions.has(a));
  if (checks.length) {
    box.appendChild(el("div", "Ask the assistant to check", "detail-label"));
    const row = el("div", undefined, "chip-row");
    for (const a of checks) row.appendChild(askButton(a.replace("_", " "), `Check the ${a.replace("_", " ")} of ${c.id}.`));
    box.appendChild(row);
  }
  const mitigations = s.mitigationsLeft > 0 ? (MITIGATIONS_BY_TYPE[type] ?? []) : [];
  if (mitigations.length) {
    box.appendChild(el("div", "Ask the assistant to mitigate", "detail-label"));
    const row = el("div", undefined, "chip-row");
    for (const m of mitigations) row.appendChild(askButton(m.replace("_", " "), `Mitigate: ${m.replace("_", " ")} on ${c.id}.`, "chip-btn chip-act"));
    box.appendChild(row);
  }
}

function pips(total: number, left: number, label: string): HTMLElement {
  const wrap = el("div", undefined, "vital");
  const row = el("div", undefined, "pips");
  row.setAttribute("role", "img");
  row.setAttribute("aria-label", `${label}: ${left} of ${total} left`);
  for (let i = 0; i < total; i++) row.appendChild(el("span", undefined, i < left ? "pip on" : "pip"));
  wrap.append(row, el("span", `${label} left`, "vital-label"));
  return wrap;
}

function budget(s: Status): HTMLElement {
  const used = s.steps.length;
  const scale = Math.max(s.parSteps + 4, used + 1);
  const wrap = el("div", undefined, "vital vital-wide");
  const bar = el("div", undefined, "budget");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", `${used} checks used, par is ${s.parSteps}`);
  const fill = el("div", undefined, used > s.parSteps ? "budget-fill over-par" : "budget-fill");
  fill.style.width = `${(100 * used) / scale}%`;
  const par = el("div", undefined, "budget-par");
  par.style.left = `${(100 * s.parSteps) / scale}%`;
  par.title = `par ${s.parSteps}`;
  bar.append(fill, par);
  const label = el("span", undefined, "vital-label");
  label.append(el("strong", String(used)), ` checks, par ${s.parSteps}${used > s.parSteps ? ` (${used - s.parSteps} over: -${25 * (used - s.parSteps)} points)` : ""}`);
  wrap.append(bar, label);
  return wrap;
}

function stat(value: string, label: string): HTMLElement {
  const d = el("div", undefined, "vital");
  d.append(el("span", value, "vital-value"), el("span", label, "vital-label"));
  return d;
}

function checklist(s: Status): void {
  const items: [string, boolean, string][] = [
    ["Stop customer impact", s.impactMitigated, "What can we do right now to stop customer impact safely?"],
    ["Declare a severity", !!s.severity, "What severity should we declare? Declare it."],
    ["Page in another team", s.timeline.some((t) => t.kind === "escalate"), "Which team should we escalate to? Escalate."],
    ["Update the status page", !!s.statusPage, "Post a status page update for customers."],
    ["Find the root cause", s.state === "solved", "What evidence do we have so far? Are we ready to diagnose?"],
  ];
  const done = items.filter((i) => i[1]).length;
  const ring = $("ring");
  ring.style.setProperty("--done", String(done / items.length));
  ring.setAttribute("aria-label", `${done} of ${items.length} done`);
  $("ring-text").textContent = `${done}/${items.length}`;
  const list = $("checklist");
  list.replaceChildren(
    ...items.map(([label, ok, prompt]) => {
      const li = el("li", undefined, ok ? "done" : "");
      const mark = el("span", ok ? "✓" : "", "tick");
      mark.setAttribute("aria-hidden", "true");
      li.append(mark, el("span", label, "check-label"));
      if (ok) li.appendChild(el("span", "done", "visually-hidden"));
      if (!ok && s.state === "active" && canAsk()) li.appendChild(askButton("Ask", prompt, "link-btn"));
      return li;
    }),
  );
}

function timelineView(s: Status): void {
  const tl = $("timeline");
  if (!s.timeline.length) {
    tl.replaceChildren(el("li", "Nothing yet. Pick a component on the map, or ask the assistant to check something.", "muted empty-row"));
    return;
  }
  const last = s.timeline[s.timeline.length - 1]!.turn;
  tl.replaceChildren(
    ...s.timeline.map((t) => {
      const li = el("li", undefined, `tl-item kind-${t.kind ?? "check"}${t.turn === last ? " latest" : ""}`);
      const badge = el("span", undefined, "tl-icon");
      badge.appendChild(icon(t.kind ?? "check"));
      const who = el("span", `P${t.seat}`, "seat-dot");
      who.style.setProperty("--seat", seatColour(t.seat));
      who.title = `Player ${t.seat}`;
      li.append(badge, el("span", `T${t.turn}`, "tl-turn"), who, el("span", t.text, "tl-text"));
      if (t.component) {
        li.classList.add("clickable");
        li.addEventListener("click", () => selectComponent(t.component));
      }
      return li;
    }),
  );
}

function players(s: Status): void {
  const row = $("players");
  const counts = new Map<number, number>();
  for (const t of s.timeline) counts.set(t.seat, (counts.get(t.seat) ?? 0) + 1);
  row.replaceChildren(
    ...Array.from({ length: s.maxPlayers }, (_, i) => {
      const seat = i + 1;
      const joined = seat <= s.seats;
      const chip = el("span", undefined, joined ? "player" : "player empty");
      chip.style.setProperty("--seat", seatColour(seat));
      chip.append(el("span", `P${seat}`, "player-dot"), el("span", joined ? `${counts.get(seat) ?? 0} ${(counts.get(seat) ?? 0) === 1 ? "action" : "actions"}` : "open seat", "player-label"));
      return chip;
    }),
  );
}

function render(s: Status): void {
  current = s;
  $("empty").hidden = true;
  $("game").hidden = false;
  const sev = /sev\s*(\d)/i.exec(s.alert)?.[1];
  $("sev").textContent = s.severity ? s.severity.toUpperCase() : sev ? `SEV ${sev}` : "PAGE";
  const alertText = s.alert.replace(/^(PAGE|TICKET)\s*\(sev\s*\d\):\s*/i, "");
  $("alert").textContent = alertText.charAt(0).toUpperCase() + alertText.slice(1);
  $("fired").textContent = s.alertAt ? `Paged at ${s.alertAt}` : "Paged";
  const pager = $("pager");
  pager.className = `pager ${s.state !== "active" ? "resolved" : s.impactMitigated ? "mitigated" : "firing"}`;
  $("impact").textContent = s.state !== "active" ? "Game over" : s.impactMitigated ? "Impact mitigated" : "Customers affected";
  $("title").textContent = s.scenario.title;
  $("level").textContent = s.scenario.difficulty + (s.facilitated ? ", facilitated" : "");
  $("vitals").replaceChildren(
    budget(s),
    pips(3, s.hintsLeft, "hints"),
    pips(3, s.attemptsLeft, "attempts"),
    pips(5, s.mitigationsLeft, "mitigations"),
    stat(s.minutesLeft >= 120 ? `${Math.floor(s.minutesLeft / 60)} h` : `${s.minutesLeft} min`, "time left"),
  );
  players(s);
  checklist(s);
  $("severity").textContent = s.severity ? s.severity.toUpperCase() : "not declared";
  $("statuspage").textContent = s.statusPage ? `${s.statusPage.state}, ${s.statusPage.impact} impact` : "no update posted";
  drawTopology(s);
  drawDetail(s);
  const ev = $("events");
  ev.replaceChildren(...s.events.map((e) => el("li", e)));
  $("events-block").hidden = s.events.length === 0;
  timelineView(s);
  const over = $("over");
  over.hidden = s.state === "active";
  if (s.state !== "active") {
    $("over-title").textContent = s.state === "solved" ? "Incident resolved" : s.state === "failed" ? "Out of attempts" : "Gave up";
    $("over-score").textContent = String(s.score ?? 0);
  }
  $<HTMLButtonElement>("refresh").disabled = !gameCode;
  $<HTMLButtonElement>("hint").disabled = !canAsk() || s.state !== "active" || s.hintsLeft === 0;
  $<HTMLButtonElement>("postmortem").disabled = !canMessage || s.state === "active";
}

function fromResult(result: { structuredContent?: unknown }): void {
  const sc = result.structuredContent as Record<string, unknown> | undefined;
  if (!sc || typeof sc !== "object") return;
  if (typeof sc.game_code === "string") gameCode = sc.game_code;
  if (typeof sc.facilitator_key === "string") facilitatorView = true;
  if (isStatus(sc)) render(sc);
}

async function refresh(): Promise<void> {
  if (!gameCode) return;
  const btn = $<HTMLButtonElement>("refresh");
  btn.disabled = true;
  btn.textContent = "Refreshing…";
  try {
    fromResult(await host.callTool("get_game_status", { game_code: gameCode }));
  } catch {
    toast("Could not refresh. Ask the assistant for the game status instead.");
  } finally {
    btn.textContent = "Refresh";
    btn.disabled = false;
  }
}

// Handlers first, then the handshake, so the tool result that follows it is not missed.
host.on("ui/notifications/host-context-changed", (ctx) => {
  host.applyTheme(ctx as host.HostContext);
  if (current) render(current);
});
host.on("ui/notifications/tool-input", (params) => {
  const args = params.arguments as Record<string, unknown> | undefined;
  if (args && typeof args.game_code === "string") gameCode = args.game_code;
});
host.on("ui/notifications/tool-result", (params) => fromResult(params as host.ToolResult));
$("refresh").addEventListener("click", refresh);
$("hint").addEventListener("click", (e) => ask("Give us the next hint.", e.currentTarget as HTMLButtonElement));
$("postmortem").addEventListener("click", (e) => ask("Show me the postmortem.", e.currentTarget as HTMLButtonElement));
$("fullscreen").addEventListener("click", async () => {
  try {
    const mode = host.hostContext.displayMode === "fullscreen" ? "inline" : "fullscreen";
    await host.requestDisplayMode(mode);
  } catch {
    toast("This app cannot change the dashboard's size.");
  }
});
await host.connect("Incident room", "1.0.0");
canMessage = !!host.hostCapabilities.message;
host.applyTheme(host.hostContext);
$("fullscreen").hidden = !host.hostContext.availableDisplayModes?.includes("fullscreen");
if (current) render(current);
