# 02 — Domain Specification

This document is the source of truth for traffic phases, transitions, scheduling, and arbitration.

## Core enums and types

```ts
type Direction = "NORTH" | "SOUTH" | "EAST" | "WEST";
type PhaseGroup = "NORTH_SOUTH" | "EAST_WEST";
type SignalColor = "RED" | "YELLOW" | "GREEN";
type SignalPhase =
  | "ALL_RED"
  | "NORTH_SOUTH_YELLOW"
  | "NORTH_SOUTH_GREEN"
  | "EAST_WEST_YELLOW"
  | "EAST_WEST_GREEN";
type OperatingMode =
  | "AUTOMATIC"
  | "MANUAL"
  | "EMERGENCY"
  | "DEGRADED"
  | "FAIL_SAFE";
type VehicleType =
  | "EMERGENCY"
  | "TRUCK"
  | "FORKLIFT"
  | "EMPLOYEE_VEHICLE";
type TelemetryEventType = "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
type TransitionStage =
  | "IDLE"
  | "WAITING_FOR_YELLOW_ACK"
  | "YELLOW_CLEARANCE"
  | "WAITING_FOR_ALL_RED_ACK"
  | "ALL_RED_CLEARANCE"
  | "WAITING_FOR_GREEN_ACK";
type ControllerStatus = "ONLINE" | "OFFLINE" | "PENDING";
```

A direction maps to one compatible phase group:

- NORTH or SOUTH → `NORTH_SOUTH`
- EAST or WEST → `EAST_WEST`

## Signal mapping

| Phase | NORTH | SOUTH | EAST | WEST |
|---|---|---|---|---|
| `ALL_RED` | RED | RED | RED | RED |
| `NORTH_SOUTH_YELLOW` | YELLOW | YELLOW | RED | RED |
| `NORTH_SOUTH_GREEN` | GREEN | GREEN | RED | RED |
| `EAST_WEST_YELLOW` | RED | RED | YELLOW | YELLOW |
| `EAST_WEST_GREEN` | RED | RED | GREEN | GREEN |

The two green groups are mutually exclusive. A north/south green phase is allowed; an east/west green phase is allowed; both groups must never be green together.

## Transition rules

### Required sequence

When moving from a green phase to the opposite green phase:

1. Send the current group's YELLOW command.
2. Wait for its ACK.
3. Hold YELLOW for at least 5 seconds.
4. Send ALL_RED.
5. Wait for its ACK.
6. Hold ALL_RED for at least 2 seconds.
7. Send the target GREEN command.
8. Wait for its ACK before treating the new phase as actual.

No GREEN → GREEN direct transition is allowed. No timer should start before the controller ACK that confirms the preceding phase.

### Initial state

A newly created simulated junction starts with desired and actual `ALL_RED`, no active transition, and controller status `ONLINE`. This is a simulator assumption. If integrating real hardware, actual state must be read from/reconciled with the controller rather than assumed.

### Requests during an active transition

- Do not cancel, skip, or shorten the current YELLOW/ALL_RED clearance stage.
- Store the most recently accepted target intent as the next target.
- After the current transition safely reaches ALL_RED, evaluate the latest valid target.
- If the latest target equals the already active green phase, do not create an unnecessary phase change.

## Safety invariants to assert

1. No state may map NORTH/SOUTH and EAST/WEST to GREEN simultaneously.
2. A change between green phase groups always includes the full YELLOW and ALL_RED clearance intervals.
3. `actual_signals` changes only when the active controller command receives a valid ACK.
4. A late ACK for an obsolete/timed-out command must not overwrite current actual state.
5. A vehicle-clearance event cannot make a queue count negative.
6. A duplicate `event_id` cannot apply the event twice.
7. A stale/out-of-order sequence cannot reverse a newer vehicle state.
8. Normal automatic scheduling is disabled while the junction is `DEGRADED` or `FAIL_SAFE`.

Implement these as pure domain checks where possible and enforce them at application-service boundaries.

## Telemetry processing

Each event has:

```ts
interface TelemetryEvent {
  event_id: string;
  junction_id: string;
  event_type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  sequence_no: number;
  timestamp: string; // ISO-8601
}
```

Processing order:

1. Validate shape, enum values, timestamp, and non-negative integer sequence number.
2. Resolve junction; unknown junction returns not found.
3. If `event_id` already exists, return `duplicate` without applying anything again.
4. Read latest accepted sequence for `(junction_id, vehicle_id)`. If `sequence_no` is not greater, record/return `stale` and do not mutate the queue.
5. If ARRIVED, add the vehicle to the active queue if it is not already queued.
6. If CLEARED, remove that vehicle if present. If not present, record a safe no-op disposition such as `NOT_QUEUED`; never decrement a numeric count below zero.
7. Update the vehicle sequence cursor, persist event disposition, and append audit entry in the same transaction.
8. If an accepted arrival is an emergency vehicle, invoke emergency arbitration immediately.

A vehicle's sequence number is monotonic for that junction. The implementation may reject equal sequence numbers as stale. Duplicate `event_id` takes precedence and returns `duplicate`.

## Vehicle priority and scheduler score

Priority order from the assessment:

