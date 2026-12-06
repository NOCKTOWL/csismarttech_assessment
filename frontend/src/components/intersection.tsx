import { useEffect, useRef, useState } from "react";
import {
  DIRECTIONS,
  sendControllerReply,
  setAutoAck,
  type Direction,
  type JunctionState,
  type Signal,
  type Vehicle,
  type VehicleType,
} from "@/lib/api";
import { useGuard } from "@/lib/use-guard";
import { MODE_TAG, cx, ui } from "@/lib/ui";
import { Switch } from "./switch";
import { VehicleShape } from "./vehicle-icon";

type Pt = { x: number; y: number };
type Turn = "STRAIGHT" | "LEFT" | "RIGHT";
type Segment =
  | { kind: "line"; x: number; y: number; dx: number; dy: number; len: number }
  | { kind: "arc"; cx: number; cy: number; r: number; th0: number; sign: 1 | -1; len: number };
interface Path {
  segments: Segment[];
  length: number;
  arcStart: number;
  arcEnd: number;
}

const CRUISE = 150;
const ACCEL = 140;
const BRAKE = 240;
const FAR = 80;

const HEADING: Record<Direction, Pt> = {
  NORTH: { x: 0, y: 1 },
  SOUTH: { x: 0, y: -1 },
  EAST: { x: -1, y: 0 },
  WEST: { x: 1, y: 0 },
};
const ENTRY: Record<Direction, Pt> = {
  NORTH: { x: 330, y: -FAR },
  SOUTH: { x: 270, y: 600 + FAR },
  EAST: { x: 600 + FAR, y: 330 },
  WEST: { x: -FAR, y: 270 },
};
const laneX = (h: Pt) => (h.y === 1 ? 330 : 270);
const laneY = (h: Pt) => (h.x === -1 ? 330 : 270);
const edge = (p: Pt, h: Pt): Pt => ({
  x: h.x === 0 ? p.x : h.x > 0 ? 600 + FAR : -FAR,
  y: h.y === 0 ? p.y : h.y > 0 ? 600 + FAR : -FAR,
});

function line(a: Pt, b: Pt): Segment {
  return { kind: "line", x: a.x, y: a.y, dx: b.x - a.x, dy: b.y - a.y, len: Math.hypot(b.x - a.x, b.y - a.y) };
}

function buildPath(d: Direction, turn: Turn): Path {
  const h = HEADING[d];
  const start = ENTRY[d];
  if (turn === "STRAIGHT") {
    const seg = line(start, edge(start, h));
    return { segments: [seg], length: seg.len, arcStart: Infinity, arcEnd: Infinity };
  }
  const left = turn === "LEFT";
  const nh: Pt = left ? { x: h.y, y: -h.x } : { x: -h.y, y: h.x };
  const vertical = h.y !== 0;
  const pivot: Pt = vertical ? { x: start.x, y: laneY(nh) } : { x: laneX(nh), y: start.y };
  const r = left ? 30 : 90;
  const a: Pt = { x: pivot.x - h.x * r, y: pivot.y - h.y * r };
  const b: Pt = { x: pivot.x + nh.x * r, y: pivot.y + nh.y * r };
  const c: Pt = { x: a.x + nh.x * r, y: a.y + nh.y * r };
  const first = line(start, a);
  const arc: Segment = {
    kind: "arc",
    cx: c.x,
    cy: c.y,
    r,
    th0: Math.atan2(a.y - c.y, a.x - c.x),
    sign: left ? -1 : 1,
    len: (Math.PI / 2) * r,
  };
  const last = line(b, edge(b, nh));
  return {
    segments: [first, arc, last],
    length: first.len + arc.len + last.len,
    arcStart: first.len,
    arcEnd: first.len + arc.len,
  };
}

const PATHS = Object.fromEntries(
  DIRECTIONS.flatMap((d) => (["STRAIGHT", "LEFT", "RIGHT"] as const).map((t) => [`${d}:${t}`, buildPath(d, t)])),
) as Record<string, Path>;

function pointAt(path: Path, s: number) {
  let rest = s;
  for (let i = 0; i < path.segments.length; i++) {
    const seg = path.segments[i];
    const lastSeg = i === path.segments.length - 1;
    if (rest <= seg.len || lastSeg) {
      if (seg.kind === "line") {
        const t = rest / seg.len;
        return { x: seg.x + seg.dx * t, y: seg.y + seg.dy * t, rot: (Math.atan2(seg.dy, seg.dx) * 180) / Math.PI - 90 };
      }
      const th = seg.th0 + seg.sign * (rest / seg.r);
      return {
        x: seg.cx + seg.r * Math.cos(th),
        y: seg.cy + seg.r * Math.sin(th),
        rot: ((th + (seg.sign * Math.PI) / 2) * 180) / Math.PI - 90,
      };
    }
    rest -= seg.len;
  }
  return { x: 0, y: 0, rot: 0 };
}

