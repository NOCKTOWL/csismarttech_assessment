"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DIRECTIONS,
  createJunction,
  sendTelemetry,
  removeJunction,
  getHistory,
  getState,
  listJunctions,
  type AuditEntry,
  type HistoryFilters,
  type Junction,
  type Vehicle,
  type JunctionState,
  type Direction,
  type VehicleType,
} from "@/lib/api";
import { usePoll } from "@/lib/use-poll";
import Controls, { ResponseLog, type LogEntry } from "./controls";
import History from "./history";
import Intersection from "./intersection";

export default function Console() {
  const [junctions, setJunctions] = useState<Junction[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [state, setState] = useState<JunctionState | null>(null);
  const [history, setHistory] = useState<AuditEntry[]>([]);
  const [filters, setFilters] = useState<HistoryFilters>({ event_type: "", direction: "", mode: "" });
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [newName, setNewName] = useState("");
  const [log, setLog] = useState<LogEntry[]>([]);

  useEffect(() => {
    const saved = localStorage.getItem("theme");
    if (saved) document.documentElement.dataset.theme = saved;
  }, []);

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("theme", next);
  }

  const currentId = selectedId ?? junctions[0]?.id ?? null;

  // Vehicles the operator just spawned: shown at once, dropped when the server lists them or after 4s.
  const pending = useRef(new Map<string, { vehicle: Vehicle; at: number }>());
  const show = useCallback((s: JunctionState) => {
    const next = structuredClone(s);
    const cutoff = Date.now() - 4000;
    for (const [id, p] of pending.current) {
      const known = DIRECTIONS.some((d) => s.queues[d].vehicles.some((v) => v.vehicle_id === id));
      if (known || p.at < cutoff) {
        pending.current.delete(id);
        continue;
      }
      const lane = next.queues[p.vehicle.direction];
      lane.vehicles.push(p.vehicle);
      lane.count += 1;
    }
    setState(next);
  }, []);
  const idRef = useRef(currentId);
  useEffect(() => {
    idRef.current = currentId;
  }, [currentId]);
  const refresh = useCallback(async () => {
    const id = idRef.current;
    if (!id) return;
    try {
      show(await getState(id));
    } catch {}
  }, [show]);
  const onChanged = useCallback(() => {
    void refresh();
    setTimeout(() => void refresh(), 250);
  }, [refresh]);
  const onSpawn = useCallback(
    (id: string, direction: Direction, type: VehicleType) => {
      pending.current.set(id, {
        at: Date.now(),
        vehicle: { vehicle_id: id, vehicle_type: type, direction, arrived_at: new Date().toISOString(), last_sequence_no: 1 },
      });
      setState((s) => {
        if (!s) return s;
        const lane = s.queues[direction];
        const vehicle = pending.current.get(id)!.vehicle;
        return { ...s, queues: { ...s.queues, [direction]: { count: lane.count + 1, vehicles: [...lane.vehicles, vehicle] } } };
      });
    },
    [],
  );
  const onSpawnFailed = useCallback((id: string) => {
    pending.current.delete(id);
    void refresh();
  }, [refresh]);

  usePoll(
    async () => {
      try {
        const items = await listJunctions();
        setJunctions(items);
        const id = selectedId ?? items[0]?.id;
        if (id) show(await getState(id));
        setOffline(false);
      } catch {
        setOffline(true);
      }
    },
    150,
    selectedId,
  );

  usePoll(
    async () => {
      if (!currentId) return;
      try {
        setHistory(await getHistory(currentId, filters));
      } catch {}
    },
    3000,
    `${currentId}|${filters.event_type}|${filters.direction}|${filters.mode}`,
  );

  const sent = useRef(new Set<string>());
  const latest = useRef({ state, currentId });
  useEffect(() => {
    latest.current = { state, currentId };
  });
  useEffect(() => {
    const timer = setInterval(() => {
      const { state: s, currentId: id } = latest.current;
      if (!s || !id) return;
      const present = new Set(DIRECTIONS.flatMap((d) => s.queues[d].vehicles.map((v) => v.vehicle_id)));
      for (const sentId of sent.current) if (!present.has(sentId)) sent.current.delete(sentId);
      for (const d of DIRECTIONS) {
        if (s.actual_signals[d] !== "GREEN") continue;
        const lane = [...s.queues[d].vehicles].sort((a, b) => a.arrived_at.localeCompare(b.arrived_at) || a.vehicle_id.localeCompare(b.vehicle_id));
        const v = lane[0];
        if (!v || sent.current.has(v.vehicle_id)) continue;
        sent.current.add(v.vehicle_id);
        sendTelemetry({
          junction_id: id,
          event_type: "VEHICLE_CLEARED",
          vehicle_id: v.vehicle_id,
          vehicle_type: v.vehicle_type,
          direction: d,
          sequence_no: v.last_sequence_no + 1,
        }).catch(() => sent.current.delete(v.vehicle_id));
      }
    }, 700);
    return () => clearInterval(timer);
  }, []);

  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      await action();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    }
  }, []);

  async function removeCurrent() {
    const name = junctions.find((j) => j.id === currentId)?.name;
    if (!currentId || !window.confirm(`Remove ${name}? Its audit history is kept.`)) return;
    await run(async () => {
      await removeJunction(currentId);
      setState(null);
      setSelectedId(null);
    });
  }

  async function addJunction(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    await run(() => createJunction(newName.trim()));
    setNewName("");
  }

  return (
    <main>
      <header className="topbar">
        <h1>Factory Traffic Control</h1>
        <nav>
          {junctions.map((j) => (
            <button
              key={j.id}
              className={j.id === currentId ? "tab active" : "tab"}
              onClick={() => {
                setState(null);
                setSelectedId(j.id);
              }}
            >
              {j.name}
            </button>
          ))}
        </nav>
        <form onSubmit={addJunction} className="row">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New junction name" />
          <button disabled={!newName.trim()}>Add junction</button>
          <button type="button" className="danger" disabled={!currentId} onClick={removeCurrent}>
            Remove current
          </button>
        </form>
        <button type="button" onClick={toggleTheme}>
          <span className="to-light">Light mode</span>
          <span className="to-dark">Dark mode</span>
        </button>
      </header>

      {offline && <div className="banner error">Backend is offline. Retrying every second.</div>}
      {error && (
        <div className="banner error">
          {error}
          <button onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      {!state && !offline && <p className="muted">Loading junction...</p>}

      {state && currentId && (
        <div className="layout">
          <div className="col">
            <Intersection key={currentId} state={state} junctionId={currentId} run={run} />
            <ResponseLog log={log} />
          </div>
          <div className="col">
            <Controls key={currentId} junctionId={currentId} state={state} setLog={setLog} onSpawn={onSpawn} onSpawnFailed={onSpawnFailed} onChanged={onChanged} />
          </div>
          <History items={history} filters={filters} onChange={setFilters} />
        </div>
      )}
    </main>
  );
}
