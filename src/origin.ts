/**
 * MCP servers must validate the Origin header to prevent DNS-rebinding attacks.
 * Requests without an Origin (server-side MCP clients such as Claude's connector service) pass.
 * Browser requests pass only from the configured origins. Local tools such as MCP Inspector in proxy
 * mode send no Origin, so they still work during development.
 */
export function originAllowed(request: Request, allowedCsv: string): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  const allowed = allowedCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return allowed.includes(origin);
}
