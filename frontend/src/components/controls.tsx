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
import { useGuard } from "@/lib/use-guard";
import { cx, ui } from "@/lib/ui";
import { Switch } from "./switch";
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
const PRIORITY: Record<VehicleType, string> = {
  EMERGENCY: "Preempts",
  TRUCK: "Priority 3",
  FORKLIFT: "Priority 2",
  EMPLOYEE_VEHICLE: "Priority 1",
};

export function ResponseLog({ log }: { log: LogEntry[] }) {
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-labelledby="log-title">
      <header className="mb-3">
        <h2 id="log-title" className={ui.panelTitle}>
          Backend responses
        </h2>
      </header>
      <ul className="scroll-pretty grid min-h-0 flex-1 content-start gap-1.5" aria-live="polite">
        {log.length === 0 && <li className="text-[13px] text-muted">Actions you take appear here with the backend&apos;s answer.</li>}
        {log.map((e) => (
          <li key={e.id} className={cx("rounded-lg border-l-2 bg-surface-2 px-3 py-2.5 text-[13px]", e.ok ? "border-ok" : "border-bad")}>
            <div className="flex justify-between gap-3">
              <strong>{e.label}</strong>
              <span className="font-mono text-xs text-muted">{e.time}</span>
            </div>
            <code className="mt-1 block font-mono text-xs break-words text-muted">{e.result}</code>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Controls({ junctionId, state, setLog, onSpawn, onSpawnFailed, onChanged }: Props) {
  const [direction, setDirection] = useState<Direction>("NORTH");
  const [stress, setStress] = useState(false);
  const { guard, isBusy } = useGuard();
  const locked = state.mode === "FAIL_SAFE" || state.mode === "DEGRADED";
  const moving = state.transition_stage !== "IDLE";
  const lane = state.queues[direction];

  const event = (type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED", id: string, vtype: VehicleType, dir: Direction, seq: number) =>
    sendTelemetry({ junction_id: junctionId, event_type: type, vehicle_id: id, vehicle_type: vtype, direction: dir, sequence_no: seq });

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

  const act = (key: string, label: string, action: () => Promise<unknown>, cooldownMs?: number) =>
    guard(
      key,
      async () => {
        await trace(label, action);
        onChanged();
      },
      cooldownMs,
    );

  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  });
  useEffect(() => {
    if (!stress || locked) return;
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
  }, [stress, locked, junctionId]);
  const stressOn = stress && !locked;

  const burst = () =>
    act(
      "burst",
      "Random burst",
      async () => {
        const arrivals = DIRECTIONS.flatMap((d) =>
          Array.from({ length: 1 + Math.floor(Math.random() * 4) }, () => ({ d, t: randomType() })),
        );
        const results = await Promise.allSettled(arrivals.map(({ d, t }) => arrive(d, t)));
        const failed = results.filter((r) => r.status === "rejected").length;
        return `${arrivals.length - failed} accepted, ${failed} rejected`;
      },
      1500,
    );

  const commandBusy = isBusy("command");

  const segBtn =
    "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md text-muted font-medium transition-colors hover:text-fg aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:ring-1 aria-pressed:ring-line-strong";

  return (
    <section className={cx(ui.panel, "flex flex-col")} aria-labelledby="controls-title">
      <header className="mb-4">
        <span className="block text-[11px] tracking-[0.24em] text-muted uppercase">Operator console</span>
        <h2 id="controls-title" className="mt-1 text-[clamp(40px,3.6vw,64px)] leading-[0.95] font-extrabold tracking-[-0.045em] [@media(max-height:860px)]:text-[40px]">
          Control <span className="text-accent">Room</span>
        </h2>
      </header>

      {locked && (
        <div className={cx(ui.bannerBase, "mb-4", state.mode === "FAIL_SAFE" ? ui.bannerDanger : ui.bannerWarn)} role="alert">
          <span>
            {state.mode === "FAIL_SAFE"
              ? "Fail-safe: the controller did not confirm a command. Recovery asks it to confirm all red."
              : "Degraded: the controller confirmed all red. It is safe to resume automatic control."}
          </span>
          {state.mode === "FAIL_SAFE" ? (
            <button
              type="button"
              className={ui.btnPrimary}
              disabled={commandBusy || Boolean(state.controller.active_command_id)}
              onClick={() => act("command", "Recover controller", () => sendCommand(junctionId, { type: "RECOVER_CONTROLLER" }), 800)}
            >
              {commandBusy ? "Recovering…" : "Recover controller"}
            </button>
          ) : (
            <button
              type="button"
              className={ui.btnPrimary}
              disabled={commandBusy}
              onClick={() => act("command", "Resume automatic", () => sendCommand(junctionId, { type: "RETURN_TO_AUTOMATIC" }), 800)}
            >
              {commandBusy ? "Resuming…" : "Resume automatic"}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-1 flex-col justify-between gap-4">
        <div className={cx(ui.section, "grid gap-2.5")}>
          <h3 className={ui.subTitle}>Spawn vehicle</h3>
          <span className="sr-only" id="approach-label">
            Approach
          </span>
          <div className="grid grid-cols-4 gap-0.5 rounded-lg border border-line bg-surface-2 p-[3px]" role="group" aria-labelledby="approach-label">
            {DIRECTIONS.map((d) => (
              <button type="button" key={d} className={segBtn} aria-pressed={d === direction} onClick={() => setDirection(d)}>
                {title(d)}
                <span className="min-w-[18px] rounded-full bg-surface-3 px-1.5 text-[11px] text-muted">{state.queues[d].count}</span>
              </button>
            ))}
          </div>
          <div className={ui.grid4}>
            {VEHICLE_TYPES.map((t) => {
              const key = `spawn:${t}`;
              return (
                <button
                  type="button"
                  key={t}
                  className="grid justify-items-center gap-0.5 rounded-lg border border-transparent bg-surface-2 px-1.5 py-[clamp(8px,2.2vh,24px)] transition hover:enabled:-translate-y-0.5 hover:enabled:border-accent hover:enabled:bg-accent/15 disabled:opacity-50"
                  disabled={isBusy(key)}
                  aria-label={`Spawn ${title(t)} from ${title(direction)}`}
                  onClick={() => act(key, `${title(t)} arrives from ${title(direction)}`, () => arrive(direction, t), 300)}
                >
                  <VehicleIcon type={t} size={30} />
                  <span className="mt-1 text-[13px] font-medium">{title(t)}</span>
                  <span className="text-[11px] text-muted">{PRIORITY[t]}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className={cx(ui.btn, "w-full")}
            disabled={isBusy("clear") || lane.vehicles.length === 0}
            onClick={() => {
              const v = lane.vehicles[0];
              return act("clear", `Clear first vehicle ${title(direction)}`, () =>
                event("VEHICLE_CLEARED", v.vehicle_id, v.vehicle_type, direction, v.last_sequence_no + 1),
              );
            }}
          >
            {lane.vehicles.length === 0 ? `No vehicles waiting at ${title(direction)}` : `Clear first vehicle from ${title(direction)}`}
          </button>
        </div>

        <div className={cx(ui.section, "grid gap-2.5")}>
          <h3 className={ui.subTitle}>Operator override</h3>
          <div className={ui.grid4}>
            {DIRECTIONS.map((d) => (
              <button
                type="button"
                key={d}
                className={ui.btn}
                disabled={commandBusy || locked || moving}
                onClick={() => act("command", `Manual green ${title(d)}`, () => sendCommand(junctionId, { type: "MANUAL_GREEN_REQUEST", direction: d }), 800)}
              >
                {title(d)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={cx(ui.btn, "w-full")}
            disabled={commandBusy || locked || state.mode === "AUTOMATIC"}
            onClick={() => act("command", "Back to automatic", () => sendCommand(junctionId, { type: "RETURN_TO_AUTOMATIC" }), 800)}
          >
            Return to automatic
          </button>
          {moving && !locked && <p className={ui.hint}>Override unlocks when the current transition finishes.</p>}
          {state.manual_expires_at && <p className={ui.hint}>Override expires at {new Date(state.manual_expires_at).toLocaleTimeString()}.</p>}
        </div>

        <div className={cx(ui.section, "grid gap-2.5")}>
          <div className="flex items-center justify-between gap-3">
            <h3 className={ui.subTitle}>Concurrent stress test</h3>
            <Switch
              checked={stressOn}
              disabled={locked || isBusy("stress")}
              label={stressOn ? "Running" : "Off"}
              onChange={(next) => void guard("stress", async () => setStress(next), 500)}
            />
          </div>
          <button type="button" className={cx(ui.btn, "w-full")} disabled={isBusy("burst") || locked} onClick={burst}>
            {isBusy("burst") ? "Sending burst…" : "Send one burst · 4–16 vehicles"}
          </button>
        </div>
      </div>
    </section>
  );
}
