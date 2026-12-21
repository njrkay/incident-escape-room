/**
 * Scenario: "Photo uploads fail after a clean-up" (intermediate, cloud pack).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional, vendor-neutral system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const c02: Scenario = {
  public: {
    id: "photo-uploads-fail-after-cleanup",
    version: 1,
    title: "Photo uploads fail after a clean-up",
    difficulty: "intermediate",
    pack: "cloud",
    topics: ["uploads", "errors"],
    minutes: 20,
    alert:
      "PAGE (sev 2): profile photo uploads failing 100% for {{mins}} minutes. Viewing existing photos works. No deploys to media-svc today.",
    components: [
      { id: "edge-lb", type: "load_balancer", role: "Public load balancer" },
      { id: "media-svc", type: "service", role: "Accepts uploads and writes them to object storage" },
      { id: "photo-bucket", type: "storage", role: "Object storage bucket for photos" },
      { id: "cloud-iam", type: "identity", role: "Cloud roles and policies, including media-svc's runtime role" },
      { id: "cdn", type: "load_balancer", role: "Content delivery network that serves stored photos" },
    ],
    links: [
      ["edge-lb", "media-svc"],
      ["media-svc", "cloud-iam"],
      ["media-svc", "photo-bucket"],
      ["cdn", "photo-bucket"],
    ],
    variables: {
      mins: { kind: "int", min: 14, max: 14 },
      who: { kind: "pick", values: ["platform-automation", "least-privilege-bot"] },
      pr: { kind: "int", min: 1180, max: 1240 },
    },
    signals: {
      "media-svc:logs": {
        clue: "write-denied",
        lines: [
          "{{t:-14}} media-svc ERROR PUT photo-bucket/users/88213/avatar.jpg -> 403 AccessDenied: role media-runtime is not authorised to perform object:Put",
          "{{t:-14}} media-svc ERROR POST /upload 500 duration=48ms",
          "{{t:-2}} media-svc ERROR PUT photo-bucket/users/10442/avatar.jpg -> 403 AccessDenied: role media-runtime is not authorised to perform object:Put",
        ],
      },
      "media-svc:recent_deploys": {
        lines: ["No deploys to media-svc in the last 24 h. Last deploy: 6 days ago, healthy since."],
      },
      "photo-bucket:metrics": {
        lines: [
          "photo-bucket metrics, last 30 min",
          "reads (GET): 2,400/s, errors 0.0%",
          "writes (PUT): 0 succeeded since 15 min ago, 403 responses: 41/min",
        ],
      },
      "photo-bucket:config": {
        lines: [
          "config for photo-bucket (no changes in the last 30 days)",
          "bucket policy: allow reads from cdn; allow access for roles granted object permissions",
          "versioning: on",
        ],
      },
      "cloud-iam:recent_deploys": {
        clue: "policy-trim",
        lines: [
          "{{t:-15}} cloud-iam: policy media-runtime-policy updated by {{who}} (change #{{pr}}, 'remove permissions unused in the last 90 days')",
          "  actions removed: object:Put, object:Delete, queue:Purge",
        ],
      },
      "cloud-iam:config": {
        clue: "role-read-only",
        lines: [
          "role media-runtime: attached policy media-runtime-policy",
          "allowed actions on photo-bucket: object:Get, object:List",
          "(object:Put was removed 15 min ago)",
        ],
      },
      "cloud-iam:logs": {
        lines: [
          "{{t:-14}} cloud-iam DENY role=media-runtime action=object:Put resource=photo-bucket/*",
          "{{t:-1}} cloud-iam DENY role=media-runtime action=object:Put resource=photo-bucket/*",
        ],
      },
      "cdn:metrics": {
        distractor: true,
        lines: [
          "cdn metrics, last 30 min",
          "cache hit rate 91% (down from 96% after a purge 40 min ago)",
          "errors 0.0%",
        ],
      },
    },
    parSteps: 5,
    alertWindow: [10 * 60, 17 * 60],
  },
  answer: {
    component: "cloud-iam",
    category: "permission_denied",
    alsoAccept: ["bad_config_deploy"],
    spoilers: ["permissions were removed", "lost its permission"],
    hints: [
      { text: "Reads work and writes fail with a 403. Who decides what media-svc is allowed to do?" },
      { text: "Nothing in media-svc changed. Look for a change to its role or policy." },
      { text: "Check cloud-iam's recent changes to the media-runtime policy, and how 'unused' was measured." },
    ],
    postmortem: {
      summary:
        "An automated least-privilege job removed permissions it believed media-svc had not used in 90 days, including object:Put on photo-bucket. Uploads were rare enough at night and the usage report only sampled part of the traffic, so the permission looked unused. From then on, every upload got 403 AccessDenied while reads, still allowed, kept working.",
      timeline: [
        "T-15 min: automation trims media-runtime-policy, removing object:Put",
        "T-14 min: first upload fails with 403",
        "T-0: upload failure page fires",
        "Fix: restore the permission, make the automation open a reviewed change instead of applying directly, and exclude permissions used by core paths",
      ],
      contributingFactors: [
        "Automated permission removal applied without review",
        "Permission usage was measured from sampled logs",
        "A cache purge on the CDN looked related but was not",
      ],
      idealPath: [
        { component: "media-svc", action: "logs" },
        { component: "cloud-iam", action: "recent_deploys" },
        { component: "cloud-iam", action: "config" },
      ],
    },
    response: {
      severity: "sev2",
      impact: "major",
      teams: ["security", "platform"],
      mitigations: {
        "cloud-iam:rollback_deploy": { effect: "resolves", text: "Reverted media-runtime-policy to its previous version. Uploads succeed again within a minute." },
        "cloud-iam:rotate_credentials": { effect: "none", text: "Rotated media-runtime's credentials. The new credentials have the same permissions; uploads still get 403." },
        "media-svc:restart": { effect: "none", text: "media-svc restarted. Uploads still get 403." },
        "photo-bucket:failover": { effect: "worse", text: "Switched reads and writes to the replica bucket. Photo views slow down for 5 minutes while the cache refills; uploads still get 403." },
      },
    },
  },
};
