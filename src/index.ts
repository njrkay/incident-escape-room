/**
 * Worker entry point for Incident Escape Room, an on-call / SRE training game played in any MCP client, such as Claude.
 *
 * Routes:
 *   /mcp     the remote MCP server (Streamable HTTP) that MCP clients connect to
 *   /health  a small JSON liveness check
 *   other    the static website in ./site (home, docs, privacy policy), via Workers assets
 *
 * The Durable Object classes must be exported from the entry module so Cloudflare can bind them.
 */

import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer, SERVER_INFO } from "./server";
import { originAllowed } from "./origin";

export { GameRoom } from "./game-room";
export { SeriesRoom } from "./series-room";

// Tool arguments are small enums, ids and numbers; anything bigger than this is refused.
const MAX_BODY_BYTES = 64 * 1024;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    // MCP endpoint (Streamable HTTP). The server is stateless per request: every call builds a
    // fresh McpServer, and all game state lives in the GameRoom Durable Object for that game code.
    if (url.pathname === "/mcp") {
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) {
        return new Response("Forbidden origin", { status: 403 });
      }
      // Used only in memory, as the key for the "new games per minute" limit (see limits.ts). Never stored or logged.
      const clientIp = request.headers.get("CF-Connecting-IP") ?? undefined;
      const handler = createMcpHandler(() => createServer({ env, clientIp }), {
        maxRequestBodySize: MAX_BODY_BYTES,
        // Log the error type only: messages can echo request headers or values, which the privacy policy says are not kept.
        onerror: (e) => console.error(`mcp error: ${e.name}`),
      });
      return handler.fetch(request);
    }

    // Liveness check for uptime monitors. Reveals nothing about games.
    if (url.pathname === "/health") {
      return Response.json({ ok: true, name: SERVER_INFO.name, version: SERVER_INFO.version });
    }

    // The website (/, /docs/, /privacy/) is served from ./site by Workers static assets before this
    // handler runs, so anything that reaches here is an unknown path.
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
