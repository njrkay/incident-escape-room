/**
 * A small, readable client for the MCP Apps protocol: how the incident room talks to the host app (Claude or another MCP Apps client)
 * that shows it.
 *
 * The page runs in a sandboxed iframe. It exchanges JSON-RPC 2.0 messages with its host (the parent
 * window) over postMessage, using the methods of the MCP Apps extension:
 * - ui/initialize (request) and ui/notifications/initialized: the handshake, which returns the host's
 *   capabilities and context (theme, style variables, display mode);
 * - ui/notifications/tool-input and ui/notifications/tool-result: the tool call this page belongs to;
 * - ui/notifications/host-context-changed: theme or display changes;
 * - tools/call: ask the host to call one of this server's tools (used only for get_game_status);
 * - ui/message: post a chat message on the user's behalf;
 * - ui/request-display-mode: switch between inline and full screen;
 * - ui/notifications/size-changed: tell the host how tall the page is.
 *
 * It is written by hand instead of bundling the SDK so the page stays small and easy to review.
 * It makes no network requests and opens no links.
 */

const PROTOCOL_VERSION = "2026-01-26";

type Params = Record<string, unknown>;
export interface HostContext {
  theme?: "light" | "dark";
  styles?: { variables?: Record<string, string | undefined> };
  displayMode?: string;
  availableDisplayModes?: string[];
  [key: string]: unknown;
}
export interface ToolResult {
  content?: unknown[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const listeners = new Map<string, (params: Params) => void>();

export let hostCapabilities: Params = {};
export let hostContext: HostContext = {};

function post(message: Params): void {
  window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
}

/** Send a request to the host and wait for its result (rejects on an error response or after 60 s). */
export function request<T = unknown>(method: string, params: Params = {}): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timed out`));
    }, 60_000);
    pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v as T);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    post({ id, method, params });
  });
}

/** Send a notification to the host (no reply expected). */
export function notify(method: string, params: Params = {}): void {
  post({ method, params });
}

/** Handle a notification from the host, such as ui/notifications/tool-result. */
export function on(method: string, handler: (params: Params) => void): void {
  listeners.set(method, handler);
}

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window.parent) return;
  const msg = event.data as Params | undefined;
  if (!msg || msg.jsonrpc !== "2.0") return;
  const id = msg.id as number | string | undefined;
  const method = msg.method as string | undefined;

  // A reply to one of our requests.
  if (id !== undefined && !method) {
    const waiter = pending.get(id as number);
    if (!waiter) return;
    pending.delete(id as number);
    const error = msg.error as { message?: string } | undefined;
    if (error) waiter.reject(new Error(error.message ?? "Request failed"));
    else waiter.resolve(msg.result);
    return;
  }

  // A request from the host: answer ping and teardown; refuse anything else.
  if (id !== undefined && method) {
    if (method === "ping" || method === "ui/resource-teardown") post({ id, result: {} });
    else post({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    return;
  }

  // A notification from the host.
  if (method) {
    const params = (msg.params ?? {}) as Params;
    if (method === "ui/notifications/host-context-changed") hostContext = { ...hostContext, ...params };
    listeners.get(method)?.(params);
  }
});

/** Apply the host's light or dark theme to the page. */
export function applyTheme(ctx: HostContext): void {
  if (ctx.theme === "light" || ctx.theme === "dark") {
    document.documentElement.setAttribute("data-theme", ctx.theme);
    document.documentElement.style.colorScheme = ctx.theme;
  }
  for (const [name, value] of Object.entries(ctx.styles?.variables ?? {})) {
    if (value !== undefined) document.documentElement.style.setProperty(name, value);
  }
}

/** Tell the host the page's size whenever it changes, so the host can size the frame. */
function reportSize(): void {
  let queued = false;
  let lastWidth = 0;
  let lastHeight = 0;
  const measure = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const root = document.documentElement;
      const saved = root.style.height;
      root.style.height = "max-content";
      const height = Math.ceil(root.getBoundingClientRect().height);
      root.style.height = saved;
      const width = Math.ceil(window.innerWidth);
      if (width !== lastWidth || height !== lastHeight) {
        lastWidth = width;
        lastHeight = height;
        notify("ui/notifications/size-changed", { width, height });
      }
    });
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(document.documentElement);
  observer.observe(document.body);
}

/** Run the ui/initialize handshake. Register notification handlers before calling this. */
export async function connect(name: string, version: string): Promise<void> {
  const result = await request<{ hostCapabilities?: Params; hostContext?: HostContext }>("ui/initialize", {
    appInfo: { name, version },
    appCapabilities: {},
    protocolVersion: PROTOCOL_VERSION,
  });
  hostCapabilities = result?.hostCapabilities ?? {};
  hostContext = result?.hostContext ?? {};
  notify("ui/notifications/initialized");
  reportSize();
}

/** Call one of this server's tools through the host. */
export function callTool(name: string, args: Params): Promise<ToolResult> {
  return request<ToolResult>("tools/call", { name, arguments: args });
}

/** Post a chat message to the assistant on the user's behalf. */
export function sendMessage(text: string): Promise<unknown> {
  return request("ui/message", { role: "user", content: [{ type: "text", text }] });
}

/** Ask the host to show the page inline or full screen. */
export function requestDisplayMode(mode: "inline" | "fullscreen"): Promise<unknown> {
  return request("ui/request-display-mode", { mode });
}
