import type {
  Direction,
  GreenPhase,
  PhaseGroup,
  SignalPhase,
  Signals,
  YellowPhase,
} from "./types.js";

const SIGNALS_BY_PHASE: Record<SignalPhase, Signals> = {
  ALL_RED: {
    NORTH: "RED",
    SOUTH: "RED",
    EAST: "RED",
    WEST: "RED",
  },
  NORTH_SOUTH_YELLOW: {
    NORTH: "YELLOW",
    SOUTH: "YELLOW",
    EAST: "RED",
    WEST: "RED",
  },
  NORTH_SOUTH_GREEN: {
    NORTH: "GREEN",
    SOUTH: "GREEN",
    EAST: "RED",
    WEST: "RED",
  },
  EAST_WEST_YELLOW: {
    NORTH: "RED",
    SOUTH: "RED",
    EAST: "YELLOW",
    WEST: "YELLOW",
  },
  EAST_WEST_GREEN: {
    NORTH: "RED",
    SOUTH: "RED",
    EAST: "GREEN",
    WEST: "GREEN",
  },
};

export function phaseGroupForDirection(direction: Direction): PhaseGroup {
  return direction === "NORTH" || direction === "SOUTH"
    ? "NORTH_SOUTH"
    : "EAST_WEST";
}

export function signalsForPhase(phase: SignalPhase): Signals {
  return { ...SIGNALS_BY_PHASE[phase] };
}

export function greenPhaseForGroup(group: PhaseGroup): GreenPhase {
  return group === "NORTH_SOUTH" ? "NORTH_SOUTH_GREEN" : "EAST_WEST_GREEN";
}

export function yellowPhaseForGroup(group: PhaseGroup): YellowPhase {
  return group === "NORTH_SOUTH" ? "NORTH_SOUTH_YELLOW" : "EAST_WEST_YELLOW";
}

export function groupForGreenPhase(phase: SignalPhase): PhaseGroup | null {
  if (phase === "NORTH_SOUTH_GREEN") return "NORTH_SOUTH";
  if (phase === "EAST_WEST_GREEN") return "EAST_WEST";
  return null;
}
