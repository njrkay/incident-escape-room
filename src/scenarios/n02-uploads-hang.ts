/**
 * Scenario: "Big downloads hang in the branch offices" (intermediate, networking pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const n02: Scenario = {
  public: {
    id: "big-downloads-hang-in-branches",
    version: 1,
    title: "Big downloads hang in the branch offices",
    difficulty: "intermediate",
    pack: "networking",
    topics: ["downloads", "branch offices"],
    minutes: 20,
    alert:
      "TICKET (sev 3): staff in the branch offices say opening documents bigger than a few KB hangs until it times out. Small pages and short lists load fine. Head office is fine.",
    components: [
      { id: "branch-router", type: "network", role: "Router in each branch office" },
      { id: "vpn-gateway", type: "network", role: "Site-to-site tunnels from the branches to the data centre" },
      { id: "core-firewall", type: "network", role: "Data centre firewall" },
      { id: "docs-web", type: "service", role: "Serves documents to staff" },
      { id: "docs-store", type: "storage", role: "Object storage for documents" },
    ],
    links: [
      ["branch-router", "vpn-gateway"],
      ["vpn-gateway", "core-firewall"],
      ["core-firewall", "docs-web"],
      ["docs-web", "docs-store"],
    ],
    variables: {
      tunnels: { kind: "int", min: 14, max: 22 },
      drops: { kind: "int", min: 8000, max: 12000, format: "comma" },
      firmware: { kind: "pick", values: ["7.2.4", "7.2.5"] },
    },
    signals: {
      "docs-web:logs": {
        lines: [
          "{{t:-30}} docs-web WARN  download to 10.31.4.20 stalled: 3,880,104 bytes queued, 1,203 acknowledged, client stopped acknowledging",
          "{{t:-12}} docs-web WARN  download to 10.32.1.7 stalled: 2,104,553 bytes queued, 1,203 acknowledged, client stopped acknowledging",
          "{{t:-5}} docs-web INFO  download to 10.1.8.2 (head office) 200, 6,201,442 bytes",
        ],
      },
      "docs-web:packet_capture": {
        clue: "large-segments-vanish",
        lines: [
          "docs-web packet capture, 60 s sample, traffic to branch subnets 10.30.0.0/14",
          "TCP handshakes: 212 completed (MSS announced by branch clients: 1460)",
          "segments sent with up to 1,200 bytes payload: acknowledged",
          "segments sent with 1,460 bytes payload: never acknowledged; docs-web retransmits the same segment until timeout",
          "ICMP 'fragmentation needed' messages received: 0",
        ],
      },
      "vpn-gateway:config": {
        clue: "tunnel-mtu",
        lines: [
          "config for vpn-gateway (changed 2 days ago by firmware upgrade {{firmware}})",
          "tunnels: {{tunnels}} branch sites, IPsec with GRE",
          "tunnel interface MTU 1500   (before upgrade: 1400)",
          "TCP MSS clamping: off   (before upgrade: 1360)",
        ],
      },
      "vpn-gateway:recent_deploys": {
        clue: "firmware-upgrade",
        lines: [
          "2 days ago: vpn-gateway firmware {{firmware}} installed; tunnel settings reset to defaults",
          "  change note: 'no config changes expected'",
        ],
      },
      "vpn-gateway:metrics": {
        lines: [
          "vpn-gateway metrics, last 15 min (avg / max)",
          "tunnels up: {{tunnels}} / {{tunnels}}",
          "packets dropped as too big for the tunnel: {{drops}}",
          "cpu 18% / 22%",
        ],
      },
      "core-firewall:firewall_rules": {
        clue: "icmp-blocked",
        lines: [
          "core-firewall rules (no changes in the last 30 days)",
          "#  ACTION  FROM            TO              PORT/TYPE        HITS (15 min)",
          "1  allow   10.30.0.0/14    10.1.0.0/16     443/tcp          44k",
          "2  deny    any             any             icmp (all types) {{drops}}",
          "3  deny    any             any             any              1,203",
        ],
      },
      "branch-router:logs": {
        distractor: true,
        lines: [
          "{{t:-50}} branch-router WARN  WAN link 2 flapped (down 4 s)",
          "{{t:-49}} branch-router INFO  WAN link 2 up",
        ],
      },
      "docs-store:metrics": {
        lines: [
          "docs-store metrics, last 15 min (avg / max)",
          "read requests/s 48 / 71",
          "errors 0.0%",
          "latency p99 80 ms",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [9 * 60, 17 * 60],
  },
  answer: {
    component: "vpn-gateway",
    category: "mtu_mismatch",
    spoilers: ["packets are too large", "packet size mismatch"],
    hints: [
      { text: "Small responses arrive and big ones hang. Watch what happens to the individual packets docs-web sends to a branch." },
      { text: "Large packets disappear without anyone being told. Which device adds its own headers to traffic from the branches?" },
      { text: "Compare vpn-gateway's tunnel settings before and after its recent firmware upgrade." },
    ],
    postmortem: {
      summary:
        "A firmware upgrade reset vpn-gateway's tunnel settings to defaults: the tunnel MTU went from 1400 to 1500 and TCP MSS clamping was turned off. With tunnel headers added, full-size packets from docs-web no longer fit the path to the branches. vpn-gateway dropped them and sent 'fragmentation needed' back towards docs-web, but core-firewall's blanket ICMP deny blocked those replies, so docs-web kept resending packets that could never arrive. Small responses fit; any document that filled a full-size packet stalled.",
      timeline: [
        "Years ago: core-firewall blocks all ICMP",
        "2 days ago: vpn-gateway firmware upgrade resets tunnel MTU and MSS clamping",
        "Since then: large downloads to branches stall; staff retry or give up",
        "T-0: support ticket raised",
        "Fix: set tunnel MTU 1400 and MSS clamping 1360, allow ICMP 'fragmentation needed', add config drift checks after firmware upgrades",
      ],
      contributingFactors: [
        "Blocking all ICMP broke path MTU discovery",
        "The firmware upgrade silently reset tunnel settings",
        "A WAN link flap at one branch looked related but was not",
      ],
      idealPath: [
        { component: "docs-web", action: "logs" },
        { component: "docs-web", action: "packet_capture" },
        { component: "vpn-gateway", action: "config" },
        { component: "vpn-gateway", action: "recent_deploys" },
        { component: "core-firewall", action: "firewall_rules" },
      ],
    },
    response: {
      severity: "sev3",
      impact: "minor",
      teams: ["network"],
      mitigations: {
        "vpn-gateway:rollback_deploy": { effect: "resolves", text: "Restored vpn-gateway's previous tunnel settings. Large documents open in the branches again." },
        "vpn-gateway:restart": { effect: "none", text: "vpn-gateway restarted; tunnels came back in 40 seconds. Large documents still hang." },
        "vpn-gateway:failover": { effect: "none", text: "Failed over to the standby gateway, which runs the same firmware and settings. Large documents still hang." },
        "docs-web:scale_out": { effect: "none", text: "Added docs-web replicas. Large documents still hang in the branches." },
      },
    },
  },
};
