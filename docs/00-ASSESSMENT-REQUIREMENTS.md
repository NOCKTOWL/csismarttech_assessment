# 00 — Assessment Requirements

This document converts the supplied assessment into an implementation checklist. The assessment itself is the source of truth; assumptions introduced to make the API implementable are listed separately in `07-ASSUMPTIONS-DECISIONS.md`.

## Context

Simulate an internal factory logistics traffic system. Forklifts, material-handling AGVs, delivery trucks, and emergency vehicles share narrow corridors. Junction A is the first instance; the domain engine and UI must support dynamically created junctions rather than hardcoding one junction.

## Required architectural separation

- **Transport:** REST API; MQTT is optional, not required.
- **Domain engine:** framework-agnostic state machine, scheduling, and safety invariants. Must be testable without HTTP or browser.
- **Persistence:** PostgreSQL, MySQL, or SQLite. Junction state and audit history survive restarts.
- **Controller adapter:** simulate a physical PLC/signal controller.

## Non-negotiable safety invariants

1. NORTH+SOUTH and EAST+WEST phase groups must not be green simultaneously.
2. A phase change from one green group to the other must follow GREEN → YELLOW for 5 seconds → ALL_RED for 2 seconds → GREEN.
3. Clients send intents/commands, not raw signal-state writes.
4. Track `desired_signals` and `actual_signals` separately. A sent command is not proof of execution. Divergence or timeout enters `DEGRADED` / `FAIL_SAFE`.

## Backend requirements

### Telemetry — `POST /api/telemetry/events`

- Support `VEHICLE_ARRIVED` and `VEHICLE_CLEARED`.
- Payload includes `event_id`, `vehicle_id`, `vehicle_type`, `sequence_no`, and `timestamp`.
- Priority order: `EMERGENCY > TRUCK > FORKLIFT > EMPLOYEE_VEHICLE`.
- Reject malformed payloads.
- Deduplicate using `event_id`.
- Handle out-of-order `sequence_no` safely.
- Never allow queue count below zero.

### Scheduling and timers

- Score phases using queue size, vehicle priority, wait time, and starvation protection.
- Document the formula.
- Do not use blocking `sleep()` inside HTTP handlers.

### Emergency and manual override

- Emergency arrival triggers a safe transition through YELLOW → ALL_RED → GREEN for the emergency direction.
- Support `MANUAL_GREEN_REQUEST` and `RETURN_TO_AUTOMATIC` at `POST /api/junctions/:id/commands`.
- Document conflicting operator command policy, emergency during manual mode, and manual override expiry.

### Concurrency, controller, and audit

- Millisecond-apart events must not corrupt the state machine.
- Document and implement a concurrency strategy (per-junction queue/actor, DB row locking, or optimistic locking are examples).
- `POST /api/controller/ack`: simulate ACK, NACK, OFFLINE, and delayed ACK.
- `GET /api/junctions/:id/history`: filterable immutable audit log.
- `POST /api/junctions`: create/configure junction dynamically.
- Persist mode, queues, and audit logs. Document recovery after a crash during a transition.

## Frontend requirements

A responsive operator console should demonstrate API integration and clear state management.

1. **Live view:** intersection, desired vs actual signals, queue counts, mode (`AUTOMATIC`, `MANUAL`, `EMERGENCY`, `DEGRADED`), controller status; update without page reload.
2. **Simulation panel:** vehicle arrivals/clearances, emergency vehicles, manual overrides, and controller ACK/NACK/OFFLINE responses.
3. **Concurrent stress test:** one click fires 4–5 rapid events, for example truck + emergency + manual override.
4. **Audit view:** filter by event type, direction, or mode.
5. **Junction management:** switch junctions and create a junction such as Junction B.
6. **UX/error handling:** loading states, disabled controls during transitions, clear error banners when backend is offline or command rejected.

## Mandatory README sections

- Architecture & Concurrency Strategy
- Scheduling & State Machine
- Crash Recovery Protocol
- Assumptions / Questions / Requirement Issues
- Implementation Status & Next Steps
- AI / Tool Usage

## Time-box principle

The assessment explicitly accepts partial submissions. Build a correct, testable safety core before optional polish. Clearly document work not completed.
