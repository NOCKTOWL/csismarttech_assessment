export const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
export const VEHICLE_TYPES = ["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"] as const;
export const MODES = ["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED", "FAIL_SAFE"] as const;
export const EVENT_TYPES = [
  "VEHICLE_ARRIVED",
  "VEHICLE_CLEARED",
  "MANUAL_GREEN_REQUEST",
  "RETURN_TO_AUTOMATIC",
  "MODE_CHANGED",
  "CONTROLLER_COMMAND_SENT",
  "CONTROLLER_ACK",
  "CONTROLLER_DELAYED_ACK",
  "CONTROLLER_RESPONSE_IGNORED",
  "FAIL_SAFE_REQUESTED",
  "JUNCTION_CREATED",
] as const;

export type Direction = (typeof DIRECTIONS)[number];
export type VehicleType = (typeof VEHICLE_TYPES)[number];
export type Mode = (typeof MODES)[number];
export type Signal = "RED" | "YELLOW" | "GREEN";
export type Signals = Record<Direction, Signal>;

export interface Junction {
  id: string;
  name: string;
  mode: Mode;
}

export interface Vehicle {
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  arrived_at: string;
  last_sequence_no: number;
}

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

export interface Scheduling {
  emergency_override: boolean;
  winner: "NORTH_SOUTH_GREEN" | "EAST_WEST_GREEN" | null;
  scores: Record<"NORTH_SOUTH" | "EAST_WEST", ScoreBreakdown>;
}

export interface JunctionState {
  junction: { id: string; name: string };
  mode: Mode;
  scheduling: Scheduling;
  transition_stage: string;
  desired_signals: Signals;
  actual_signals: Signals;
  queues: Record<Direction, { count: number; vehicles: Vehicle[] }>;
  controller: {
    status: string;
    auto_ack: boolean;
    active_command_id: string | null;
    active_command: { target_phase: string; sent_at: string; timeout_at: string; is_fail_safe: boolean } | null;
  };
  transition_due_at: string | null;
  transition_target_phase: string | null;
  manual_expires_at: string | null;
  updated_at: string;
}

export interface AuditEntry {
  id: string;
  event_type: string;
  direction: Direction | null;
  mode: Mode;
  message: string;
  created_at: string;
}

export interface HistoryFilters {
  event_type: string;
  direction: string;
  mode: string;
}

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_URL + path, {
      ...init,
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
    });
  } catch {
    throw new Error(`Cannot reach the backend at ${API_URL}. It is offline or blocking this origin.`);
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error?.message ?? `Request failed (${response.status})`);
  return body as T;
}

export const post = <T>(path: string, body: unknown) =>
  request<T>(path, { method: "POST", body: JSON.stringify(body) });

export const listJunctions = () => request<{ items: Junction[] }>("/api/junctions").then((r) => r.items);

export const createJunction = (name: string) => post<unknown>("/api/junctions", { name });

export const removeJunction = (id: string) => request<void>(`/api/junctions/${id}`, { method: "DELETE" });

export const getState = (id: string) => request<JunctionState>(`/api/junctions/${id}/state`);

export const getHistory = (id: string, filters: HistoryFilters) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
  return request<{ items: AuditEntry[] }>(`/api/junctions/${id}/history?${query}`).then((r) => r.items);
};

export const sendCommand = (id: string, command: { type: "MANUAL_GREEN_REQUEST"; direction: Direction } | { type: "RETURN_TO_AUTOMATIC" } | { type: "RECOVER_CONTROLLER" }) =>
  post<unknown>(`/api/junctions/${id}/commands`, command);

export const sendTelemetry = (event: {
  event_id?: string;
  junction_id: string;
  event_type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  sequence_no: number;
}) =>
  post<unknown>("/api/telemetry/events", {
    ...event,
    event_id: event.event_id ?? uid(),
    timestamp: new Date().toISOString(),
  });

export const sendControllerReply = (
  command_id: string,
  reply: { status: "ACK" | "NACK" | "OFFLINE" } | { status: "DELAYED_ACK"; delay_ms: number },
) => post<unknown>("/api/controller/ack", { command_id, ...reply });

export const setAutoAck = (junction_id: string, auto_ack: boolean) =>
  post<unknown>("/api/controller/simulation", { junction_id, auto_ack });
