import { describe, expect, it } from "vitest";
import {
  createInitialTransitionState,
  planTransition,
} from "./state-machine.js";

const start = new Date("2026-01-01T00:00:00.000Z");

describe("transition planner", () => {
  it("moves between green groups through acknowledged clearance periods", () => {
    const initial = {
      ...createInitialTransitionState(),
      actualPhase: "NORTH_SOUTH_GREEN" as const,
      desiredPhase: "NORTH_SOUTH_GREEN" as const,
    };

    const yellow = planTransition(initial, {
      type: "REQUEST_PHASE",
      targetPhase: "EAST_WEST_GREEN",
    });
    expect(yellow.command).toBe("NORTH_SOUTH_YELLOW");
    expect(yellow.state.actualPhase).toBe("NORTH_SOUTH_GREEN");

    const yellowAckAt = new Date(start.getTime() + 1_000);
    const yellowAck = planTransition(yellow.state, {
      type: "COMMAND_ACK",
      phase: "NORTH_SOUTH_YELLOW",
      acknowledgedAt: yellowAckAt,
    });
    expect(yellowAck.state.actualPhase).toBe("NORTH_SOUTH_YELLOW");
    expect(yellowAck.state.dueAt?.getTime()).toBe(yellowAckAt.getTime() + 5_000);

    const beforeYellowDue = planTransition(yellowAck.state, {
      type: "TICK",
      now: new Date(yellowAck.state.dueAt!.getTime() - 1),
    });
    expect(beforeYellowDue.command).toBeNull();

    const allRed = planTransition(yellowAck.state, {
      type: "TICK",
      now: yellowAck.state.dueAt!,
    });
    expect(allRed.command).toBe("ALL_RED");
    expect(allRed.state.actualPhase).toBe("NORTH_SOUTH_YELLOW");

    const allRedAckAt = new Date(allRed.state.dueAt?.getTime() ?? start.getTime());
    const allRedAck = planTransition(allRed.state, {
      type: "COMMAND_ACK",
      phase: "ALL_RED",
      acknowledgedAt: allRedAckAt,
    });
    expect(allRedAck.state.actualPhase).toBe("ALL_RED");
    expect(allRedAck.state.dueAt?.getTime()).toBe(allRedAckAt.getTime() + 2_000);

    const green = planTransition(allRedAck.state, {
      type: "TICK",
      now: allRedAck.state.dueAt!,
    });
    expect(green.command).toBe("EAST_WEST_GREEN");
    expect(green.state.actualPhase).toBe("ALL_RED");

    const greenAck = planTransition(green.state, {
      type: "COMMAND_ACK",
      phase: "EAST_WEST_GREEN",
      acknowledgedAt: green.state.dueAt!,
    });
    expect(greenAck.state.actualPhase).toBe("EAST_WEST_GREEN");
    expect(greenAck.state.stage).toBe("IDLE");
  });

  it("replaces the next target without interrupting clearance", () => {
    const startState = {
      ...createInitialTransitionState(),
      actualPhase: "NORTH_SOUTH_GREEN" as const,
      desiredPhase: "NORTH_SOUTH_GREEN" as const,
    };
    const yellow = planTransition(startState, {
      type: "REQUEST_PHASE",
      targetPhase: "EAST_WEST_GREEN",
    });
    const changed = planTransition(yellow.state, {
      type: "REQUEST_PHASE",
      targetPhase: "NORTH_SOUTH_GREEN",
    });

    expect(changed.command).toBeNull();
    expect(changed.state.stage).toBe("WAITING_FOR_YELLOW_ACK");
    expect(changed.state.targetPhase).toBe("NORTH_SOUTH_GREEN");
  });

  it("finishes mandatory clearance at all-red when the next target is cleared", () => {
    const active = {
      ...createInitialTransitionState(),
      actualPhase: "NORTH_SOUTH_GREEN" as const,
      desiredPhase: "NORTH_SOUTH_GREEN" as const,
    };
    const yellow = planTransition(active, {
      type: "REQUEST_PHASE",
      targetPhase: "EAST_WEST_GREEN",
    });
    const cleared = planTransition(yellow.state, { type: "CLEAR_TARGET" });
    expect(cleared.state.stage).toBe("WAITING_FOR_YELLOW_ACK");
    expect(cleared.state.targetPhase).toBeNull();

    const yellowAckAt = new Date(start.getTime() + 1_000);
    const yellowAck = planTransition(cleared.state, {
      type: "COMMAND_ACK",
      phase: "NORTH_SOUTH_YELLOW",
      acknowledgedAt: yellowAckAt,
    });
    const allRed = planTransition(yellowAck.state, {
      type: "TICK",
      now: yellowAck.state.dueAt!,
    });
    const allRedAckAt = new Date(yellowAck.state.dueAt!.getTime() + 1_000);
    const allRedAck = planTransition(allRed.state, {
      type: "COMMAND_ACK",
      phase: "ALL_RED",
      acknowledgedAt: allRedAckAt,
    });
    const finished = planTransition(allRedAck.state, {
      type: "TICK",
      now: allRedAck.state.dueAt!,
    });

    expect(finished.command).toBeNull();
    expect(finished.state.actualPhase).toBe("ALL_RED");
    expect(finished.state.stage).toBe("IDLE");
  });

  it("does not accept an ACK for a different command", () => {
    const pending = planTransition(createInitialTransitionState(), {
      type: "REQUEST_PHASE",
      targetPhase: "NORTH_SOUTH_GREEN",
    });
    const result = planTransition(pending.state, {
      type: "COMMAND_ACK",
      phase: "EAST_WEST_GREEN",
      acknowledgedAt: start,
    });

    expect(result.error).toBe("ACK_DOES_NOT_MATCH_PENDING_COMMAND");
    expect(result.state).toBe(pending.state);
  });

  it("does not send an unnecessary command for the active phase", () => {
    const active = {
      ...createInitialTransitionState(),
      actualPhase: "NORTH_SOUTH_GREEN" as const,
      desiredPhase: "NORTH_SOUTH_GREEN" as const,
    };
    const result = planTransition(active, {
      type: "REQUEST_PHASE",
      targetPhase: "NORTH_SOUTH_GREEN",
    });

    expect(result.command).toBeNull();
    expect(result.state).toBe(active);
  });
  it("holds ALL_RED after a fail-safe before sending any green", () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    const held = {
      ...createInitialTransitionState(),
      stage: "ALL_RED_CLEARANCE" as const,
      dueAt: new Date(t0.getTime() + 2_000),
    };
    const requested = planTransition(held, {
      type: "REQUEST_PHASE",
      targetPhase: "EAST_WEST_GREEN",
    });
    expect(requested.command).toBeNull();
    const early = planTransition(requested.state, {
      type: "TICK",
      now: new Date(t0.getTime() + 1_999),
    });
    expect(early.command).toBeNull();
    const due = planTransition(requested.state, {
      type: "TICK",
      now: new Date(t0.getTime() + 2_000),
    });
    expect(due.command).toBe("EAST_WEST_GREEN");
  });
});

describe("transition planner safety guards", () => {
  it("never commands YELLOW directly to GREEN", () => {
    const plan = planTransition(
      {
        ...createInitialTransitionState(),
        actualPhase: "NORTH_SOUTH_YELLOW",
        desiredPhase: "NORTH_SOUTH_YELLOW",
      },
      { type: "REQUEST_PHASE", targetPhase: "EAST_WEST_GREEN" },
    );

    expect(plan.command).toBe("ALL_RED");
    expect(plan.state.stage).toBe("WAITING_FOR_ALL_RED_ACK");
    expect(plan.state.targetPhase).toBe("EAST_WEST_GREEN");
  });
});
