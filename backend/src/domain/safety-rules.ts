import { signalsForPhase } from "./phases.js";
import type { SignalPhase, Signals } from "./types.js";

export function isSafeSignalMap(signals: Signals): boolean {
  const northSouthGreen =
    signals.NORTH === "GREEN" || signals.SOUTH === "GREEN";
  const eastWestGreen = signals.EAST === "GREEN" || signals.WEST === "GREEN";
  return !(northSouthGreen && eastWestGreen);
}

export function assertSafeSignalMap(signals: Signals): void {
  if (!isSafeSignalMap(signals)) {
    throw new Error("Conflicting green signals");
  }
}

export function assertSafePhase(phase: SignalPhase): void {
  assertSafeSignalMap(signalsForPhase(phase));
}
