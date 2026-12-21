/**
 * Scenario: "Emails hours late, CPU looks fine" (advanced).
 *
 * `public` is what players can discover: the alert, the components and the signals each check
 * returns. `answer` holds the root cause, hints and postmortem, and stays on the server until the
 * game ends. Fictional system; any resemblance to a real company is coincidental.
 */

import type { Scenario } from "../game/types";

export const s09: Scenario = {
  public: {
    id: "emails-hours-late",
    version: 1,
    title: "Emails hours late, CPU looks fine",
    difficulty: "advanced",
    topics: ["email", "delays"],
    minutes: 25,
    alert:
      "TICKET (sev 2): customers report order confirmation emails arriving 2 to 3 hours late. The mail provider reports no errors.",
    components: [
      { id: "order-svc", type: "service", role: "Places orders and publishes an email job for each one" },
      { id: "email-queue", type: "queue", role: "Email jobs waiting to be sent" },
      { id: "email-worker", type: "service", role: "Takes jobs off email-queue, renders and sends them; 6 pods" },
      { id: "template-svc", type: "service", role: "Renders email templates" },
      { id: "mail-provider", type: "external_api", role: "Third-party email delivery service" },
      { id: "invoice-worker", type: "service", role: "Builds invoices from a separate queue" },
    ],
    links: [
      ["order-svc", "email-queue"],
      ["email-worker", "email-queue"],
      ["email-worker", "template-svc"],
      ["email-worker", "mail-provider"],
    ],
    variables: {
      depth: { kind: "int", min: 380000, max: 440000, format: "comma" },
      age: { kind: "pick", values: ["2 h 34 min", "2 h 41 min", "2 h 52 min"] },
      consume: { kind: "int", min: 20, max: 24 },
      version: { kind: "pick", values: ["7.0.0", "7.0.2"] },
      invoicecpu: { kind: "int", min: 91, max: 96 },
      qdisk: { kind: "int", min: 83, max: 86 },
    },
    signals: {
      "email-queue:metrics": {
        clue: "publish-outpaces-consume",
        lines: [
          "email-queue metrics, last 4 h",
          "depth: 1,200 -> {{depth}} (rising steadily since about 3 h 20 min ago)",
          "publish rate 140/s   consume rate {{consume}}/s",
          "oldest message age: {{age}}",
          "consumers connected: 6",
        ],
      },
      "email-queue:disk": {
        lines: [
          "email-queue data volume (200 GB): {{qdisk}}% used by queue segments",
          "disk alarm threshold: 95%   growth: about 2% per hour since 3 h ago",
        ],
      },
      "email-worker:metrics": {
        clue: "one-at-a-time",
        lines: [
          "email-worker metrics, last 4 h (avg / max)",
          "cpu 8% / 11%   memory 34%",
          "jobs/s across 6 pods: {{consume}} (was about 150 before 3 h 20 min ago)",
          "time per job p50 268 ms, of which waiting for template-svc 255 ms",
          "jobs in progress per pod: 1",
        ],
      },
      "email-worker:recent_deploys": {
        clue: "prefetch-change",
        lines: [
          "{{t:-200}} email-worker v{{version}} deployed to 6/6 pods",
          "  change: render through the new template-svc instead of local templates",
          "  change: take one job at a time and acknowledge it after sending (was batches of 50 in parallel)",
        ],
      },
      "email-worker:config": {
        lines: [
          "config for email-worker (changed 3 h 20 min ago by v{{version}})",
          "queue.prefetch = 1   (was 50)",
          "workers.per_pod = 1  (was 50)",
          "pods = 6 (autoscaling on cpu > 70%)",
        ],
      },
      "email-worker:logs": {
        lines: [
          "{{t:-3}} email-worker INFO  sent order-confirmation for order 912044 in 271 ms",
          "{{t:-3}} email-worker INFO  sent order-confirmation for order 912051 in 266 ms",
          "{{t:-2}} email-worker INFO  sent order-confirmation for order 912063 in 270 ms",
        ],
      },
      "template-svc:metrics": {
        lines: [
          "template-svc metrics, last 4 h (avg / max)",
          "render latency p50 250 ms, p99 290 ms   (normal for full HTML templates)",
          "requests/s {{consume}} / 30",
          "cpu 12% / 15%   errors 0.0%",
        ],
      },
      "mail-provider:metrics": {
        lines: [
          "mail-provider, as seen from our account, last 4 h",
          "accepted 100%   bounces 0.3%   delivery p99 9 s",
          "send rate {{consume}}/s (plan limit 500/s)",
        ],
      },
      "invoice-worker:metrics": {
        distractor: true,
        lines: [
          "invoice-worker metrics, last 4 h (avg / max)",
          "cpu {{invoicecpu}}% / 99%   (alert firing: cpu above 90%)",
          "invoice queue depth 140, oldest 4 s",
        ],
      },
      "order-svc:metrics": {
        lines: [
          "order-svc metrics, last 4 h (avg / max)",
          "orders/s 138 / 152",
          "email jobs published/s 140",
          "error rate 0.1%",
        ],
      },
    },
    parSteps: 6,
    alertWindow: [13 * 60, 17 * 60],
  },
  answer: {
    component: "email-worker",
    category: "queue_backlog",
    spoilers: ["backlog"],
    hints: [
      { text: "Nothing is failing; things are just slow. Measure how fast emails go into the system and how fast they come out." },
      { text: "The consumer is barely using its CPU. What is each pod doing while it waits?" },
      { text: "Compare how email-worker took jobs off the queue before and after its last deploy." },
    ],
    response: {
      severity: "sev3",
      impact: "minor",
      teams: ["application"],
      mitigations: {
        "email-worker:rollback_deploy": { effect: "resolves", text: "Rolled email-worker back. Sending jumps to about 150 emails a second and the waiting emails go out over the next 2 hours." },
        "email-worker:scale_out": { effect: "helps", text: "Went from 6 to 24 email-worker pods. Sending rises to about 90 emails a second; at peak, more still arrive than leave." },
        "template-svc:scale_out": { effect: "none", text: "template-svc got 4 more pods. Each render takes as long as before and sending does not speed up." },
        "email-worker:restart": { effect: "none", text: "email-worker pods restarted. They pick jobs up at the same rate as before." },
      },
    },
    postmortem: {
      summary:
        "An email-worker release switched rendering to the new template-svc (about 255 ms per email) and, in the same change, went from 50 jobs in parallel per pod to one job at a time. Six pods could then send only about 22 emails a second while orders published 140, so the queue grew by roughly 400,000 jobs and emails arrived hours late. CPU stayed low because the pods were waiting, not working, so autoscaling never triggered.",
      timeline: [
        "T-200 min: email-worker release changes rendering and concurrency",
        "T-200 min onward: consume rate falls from about 150/s to about 22/s; queue starts to grow",
        "Afternoon: invoice-worker CPU alert fires on a different queue (unrelated)",
        "T-0: customer reports reach support; ticket opened",
        "Fix: restore parallel processing (prefetch and workers per pod), drain the queue, alert on oldest message age",
      ],
      contributingFactors: [
        "Autoscaling used CPU, which stays low when work is waiting on another service",
        "No alert on queue age or on publish rate exceeding consume rate",
        "A loud CPU alert on another worker drew attention away",
      ],
      idealPath: [
        { component: "email-queue", action: "metrics" },
        { component: "email-worker", action: "metrics" },
        { component: "email-worker", action: "recent_deploys" },
        { component: "email-worker", action: "config" },
      ],
    },
  },
};
