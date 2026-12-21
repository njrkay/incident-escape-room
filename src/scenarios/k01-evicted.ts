/**
 * Scenario: "Pods vanish every afternoon" (intermediate, Kubernetes pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional, vendor-neutral system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const k01: Scenario = {
  public: {
    id: "pods-vanish-every-afternoon",
    version: 1,
    title: "Pods vanish every afternoon",
    difficulty: "intermediate",
    pack: "kubernetes",
    topics: ["kubernetes", "restarts"],
    minutes: 20,
    alert:
      "PAGE (sev 3): {{evicted}} pods evicted in the last hour across the cluster, mostly cart-svc and search-svc. Error spikes during each wave. It happened yesterday afternoon too.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Ingress load balancer" },
      { id: "cart-svc", type: "service", role: "Carts; 9 pods" },
      { id: "search-svc", type: "service", role: "Search; 12 pods" },
      { id: "k8s-nodes", type: "cluster", role: "12 worker nodes, 100 GB local disk each" },
      { id: "log-agent", type: "service", role: "Log collector; one pod on every node, writes a local buffer" },
      { id: "logs-backend", type: "external_api", role: "Hosted log search service" },
    ],
    links: [
      ["edge-lb", "cart-svc"],
      ["edge-lb", "search-svc"],
      ["k8s-nodes", "cart-svc"],
      ["k8s-nodes", "search-svc"],
      ["k8s-nodes", "log-agent"],
      ["log-agent", "logs-backend"],
    ],
    variables: {
      evicted: { kind: "int", min: 38, max: 55 },
      bufgb: { kind: "int", min: 31, max: 38 },
      agentver: { kind: "pick", values: ["3.4.0", "3.4.1"] },
    },
    signals: {
      "cart-svc:events": {
        clue: "evicted-disk",
        lines: [
          "{{t:-41}} cart-svc-7d9f-x2k Evicted: the node was low on resource: ephemeral-storage",
          "{{t:-22}} cart-svc-7d9f-p8m Evicted: the node was low on resource: ephemeral-storage",
          "{{t:-3}} cart-svc-7d9f-q1z Evicted: the node was low on resource: ephemeral-storage",
        ],
      },
      "k8s-nodes:disk": {
        clue: "node-disk-full",
        lines: [
          "local disk by node (worst 4 of 12)",
          "node-07   92 / 100 GB   /var/log/agent-buffer: {{bufgb}} GB",
          "node-03   91 / 100 GB   /var/log/agent-buffer: {{bufgb}} GB",
          "node-11   88 / 100 GB   /var/log/agent-buffer: 30 GB",
          "node-01   86 / 100 GB   /var/log/agent-buffer: 29 GB",
          "kubelet evicts pods when free disk falls below 10%",
        ],
      },
      "k8s-nodes:events": {
        lines: [
          "{{t:-42}} node-07 condition DiskPressure=True",
          "{{t:-30}} node-07 condition DiskPressure=False",
          "{{t:-23}} node-03 condition DiskPressure=True",
        ],
      },
      "log-agent:logs": {
        clue: "backend-rejects",
        lines: [
          "{{t:-60}} log-agent WARN  logs-backend rejected batch: 429 daily ingest limit reached; keeping it in the local buffer",
          "{{t:-30}} log-agent WARN  local buffer {{bufgb}} GB and growing (no size limit set)",
        ],
      },
      "log-agent:config": {
        clue: "unbounded-buffer",
        lines: [
          "config for log-agent (changed 2 days ago by v{{agentver}})",
          "buffer: disk at /var/log/agent-buffer",
          "buffer.max_size: (not set; before v{{agentver}}: 5 GB)",
          "on backend error: keep and retry",
        ],
      },
      "logs-backend:metrics": {
        lines: [
          "logs-backend, as seen from our account",
          "daily ingest: 500 GB / 500 GB plan limit (reached at 13:05)",
          "status page: operational",
        ],
      },
      "search-svc:recent_deploys": {
        distractor: true,
        lines: [
          "{{t:-90}} search-svc v8.1.0 rolled out to 12/12 pods",
          "  change: new spelling suggestions model",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [14 * 60 + 10, 17 * 60],
  },
  answer: {
    component: "log-agent",
    category: "node_pressure_eviction",
    alsoAccept: ["disk_full"],
    spoilers: ["filled the node disks", "fills the disk"],
    hints: [
      { text: "Pods are not crashing; Kubernetes is removing them. Read the reason it gives." },
      { text: "Nodes run out of local disk. Find out what is using it." },
      { text: "Look at log-agent's buffer settings and why its buffer grows every afternoon." },
    ],
    postmortem: {
      summary:
        "log-agent's latest version dropped the 5 GB cap on its local buffer. Every afternoon the hosted log service's daily ingest limit is reached, it rejects new logs, and log-agent keeps them on each node's disk. Buffers grew past 30 GB, nodes fell below 10% free disk, and the kubelet evicted application pods to recover space.",
      timeline: [
        "2 days ago: log-agent upgrade removes the buffer size limit",
        "Afternoons: log ingest limit reached at about 13:00; buffers grow",
        "T-42 min: first node reports DiskPressure; evictions start",
        "T-0: eviction page fires",
        "Fix: restore a 5 GB buffer cap that drops oldest logs, raise or rebalance the ingest plan, set ephemeral-storage requests and limits on app pods",
      ],
      contributingFactors: [
        "No size limit on the node-local log buffer",
        "No alert when the log ingest limit was reached",
        "A search-svc release the same day looked related but was not",
      ],
      idealPath: [
        { component: "cart-svc", action: "events" },
        { component: "k8s-nodes", action: "disk" },
        { component: "log-agent", action: "logs" },
        { component: "log-agent", action: "config" },
      ],
    },
    response: {
      severity: "sev3",
      impact: "minor",
      teams: ["platform"],
      mitigations: {
        "log-agent:rollback_deploy": { effect: "resolves", text: "Rolled log-agent back to the version with a 5 GB buffer cap. Buffers trim to 5 GB, node disks fall to 60%, and evictions stop." },
        "log-agent:restart": { effect: "none", text: "log-agent pods restarted and picked up their existing buffers. Disk use does not change." },
        "k8s-nodes:add_capacity": { effect: "helps", text: "Added 50 GB to each node's disk. Evictions stop for now; buffers keep growing until tonight's reset." },
        "cart-svc:scale_out": { effect: "worse", text: "Added cart-svc pods. Some land on full nodes and are evicted at once, causing more error spikes." },
      },
    },
  },
};
