import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DIRECTIONS, type JunctionState, type ScoreBreakdown, type Vehicle, type VehicleType } from "@/lib/api";
import { cx, ui } from "@/lib/ui";

type Group = "NORTH_SOUTH" | "EAST_WEST";

const TERMS = [
  { key: "queueScore", name: "Queue", dot: "bg-[#5b8def]" },
  { key: "priorityScore", name: "Priority", dot: "bg-[#b07cf0]" },
  { key: "waitScore", name: "Wait", dot: "bg-[#f2b01e]" },
  { key: "starvationScore", name: "Starved", dot: "bg-[#ef6f6c]" },
] as const;

const GROUP_LABEL: Record<Group, string> = { NORTH_SOUTH: "North ↔ South", EAST_WEST: "East ↔ West" };
const PRIORITY: Record<VehicleType, number> = { EMERGENCY: Infinity, TRUCK: 100, FORKLIFT: 30, EMPLOYEE_VEHICLE: 10 };
const TYPE_LABEL: Record<VehicleType, string> = { EMERGENCY: "Emergency", TRUCK: "Truck", FORKLIFT: "Forklift", EMPLOYEE_VEHICLE: "Employee" };
const TYPE_DOT: Record<VehicleType, string> = {
  EMERGENCY: "bg-bad animate-blip",
  TRUCK: "bg-accent",
  FORKLIFT: "bg-warn",
  EMPLOYEE_VEHICLE: "bg-ok",
};
const GROUP_ROW = 66;
const VEHICLE_ROW = 36;
const slide = "absolute inset-x-0 top-0 transition-transform duration-500 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none";

