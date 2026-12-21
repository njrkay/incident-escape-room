/**
 * Unit tests for the game rules: lifetimes and seats, investigation costs, hints, diagnosis
 * attempts, scoring, mitigation and incident command, the debrief, facilitator mode, variants
 * and game codes.
 */

import { describe, expect, it } from "vitest";
import * as engine from "../src/game/engine";
import { GameError } from "../src/game/engine";
import { s01 } from "../src/scenarios/s01-checkout-disk-full";
import { s04 } from "../src/scenarios/s04-slow-db-fine";
import { grade, scoreGame, scoreResponse } from "../src/game/scoring";
import { pickVariant, resolveScenario } from "../src/game/variants";
import { isGameCode, newGameCode } from "../src/game/code";

const HOUR = 3_600_000;
const newGame = (opts: Partial<{ maxPlayers: number; lifetimeHours: number }> = {}) =>
  engine.createGame(s01, { seed: 42, now: 1_000, ...opts });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as GameError).code;
  }
  return "no error";
};

describe("game lifetime and seats", () => {
  it("defaults to 24 hours and clamps to 1 hour .. 7 days", () => {
    expect(newGame().endsAt - 1_000).toBe(24 * HOUR);
    expect(newGame({ lifetimeHours: 0 }).endsAt - 1_000).toBe(1 * HOUR);
    expect(newGame({ lifetimeHours: 500 }).endsAt - 1_000).toBe(168 * HOUR);
  });

  it("rejects calls after the end time", () => {
    const g = newGame({ lifetimeHours: 1 });
    expect(code(() => engine.assertNotExpired(g, 1_000 + HOUR))).toBe("unknown_game");
  });

  it("gives teammates the next seat until the game is full", () => {
    const g = newGame({ maxPlayers: 3 });
    expect(engine.joinGame(g)).toBe(2);
    expect(engine.joinGame(g)).toBe(3);
    expect(code(() => engine.joinGame(g))).toBe("seats_full");
  });

  it("refuses a seat that is not in the game", () => {
    const g = newGame();
    expect(code(() => engine.investigate(g, s01, 2, "orders-db", "disk"))).toBe("bad_seat");
  });
});

describe("investigation", () => {
  it("counts new checks as steps and repeats for free", () => {
    const g = newGame({ maxPlayers: 2 });
    engine.joinGame(g);
    const first = engine.investigate(g, s01, 1, "orders-db", "disk");
    const again = engine.investigate(g, s01, 2, "orders-db", "disk");
    expect(first.step).toBe(1);
    expect(again.repeatOf).toEqual({ step: 1, seat: 1 });
    expect(g.steps).toHaveLength(1);
  });

  it("does not charge a step for an action that does not apply", () => {
    const g = newGame();
    const r = engine.investigate(g, s01, 1, "edge-lb", "disk");
    expect(r.available).toBe(false);
    expect(g.steps).toHaveLength(0);
  });

  it("names the valid components when one is unknown", () => {
    const g = newGame();
    try {
      engine.investigate(g, s01, 1, "db-9", "logs");
      throw new Error("expected an error");
    } catch (e) {
      expect((e as GameError).code).toBe("unknown_component");
      expect((e as Error).message).toContain("orders-db");
    }
  });

  it("limits each game to 300 calls an hour", () => {
    const g = newGame();
    for (let i = 0; i < engine.CALLS_PER_HOUR; i++) engine.countCall(g, 2_000);
    expect(code(() => engine.countCall(g, 2_000))).toBe("rate_limited");
    expect(code(() => engine.countCall(g, 2_000 + HOUR))).toBe("no error");
  });
});

describe("hints and diagnosis", () => {
  it("allows three hints in order", () => {
    const g = newGame();
    expect(engine.getHint(g, s01, 1).text).toBe(s01.answer.hints[0].text);
    engine.getHint(g, s01, 1);
    engine.getHint(g, s01, 1);
    expect(code(() => engine.getHint(g, s01, 1))).toBe("no_hints_left");
  });

  it("reports partial matches and ends after the third miss", () => {
    const g = newGame();
    expect(engine.submitDiagnosis(g, s01, 1, "orders-db", "memory_leak_oom", []).result).toBe("partial_component");
    expect(engine.submitDiagnosis(g, s01, 1, "orders-api", "disk_full", []).result).toBe("partial_category");
    const last = engine.submitDiagnosis(g, s01, 1, "edge-lb", "dns_failure", []);
    expect(last.result).toBe("wrong");
    expect(last.state).toBe("failed");
    expect(last.score?.total).toBe(0);
    expect(code(() => engine.investigate(g, s01, 1, "orders-db", "disk"))).toBe("game_over");
  });

  it("rejects evidence steps that do not exist, and says to investigate first when there are none", () => {
    const g = newGame();
    try {
      engine.submitDiagnosis(g, s01, 1, "orders-db", "disk_full", [4]);
      throw new Error("expected an error");
    } catch (e) {
      expect((e as GameError).code).toBe("bad_evidence");
      expect((e as Error).message).toContain("no checks have been run yet");
    }
    engine.investigate(g, s01, 1, "orders-db", "disk");
    expect(code(() => engine.submitDiagnosis(g, s01, 1, "orders-db", "disk_full", [4]))).toBe("bad_evidence");
  });

  it("keeps the postmortem closed until the game ends", () => {
    const g = newGame();
    expect(code(() => engine.postmortem(g, s01))).toBe("game_active");
    engine.giveUp(g, s01, 1);
    expect(engine.postmortem(g, s01).outcome).toBe("gave_up");
    expect(g.score).toBe(0);
  });
});

