# <img src="site/icon-512.png" alt="Incident Escape Room logo" width="40" align="top"> Incident Escape Room

A remote MCP server for incident-response practice, played in any AI assistant that speaks MCP over Streamable HTTP: Claude, ChatGPT, Cursor, VS Code, Windsurf, Cline, Claude Code or your own client. Built for on-call engineers and SREs.

**Listed in Claude's connectors directory:** [add Incident Escape Room to Claude](https://claude.ai/directory/incident-escape-room).

Your assistant reads you a pager alert from a small fictional system: an application, a network, a cloud account or a Kubernetes cluster. You investigate through logs, metrics, traces, configs and deploys, stop the customer impact, run the response, name the root cause, and read the postmortem. The server holds the answer until the game ends, so the assistant can coach you without giving it away.

- In Claude's directory: https://claude.ai/directory/incident-escape-room
- Website: https://incident.karthikrenganathan.com
- Docs: https://incident.karthikrenganathan.com/docs/
- Privacy policy: https://incident.karthikrenganathan.com/privacy/
- Connector address: `https://mcp-incident.karthikrenganathan.com/mcp`

![A two-player game in the incident room, from the first page to the solved incident](site/screenshots/incident-room.gif)

## Why

- Most engineers learn incident response during a real outage, with customers waiting.
- Reliability teams rehearse instead, with "Wheel of Misfortune" role-plays and game days, but those need a senior engineer to write a scenario and play the broken system.
- Here your assistant plays the system and the server keeps the answer, so anyone can rehearse on demand, alone or as a team.

Each game practises the core on-call loop:

- Start from the alert and follow the failing request across services
- Read logs, metrics, traces, deploys, routes, firewall rules and packet captures, and compare with yesterday
- Separate the cause from its symptoms and from red herrings
- Stop customer impact first: roll back, fail over, shed load, and avoid actions that make things worse
- Set the severity, escalate to the right team and keep the status page honest
- Back the diagnosis with evidence
- Learn from a blameless postmortem and a debrief of where the time went

Who it is for:

- Engineers preparing for their first on-call rotation
- SRE, DevOps and platform teams running a drill or game day, with a facilitator view for the lead
- Teachers, bootcamps and onboarding programmes, with practice series and anonymous progress reports
- Candidates preparing for SRE and backend interviews

It trains diagnosis and first response on small fictional systems. It does not replace practice on your own systems.

## How a game goes

1. **Get paged.** Start an incident and receive the alert, the components and a game code.
2. **Investigate.** Run one check at a time on one component. Each new check costs a step.
3. **Respond.** Mitigate, declare a severity, escalate and update the status page.
4. **Diagnose.** Name the component and the fault category, and cite the steps that prove it. Three attempts.
5. **Review.** Read the postmortem: root cause, timeline, contributing factors, ideal path, debrief and scores.

- Par checks, 3 hints, 3 diagnosis attempts and 5 mitigations per game, shared by the team
- Up to 6 players, each in their own chat, sharing one game code (teammates can use different assistants)
- Facilitated drills: the facilitator holds a key that shows the answer and lets them inject events
- Practice series: a set of scenarios for a class or team, with an anonymous report
- An in-chat dashboard (MCP App) in any app that supports MCP Apps, Claude and ChatGPT among them; other clients play the same game in text
- Games last 1 hour to 7 days (24 hours by default), series 1 to 30 days, then they are deleted

## Scenarios

21 scenarios in four packs:

