/**
 * Scenario: "A whole office can't reach the data centre after maintenance" (intermediate, networking pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const n04: Scenario = {
  public: {
    id: "office-unreachable-after-maintenance",
    version: 1,
    title: "An office can't reach the data centre after maintenance",
    difficulty: "intermediate",
    pack: "networking",
    topics: ["offices", "connectivity"],
    minutes: 20,
    alert:
      "PAGE (sev 2): the Leeds office (10.20.0.0/16) cannot reach any data centre service since the network maintenance window ended 30 minutes ago. Other offices are fine. Leeds can still reach the internet.",
    components: [
      { id: "leeds-router", type: "network", role: "Router at the Leeds office" },
      { id: "wan-link", type: "network", role: "Private line between the offices and the data centre" },
      { id: "core-router", type: "network", role: "Data centre core router; learns office routes over BGP" },
      { id: "dc-firewall", type: "network", role: "Data centre firewall" },
      { id: "intranet", type: "service", role: "Internal web apps used by every office" },
    ],
    links: [
      ["leeds-router", "wan-link"],
      ["wan-link", "core-router"],
      ["core-router", "dc-firewall"],
      ["dc-firewall", "intranet"],
    ],
    variables: {
      change: { kind: "pick", values: ["NET-2210", "NET-2214", "NET-2219"] },
    },
    signals: {
      "intranet:logs": {
        lines: [
          "{{t:-40}} intranet INFO  GET / 200 from 10.20.4.11 (Leeds)",
          "{{t:-5}} intranet INFO  GET / 200 from 10.30.2.8 (Bristol)",
          "{{t:-1}} intranet INFO  requests from 10.20.0.0/16 in the last 15 min: 0",
        ],
      },
      "leeds-router:routes": {
        lines: [
          "leeds-router routing table",
          "DESTINATION       NEXT HOP      VIA        STATE",
          "0.0.0.0/0         isp-uplink    static     up",
          "10.0.0.0/8        wan-link      bgp        up, learned from core-router",
          "BGP sessions: 1 of 1 established",
        ],
      },
      "core-router:routes": {
        clue: "office-route-missing",
        lines: [
          "core-router routing table, office prefixes",
          "DESTINATION       NEXT HOP      VIA        STATE",
          "10.30.0.0/16      wan-link      bgp        up (Bristol)",
          "10.40.0.0/16      wan-link      bgp        up (Glasgow)",
          "10.20.0.0/16      (none)        -          not in table   (Leeds)",
          "BGP: 10.20.0.0/16 received from leeds-router, rejected by import policy OFFICES-IN",
        ],
      },
      "core-router:config": {
        clue: "prefix-list-typo",
        lines: [
          "config for core-router (changed 32 min ago, change {{change}})",
          "import policy OFFICES-IN: accept prefixes in list OFFICE-NETS, reject everything else",
          "prefix list OFFICE-NETS: 10.30.0.0/16, 10.40.0.0/16, 10.200.0.0/16",
          "  (before {{change}}: 10.20.0.0/16, 10.30.0.0/16, 10.40.0.0/16)",
        ],
      },
      "core-router:recent_deploys": {
        clue: "maintenance-change",
        lines: [
          "{{t:-32}} core-router change {{change}} applied: 'tidy office prefix list, add new Dublin office'",
          "  typed by hand; no automated validation",
        ],
      },
      "wan-link:metrics": {
        lines: [
          "wan-link metrics, last 30 min (avg / max)",
          "link up, utilisation 21% / 34%",
          "errors 0, drops 0",
        ],
      },
      "dc-firewall:logs": {
        distractor: true,
        lines: [
          "{{t:-35}} dc-firewall INFO  policy reloaded after maintenance (no rule changes)",
          "{{t:-12}} dc-firewall WARN  high session count from 10.30.2.0/24: 9,800",
        ],
      },
    },
    parSteps: 5,
    alertWindow: [7 * 60, 9 * 60 + 30],
  },
  answer: {
    component: "core-router",
    category: "route_misconfiguration",
    alsoAccept: ["bad_config_deploy"],
    spoilers: ["typo in the prefix", "wrong prefix"],
    hints: [
      { text: "Leeds can reach the internet but not the data centre. Do packets get there and the replies fail to come back, or not get there at all?" },
      { text: "The data centre needs to know how to send replies back to Leeds. Which device decides where traffic for each office goes?" },
      { text: "Compare the office prefixes core-router accepts now with the list before the maintenance change." },
    ],
    postmortem: {
      summary:
        "During maintenance, a hand-typed change to core-router's office prefix list replaced Leeds' 10.20.0.0/16 with 10.200.0.0/16 while adding the new Dublin office. core-router then rejected the Leeds route, so replies from the data centre to Leeds had nowhere to go. Leeds traffic reached the data centre, but nothing ever came back.",
      timeline: [
        "T-32 min: change applied to core-router during the maintenance window",
        "T-32 min: core-router rejects the Leeds route",
        "T-30 min: maintenance window closes; Leeds staff start reporting problems",
        "T-0: page fires",
        "Fix: correct the prefix list, then generate prefix lists from the network inventory and check for lost routes before closing maintenance",
      ],
      contributingFactors: [
        "Prefix lists were edited by hand",
        "No check that every office route is still present after a change",
        "A firewall session warning for Bristol was unrelated",
      ],
      idealPath: [
        { component: "intranet", action: "logs" },
        { component: "leeds-router", action: "routes" },
        { component: "core-router", action: "routes" },
        { component: "core-router", action: "config" },
      ],
    },
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["network"],
      mitigations: {
        "core-router:rollback_deploy": { effect: "resolves", text: "Rolled back the maintenance change on core-router. The Leeds route is accepted again and Leeds reaches every data centre service within a minute." },
        "core-router:restart": { effect: "worse", text: "core-router restarted. Every office lost the data centre for 3 minutes while BGP came back; Leeds is still unreachable afterwards." },
        "wan-link:failover": { effect: "none", text: "Moved traffic to the backup line. Leeds still cannot reach the data centre." },
        "leeds-router:restart": { effect: "none", text: "leeds-router restarted. Leeds is still unreachable from the data centre." },
      },
    },
  },
};