describe("scoring", () => {
  it("applies the formula: 1000 - 25 per extra step - 100 per hint - 150 per miss + 100 evidence", () => {
    const g = newGame();
    const path = ["checkout-web:logs", "checkout-web:metrics", "edge-lb:metrics", "session-cache:logs", "orders-api:logs", "orders-db:disk", "orders-db:logs"];
    for (const k of path) {
      const [c, a] = k.split(":") as [string, never];
      engine.investigate(g, s01, 1, c, a);
    }
    engine.getHint(g, s01, 1);
    engine.submitDiagnosis(g, s01, 1, "orders-api", "disk_full", []);
    const d = engine.submitDiagnosis(g, s01, 1, "orders-db", "disk_full", [5, 6]);
    // 7 steps vs par 5 -> -50; 1 hint -> -100; 1 miss -> -150; 2 clues cited -> +100
    expect(d.score?.total).toBe(1000 - 50 - 100 - 150 + 100);
    expect(scoreGame(g, s01.public).total).toBe(800);
    expect(grade(800)).toBe("Senior on-call");
  });
});

describe("mitigation and incident command", () => {
  it("applies the scenario's mitigation effects, once each, up to five", () => {
    const g = newGame();
    const fixed = engine.mitigate(g, s01, 1, "orders-db", "add_capacity");
    expect(fixed.effect).toBe("resolves");
    expect(g.mitigatedAtTurn).toBe(fixed.turn);
    expect(engine.mitigate(g, s01, 1, "orders-db", "add_capacity").effect).toBe("repeat");
    expect(engine.mitigate(g, s01, 1, "orders-db", "restart").effect).toBe("worse");
    expect(engine.mitigate(g, s01, 1, "edge-lb", "flush_cache").effect).toBe("not_applicable");
    expect(engine.mitigate(g, s01, 1, "checkout-web", "scale_out").effect).toBe("none");
    engine.mitigate(g, s01, 1, "checkout-web", "rollback_deploy");
    engine.mitigate(g, s01, 1, "orders-api", "restart");
    expect(code(() => engine.mitigate(g, s01, 1, "orders-api", "scale_out"))).toBe("limit_reached");
    expect(g.steps).toHaveLength(0);
  });

  it("scores the response on top of a solved diagnosis", () => {
    const g = newGame();
    engine.mitigate(g, s01, 1, "orders-db", "add_capacity");
    engine.declareSeverity(g, 1, "sev2");
    engine.escalate(g, 1, "database");
    engine.updateStatusPage(g, 1, "identified", "major");
    engine.investigate(g, s01, 1, "orders-api", "logs");
    engine.investigate(g, s01, 1, "orders-db", "disk");
    const d = engine.submitDiagnosis(g, s01, 1, "orders-db", "disk_full", [1, 2]);
    expect(d.score?.total).toBe(1100);
    expect(scoreResponse(g, s01)).toMatchObject({ mitigation: 100, severity: 50, statusPage: 50, escalation: 50, total: 250 });
    expect(g.score).toBe(1350);
  });

  it("scores only the first escalation and the latest status update, so trying every option earns nothing", () => {
    const g = newGame();
    for (const t of ["security", "network", "database"] as const) engine.escalate(g, 1, t);
    for (const i of ["none", "major", "critical"] as const) engine.updateStatusPage(g, 1, "investigating", i);
    engine.investigate(g, s01, 1, "orders-api", "logs");
    engine.investigate(g, s01, 1, "orders-db", "disk");
    engine.submitDiagnosis(g, s01, 1, "orders-db", "disk_full", [1, 2]);
    expect(scoreResponse(g, s01)).toMatchObject({ escalation: 0, statusPage: 0 });
  });

  it("does not reveal whether an escalation was right", () => {
    const g = newGame();
    const right = engine.escalate(g, 1, "database").text.replace(/database|turn \d+/g, "");
    const wrong = engine.escalate(g, 1, "security").text.replace(/security|turn \d+/g, "");
    expect(right).toBe(wrong);
  });
});