| Type | Base priority |
|---|---:|
| EMERGENCY | preemptive (not merely a score) |
| TRUCK | 100 |
| FORKLIFT | 30 |
| EMPLOYEE_VEHICLE | 10 |

For non-emergency traffic, calculate one score per phase group:

```text
score(group) =
    10 * queued_vehicle_count(group)
  + highest_vehicle_priority(group)
  + 0.5 * min(oldest_wait_seconds(group), 300)
  + 2.0 * min(seconds_since_group_last_served, 300)
```

Notes:

- `queued_vehicle_count` is the sum of waiting vehicles in both directions of the group.
- `highest_vehicle_priority` is the highest base priority among queued vehicles, or 0 for an empty group.
- `oldest_wait_seconds` is the wait of the oldest queued vehicle, capped at 300 seconds.
- `seconds_since_group_last_served` is capped at 300 seconds; this is the starvation-protection term.
- If both scores tie, choose the group that was served least recently; if still tied, use a stable NORTH_SOUTH-first tie-break for determinism.
- If an emergency vehicle is waiting, bypass this formula and select its group. If multiple emergencies wait, select the oldest arrival; tie-break by sequence number and then vehicle ID.

These weights are an explicit, explainable assessment formula, not an industry standard. Keep them in one function and add tests.

## Emergency arbitration

Precedence:

1. `DEGRADED` / `FAIL_SAFE`: safety handling only; no normal traffic movement.
2. `EMERGENCY`: highest operational priority.
3. `MANUAL`: above automatic scheduling.
4. `AUTOMATIC`: scheduler chooses a phase.

When an emergency vehicle arrives:

- Set mode to `EMERGENCY` and choose the emergency vehicle's phase group.
- If the current actual phase is a different green group, execute the full YELLOW → 5s → ALL_RED → 2s → emergency GREEN sequence.
- Never jump directly to emergency GREEN.
- Emergency takes precedence over an active manual request. Preserve the manual target only while its lease remains valid; manual mode may resume once the emergency clears if the lease has not expired.
- When all emergency vehicles clear, select the next mode: unexpired manual override if one exists, otherwise `AUTOMATIC`.

## Manual override arbitration

Supported intents:

```ts
type JunctionCommand =
  | { type: "MANUAL_GREEN_REQUEST"; direction: Direction }
  | { type: "RETURN_TO_AUTOMATIC" };
```

Policy:

- `MANUAL_GREEN_REQUEST` requests the compatible phase group, not a raw signal color.
- A manual lease lasts 60 seconds from the ACK that confirms the requested GREEN phase.
- A newer manual request replaces the previously pending manual target (last accepted request wins).
- A command received during a clearance transition is queued as the next target; it cannot bypass or shorten the current clearance sequence.
- Emergency always preempts manual mode.
- `RETURN_TO_AUTOMATIC` clears manual intent/lease and lets the scheduler select the next phase after any mandatory clearance.
- Normal manual commands are rejected while degraded, except `RETURN_TO_AUTOMATIC` may clear the operator's manual intent; it does not clear the controller fault.

The 60-second lease is an implementation assumption chosen to make the assessment behavior concrete. Keep it configurable.

## Desired vs actual state and controller failure

- `desired_signals`: the last signal state requested from the controller.
- `actual_signals`: the last signal state confirmed by a valid controller ACK.
- Sending a command updates desired state and creates a pending command. It does **not** update actual state.
- ACK for the current pending command: update actual state to that command's target and clear pending state.
- NACK or OFFLINE: mark controller status and junction mode degraded; stop normal scheduling and request fail-safe ALL_RED.
- Timeout (default 3000 ms): same degraded/fail-safe path.
- ACK for an obsolete or expired command: ignore for state mutation and write an audit entry.
- If fail-safe ALL_RED is ACKed, actual state becomes ALL_RED. Keep mode degraded until an explicit recovery/return-to-automatic action or documented recovery rule is applied.
- Never display a green actual state as red merely because the application wants the signal to be red.

The controller simulator may automatically ACK commands for convenient demo operation, but it must allow the operator to simulate ACK, NACK, OFFLINE, and delayed ACK. The automatic mode must not hide the desired/actual distinction.

## Non-blocking timing

Persist:

- `transition_stage`
- `transition_due_at`
- `active_command_id`
- `command_timeout_at`
- delayed ACK due time, when applicable
- `manual_expires_at`

A periodic worker checks due work. HTTP handlers never call `sleep()` and never wait 5 or 2 seconds to complete a request. API responses can return `202 Accepted` while a transition is in progress.

## Restart recovery

At startup:

1. Load junctions and persisted pending commands/transitions.
2. Any junction with an in-flight command or non-idle transition is uncertain; set mode `DEGRADED`.
3. Invalidate the previously pending command generation so a late ACK cannot overwrite recovery.
4. Issue a fresh ALL_RED fail-safe command with a new ID.
5. Do not change actual state until this command is ACKed.
6. Resume automatic operation only after the controller is reconciled and the recovery policy allows it.

For this simulated assessment, a restart during an otherwise idle, acknowledged state may restore the persisted state. A real industrial deployment requires hardware-level interlocks and controller-side state reconciliation; the web application alone is not a safety-certified controller.
