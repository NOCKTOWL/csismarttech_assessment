import { useEffect, useRef, useState } from "react";
import {
  DIRECTIONS,
  VEHICLE_TYPES,
  sendCommand,
  sendTelemetry,
  uid,
  type Direction,
  type JunctionState,
  type VehicleType,
} from "@/lib/api";
import { VehicleIcon } from "./vehicle-icon";

export interface LogEntry {
  id: number;
  time: string;
  label: string;
  result: string;
  ok: boolean;
}

interface Props {
  junctionId: string;
  state: JunctionState;
  setLog: React.Dispatch<React.SetStateAction<LogEntry[]>>;
  onSpawn: (id: string, direction: Direction, type: VehicleType) => void;
  onSpawnFailed: (id: string) => void;
  onChanged: () => void;
}

const randomId = (type: VehicleType) => `${type.toLowerCase()}-${uid().slice(0, 8)}`;
const pick = <T,>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)];
const randomType = (): VehicleType => {
  const r = Math.random();
  return r < 0.07 ? "EMERGENCY" : r < 0.3 ? "TRUCK" : r < 0.65 ? "FORKLIFT" : "EMPLOYEE_VEHICLE";
};
const MAX_WAITING = 24;
const title = (text: string) => text.charAt(0) + text.slice(1).toLowerCase().replace("_", " ");

