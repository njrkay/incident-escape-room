/**
 * Start limits: how many new games and series a network may create per minute.
 *
 * Claude's connector calls reach the server from Anthropic's shared outbound addresses, so every
 * Claude user looks like the same few networks. Those addresses share one generous limit; any other
 * network gets 10 a minute (an IPv6 /64 counts as one network). The IP address is used only in memory,
 * as the limiter key, and is never stored or logged.
 *
 * Anthropic's published outbound ranges for connectors (MCP): 160.79.104.0/21 and 153.61.208.0/20.
 * Source: https://platform.claude.com/docs/en/api/ip-addresses
 */

const ANTHROPIC_RANGES: [string, number][] = [
  ["160.79.104.0", 21],
  ["153.61.208.0", 20],
];

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;
    const v = Number(p);
    if (v > 255) return undefined;
    n = n * 256 + v;
  }
  return n;
}

/** True when the address is in one of Anthropic's published outbound ranges. */
export function isAnthropicAddress(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === undefined) return false;
  return ANTHROPIC_RANGES.some(([base, bits]) => {
    const b = ipv4ToInt(base)!;
    const size = 2 ** (32 - bits);
    return n >= b && n < b + size;
  });
}

/**
 * The limiter key for an address: the address itself for IPv4, and its /64 prefix for IPv6, because
 * one IPv6 user typically controls a whole /64 and could otherwise rotate addresses freely.
 */
export function limiterKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Apply the start limit for this caller. Returns false when the caller must wait. */
export async function allowStart(env: Env, clientIp: string | undefined): Promise<boolean> {
  if (!clientIp) return true;
  if (isAnthropicAddress(clientIp)) {
    if (!env.START_LIMITER_SHARED) return true;
    return (await env.START_LIMITER_SHARED.limit({ key: "anthropic" })).success;
  }
  if (!env.START_LIMITER) return true;
  return (await env.START_LIMITER.limit({ key: limiterKey(clientIp) })).success;
}