| Pack | Scenario | Level | Root causes |
| --- | --- | --- | --- |
| Applications | Checkout errors at lunch peak | Beginner | 2 |
|  | Payments failing after lunch | Beginner | 1 |
|  | Partner orders silently failing | Beginner | 1 |
|  | Slow, but the database looks fine | Intermediate | 2 |
|  | Pods keep restarting overnight | Intermediate | 1 |
|  | Search slows to a crawl | Intermediate | 1 |
|  | Half the requests cannot find the service | Intermediate | 1 |
|  | The database melts down mid-afternoon | Advanced | 1 |
|  | Logins fail in one data centre | Advanced | 1 |
|  | Emails hours late, CPU looks fine | Advanced | 1 |
|  | Shipping quotes fail for bigger carts | Advanced | 1 |
|  | A small blip becomes a full outage | Capstone | 1 |
| Networking | Orders time out after a security review | Beginner | 1 |
|  | An office can't reach the data centre after maintenance | Intermediate | 1 |
|  | Big downloads hang in the branch offices | Intermediate | 1 |
|  | Outbound calls fail at peak | Advanced | 1 |
| Cloud | A third of requests fail and recover at random | Beginner | 1 |
|  | Photo uploads fail after a clean-up | Intermediate | 1 |
|  | The sale starts and new servers never arrive | Advanced | 1 |
| Kubernetes | Pods vanish every afternoon | Intermediate | 1 |
|  | A rollout halves capacity and never finishes | Advanced | 1 |

- All scenarios are original, fictional and vendor-neutral: no real systems, companies or cloud products, and no security exploits.
- Together they cover all 23 fault categories, from application faults to network, cloud and Kubernetes ones.
- Where a scenario has 2 root causes, the seed picks one; the alert is the same.

## Tools

| Tool | What it does | Annotation |
| --- | --- | --- |
| `list_scenarios` | Lists the scenarios by pack, level or topic, never their answers | Read-only |
| `start_incident` | Starts a game: alert, components, rules and game code; optional team, facilitator and series | Write |
| `join_incident` | Joins a team game and takes the next free seat | Write |
| `investigate` | Runs one check on one component; at most 40 lines, labelled SIMULATED | Write (records a step; idempotent) |
| `mitigate` | Acts on the fictional system to stop customer impact | Write |
| `declare_severity` | Sets the incident severity, sev1 to sev4 | Write |
| `escalate` | Pages a fictional team into the incident | Write |
| `update_status_page` | Posts a status update: state and impact | Write |
| `get_hint` | Gives the next of 3 shared hints, -100 points each | Write |
| `submit_diagnosis` | Checks a component, fault category and evidence steps | Write |
| `give_up` | Ends the game for the team and reveals the answer | Destructive |
| `get_game_status` | Shows the alert, team timeline, response, hints, attempts and time left | Read-only |
| `get_postmortem` | Shows root cause, ideal path, debrief and scores, after the game ends; text or markdown | Read-only |
| `get_facilitator_view` | Shows the answer and the team's progress; needs the facilitator key | Read-only |
| `inject_event` | Adds a curveball for the team; needs the facilitator key | Write |
| `start_series` | Starts a practice series and returns its code | Write |
| `get_series_report` | Shows a series' anonymous progress per scenario | Read-only |

`start_incident`, `join_incident` and `get_game_status` also link to the dashboard resource `ui://incident-escape-room/dashboard.html`.

## Connect

Every client uses the same address over Streamable HTTP, with no sign-in or API key: `https://mcp-incident.karthikrenganathan.com/mcp`