function useTick(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** How many rows of the given height fit in the element, so the list fills its panel exactly. */
function useRowCapacity(rowHeight: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState(5);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setRows(Math.max(1, Math.floor(el.clientHeight / rowHeight)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [rowHeight]);
  return [ref, rows] as const;
}

function GroupRow({ group, score, rank, leading, max }: { group: Group; score: ScoreBreakdown; rank: number; leading: boolean; max: number }) {
  return (
    <li className={cx(slide, "flex h-[66px] gap-3")} style={{ transform: `translateY(${rank * GROUP_ROW}px)` }}>
      <span className="w-[18px] flex-none pt-px text-xs font-semibold text-muted">{rank + 1}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <b className="font-semibold">{GROUP_LABEL[group]}</b>
          {leading && <span className="text-[10px] uppercase tracking-[0.08em] text-ok">next green</span>}
          <span className={cx("ml-auto text-xl font-semibold tabular-nums", leading && "text-ok")}>{score.total.toFixed(1)}</span>
        </div>
        <div
          className="my-1 flex h-1.5 min-w-1 overflow-hidden rounded-full bg-surface-3 transition-[width] duration-500"
          style={{ width: `${Math.max(2, (score.total / max) * 100)}%` }}
        >
          {TERMS.map((t) =>
            score[t.key] > 0 ? <span key={t.key} className={cx(t.dot, "transition-[flex-grow] duration-500")} style={{ flexGrow: score[t.key] }} /> : null,
          )}
        </div>
        <div className="flex gap-3 text-[11px] text-muted">
          {TERMS.map((t) => (
            <span key={t.key}>
              <i className={cx("mr-1 inline-block size-1.5 rounded-full", t.dot)} />
              {t.name} <b className="font-semibold text-fg tabular-nums">{score[t.key].toFixed(0)}</b>
            </span>
          ))}
        </div>
      </div>
    </li>
  );
}

export default function ScorePanel({ state }: { state: JunctionState }) {
  const now = useTick(500);
  const [listRef, capacity] = useRowCapacity(VEHICLE_ROW);
  const { scores, winner, emergency_override } = state.scheduling;

  const groups = (Object.keys(scores) as Group[]).sort(
    (a, b) => scores[b].total - scores[a].total || Number(winner === `${b}_GREEN`) - Number(winner === `${a}_GREEN`),
  );
  const maxGroup = Math.max(1, ...groups.map((g) => scores[g].total));

  const vehicles: Vehicle[] = DIRECTIONS.flatMap((d) => state.queues[d].vehicles);
  const waitOf = (v: Vehicle) => Math.max(0, (now - Date.parse(v.arrived_at)) / 1000);
  const ranked = [...vehicles].sort(
    (a, b) => PRIORITY[b.vehicle_type] - PRIORITY[a.vehicle_type] || waitOf(b) - waitOf(a) || a.vehicle_id.localeCompare(b.vehicle_id),
  );
  // Fill the panel exactly: real rows first, then empty slots; if the queue overflows, the last slot says how many are hidden.
  const overflow = ranked.length > capacity;
  const shown = ranked.slice(0, overflow ? capacity - 1 : capacity);
  const emptySlots = overflow ? 0 : capacity - shown.length;

  const note = emergency_override
    ? "Emergency waiting: scoring bypassed"
    : state.mode === "MANUAL"
      ? "Manual override outranks scores"
      : state.mode === "DEGRADED" || state.mode === "FAIL_SAFE"
        ? "Safety mode: scheduling paused"
        : null;

  return (
    <section className={cx(ui.panel, "flex flex-col")} aria-labelledby="lb-title">
      <div className="mb-1.5 flex items-center gap-2.5">
        <h2 id="lb-title" className={ui.panelTitle}>
          Leaderboard
        </h2>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-ok before:size-1.5 before:animate-blip before:rounded-full before:bg-current before:content-['']">
          live
        </span>
      </div>
      <code className="block font-mono text-[11px] text-muted">10·queue + priority + 0.5·wait + 2·starved</code>
      {note && <p className="mt-2 text-xs text-warn">{note}</p>}

      <h3 className={cx(ui.panelTitle, "mt-4 mb-2 tracking-[0.08em]")}>Phase groups</h3>
      <ol className="relative flex-none" style={{ height: groups.length * GROUP_ROW }}>
        {groups.map((g, i) => (
          <GroupRow key={g} group={g} score={scores[g]} rank={i} leading={winner === `${g}_GREEN`} max={maxGroup} />
        ))}
      </ol>

      <h3 className={cx(ui.panelTitle, "mt-3 mb-2 tracking-[0.08em]")}>
        Vehicles <span className="ml-1.5 font-normal tracking-normal text-muted normal-case">{vehicles.length} queued · by priority, then wait</span>
      </h3>
      <div ref={listRef} className="min-h-0 flex-1">
        <ol className="relative">
          {shown.map((v, i) => {
            const p = PRIORITY[v.vehicle_type];
            return (
              <li
                key={v.vehicle_id}
                className={cx(slide, "flex h-9 items-center gap-2.5 border-b border-line/40 text-[13px]")}
                style={{ transform: `translateY(${i * VEHICLE_ROW}px)` }}
              >
                <span className="w-[18px] flex-none text-xs font-semibold text-muted">{i + 1}</span>
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <i className={cx("size-2 rounded-full", TYPE_DOT[v.vehicle_type])} />
                  {TYPE_LABEL[v.vehicle_type]}
                </span>
                <span className="w-[18px] text-center font-mono text-[11px] text-muted">{v.direction.slice(0, 1)}</span>
                <span className={cx("w-10 text-right font-semibold tabular-nums", v.vehicle_type === "EMERGENCY" && "text-bad")} title="Base priority">
                  {p === Infinity ? "MAX" : p}
                </span>
                <span className="w-11 text-right text-muted tabular-nums">{waitOf(v).toFixed(0)}s</span>
              </li>
            );
          })}
          {Array.from({ length: emptySlots }, (_, k) => (
            <li
              key={`slot-${k}`}
              aria-hidden="true"
              className={cx(slide, "flex h-9 items-center gap-2.5 border-b border-dashed border-line/30 text-xs text-muted/40")}
              style={{ transform: `translateY(${(shown.length + k) * VEHICLE_ROW}px)` }}
            >
              <span className="w-[18px] flex-none font-semibold">{shown.length + k + 1}</span>
              <span>{shown.length + k === 0 ? "No vehicles waiting" : "—"}</span>
            </li>
          ))}
          {overflow && (
            <li className={cx(slide, "flex h-9 items-center pl-7 text-xs text-muted")} style={{ transform: `translateY(${shown.length * VEHICLE_ROW}px)` }}>
              +{ranked.length - shown.length} more waiting
            </li>
          )}
        </ol>
      </div>
    </section>
  );
}
