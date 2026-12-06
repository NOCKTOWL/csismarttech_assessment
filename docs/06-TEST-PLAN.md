# 06 — Test Plan and Acceptance Checklist

Prioritize deterministic domain tests. Use a fake/injected clock for transition and timeout tests where practical.

## Domain tests — mandatory

### Signal safety

- [ ] `NORTH_SOUTH_GREEN` maps only NORTH and SOUTH to GREEN.
- [ ] `EAST_WEST_GREEN` maps only EAST and WEST to GREEN.
- [ ] No phase or derived signal map has both groups green.
- [ ] YELLOW phases set only the active group's signals to YELLOW; opposite group stays RED.
- [ ] ALL_RED maps every direction to RED.

### Transition sequence

- [ ] Switching NORTH_SOUTH_GREEN → EAST_WEST_GREEN first requests NORTH_SOUTH_YELLOW.
- [ ] No ALL_RED request occurs until the yellow command is ACKed and 5 seconds have elapsed.
- [ ] No target GREEN request occurs until ALL_RED is ACKed and 2 seconds have elapsed.
- [ ] A transition cannot jump directly from one GREEN phase to the other.
- [ ] A new intent during a transition does not skip the active clearance stage.
- [ ] Timer starts from ACK time, not command send time.

### Scheduler

- [ ] Higher priority vehicle changes the phase score as specified.
- [ ] Larger queue increases score.
- [ ] Longer wait increases score up to the documented cap.
- [ ] Starvation term increases for a phase not served recently.
- [ ] Emergency is selected ahead of non-emergency traffic.
- [ ] Equal scores use deterministic tie-breaking.

### Arbitration

- [ ] Emergency outranks manual and automatic.
- [ ] Manual outranks automatic.
- [ ] New manual target replaces previous pending manual target.
- [ ] Manual lease expires after configured duration.
- [ ] `RETURN_TO_AUTOMATIC` clears manual intent.
- [ ] Degraded mode blocks normal scheduling.

## Telemetry/API tests — mandatory

- [ ] Valid arrival inserts one active vehicle.
- [ ] Valid clearance removes the active vehicle.
- [ ] Clearing a vehicle not in the queue never creates a negative count.
- [ ] Repeating the same `event_id` applies only once.
- [ ] A lower/equal sequence number does not mutate queue state.
- [ ] A newer CLEARED followed by an older ARRIVED does not re-add the vehicle.
- [ ] Malformed event, invalid direction, invalid vehicle type, invalid timestamp, and negative/non-integer sequence are rejected.
- [ ] Unknown junction returns 404.
- [ ] Five concurrent events for one junction preserve correct counts and a valid state.

## Controller/concurrency tests — mandatory

- [ ] Sending a command changes desired state but not actual state.
- [ ] Valid ACK updates actual state.
- [ ] NACK enters degraded/fail-safe path.
- [ ] OFFLINE enters degraded/fail-safe path.
- [ ] A command timeout enters degraded/fail-safe path.
- [ ] Fail-safe ALL_RED does not become actual until ACK.
- [ ] Late ACK for obsolete command does not overwrite current actual state.
- [ ] Same-junction API mutations are serialized.
- [ ] Different junctions can be processed independently.

## Persistence/recovery tests

- [ ] Junction mode and phase survive database reconnect/restart.
- [ ] Queued vehicles survive restart.
- [ ] Audit records survive restart.
- [ ] A pending transition is detected on startup.
- [ ] Startup recovery enters DEGRADED and creates a fresh ALL_RED command.
- [ ] Recovery does not assume the previous pending command succeeded.

## Frontend acceptance checks

- [ ] Live state updates without page reload.
- [ ] Desired and actual signals are visibly distinct.
- [ ] Queue count is shown for all four directions.
- [ ] Mode and controller state are visible.
- [ ] Arrival/clearance controls call the real API.
- [ ] Emergency and manual controls submit intents, not raw states.
- [ ] ACK/NACK/OFFLINE/delayed ACK can be simulated.
- [ ] Stress-test button fires 4–5 overlapping requests.
- [ ] History can be filtered by event type, direction, and mode.
- [ ] Junction B can be created and selected without code changes.
- [ ] Backend offline/rejected command displays a clear error.

## Final manual demo script

1. Start backend and frontend; show Junction A in ALL_RED/AUTOMATIC or its initial safe state.
2. Send a few NORTH arrivals and one EAST arrival; show queue counts.
3. Let scheduler choose a phase; show YELLOW, ALL_RED, then the new GREEN after the required intervals.
4. Trigger emergency arrival from the opposite group; show safe preemption.
5. Request manual green, then return to automatic.
6. Simulate NACK or OFFLINE; show DEGRADED and desired/actual divergence.
7. ACK the fail-safe ALL_RED command; show actual state change only after ACK.
8. Fire the concurrent stress test; show no negative counts or conflicting greens.
9. Create Junction B; show it appears and behaves independently.
10. Restart backend; show state, queues, and audit history persist and any in-flight state recovers conservatively.
