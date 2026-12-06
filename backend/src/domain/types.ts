export const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const PHASE_GROUPS = ["NORTH_SOUTH", "EAST_WEST"] as const;
export type PhaseGroup = (typeof PHASE_GROUPS)[number];

export const SIGNAL_COLORS = ["RED", "YELLOW", "GREEN"] as const;
export type SignalColor = (typeof SIGNAL_COLORS)[number];

export const SIGNAL_PHASES = [
  "ALL_RED",
  "NORTH_SOUTH_YELLOW",
  "NORTH_SOUTH_GREEN",
  "EAST_WEST_YELLOW",
  "EAST_WEST_GREEN",
] as const;
export type SignalPhase = (typeof SIGNAL_PHASES)[number];
export type GreenPhase = "NORTH_SOUTH_GREEN" | "EAST_WEST_GREEN";
export type YellowPhase = "NORTH_SOUTH_YELLOW" | "EAST_WEST_YELLOW";

export const OPERATING_MODES = [
  "AUTOMATIC",
  "MANUAL",
  "EMERGENCY",
  "DEGRADED",
  "FAIL_SAFE",
] as const;
export type OperatingMode = (typeof OPERATING_MODES)[number];

export const VEHICLE_TYPES = [
  "EMERGENCY",
  "TRUCK",
  "FORKLIFT",
  "EMPLOYEE_VEHICLE",
] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const TELEMETRY_EVENT_TYPES = ["VEHICLE_ARRIVED", "VEHICLE_CLEARED"] as const;
export type TelemetryEventType = (typeof TELEMETRY_EVENT_TYPES)[number];

export const TRANSITION_STAGES = [
  "IDLE",
  "WAITING_FOR_YELLOW_ACK",
  "YELLOW_CLEARANCE",
  "WAITING_FOR_ALL_RED_ACK",
  "ALL_RED_CLEARANCE",
  "WAITING_FOR_GREEN_ACK",
] as const;
export type TransitionStage = (typeof TRANSITION_STAGES)[number];

export const CONTROLLER_STATUSES = ["ONLINE", "OFFLINE", "PENDING"] as const;
export type ControllerStatus = (typeof CONTROLLER_STATUSES)[number];

export const CONTROLLER_OUTCOMES = ["ACK", "NACK", "OFFLINE"] as const;
export type ControllerOutcome = (typeof CONTROLLER_OUTCOMES)[number];

export type Signals = Record<Direction, SignalColor>;

export interface TelemetryEvent {
  eventId: string;
  junctionId: string;
  eventType: TelemetryEventType;
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  sequenceNo: number;
  timestamp: Date;
}

export type JunctionCommand =
  | { type: "MANUAL_GREEN_REQUEST"; direction: Direction }
  | { type: "RETURN_TO_AUTOMATIC" }
  | { type: "RECOVER_CONTROLLER" };
