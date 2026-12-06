import { describe, expect, it } from "vitest";
import {
  scorePhaseGroup,
  selectScheduledPhase,
  type ScheduledVehicle,
} from "./scheduler.js";

const now = new Date("2026-01-01T00:10:00.000Z");

function vehicle(
  vehicleId: string,
  direction: ScheduledVehicle["direction"],
  vehicleType: ScheduledVehicle["vehicleType"],
  secondsWaiting = 0,
  sequenceNo = 1,
): ScheduledVehicle {
  return {
    vehicleId,
    direction,
    vehicleType,
    arrivedAt: new Date(now.getTime() - secondsWaiting * 1_000),
    sequenceNo,
  };
}

describe("phase scheduler", () => {
  it("scores higher priority traffic above lower priority traffic", () => {
    const truck = vehicle("truck", "NORTH", "TRUCK");
    const forklift = vehicle("forklift", "EAST", "FORKLIFT");

    expect(
      scorePhaseGroup("NORTH_SOUTH", [truck], {}, now),
    ).toBeGreaterThan(scorePhaseGroup("EAST_WEST", [forklift], {}, now));
  });

  it("increases score with queue size and wait time", () => {
    const one = vehicle("one", "NORTH", "FORKLIFT", 0);
    const two = vehicle("two", "SOUTH", "FORKLIFT", 0);
    const old = vehicle("old", "NORTH", "FORKLIFT", 60);

    expect(
      scorePhaseGroup("NORTH_SOUTH", [one, two], {}, now),
    ).toBeGreaterThan(scorePhaseGroup("NORTH_SOUTH", [one], {}, now));
    expect(
      scorePhaseGroup("NORTH_SOUTH", [old], {}, now),
    ).toBeGreaterThan(scorePhaseGroup("NORTH_SOUTH", [one], {}, now));
  });

  it("selects emergencies before normal traffic", () => {
    const result = selectScheduledPhase(
      [
        vehicle("truck", "NORTH", "TRUCK"),
        vehicle("emergency", "WEST", "EMERGENCY"),
      ],
      {},
      now,
    );

    expect(result).toBe("EAST_WEST_GREEN");
  });

  it("breaks equal scores by least recently served, then north-south", () => {
    const equalQueues = [
      vehicle("north", "NORTH", "FORKLIFT"),
      vehicle("east", "EAST", "FORKLIFT"),
    ];

    expect(selectScheduledPhase(equalQueues, {}, now)).toBe("NORTH_SOUTH_GREEN");
    expect(
      selectScheduledPhase(
        equalQueues,
        {
          NORTH_SOUTH: new Date(now.getTime() - 10_000),
          EAST_WEST: new Date(now.getTime() - 20_000),
        },
        now,
      ),
    ).toBe("EAST_WEST_GREEN");
  });

  it("returns no phase when no vehicles wait", () => {
    expect(selectScheduledPhase([], {}, now)).toBeNull();
  });
});
