/**
 * Fixed vocabularies: investigation actions, fault categories, component types and difficulties.
 * Every tool input is one of these enums, so the server never receives free text from a chat.
 */

/** Investigation actions a player can run against a component. Fixed enum: no free text reaches the server. */
export const ACTIONS = [
  "logs",
  "metrics",
  "config",
  "recent_deploys",
  "processes",
  "disk",
  "network",
  "dependencies",
  "events",
  "traces",
  "metrics_yesterday",
  "routes",
  "firewall_rules",
  "packet_capture",
] as const;
export type Action = (typeof ACTIONS)[number];

/** Fault categories a diagnosis can name. */
export const FAULT_CATEGORIES = [
  "disk_full",
  "memory_leak_oom",
  "cpu_saturation",
  "connection_pool_exhausted",
  "bad_config_deploy",
  "expired_certificate",
  "dns_failure",
  "dependency_timeout",
  "retry_storm",
  "cache_stampede",
  "queue_backlog",
  "db_lock_contention",
  "clock_skew",
  "upstream_rate_limited",
  "mtu_mismatch",
  "nat_port_exhaustion",
  "route_misconfiguration",
  "firewall_rule_change",
  "zone_outage",
  "permission_denied",
  "quota_exceeded",
  "node_pressure_eviction",
  "probe_misconfiguration",
] as const;
export type FaultCategory = (typeof FAULT_CATEGORIES)[number];

/** Human labels, used only in postmortems and in leak tests (they must never appear before the game ends). */
export const FAULT_LABELS: Record<FaultCategory, string> = {
  disk_full: "Disk full",
  memory_leak_oom: "Memory leak or out-of-memory kill",
  cpu_saturation: "CPU saturation",
  connection_pool_exhausted: "Connection pool exhausted",
  bad_config_deploy: "Bad config deploy",
  expired_certificate: "Expired certificate",
  dns_failure: "DNS failure",
  dependency_timeout: "Dependency timeout",
  retry_storm: "Retry storm",
  cache_stampede: "Cache stampede",
  queue_backlog: "Queue backlog",
  db_lock_contention: "Database lock contention",
  clock_skew: "Clock skew",
  upstream_rate_limited: "Rate limited by upstream",
  mtu_mismatch: "MTU mismatch",
  nat_port_exhaustion: "NAT port exhaustion",
  route_misconfiguration: "Route misconfiguration",
  firewall_rule_change: "Firewall rule change",
  zone_outage: "Availability zone outage",
  permission_denied: "Permissions removed",
  quota_exceeded: "Cloud quota exceeded",
  node_pressure_eviction: "Node pressure eviction",
  probe_misconfiguration: "Health probe misconfiguration",
};

export const COMPONENT_TYPES = [
  "load_balancer",
  "service",
  "database",
  "cache",
  "queue",
  "dns",
  "external_api",
  "network",
  "storage",
  "cluster",
  "identity",
] as const;
export type ComponentType = (typeof COMPONENT_TYPES)[number];

/** Which actions make sense for each component type. Others return a short "not available" note. */
export const ACTIONS_BY_TYPE: Record<ComponentType, readonly Action[]> = {
  load_balancer: ["logs", "metrics", "config", "recent_deploys", "network", "dependencies", "events", "traces", "metrics_yesterday", "firewall_rules", "packet_capture"],
  service: ["logs", "metrics", "config", "recent_deploys", "processes", "disk", "network", "dependencies", "events", "traces", "metrics_yesterday", "packet_capture"],
  database: ["logs", "metrics", "config", "recent_deploys", "processes", "disk", "network", "dependencies", "events", "metrics_yesterday"],
  cache: ["logs", "metrics", "config", "recent_deploys", "processes", "network", "dependencies", "events", "metrics_yesterday"],
  queue: ["logs", "metrics", "config", "recent_deploys", "processes", "disk", "network", "dependencies", "events", "metrics_yesterday"],
  dns: ["logs", "metrics", "config", "recent_deploys", "network", "events", "metrics_yesterday"],
  external_api: ["metrics", "network", "events", "metrics_yesterday"],
  network: ["logs", "metrics", "config", "recent_deploys", "events", "metrics_yesterday", "routes", "firewall_rules", "packet_capture"],
  storage: ["logs", "metrics", "config", "recent_deploys", "events", "metrics_yesterday"],
  cluster: ["logs", "metrics", "config", "recent_deploys", "processes", "disk", "events", "metrics_yesterday"],
  identity: ["logs", "config", "recent_deploys", "events"],
};

/**
 * Mitigations: actions that change the fictional system to stop customer impact, before or after
 * the root cause is known. Each scenario says which ones help, do nothing or make things worse.
 */
export const MITIGATIONS = [
  "rollback_deploy",
  "restart",
  "scale_out",
  "add_capacity",
  "failover",
  "flush_cache",
  "disable_feature",
  "shed_load",
  "rotate_credentials",
] as const;
export type Mitigation = (typeof MITIGATIONS)[number];

/** Which mitigations make sense for each component type. */
export const MITIGATIONS_BY_TYPE: Record<ComponentType, readonly Mitigation[]> = {
  load_balancer: ["rollback_deploy", "restart", "failover", "shed_load"],
  service: ["rollback_deploy", "restart", "scale_out", "add_capacity", "disable_feature", "shed_load", "rotate_credentials"],
  database: ["restart", "add_capacity", "failover", "rotate_credentials"],
  cache: ["restart", "add_capacity", "failover", "flush_cache"],
  queue: ["restart", "add_capacity", "failover"],
  dns: ["rollback_deploy", "restart", "failover"],
  external_api: [],
  network: ["rollback_deploy", "restart", "failover", "add_capacity", "shed_load"],
  storage: ["failover", "add_capacity", "rotate_credentials"],
  cluster: ["rollback_deploy", "restart", "scale_out", "add_capacity", "failover"],
  identity: ["rollback_deploy", "rotate_credentials"],
};

/** Incident command vocabulary: severities, teams to escalate to, status page states and impact levels. */
export const SEVERITIES = ["sev1", "sev2", "sev3", "sev4"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const TEAMS = ["database", "network", "platform", "application", "security", "vendor_support"] as const;
export type Team = (typeof TEAMS)[number];

export const STATUS_STATES = ["investigating", "identified", "monitoring", "resolved"] as const;
export type StatusState = (typeof STATUS_STATES)[number];

export const IMPACTS = ["none", "minor", "major", "critical"] as const;
export type Impact = (typeof IMPACTS)[number];

/** Curveballs a facilitator can inject into a running game. Fixed texts, so no free text is stored. */
export const EVENTS = ["second_page", "stakeholder_asks_for_update", "severity_upgrade", "misleading_tip", "teammate_pulled_away"] as const;
export type GameEvent = (typeof EVENTS)[number];

export const DIFFICULTIES = ["beginner", "intermediate", "advanced", "capstone"] as const;

/** Scenario packs: application incidents, networking, cloud infrastructure and Kubernetes. All vendor-neutral. */
export const PACKS = ["applications", "networking", "cloud", "kubernetes"] as const;
export type Pack = (typeof PACKS)[number];
export type Difficulty = (typeof DIFFICULTIES)[number];