describe("debrief", () => {
  it("counts red herrings, wasted checks and when the first clue came", () => {
    const g = newGame();
    engine.investigate(g, s01, 1, "session-cache", "logs");
    engine.investigate(g, s01, 1, "edge-lb", "logs");
    engine.investigate(g, s01, 1, "orders-api", "logs");
    engine.investigate(g, s01, 1, "orders-db", "disk");
    engine.submitDiagnosis(g, s01, 1, "orders-db", "disk_full", [3, 4]);
    const p = engine.postmortem(g, s01);
    expect(p.debrief.distractorSteps).toEqual([1]);
    expect(p.debrief.offPathSteps).toEqual([2]);
    expect(p.debrief.firstClueStep).toBe(3);
    expect(p.debrief.missedIdealChecks).toContain("checkout-web: logs");
    expect(p.debrief.notes.join(" ")).toContain("never mitigated");
  });
});

describe("facilitator mode", () => {
  const KEY = newGameCode();
  const facilitated = () => engine.createGame(s01, { seed: 42, now: 1_000, maxPlayers: 2, facilitatorKey: KEY });

  it("leaves every seat for players", () => {
    const g = facilitated();
    expect(code(() => engine.investigate(g, s01, 1, "orders-db", "disk"))).toBe("bad_seat");
    expect(engine.joinGame(g)).toBe(1);
    expect(engine.joinGame(g)).toBe(2);
    expect(code(() => engine.joinGame(g))).toBe("seats_full");
  });

  it("needs the key for the facilitator view and events", () => {
    const g = facilitated();
    expect(code(() => engine.facilitatorView(g, s01, newGameCode(), 2_000))).toBe("not_allowed");
    expect(code(() => engine.injectEvent(g, "", "second_page"))).toBe("not_allowed");
    expect(engine.facilitatorView(g, s01, KEY, 2_000).answer.component).toBe("orders-db");
    const plain = newGame();
    expect(code(() => engine.facilitatorView(plain, s01, KEY, 2_000))).toBe("not_allowed");
  });

  it("lets the facilitator end a game with no players using the key", () => {
    const g = facilitated();
    expect(code(() => engine.giveUp(g, s01, 1, newGameCode()))).toBe("not_allowed");
    expect(engine.giveUp(g, s01, 1, KEY).component).toBe("orders-db");
    expect(g.state).toBe("gave_up");
  });

  it("announces an injected event once, then keeps it in the status", () => {
    const g = facilitated();
    engine.joinGame(g);
    engine.injectEvent(g, KEY, "stakeholder_asks_for_update");
    expect(engine.investigate(g, s01, 1, "orders-api", "logs").events).toHaveLength(1);
    expect(engine.investigate(g, s01, 1, "orders-db", "disk").events).toHaveLength(0);
    expect(engine.status(g, s01, 2_000).events).toHaveLength(1);
    expect(engine.status(g, s01, 2_000)).not.toHaveProperty("facilitatorKey");
  });
});

describe("variants", () => {
  it("are picked by the seed and change the answer, not the alert", () => {
    expect(pickVariant(s04, 42)).toBe(0);
    expect(pickVariant(s04, 43)).toBe(1);
    const v = resolveScenario(s04, 1);
    expect(v.public.alert).toBe(s04.public.alert);
    expect(v.answer.category).not.toBe(s04.answer.category);
    expect(engine.createGame(s04, { seed: 43, now: 0 }).variant).toBe(1);
  });
});

describe("scenario filters", () => {
  it("matches a pack name given as a topic", async () => {
    const { listScenarios } = await import("../src/scenarios");
    expect(listScenarios({ topic: "networking" }).map((s) => s.pack)).toEqual(["networking", "networking", "networking", "networking"]);
    expect(listScenarios({ topic: "kubernetes" })).toHaveLength(2);
  });
});

describe("accepted alternative categories", () => {
  it("counts a fair alternative category as correct", async () => {
    const { n01 } = await import("../src/scenarios/n01-db-blocked");
    const g = engine.createGame(n01, { seed: 1, now: 0 });
    expect(engine.submitDiagnosis(g, n01, 1, "db-firewall", "bad_config_deploy", []).result).toBe("correct");
  });
});

describe("start limits", () => {
  it("treats an IPv6 /64 as one network and recognises Anthropic's addresses", async () => {
    const { limiterKey, isAnthropicAddress } = await import("../src/limits");
    expect(limiterKey("2001:db8:1:2:aaaa::1")).toBe(limiterKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
    expect(limiterKey("2001:db8:1:2::1")).not.toBe(limiterKey("2001:db8:1:3::1"));
    expect(limiterKey("203.0.113.9")).toBe("203.0.113.9");
    expect(isAnthropicAddress("160.79.104.20")).toBe(true);
    expect(isAnthropicAddress("153.61.223.255")).toBe(true);
    expect(isAnthropicAddress("153.61.224.0")).toBe(false);
    expect(isAnthropicAddress("2001:db8::1")).toBe(false);
  });
});

describe("game codes", () => {
  it("are 22 base62 characters and unique", () => {
    const codes = new Set(Array.from({ length: 500 }, newGameCode));
    expect(codes.size).toBe(500);
    for (const c of codes) expect(isGameCode(c)).toBe(true);
    expect(isGameCode("short")).toBe(false);
    expect(isGameCode("x".repeat(21) + "!")).toBe(false);
  });
});