export function ResponseLog({ log }: { log: LogEntry[] }) {
  return (
    <section className="card">
      <h2>Backend responses</h2>
      <ul className="trace">
        {log.length === 0 && <li className="muted">Run a scenario to see what the backend answered.</li>}
        {log.map((e) => (
          <li key={e.id} className={e.ok ? "" : "bad"}>
            <span className="muted">{e.time}</span> <strong>{e.label}</strong>
            <code>{e.result}</code>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Controls({ junctionId, state, setLog, onSpawn, onSpawnFailed, onChanged }: Props) {
  const [direction, setDirection] = useState<Direction>("NORTH");
  const [busy, setBusy] = useState(false);
  const locked = state.mode === "FAIL_SAFE" || state.mode === "DEGRADED";
  const moving = state.transition_stage !== "IDLE";

  const event = (type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED", id: string, vtype: VehicleType, dir: Direction, seq: number, eventId?: string) =>
    sendTelemetry({ event_id: eventId, junction_id: junctionId, event_type: type, vehicle_id: id, vehicle_type: vtype, direction: dir, sequence_no: seq });
  const arrive = async (dir: Direction, type: VehicleType) => {
    const id = randomId(type);
    onSpawn(id, dir, type);
    try {
      const result = await event("VEHICLE_ARRIVED", id, type, dir, 1);
      onChanged();
      return result;
    } catch (e) {
      onSpawnFailed(id);
      throw e;
    }
  };
  const manual = (dir: Direction) => sendCommand(junctionId, { type: "MANUAL_GREEN_REQUEST", direction: dir });

  async function trace(label: string, action: () => Promise<unknown>) {
    let entry: Omit<LogEntry, "id" | "time">;
    try {
      const result = await action();
      entry = { label, result: JSON.stringify(result) ?? "OK", ok: true };
    } catch (e) {
      entry = { label, result: e instanceof Error ? e.message : "Request failed", ok: false };
    }
    setLog((prev) => [{ ...entry, id: Date.now() + Math.random(), time: new Date().toLocaleTimeString() }, ...prev].slice(0, 40));
  }

  async function act(label: string, action: () => Promise<unknown>) {
    setBusy(true);
    await trace(label, action);
    onChanged();
    setBusy(false);
  }

  async function scenario(steps: () => Promise<unknown>) {
    setBusy(true);
    await steps();
    setBusy(false);
  }

  const [stress, setStress] = useState(false);
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  });
  useEffect(() => {
    if (!stress) return;
    if (latest.current.mode === "MANUAL") {
      void trace("Stress test: back to automatic", () => sendCommand(junctionId, { type: "RETURN_TO_AUTOMATIC" }));
    }
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const s = latest.current;
      const waiting = DIRECTIONS.reduce((n, d) => n + s.queues[d].count, 0);
      if (waiting < MAX_WAITING) void arrive(pick(DIRECTIONS), randomType()).catch(() => undefined);
      timer = setTimeout(next, 600 + Math.random() * 1400);
    };
    next();
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stress, junctionId]);

  const burst = () =>
    scenario(async () => {
      const arrivals = DIRECTIONS.flatMap((d) =>
        Array.from({ length: 1 + Math.floor(Math.random() * 4) }, () => ({ d, t: randomType() })),
      );
      const results = await Promise.allSettled(arrivals.map(({ d, t }) => arrive(d, t)));
      const failed = results.filter((r) => r.status === "rejected").length;
      await trace("Random burst", async () => `${arrivals.length - failed} accepted, ${failed} rejected`);
    });

  return (
    <section className="card">
      {locked && (
        <div className="banner error recovery">
          <span>
            {state.mode === "FAIL_SAFE"
              ? "FAIL_SAFE: the controller did not respond. Recovery asks it to confirm ALL_RED."
              : "DEGRADED: the controller confirmed ALL_RED. It is safe to resume automatic control."}
          </span>
          {state.mode === "FAIL_SAFE" ? (
            <button
              disabled={busy || Boolean(state.controller.active_command_id)}
              onClick={() => act("Recover controller", () => sendCommand(junctionId, { type: "RECOVER_CONTROLLER" }))}
            >
              Recover controller
            </button>
          ) : (
            <button disabled={busy} onClick={() => act("Resume automatic", () => sendCommand(junctionId, { type: "RETURN_TO_AUTOMATIC" }))}>
              Resume automatic
            </button>
          )}
        </div>
      )}

      <h2>Traffic</h2>
      <p className="muted">Pick where the vehicle comes from, then pick the vehicle.</p>
      <div className="segmented" role="group" aria-label="Direction">
        {DIRECTIONS.map((d) => (
          <button key={d} aria-pressed={d === direction} className={d === direction ? "on" : ""} onClick={() => setDirection(d)}>
            {title(d)}
          </button>
        ))}
      </div>
      <div className="tiles">
        {VEHICLE_TYPES.map((t) => (
          <button key={t} className="tile" disabled={busy} onClick={() => act(`${t} arrives from ${direction}`, () => arrive(direction, t))}>
            <VehicleIcon type={t} size={40} />
            <span>{title(t)}</span>
          </button>
        ))}
      </div>

      <button
        className="wide"
        disabled={busy || state.queues[direction].vehicles.length === 0}
        onClick={() => {
          const v = state.queues[direction].vehicles[0];
          return act(`Clear first vehicle ${direction}`, () =>
            event("VEHICLE_CLEARED", v.vehicle_id, v.vehicle_type, direction, v.last_sequence_no + 1),
          );
        }}
      >
        Clear first vehicle from {title(direction)}
      </button>

      <h2 className="section">Operator override</h2>
      <p className="muted">Ask for a green. Crossing directions never get green together.</p>
      <div className="grid-4">
        {DIRECTIONS.map((d) => (
          <button key={d} disabled={busy || locked || moving} onClick={() => act(`Manual green ${d}`, () => manual(d))}>
            {title(d)} green
          </button>
        ))}
      </div>
      <button
        className="wide"
        disabled={busy || locked || state.mode === "AUTOMATIC"}
        onClick={() => act("Back to automatic", () => sendCommand(junctionId, { type: "RETURN_TO_AUTOMATIC" }))}
      >
        Back to automatic
      </button>
      {state.manual_expires_at && (
        <p className="muted">Override ends at {new Date(state.manual_expires_at).toLocaleTimeString()}.</p>
      )}

      <h2 className="section">Stress test</h2>
      <p className="muted">Random vehicles keep arriving and the junction runs automatically.</p>
      <label className="row">
        <input type="checkbox" checked={stress} disabled={locked} onChange={(e) => setStress(e.target.checked)} />
        Concurrent stress test {stress ? "(running)" : "(off)"}
      </label>
      <button className="wide" disabled={busy || locked} onClick={burst}>
        Run random burst
      </button>
    </section>
  );
}
