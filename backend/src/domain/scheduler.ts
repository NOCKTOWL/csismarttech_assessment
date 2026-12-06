import {
  greenPhaseForGroup,
  groupForGreenPhase,
  phaseGroupForDirection,
} from "./phases.js";
import type {
  Direction,
  GreenPhase,
  PhaseGroup,
  SignalPhase,
  VehicleType,
} from "./types.js";

export interface ScheduledVehicle {
  vehicleId: string;
  direction: Direction;
  vehicleType: VehicleType;
  arrivedAt: Date;
  sequenceNo: number;
}

export type LastServedAt = Partial<Record<PhaseGroup, Date>>;

/**
 * A group that is green right now is being served, so its starvation clock
 * must read zero; otherwise both groups saturate at the cap and starvation
 * stops distinguishing them.
 */
export function effectiveLastServedAt(
  lastServedAt: LastServedAt,
  actualPhase: SignalPhase,
  now: Date,
): LastServedAt {
  const servingGroup = groupForGreenPhase(actualPhase);
  return servingGroup ? { ...lastServedAt, [servingGroup]: now } : lastServedAt;
}

const PRIORITY: Record<Exclude<VehicleType, "EMERGENCY">, number> = {
  TRUCK: 100,
  FORKLIFT: 30,
  EMPLOYEE_VEHICLE: 10,
};

export const SCORE_WEIGHTS = {
  perVehicle: 10,
  wait: 0.5,
  starvation: 2,
  capSeconds: 300,
} as const;

export interface ScoreBreakdown {
  queued: number;
  queueScore: number;
  highestPriority: number;
  priorityScore: number;
  waitSeconds: number;
  waitScore: number;
  starvationSeconds: number;
  starvationScore: number;
  total: number;
}

export function scoreBreakdown(
  group: PhaseGroup,
  vehicles: readonly ScheduledVehicle[],
  lastServedAt: LastServedAt,
  now: Date,
): ScoreBreakdown {
  const queued = vehicles.filter(
    (vehicle) => phaseGroupForDirection(vehicle.direction) === group,
  );
  const lastServed = lastServedAt[group]?.getTime();
  const starvationSeconds =
    lastServed === undefined
      ? SCORE_WEIGHTS.capSeconds
      : Math.min(SCORE_WEIGHTS.capSeconds, Math.max(0, (now.getTime() - lastServed) / 1000));
  if (queued.length === 0) {
    return {
      queued: 0, queueScore: 0, highestPriority: 0, priorityScore: 0,
      waitSeconds: 0, waitScore: 0, starvationSeconds, starvationScore: 0, total: 0,
    };
  }

  const highestPriority = Math.max(
    ...queued.map((vehicle) =>
      vehicle.vehicleType === "EMERGENCY" ? 0 : PRIORITY[vehicle.vehicleType],
    ),
  );
  const oldestArrival = Math.min(...queued.map((vehicle) => vehicle.arrivedAt.getTime()));
  const waitSeconds = Math.min(
    SCORE_WEIGHTS.capSeconds,
    Math.max(0, (now.getTime() - oldestArrival) / 1000),
  );
  const queueScore = SCORE_WEIGHTS.perVehicle * queued.length;
  const waitScore = SCORE_WEIGHTS.wait * waitSeconds;
  const starvationScore = SCORE_WEIGHTS.starvation * starvationSeconds;
  return {
    queued: queued.length,
    queueScore,
    highestPriority,
    priorityScore: highestPriority,
    waitSeconds,
    waitScore,
    starvationSeconds,
    starvationScore,
    total: queueScore + highestPriority + waitScore + starvationScore,
  };
}

export function scorePhaseGroup(
  group: PhaseGroup,
  vehicles: readonly ScheduledVehicle[],
  lastServedAt: LastServedAt,
  now: Date,
): number {
  return scoreBreakdown(group, vehicles, lastServedAt, now).total;
}

export function selectScheduledPhase(
  vehicles: readonly ScheduledVehicle[],
  lastServedAt: LastServedAt,
  now: Date,
): GreenPhase | null {
  if (vehicles.length === 0) return null;

  const emergency = vehicles
    .filter((vehicle) => vehicle.vehicleType === "EMERGENCY")
    .sort(
      (left, right) =>
        left.arrivedAt.getTime() - right.arrivedAt.getTime() ||
        left.sequenceNo - right.sequenceNo ||
        left.vehicleId.localeCompare(right.vehicleId),
    )[0];

  if (emergency) {
    return greenPhaseForGroup(phaseGroupForDirection(emergency.direction));
  }

  const northSouthScore = scorePhaseGroup(
    "NORTH_SOUTH",
    vehicles,
    lastServedAt,
    now,
  );
  const eastWestScore = scorePhaseGroup("EAST_WEST", vehicles, lastServedAt, now);
  if (northSouthScore > eastWestScore) return "NORTH_SOUTH_GREEN";
  if (eastWestScore > northSouthScore) return "EAST_WEST_GREEN";

  const northSouthServed =
    lastServedAt.NORTH_SOUTH?.getTime() ?? Number.NEGATIVE_INFINITY;
  const eastWestServed =
    lastServedAt.EAST_WEST?.getTime() ?? Number.NEGATIVE_INFINITY;
  return northSouthServed <= eastWestServed
    ? "NORTH_SOUTH_GREEN"
    : "EAST_WEST_GREEN";
}
