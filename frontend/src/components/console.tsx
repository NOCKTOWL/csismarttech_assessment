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
import { useLiveState } from "@/lib/use-live";
import { useGuard } from "@/lib/use-guard";
import { MODE_DOT, cx, ui } from "@/lib/ui";
import Controls, { ResponseLog, type LogEntry } from "./controls";
import History from "./history";
import Intersection from "./intersection";
import ScorePanel from "./score-panel";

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
  const [drawer, setDrawer] = useState<null | "audit" | "responses">(null);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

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

  // Live state arrives over WebSocket; REST polling only carries the junction list
  // and takes over for state if the socket is down.
  const live = useLiveState(currentId, (s) => {
    show(s);
    setOffline(false);
  });
  usePoll(
    async () => {
      try {
        const items = await listJunctions();
        setJunctions(items);
        const id = selectedId ?? items[0]?.id;
        if (id && !live) show(await getState(id));
        setOffline(false);
      } catch {
        setOffline(true);
      }
    },
    live ? 3000 : 400,
    `${selectedId}|${live}`,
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

  const latest = useRef({ state, currentId });
  useEffect(() => {
    latest.current = { state, currentId };
  });
  // Called once a vehicle has physically driven through on a confirmed GREEN.
  // Returns false (vehicle stays queued) if the backend did not accept the clear.
  const onCrossed = useCallback(async (vehicleId: string) => {
    const { state: s, currentId: id } = latest.current;
    if (!s || !id) return false;
    for (const d of DIRECTIONS) {
      const v = s.queues[d].vehicles.find((q) => q.vehicle_id === vehicleId);
      if (!v) continue;
      try {
        const result = (await sendTelemetry({
          junction_id: id,
          event_type: "VEHICLE_CLEARED",
          vehicle_id: v.vehicle_id,
          vehicle_type: v.vehicle_type,
          direction: d,
          sequence_no: v.last_sequence_no + 1,
        })) as { status?: string };
        void refresh();
        return result.status !== "STALE";
      } catch {
        return false;
      }
    }
    return true; // already gone from the queue
  }, [refresh]);

  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      await action();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    }
  }, []);
  const { guard, isBusy } = useGuard();

  async function removeCurrent() {
    const name = junctions.find((j) => j.id === currentId)?.name;
    if (!currentId || !window.confirm(`Remove ${name}? Its audit history is kept.`)) return;
    await guard("remove", () =>
      run(async () => {
        await removeJunction(currentId);
        setState(null);
        setSelectedId(null);
      }),
    );
  }

  async function addJunction(e: React.FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    await guard("add", () =>
      run(async () => {
        await createJunction(name);
        setNewName("");
      }),
    );
  }

  const current = junctions.find((j) => j.id === currentId);

  const pad = "px-[clamp(16px,3vw,32px)]";
  const col = "grid min-w-0 content-start gap-3 desk:flex desk:min-h-0 desk:flex-col desk:*:min-h-0 desk:*:flex-1";

  return (
    <div className="flex min-h-dvh flex-col desk:h-dvh">
      <header className={cx("sticky top-0 z-20 flex h-14 flex-none items-center justify-between gap-4 border-b border-line/50 bg-bg/90 backdrop-blur", pad)}>
        <div className="flex items-center gap-2.5 text-accent">
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M12 3v18M3 12h18" stroke="currentColor" strokeWidth="2" />
          </svg>
          <div>
            <h1 className="text-[15px] leading-tight font-semibold text-fg">Yardline</h1>
            <span className="block text-xs text-muted">Factory traffic &amp; bay interlock</span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className={cx("inline-flex items-center gap-2 text-xs font-medium", offline ? "text-bad" : "text-muted")} role="status">
            <span className={cx("size-2 rounded-full", offline ? "bg-bad shadow-[0_0_0_3px_rgb(239_83_80/0.2)]" : "bg-ok shadow-[0_0_0_3px_rgb(52_194_110/0.2)] motion-safe:animate-blip")} />
            {offline ? "Backend offline" : "Live"}
          </span>
          <button type="button" className={ui.pill} aria-expanded={drawer === "audit"} onClick={() => setDrawer(drawer === "audit" ? null : "audit")}>
            Audit log <span className={ui.badge}>{history.length}</span>
          </button>
          <button type="button" className={ui.pill} aria-expanded={drawer === "responses"} onClick={() => setDrawer(drawer === "responses" ? null : "responses")}>
            Responses <span className={ui.badge}>{log.length}</span>
          </button>
          <button type="button" className={ui.iconBtn} onClick={toggleTheme} aria-label="Switch between light and dark theme">
            <svg className="light:hidden" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
            </svg>
            <svg className="hidden light:block" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
            </svg>
          </button>
        </div>
      </header>

      <nav className={cx("flex flex-none flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line/50 bg-surface", pad)} aria-label="Junctions">
        <div className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none]">
          {junctions.map((j) => (
            <button
              type="button"
              key={j.id}
              className="inline-flex h-[46px] items-center gap-2 border-b-2 border-transparent px-3 font-medium whitespace-nowrap text-muted transition-colors hover:text-fg aria-[current=true]:border-accent aria-[current=true]:text-fg"
              aria-current={j.id === currentId ? "true" : undefined}
              onClick={() => {
                if (j.id === currentId) return;
                setState(null);
                setSelectedId(j.id);
              }}
            >
              <span className={cx("size-[7px] rounded-full", MODE_DOT[j.mode])} aria-hidden="true" />
              {j.name}
            </button>
          ))}
        </div>
        <form className="flex flex-wrap gap-2 py-2" onSubmit={addJunction}>
          <label className="sr-only" htmlFor="new-junction">
            New junction name
          </label>
          <input
            id="new-junction"
            className={cx(ui.field, "w-50")}
            value={newName}
            maxLength={60}
            autoComplete="off"
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New junction name"
          />
          <button className={ui.btn} disabled={!newName.trim() || isBusy("add")}>
            {isBusy("add") ? "Adding…" : "Add junction"}
          </button>
          <button type="button" className={ui.btnDanger} disabled={!currentId || isBusy("remove")} onClick={removeCurrent}>
            {isBusy("remove") ? "Removing…" : `Remove ${current?.name ?? "junction"}`}
          </button>
        </form>
      </nav>

      <main className="flex w-full flex-col gap-3 px-5 py-4 desk:min-h-0 desk:flex-1 desk:overflow-hidden motion-safe:animate-soft-enter">
        {offline && (
          <div className={cx(ui.bannerBase, ui.bannerDanger)} role="alert">
            Can&apos;t reach the backend. Retrying automatically.
          </div>
        )}
        {error && (
          <div className={cx(ui.bannerBase, ui.bannerDanger)} role="alert">
            <span>{error}</span>
            <button type="button" className={ui.btnGhost} onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {!state && !offline && (
          <div className="rounded-xl border border-dashed border-line p-16 text-center text-muted" role="status" aria-busy="true">
            Loading junction…
          </div>
        )}

        {state && currentId && (
          <div className="grid gap-4 desk:min-h-0 desk:flex-1 desk:grid-cols-[minmax(0,1.2fr)_minmax(300px,0.78fr)_minmax(340px,0.92fr)]">
            <div className={col}>
              <Intersection key={`scene-${currentId}`} state={state} junctionId={currentId} run={run} onCrossed={onCrossed} />
            </div>
            <div className={col}>
              <Controls
                key={`controls-${currentId}`}
                junctionId={currentId}
                state={state}
                setLog={setLog}
                onSpawn={onSpawn}
                onSpawnFailed={onSpawnFailed}
                onChanged={onChanged}
              />
            </div>
            <div className={col}>
              <ScorePanel state={state} />
            </div>
          </div>
        )}
      </main>

      {drawer && (
        <>
          <div className="fixed inset-0 z-40 animate-fade bg-black/45 backdrop-blur-[2px]" onClick={() => setDrawer(null)} aria-hidden="true" />
          <aside
            className="fixed inset-x-0 bottom-0 z-[41] flex h-[min(64dvh,680px)] animate-rise flex-col rounded-t-2xl border-t border-line-strong bg-surface shadow-[0_-24px_60px_-20px_rgb(0_0_0/0.6)] motion-reduce:animate-none"
            role="dialog"
            aria-label={drawer === "audit" ? "Audit log" : "Backend responses"}
          >
            <div className="flex items-center justify-between gap-3 px-5 pt-3 pb-2">
              <div className="flex gap-1 rounded-full border border-line bg-surface-2 p-[3px]" role="tablist">
                {(["audit", "responses"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={drawer === tab}
                    className="min-h-[30px] rounded-full px-4 font-medium text-muted transition-colors aria-selected:bg-surface-3 aria-selected:text-fg"
                    onClick={() => setDrawer(tab)}
                  >
                    {tab === "audit" ? "Audit log" : "Backend responses"}
                  </button>
                ))}
              </div>
              <button type="button" className={ui.iconBtn} onClick={() => setDrawer(null)} aria-label="Close panel">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col px-5 pt-1 pb-5">
              {drawer === "audit" ? <History items={history} filters={filters} onChange={setFilters} /> : <ResponseLog log={log} />}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
