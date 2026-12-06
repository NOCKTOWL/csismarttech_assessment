import { greenPhaseForGroup, phaseGroupForDirection } from "./phases.js";
import type { Direction, GreenPhase, PhaseGroup, VehicleType } from "./types.js";

export interface ScheduledVehicle {
  vehicleId: string;
  direction: Direction;
  vehicleType: VehicleType;
  arrivedAt: Date;
  sequenceNo: number;
}

export type LastServedAt = Partial<Record<PhaseGroup, Date>>;

const PRIORITY: Record<Exclude<VehicleType, "EMERGENCY">, number> = {
  TRUCK: 100,
  FORKLIFT: 30,
  EMPLOYEE_VEHICLE: 10,
};

export function scorePhaseGroup(
  group: PhaseGroup,
  vehicles: readonly ScheduledVehicle[],
  lastServedAt: LastServedAt,
  now: Date,
): number {
  const queued = vehicles.filter(
    (vehicle) => phaseGroupForDirection(vehicle.direction) === group,
  );
  if (queued.length === 0) return 0;

  const highestPriority = Math.max(
    ...queued.map((vehicle) =>
      vehicle.vehicleType === "EMERGENCY"
        ? 0
        : PRIORITY[vehicle.vehicleType],
    ),
  );
  const oldestArrival = Math.min(
    ...queued.map((vehicle) => vehicle.arrivedAt.getTime()),
  );
  const waitSeconds = Math.min(
    300,
    Math.max(0, (now.getTime() - oldestArrival) / 1000),
  );
  const lastServed = lastServedAt[group]?.getTime() ?? Number.NEGATIVE_INFINITY;
  const starvationSeconds =
    lastServed === Number.NEGATIVE_INFINITY
      ? 300
      : Math.min(300, Math.max(0, (now.getTime() - lastServed) / 1000));

  return (
    10 * queued.length +
    highestPriority +
    0.5 * waitSeconds +
    2 * starvationSeconds
  );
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
