# API requests (curl)

Base URL `http://localhost:4000`. Replace IDs as needed.

```bash
# Create a junction
curl -X POST localhost:4000/api/junctions -H 'Content-Type: application/json' -d '{"name":"Junction B"}'

# List junctions / read state / read history (filters: event_type, direction, mode, limit)
curl localhost:4000/api/junctions
curl localhost:4000/api/junctions/junction-a/state
curl "localhost:4000/api/junctions/junction-a/history?direction=NORTH&mode=EMERGENCY"

# Telemetry (VEHICLE_ARRIVED / VEHICLE_CLEARED)
curl -X POST localhost:4000/api/telemetry/events -H 'Content-Type: application/json' -d '{
  "event_id":"e-1","junction_id":"junction-a","event_type":"VEHICLE_ARRIVED",
  "vehicle_id":"truck-1","vehicle_type":"TRUCK","direction":"NORTH",
  "sequence_no":1,"timestamp":"2026-12-07T10:00:00Z"}'

# Operator commands (intents only)
curl -X POST localhost:4000/api/junctions/junction-a/commands -H 'Content-Type: application/json' -d '{"type":"MANUAL_GREEN_REQUEST","direction":"EAST"}'
curl -X POST localhost:4000/api/junctions/junction-a/commands -H 'Content-Type: application/json' -d '{"type":"RETURN_TO_AUTOMATIC"}'
curl -X POST localhost:4000/api/junctions/junction-a/commands -H 'Content-Type: application/json' -d '{"type":"RECOVER_CONTROLLER"}'

# Controller simulation: switch off auto-ACK, then answer a pending command
curl -X POST localhost:4000/api/controller/simulation -H 'Content-Type: application/json' -d '{"junction_id":"junction-a","auto_ack":false}'
curl -X POST localhost:4000/api/controller/ack -H 'Content-Type: application/json' -d '{"command_id":"<id from state>","status":"NACK"}'
# status: ACK | NACK | OFFLINE | DELAYED_ACK (with "delay_ms")
```
