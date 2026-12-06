# 04 — Data Model and Persistence

The exact Prisma model names may change, but preserve the uniqueness rules and information below. Use Prisma migrations and commit the generated migration files.

## Required records

### Junction

Stores the current state for one named junction.

Suggested fields:

- `id` — primary key, dynamic; never assume only Junction A exists.
- `name`
- `mode` — AUTOMATIC, MANUAL, EMERGENCY, DEGRADED, FAIL_SAFE.
- `desiredPhase` — last phase requested from controller.
- `actualPhase` — last phase confirmed by controller ACK.
- `transitionStage`
- `transitionTargetPhase` — nullable.
- `transitionDueAt` — nullable timestamp for the next worker action.
- `controllerStatus`
- `activeCommandId` — nullable.
- `manualTargetPhase` — nullable.
- `manualExpiresAt` — nullable.
- `northSouthLastServedAt`, `eastWestLastServedAt` — starvation/fairness accounting.
- `archivedAt` — nullable timestamp; archived junctions are hidden from active lists while related records and audit history remain.
- `createdAt`, `updatedAt`.

Signal maps in API responses are derived from `desiredPhase` and `actualPhase` using the domain phase mapping. Do not persist an independently mutable set of lights that can contradict the phase enum.

### QueuedVehicle

Represents a vehicle currently waiting at a junction.

- `id`
- `junctionId` (foreign key)
- `vehicleId`
- `direction`
- `vehicleType`
- `arrivedAt`
- `lastSequenceNo`
- Unique constraint: `(junctionId, vehicleId)`

Queue counts are `COUNT(QueuedVehicle)` grouped by direction. Do not maintain a separate integer counter unless there is a strong reason and a consistency test.

### VehicleSequenceCursor

Tracks the last accepted sequence per vehicle and junction, including after a vehicle leaves the queue.

- `junctionId`
- `vehicleId`
- `lastSequenceNo`
- `updatedAt`
- Composite primary key or unique constraint: `(junctionId, vehicleId)`

This prevents an old ARRIVED event from re-adding a vehicle after a newer CLEARED event.

### TelemetryEvent

Idempotency and event-ingestion record.

- `eventId` — globally unique primary key or unique field.
- `junctionId`
- `vehicleId`
- `eventType`
- `vehicleType`
- `direction`
- `sequenceNo`
- `occurredAt`
- `receivedAt`
- `disposition` — ACCEPTED, DUPLICATE handling may return without a new row, STALE, NOT_QUEUED, REJECTED if policy stores rejected events.

The database unique constraint on `eventId` is mandatory. The application-level duplicate check alone is not enough under concurrent requests.

### ControllerCommand

Records each command sent to the simulated controller.

- `id` / `commandId` — unique.
- `junctionId`
- `targetPhase`
- `status` — PENDING, ACKED, NACKED, OFFLINE, TIMED_OUT, OBSOLETE.
- `isFailSafe`
- `sentAt`
- `timeoutAt`
- `ackDueAt` — optional for delayed ACK simulation.
- `acknowledgedAt`
- `failureReason`

Only the active, current command can update actual phase. Late/obsolete commands are audit-only.

### AuditLog

Append-only history.

- `id`
- `junctionId`
- `eventType`
- `direction` — nullable.
- `mode`
- `message`
- `details` — JSON text or structured JSON field supported by selected Prisma provider.
- `createdAt`

Do not expose update/delete operations for audit records.

## Atomic transaction boundaries

### Telemetry event

Within one transaction:

1. Confirm event ID is not already present (unique constraint protects races).
2. Read/check vehicle sequence cursor.
3. Insert telemetry event and update cursor.
4. Insert/remove active queue record as appropriate.
5. Append audit record.

If processing an emergency arrival also changes junction mode/target, persist that decision in the same serialized operation and transaction where practical.

### Controller ACK

Within one transaction:

1. Resolve command by ID and junction.
2. Verify it is still the current active pending command and not timed out/obsolete.
3. Update command status.
4. On valid ACK only, update `actualPhase`.
5. Update transition stage/deadline or recovery state.
6. Append audit record.

### Junction state transition

Persist the new desired phase and a pending controller command together. Do not set actual phase during command creation.

## PostgreSQL and concurrency note

Supabase PostgreSQL is the configured persistence provider. The backend uses `DATABASE_URL`; Prisma migrations use `DIRECT_URL`. Both URLs require TLS encryption. The current assessment configuration does not verify the server certificate; configure `sslmode=verify-full` with the Supabase root certificate to verify server identity. Supabase API keys are not used by the server.

Use the per-junction in-process serial queue for mutations and a Prisma transaction for related writes. PostgreSQL transactions do not replace application-level ordering of state-machine operations.

This solution assumes one backend process. A deployment with multiple processes/replicas needs a database-level lock/lease or a distributed actor/queue.

## Restart recovery

Persist deadlines as absolute timestamps, not in-memory timers only. On startup, find junctions with a pending command or non-idle transition and mark them `DEGRADED`. Invalidate the previous command and issue a fresh ALL_RED command. Wait for its ACK before changing actual state or returning to normal scheduling.