| Client | How to add it |
| --- | --- |
| Claude | [Add it from the connectors directory](https://claude.ai/directory/incident-escape-room), or **Settings → Connectors → Add custom connector** with the address |
| Claude Code | `claude mcp add --transport http incident-escape-room https://mcp-incident.karthikrenganathan.com/mcp` |
| Cursor | `~/.cursor/mcp.json`: `{"mcpServers": {"incident-escape-room": {"url": "https://mcp-incident.karthikrenganathan.com/mcp"}}}` |
| VS Code | `.vscode/mcp.json`: `{"servers": {"incident-escape-room": {"type": "http", "url": "https://mcp-incident.karthikrenganathan.com/mcp"}}}` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json`: `{"mcpServers": {"incident-escape-room": {"serverUrl": "https://mcp-incident.karthikrenganathan.com/mcp"}}}` |
| Cline | MCP Servers → Remote Servers, transport Streamable HTTP (`"type": "streamableHttp"` in the settings file) |
| ChatGPT | Developer mode on the web: add a custom MCP server with the address and no authentication |

More detail is in the [docs](https://incident.karthikrenganathan.com/docs/#connect).

## Try it

1. Connect your assistant as above.
2. In a new chat, try these prompts in order. The fixed seed makes the output repeatable:
   - "Start the incident checkout-errors-lunch-peak with seed 42."
   - "Check the logs of orders-api, then the disk of orders-db."
   - "Add capacity to orders-db and declare a sev2."
   - "My diagnosis: orders-db, disk full, citing those two steps."
   - "Show me the postmortem as markdown."
3. For a team game, ask for "a team incident for 2 players", then in another chat ask to "join game `<code>` as a teammate".
4. For a drill, ask for "a facilitated team incident for 3 players" and keep the facilitator key to yourself.

## Run locally

Needs Node.js 22 or later.

```sh
npm install          # install dependencies, generate worker-configuration.d.ts and build the dashboard
npm test             # 226 tests: rules, every scenario version, answer leaks, Worker and MCP endpoint
npm run typecheck    # TypeScript check for the Worker and the dashboard
npm run dev          # local server at http://127.0.0.1:8787/mcp
npm run smoke        # end-to-end game against the local server (run while dev is running)
```

## Project layout

```
src/
  index.ts            Worker entry: /mcp, /health and the website
  server.ts           MCP server: the 17 tools and the dashboard resource
  game-room.ts        Durable Object: one per game, deleted at its end time
  series-room.ts      Durable Object: one per practice series, deleted at its end time
  limits.ts           New-game limits per network, with a shared limit for Claude's servers
  origin.ts           Origin header check (DNS-rebinding protection)
  game/
    engine.ts         Game rules: seats, checks, mitigation, command, hints, attempts, facilitator
    scoring.ts        Diagnosis score, response score, grade and debrief
    variants.ts       Different root causes behind the same alert
    render.ts         Seeded output renderer; never sees the answer
    baseline.ts       Healthy output for checks a scenario does not override
    taxonomy.ts       Fixed lists: checks, mitigations, fault categories, component types, packs, severities, teams, events
    code.ts           22-character game, series and facilitator codes
    rng.ts            Deterministic random numbers
  scenarios/          One file per scenario (s = applications, n = networking, c = cloud, k = Kubernetes); public data and answer kept apart
  ui/                 The in-chat dashboard (MCP App), built by scripts/build-ui.mjs
site/                 Website: home, docs, privacy policy
test/                 Rules, scenario content and Worker integration tests
scripts/              Dashboard build and end-to-end smoke test
```

## Writing a scenario

1. Add a file in `src/scenarios/`, following an existing one.
2. Register it in `src/scenarios/index.ts`.
3. Run `npm test`.

Each scenario needs signals with at least two key clues and one tagged red herring, three hints, a postmortem with an ideal path, and an expected response with at least one mitigation that stops customer impact. A scenario can add `variants` with a different root cause behind the same alert.

The tests reject a scenario or variant that:

- Names an unknown component, or a check or mitigation its component type cannot take
- Leaves a `{{placeholder}}` unfilled for any of 50 seeds
- Shows the fault category, its label or a listed spoiler in any output, topic or mitigation result before the game ends
- Has an output longer than 40 lines
- Cannot be solved along its ideal path within par, citing at least two clues

## Privacy

- No accounts and no personal data; every input is a code, a number or a choice from a fixed list
- A game stores its scenario, seed, numbered seats, the team's actions, hints, attempts and scores, and is deleted at its end time (7 days at most)
- A practice series stores only anonymous results per scenario, and is deleted at its end time (30 days at most)
- Aggregate counts per scenario are kept for up to 90 days, with no game code and no IP address
- The IP address is used in memory only, to limit new games

Full details: https://incident.karthikrenganathan.com/privacy/

## Licence

MIT. See [LICENSE](LICENSE).

## Contact

Karthik Renganathan, support@karthikrenganathan.com
