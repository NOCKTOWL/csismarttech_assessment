import { describe, expect, it } from "vitest";
import { signalsForPhase } from "./phases.js";
import { assertSafePhase, assertSafeSignalMap } from "./safety-rules.js";
import { SIGNAL_PHASES } from "./types.js";

describe("phase signals", () => {
  it("maps each phase to the expected signals", () => {
    expect(signalsForPhase("ALL_RED")).toEqual({
      NORTH: "RED",
      SOUTH: "RED",
      EAST: "RED",
      WEST: "RED",
    });
    expect(signalsForPhase("NORTH_SOUTH_YELLOW")).toEqual({
      NORTH: "YELLOW",
      SOUTH: "YELLOW",
      EAST: "RED",
      WEST: "RED",
    });
    expect(signalsForPhase("NORTH_SOUTH_GREEN")).toEqual({
      NORTH: "GREEN",
      SOUTH: "GREEN",
      EAST: "RED",
      WEST: "RED",
    });
    expect(signalsForPhase("EAST_WEST_YELLOW")).toEqual({
      NORTH: "RED",
      SOUTH: "RED",
      EAST: "YELLOW",
      WEST: "YELLOW",
    });
    expect(signalsForPhase("EAST_WEST_GREEN")).toEqual({
      NORTH: "RED",
      SOUTH: "RED",
      EAST: "GREEN",
      WEST: "GREEN",
    });
  });

  it("asserts every defined phase is safe", () => {
    for (const phase of SIGNAL_PHASES) {
      expect(() => assertSafePhase(phase)).not.toThrow();
    }
  });

  it("rejects simultaneous green groups", () => {
    expect(() =>
      assertSafeSignalMap({
        NORTH: "GREEN",
        SOUTH: "RED",
        EAST: "GREEN",
        WEST: "RED",
      }),
    ).toThrow("Conflicting green signals");
  });
});
