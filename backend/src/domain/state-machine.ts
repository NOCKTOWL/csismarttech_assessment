import { groupForGreenPhase, yellowPhaseForGroup } from "./phases.js";
import type { GreenPhase, SignalPhase, TransitionStage } from "./types.js";

export interface TransitionState {
  actualPhase: SignalPhase;
  desiredPhase: SignalPhase;
  stage: TransitionStage;
  targetPhase: GreenPhase | null;
  pendingCommandPhase: SignalPhase | null;
  dueAt: Date | null;
}

export type TransitionAction =
  | { type: "REQUEST_PHASE"; targetPhase: GreenPhase }
  | { type: "CLEAR_TARGET" }
  | { type: "COMMAND_ACK"; phase: SignalPhase; acknowledgedAt: Date }
  | { type: "TICK"; now: Date };

export interface TransitionPlan {
  state: TransitionState;
  command: SignalPhase | null;
  error: string | null;
}

const YELLOW_CLEARANCE_MS = 5_000;
const ALL_RED_CLEARANCE_MS = 2_000;

export function createInitialTransitionState(): TransitionState {
  return {
    actualPhase: "ALL_RED",
    desiredPhase: "ALL_RED",
    stage: "IDLE",
    targetPhase: null,
    pendingCommandPhase: null,
    dueAt: null,
  };
}

export function planTransition(
  state: TransitionState,
  action: TransitionAction,
): TransitionPlan {
  if (action.type === "CLEAR_TARGET") {
    return {
      state: { ...state, targetPhase: null },
      command: null,
      error: null,
    };
  }

  if (action.type === "REQUEST_PHASE") {
    if (state.stage !== "IDLE") {
      return {
        state: { ...state, targetPhase: action.targetPhase },
        command: null,
        error: null,
      };
    }

    return startPhaseRequest(state, action.targetPhase);
  }

  if (action.type === "COMMAND_ACK") {
    return acknowledgeCommand(state, action.phase, action.acknowledgedAt);
  }

  return advanceTransition(state, action.now);
}

function startPhaseRequest(
  state: TransitionState,
  targetPhase: GreenPhase,
): TransitionPlan {
  if (state.actualPhase === targetPhase) {
    return { state, command: null, error: null };
  }

  // Never go YELLOW -> GREEN: finish the clearance through ALL_RED first.
  if (
    state.actualPhase === "NORTH_SOUTH_YELLOW" ||
    state.actualPhase === "EAST_WEST_YELLOW"
  ) {
    return beginCommand(
      { ...state, targetPhase },
      "ALL_RED",
      "WAITING_FOR_ALL_RED_ACK",
    );
  }

  const currentGroup = groupForGreenPhase(state.actualPhase);
  const targetGroup = groupForGreenPhase(targetPhase);
  const command =
    currentGroup !== null && currentGroup !== targetGroup
      ? yellowPhaseForGroup(currentGroup)
      : targetPhase;
  const stage: TransitionStage =
    command === targetPhase
      ? "WAITING_FOR_GREEN_ACK"
      : "WAITING_FOR_YELLOW_ACK";

  return {
    state: {
      ...state,
      desiredPhase: command,
      stage,
      targetPhase,
      pendingCommandPhase: command,
      dueAt: null,
    },
    command,
    error: null,
  };
}

function acknowledgeCommand(
  state: TransitionState,
  phase: SignalPhase,
  acknowledgedAt: Date,
): TransitionPlan {
  if (state.pendingCommandPhase !== phase) {
    return { state, command: null, error: "ACK_DOES_NOT_MATCH_PENDING_COMMAND" };
  }

  if (state.stage === "WAITING_FOR_YELLOW_ACK") {
    return {
      state: {
        ...state,
        actualPhase: phase,
        stage: "YELLOW_CLEARANCE",
        pendingCommandPhase: null,
        dueAt: new Date(acknowledgedAt.getTime() + YELLOW_CLEARANCE_MS),
      },
      command: null,
      error: null,
    };
  }

  if (state.stage === "WAITING_FOR_ALL_RED_ACK") {
    return {
      state: {
        ...state,
        actualPhase: "ALL_RED",
        stage: "ALL_RED_CLEARANCE",
        pendingCommandPhase: null,
        dueAt: new Date(acknowledgedAt.getTime() + ALL_RED_CLEARANCE_MS),
      },
      command: null,
      error: null,
    };
  }

  if (state.stage === "WAITING_FOR_GREEN_ACK") {
    if (state.targetPhase !== null && state.targetPhase !== phase) {
      const completedState: TransitionState = {
        ...state,
        actualPhase: phase,
        desiredPhase: phase,
        stage: "IDLE",
        targetPhase: null,
        pendingCommandPhase: null,
        dueAt: null,
      };
      return startPhaseRequest(completedState, state.targetPhase);
    }

    return {
      state: {
        ...state,
        actualPhase: phase,
        desiredPhase: phase,
        stage: "IDLE",
        targetPhase: null,
        pendingCommandPhase: null,
        dueAt: null,
      },
      command: null,
      error: null,
    };
  }

  return { state, command: null, error: "ACK_NOT_EXPECTED" };
}

function advanceTransition(state: TransitionState, now: Date): TransitionPlan {
  if (state.dueAt === null || now.getTime() < state.dueAt.getTime()) {
    return { state, command: null, error: null };
  }

  if (state.stage === "YELLOW_CLEARANCE") {
    return beginCommand(state, "ALL_RED", "WAITING_FOR_ALL_RED_ACK");
  }

  if (state.stage === "ALL_RED_CLEARANCE") {
    if (state.targetPhase === null) {
      return {
        state: {
          ...state,
          desiredPhase: "ALL_RED",
          stage: "IDLE",
          targetPhase: null,
          pendingCommandPhase: null,
          dueAt: null,
        },
        command: null,
        error: null,
      };
    }
    return beginCommand(state, state.targetPhase, "WAITING_FOR_GREEN_ACK");
  }

  return { state, command: null, error: "TRANSITION_NOT_WAITING_FOR_CLEARANCE" };
}

function beginCommand(
  state: TransitionState,
  phase: SignalPhase,
  stage: TransitionStage,
): TransitionPlan {
  return {
    state: {
      ...state,
      desiredPhase: phase,
      stage,
      pendingCommandPhase: phase,
      dueAt: null,
    },
    command: phase,
    error: null,
  };
}