function turnFor(vehicleId: string): Turn {
  let h = 0;
  for (const c of vehicleId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 5 === 0 ? "LEFT" : h % 5 === 1 ? "RIGHT" : "STRAIGHT";
}

// Body footprint in path units: front/back bumper distance from the centre, half width.
const FOOT: Record<VehicleType, { front: number; back: number; half: number }> = {
  TRUCK: { front: 31, back: 31, half: 14 },
  FORKLIFT: { front: 31, back: 18, half: 11 },
  EMERGENCY: { front: 28, back: 28, half: 13 },
  EMPLOYEE_VEHICLE: { front: 23, back: 23, half: 12 },
};
const GAP = 16; // bumper-to-bumper buffer kept in a lane
const SIDE = 5; // clearance kept from crossing traffic
const LOOK = 110;
const STOP_LINE_S = FAR + 234;
const EXIT_S = FAR + 600 - 234; // far side of the junction box on a straight path

interface CarEntry {
  id: string;
  vehicle: Vehicle;
  turn: Turn;
  init: string;
}
interface Sim {
  entry: CarEntry;
  dir: Direction;
  path: Path;
  foot: (typeof FOOT)[VehicleType];
  s: number;
  speed: number;
  passed: boolean; // front bumper is over the stop line: it may no longer be held
  crossed: boolean; // fully through the junction; VEHICLE_CLEARED has been requested
  order: number;
}
type Circle = { x: number; y: number; r: number };

const transformAt = (path: Path, s: number) => {
  const p = pointAt(path, s);
  return `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${p.rot.toFixed(1)})`;
};

let counter = 0;

function body(sim: Sim, s: number): Circle[] {
  const p = pointAt(sim.path, s);
  const a = ((p.rot + 90) * Math.PI) / 180;
  const { front, back, half } = sim.foot;
  const lo = -back + half;
  const hi = front - half;
  return [0, 0.5, 1].map((t) => {
    const o = lo + (hi - lo) * t;
    return { x: p.x + Math.cos(a) * o, y: p.y + Math.sin(a) * o, r: half };
  });
}

const hits = (a: Circle[], b: Circle[]) =>
  a.some((c) => b.some((e) => Math.hypot(c.x - e.x, c.y - e.y) < c.r + e.r + SIDE));

// Nearest car ahead in the same lane while both are still on the shared straight entry.
function leaderOf(sim: Sim, all: Sim[]): Sim | null {
  let best: Sim | null = null;
  for (const o of all) {
    if (o === sim || o.dir !== sim.dir || o.s <= sim.s) continue;
    if (o.s - o.foot.back > Math.min(o.path.arcStart, sim.path.arcStart)) continue;
    if (!best || o.s < best.s) best = o;
  }
  return best;
}

function crossingDistance(sim: Sim, others: Sim[], bodies: Map<Sim, Circle[]>): number {
  if (others.length === 0) return Infinity;
  for (let d = 0; d <= LOOK; d += 6) {
    const mine = body(sim, sim.s + d);
    for (const o of others) if (hits(mine, bodies.get(o)!)) return d;
  }
  return Infinity;
}

function step(sims: Map<string, Sim>, dt: number, go: Record<Direction, boolean>) {
  const all = [...sims.values()].sort((a, b) => b.s - a.s);
  const bodies = new Map<Sim, Circle[]>(all.map((sim) => [sim, body(sim, sim.s)]));
  for (const sim of all) {
    const leader = leaderOf(sim, all);
    const here = pointAt(sim.path, sim.s);
    const others = all.filter((o) => {
      if (o === sim || o === leader) return false;
      if (o.dir === sim.dir ? o.s <= sim.s : o.order > sim.order) return false;
      const q = bodies.get(o)![1];
      return Math.hypot(q.x - here.x, q.y - here.y) < LOOK + 80;
    });
    const brake = (gap: number) => Math.sqrt(2 * BRAKE * 0.6 * Math.max(0, gap));

    const free = go[sim.dir] || sim.passed;
    let vmax = CRUISE;
    if (sim.s > sim.path.arcStart - 25 && sim.s < sim.path.arcEnd) vmax = 80;
    if (leader) vmax = Math.min(vmax, brake(leader.s - leader.foot.back - GAP - (sim.s + sim.foot.front)));
    vmax = Math.min(vmax, brake(crossingDistance(sim, others, bodies) - 2));
    if (!free) vmax = Math.min(vmax, brake(STOP_LINE_S - sim.foot.front - sim.s));

    sim.speed += Math.max(-BRAKE * dt, Math.min(ACCEL * dt, vmax - sim.speed));
    sim.speed = Math.max(0, sim.speed);
    const prev = sim.s;
    sim.s += sim.speed * dt;

    // Hard limits so a late brake can never draw two bodies on top of each other.
    if (leader) {
      const limit = leader.s - leader.foot.back - GAP / 2 - sim.foot.front;
      if (sim.s > limit) {
        sim.s = Math.max(prev, limit);
        sim.speed = Math.min(sim.speed, leader.speed);
      }
    }
    if (!free) sim.s = Math.min(sim.s, Math.max(prev, STOP_LINE_S - sim.foot.front));
    else if (sim.s + sim.foot.front > STOP_LINE_S + 0.5) sim.passed = true;
    if (sim.s !== prev && others.length) {
      const now = body(sim, sim.s);
      if (others.some((o) => hits(now, bodies.get(o)!)) && !others.some((o) => hits(bodies.get(sim)!, bodies.get(o)!))) {
        sim.s = prev;
        sim.speed = 0;
      }
    }
    bodies.set(sim, body(sim, sim.s));
  }
}

function sync(sims: Map<string, Sim>, state: JunctionState, done: Set<string>) {
  const seen = new Set<string>();
  for (const d of DIRECTIONS) {
    const lane = [...state.queues[d].vehicles].sort(
      (a, b) => a.arrived_at.localeCompare(b.arrived_at) || a.vehicle_id.localeCompare(b.vehicle_id),
    );
    for (const v of lane) {
      seen.add(v.vehicle_id);
      if (sims.has(v.vehicle_id) || done.has(v.vehicle_id)) continue;
      const turn = turnFor(v.vehicle_id);
      const path = PATHS[`${d}:${turn}`];
      const foot = FOOT[v.vehicle_type];
      let s = 0;
      for (const o of sims.values()) if (o.dir === d) s = Math.min(s, o.s - o.foot.back - GAP - foot.front);
      sims.set(v.vehicle_id, {
        entry: { id: v.vehicle_id, vehicle: v, turn, init: transformAt(path, s) },
        dir: d,
        path,
        foot,
        s,
        speed: s < 0 ? CRUISE * 0.6 : 0,
        passed: false,
        crossed: false,
        order: 1e9 + counter++,
      });
    }
  }
  // A vehicle that left the queue without driving through (cleared by the operator) just disappears.
  // One already over the stop line keeps going, so it is never removed mid-junction.
  for (const [id, sim] of sims) if (!seen.has(id) && !sim.passed) sims.delete(id);
  for (const id of done) if (!seen.has(id)) done.delete(id);
}

function Cars({ state, onCrossed }: { state: JunctionState; onCrossed: (vehicleId: string) => Promise<boolean> }) {
  const [cars, setCars] = useState<CarEntry[]>([]);
  const latest = useRef(state);
  const sims = useRef(new Map<string, Sim>());
  const els = useRef(new Map<string, SVGGElement>());
  const key = useRef("");
  const done = useRef(new Set<string>());
  const crossedCb = useRef(onCrossed);

  useEffect(() => {
    latest.current = state;
    crossedCb.current = onCrossed;
  });

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = latest.current;
      // Vehicles go only while the controller confirms GREEN, the command is not
      // already moving away from it, and the junction is not in a safety mode.
      const safe = s.mode !== "DEGRADED" && s.mode !== "FAIL_SAFE";
      const go = Object.fromEntries(
        DIRECTIONS.map((d) => [d, safe && s.actual_signals[d] === "GREEN" && s.desired_signals[d] === "GREEN"]),
      ) as Record<Direction, boolean>;
      sync(sims.current, s, done.current);
      step(sims.current, dt, go);
      for (const [id, sim] of sims.current) {
        if (!sim.crossed && sim.s - sim.foot.back > Math.min(sim.path.arcEnd, EXIT_S)) {
          sim.crossed = true;
          done.current.add(id);
          // If the backend rejects or marks the clear stale, the vehicle stays queued and re-enters.
          void crossedCb.current(id).then((ok) => {
            if (!ok) done.current.delete(id);
          });
        }
        if (sim.s > sim.path.length + 40) sims.current.delete(id);
        else els.current.get(id)?.setAttribute("transform", transformAt(sim.path, sim.s));
      }
      const nextKey = [...sims.current.keys()].join("|");
      if (nextKey !== key.current) {
        key.current = nextKey;
        setCars([...sims.current.values()].map((sim) => sim.entry));
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <>
      {cars.map((c) => (
        <g
          key={c.id}
          transform={c.init}
          ref={(el) => {
            if (el) els.current.set(c.id, el);
            else els.current.delete(c.id);
          }}
        >
          <VehicleShape type={c.vehicle.vehicle_type} />
          {c.turn !== "STRAIGHT" && <circle className="animate-flash fill-[#ffb000]" cx={c.turn === "LEFT" ? 15 : -15} cy={18} r={3} />}
        </g>
      ))}
    </>
  );
}

const LIT: Record<Signal, string> = { RED: "#ff4b43", YELLOW: "#ffc21a", GREEN: "#33d16b" };
const OFF: Record<Signal, string> = { RED: "#3a1a19", YELLOW: "#3a3015", GREEN: "#14301f" };
const ORDER: Signal[] = ["RED", "YELLOW", "GREEN"];

// bx/by place the countdown box on the grass beside each label, clear of the road lanes.
const LIGHTS: Record<Direction, { x: number; y: number; lx: number; ly: number; anchor: "start" | "end"; bx: number; by: number }> = {
  NORTH: { x: 366, y: 160, lx: 396, ly: 186, anchor: "start", bx: 396, by: 130 },
  EAST: { x: 408, y: 366, lx: 438, ly: 392, anchor: "start", bx: 438, by: 436 },
  SOUTH: { x: 212, y: 376, lx: 204, ly: 402, anchor: "end", bx: 158, by: 446 },
  WEST: { x: 168, y: 168, lx: 160, ly: 194, anchor: "end", bx: 114, by: 138 },
};

const STAGE_LABEL: Record<string, string> = {
  IDLE: "Steady",
  WAITING_FOR_YELLOW_ACK: "Awaiting controller · yellow",
  YELLOW_CLEARANCE: "Yellow clearance",
  WAITING_FOR_ALL_RED_ACK: "Awaiting controller · all red",
  ALL_RED_CLEARANCE: "All-red clearance",
  WAITING_FOR_GREEN_ACK: "Awaiting controller · green",
};

type Countdown = { text: string; color: Signal | null };

function TrafficLight({ d, state, countdown }: { d: Direction; state: JunctionState; countdown: Countdown }) {
  const { x, y, lx, ly, anchor, bx, by } = LIGHTS[d];
  const actual = state.actual_signals[d];
  const desired = state.desired_signals[d];
  return (
    <g>
      <rect x={x} y={y} width={22} height={64} rx={5} fill="#15181b" stroke="#4a5058" strokeWidth={2} />
      {ORDER.map((color, i) => (
        <g key={color}>
          <circle className="transition-[fill] duration-300 motion-reduce:transition-none" cx={x + 11} cy={y + 13 + i * 19} r={7} fill={actual === color ? LIT[color] : OFF[color]} />
          {desired === color && desired !== actual && (
            <circle className="motion-safe:animate-fade" cx={x + 11} cy={y + 13 + i * 19} r={9.5} fill="none" stroke="#fff" strokeWidth={1.5} strokeDasharray="3 2" />
          )}
        </g>
      ))}
      <g aria-label={`${d} countdown ${countdown.text}`}>
        <rect x={bx} y={by} width={46} height={26} rx={4} fill="#0b0d0f" stroke={countdown.color ? LIT[countdown.color] : "#4a5058"} strokeWidth={2} />
        <text
          x={bx + 23}
          y={by + 19}
          textAnchor="middle"
          fontFamily="ui-monospace, Consolas, monospace"
          fontSize={19}
          fontWeight={700}
          fill={countdown.color ? LIT[countdown.color] : "#6b737b"}
        >
          {countdown.text}
        </text>
      </g>
      <text x={lx} y={ly} textAnchor={anchor} className="fill-fg font-sans text-xs font-semibold">
        {d}
      </text>
      <text x={lx} y={ly + 16} textAnchor={anchor} className="fill-muted font-sans text-[11px] font-medium">
        {state.queues[d].count} waiting
      </text>
    </g>
  );
}

function useNow(ms = 100) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export default function Intersection({
  state,
  junctionId,
  run,
  onCrossed,
}: {
  state: JunctionState;
  junctionId: string;
  run: (action: () => Promise<unknown>) => Promise<void>;
  onCrossed: (vehicleId: string) => Promise<boolean>;
}) {
  const now = useNow();
  const signalKey = DIRECTIONS.map((d) => state.actual_signals[d]).join("|");
  const [tracked, setTracked] = useState<{ key: string; since: Partial<Record<Direction, { color: Signal; at: number }>> }>({
    key: "",
    since: {},
  });
  if (tracked.key !== signalKey) {
    const stamp = now;
    const since: typeof tracked.since = {};
    for (const d of DIRECTIONS) {
      const old = tracked.since[d];
      since[d] = old?.color === state.actual_signals[d] ? old : { color: state.actual_signals[d], at: stamp };
    }
    setTracked({ key: signalKey, since });
  }
  const since = tracked.since;

  const groupOf = (d: Direction) => (d === "NORTH" || d === "SOUTH" ? "NORTH_SOUTH" : "EAST_WEST");
  const due = state.transition_due_at ? Date.parse(state.transition_due_at) : null;
  const MIN_GREEN_S = 10;
  const countdown = (d: Direction): Countdown => {
    const color = state.actual_signals[d];
    const stage = state.transition_stage;
    const left = due !== null ? Math.max(0, Math.ceil((due - now) / 1000)) : null;
    const goingGreen = Boolean(state.transition_target_phase?.startsWith(groupOf(d)));
    if (color === "YELLOW") {
      if (stage === "YELLOW_CLEARANCE" && left !== null) return { text: String(left), color: "YELLOW" };
      if (stage === "WAITING_FOR_ALL_RED_ACK") return { text: "0", color: "YELLOW" };
    }
    if (color === "RED") {
      if (stage === "ALL_RED_CLEARANCE" && left !== null) return { text: String(left), color: "RED" };
      if (stage === "WAITING_FOR_GREEN_ACK") return { text: "0", color: "RED" };
      if (goingGreen) {
        if (stage === "YELLOW_CLEARANCE" && left !== null) return { text: String(left + 2), color: "RED" };
        if (stage === "WAITING_FOR_ALL_RED_ACK") return { text: "2", color: "RED" };
        if (stage === "WAITING_FOR_YELLOW_ACK") return { text: "7", color: "RED" };
      }
    }
    if (color === "GREEN") {
      const remaining = Math.ceil(MIN_GREEN_S - (now - (since[d]?.at ?? now)) / 1000);
      return { text: remaining > 0 ? String(remaining) : "GO", color: "GREEN" };
    }
    return { text: "--", color: null };
  };

  const commandId = state.controller.active_command_id;
  const autoAck = state.controller.auto_ack;
  const { guard, isBusy } = useGuard(600);
  const replyBusy = isBusy("reply");
  const reply = (r: Parameters<typeof sendControllerReply>[1]) =>
    commandId && guard("reply", () => run(() => sendControllerReply(commandId, r)));
  const waiting = DIRECTIONS.reduce((n, d) => n + state.queues[d].count, 0);
  const status = state.controller.status;

  const ctlDot = status === "ONLINE" ? "bg-ok" : status === "PENDING" ? "bg-warn" : status === "OFFLINE" ? "bg-bad" : "bg-muted";
  const dt = "text-[11px] font-medium uppercase tracking-wider text-muted";
  const dd = "mt-0.5 flex items-center gap-2 truncate font-semibold whitespace-nowrap";
  const stat = "min-w-0 px-3.5 py-2.5 not-first:border-l not-first:border-line/60";

  return (
    <section className={cx(ui.panel, "flex flex-col desk:min-h-0 desk:overflow-hidden")} aria-labelledby="junction-title">
      <header className="mb-3 flex flex-none flex-wrap items-center gap-2.5">
        <h2 id="junction-title" className={ui.panelTitle}>
          {state.junction.name}
        </h2>
        <span className={cx("inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[11px] font-semibold tracking-wide before:size-1.5 before:rounded-full before:bg-current before:content-['']", MODE_TAG[state.mode])}>
          {state.mode.replace("_", " ")}
        </span>
      </header>

      <dl className="mb-3 grid flex-none grid-cols-3 rounded-lg bg-surface-2 max-[520px]:grid-cols-1">
        <div className={stat}>
          <dt className={dt}>Controller</dt>
          <dd className={dd}>
            <span className={cx("size-2 flex-none rounded-full", ctlDot)} aria-hidden="true" />
            {status.charAt(0) + status.slice(1).toLowerCase()}
          </dd>
        </div>
        <div className={stat}>
          <dt className={dt}>Transition</dt>
          <dd className={dd}>{STAGE_LABEL[state.transition_stage] ?? state.transition_stage}</dd>
        </div>
        <div className={stat}>
          <dt className={dt}>Waiting</dt>
          <dd className={dd}>
            {waiting} {waiting === 1 ? "vehicle" : "vehicles"}
          </dd>
        </div>
      </dl>

      <svg
        viewBox="0 0 600 600"
        className="mx-auto block h-auto w-full max-w-[620px] min-h-0 flex-1 rounded-lg"
        role="img"
        aria-label={`${state.junction.name}: live junction view with signals and moving vehicles`}
      >
        {/* The drawing extends far past the 600x600 viewBox so that when the svg box is not square
            (letterboxed), the floor and both roads still run edge to edge and vehicles entering from
            beyond the viewBox stay on the road. */}
        <rect className="fill-floor" x={-1000} y={-1000} width={2600} height={2600} />
        <rect className="fill-road" x={240} y={-1000} width={120} height={2600} />
        <rect className="fill-road" x={-1000} y={240} width={2600} height={120} />
        <rect className="fill-junction" x={240} y={240} width={120} height={120} />
        <path className="stroke-lane" d="M300 -1000V240M300 360V1600M-1000 300H240M360 300H1600" strokeWidth={3} strokeDasharray="14 10" />
        <path className="stroke-stop" d="M300 236H360M240 364H300M364 300V360M236 240V300" strokeWidth={5} />
        {DIRECTIONS.map((d) => (
          <TrafficLight key={d} d={d} state={state} countdown={countdown(d)} />
        ))}
        <Cars state={state} onCrossed={onCrossed} />
      </svg>
      <ul className="mt-2 flex flex-none flex-wrap justify-center gap-x-3.5 gap-y-1 text-[11px] text-muted">
        <li className="inline-flex items-center gap-2">
          <span className="size-2.5 rounded-full bg-ok" aria-hidden="true" /> Lit lamp: confirmed signal
        </li>
        <li className="inline-flex items-center gap-2">
          <span className="size-3 rounded-full border-[1.5px] border-dashed border-fg" aria-hidden="true" /> Dashed ring: commanded, awaiting confirmation
        </li>
        <li className="inline-flex items-center gap-2">
          <span className="rounded-[3px] border border-warn bg-[#0b0d0f] px-1 font-mono text-[11px] font-bold text-warn" aria-hidden="true">5</span> Seconds to next change
        </li>
      </ul>

      <div className={cx(ui.section, "mt-3 flex-none")}>
        <div className="flex items-center justify-between gap-3">
          <h3 className={ui.subTitle}>Controller simulation</h3>
          <Switch
            checked={autoAck}
            disabled={isBusy("autoack")}
            label="Auto-confirm"
            onChange={(next) => void guard("autoack", () => run(() => setAutoAck(junctionId, next)), 500)}
          />
        </div>
        {autoAck ? (
          <p className={cx(ui.hint, "mt-1")}>The simulated PLC confirms each command after 150 ms. Turn auto-confirm off to answer commands yourself.</p>
        ) : (
          <>
            <p className={cx(ui.hint, "mt-1")}>
              {commandId
                ? `Command ${commandId.slice(0, 8)} is waiting. Answer within 3 s or the junction goes fail-safe.`
                : "No command is waiting for the controller."}
            </p>
            <div className={cx(ui.grid4, "mt-2")}>
              <button type="button" className={ui.btn} disabled={!commandId || replyBusy} onClick={() => reply({ status: "ACK" })}>ACK</button>
              <button type="button" className={ui.btn} disabled={!commandId || replyBusy} onClick={() => reply({ status: "NACK" })}>NACK</button>
              <button type="button" className={ui.btn} disabled={!commandId || replyBusy} onClick={() => reply({ status: "OFFLINE" })}>Offline</button>
              <button type="button" className={ui.btn} disabled={!commandId || replyBusy} onClick={() => reply({ status: "DELAYED_ACK", delay_ms: 1500 })}>Delayed ACK</button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
