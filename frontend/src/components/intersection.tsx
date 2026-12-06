import { useEffect, useRef, useState } from "react";
import {
  DIRECTIONS,
  sendControllerReply,
  setAutoAck,
  type Direction,
  type JunctionState,
  type Signal,
  type Vehicle,
} from "@/lib/api";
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

const SLOT = 66;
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

const STOP_S = FAR + 200;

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
  s: number;
  speed: number;
  slot: number;
  released: boolean;
  order: number;
}

const transformAt = (path: Path, s: number) => {
  const p = pointAt(path, s);
  return `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${p.rot.toFixed(1)})`;
};

const BODY = 54;
const LOOK = 105;
let counter = 0;

function obstacle(sim: Sim, sims: Sim[], pos: Map<Sim, Pt>): number {
  const others = sims.filter((o) => o !== sim && o.order < sim.order);
  if (others.length === 0) return Infinity;
  for (let d = 0; d <= LOOK; d += 15) {
    const p = pointAt(sim.path, sim.s + d);
    for (const o of others) {
      const q = pos.get(o)!;
      if (Math.hypot(q.x - p.x, q.y - p.y) < BODY) return d;
    }
  }
  return Infinity;
}

function step(sims: Map<string, Sim>, dt: number) {
  const all = [...sims.values()];
  const pos = new Map<Sim, Pt>(all.map((sim) => [sim, pointAt(sim.path, sim.s)]));
  for (const sim of all) {
    let vmax = CRUISE;
    if (sim.s > sim.path.arcStart - 25 && sim.s < sim.path.arcEnd) vmax = 80;
    const ahead = obstacle(sim, all, pos);
    if (ahead < Infinity) vmax = Math.min(vmax, Math.sqrt(2 * BRAKE * 0.6 * Math.max(0, ahead - 6)));
    if (!sim.released) {
      const gap = STOP_S - SLOT * sim.slot - sim.s;
      vmax = Math.min(vmax, Math.sqrt(2 * BRAKE * 0.6 * Math.max(0, gap)));
    }
    sim.speed += Math.max(-BRAKE * dt, Math.min(ACCEL * dt, vmax - sim.speed));
    sim.speed = Math.max(0, sim.speed);
    sim.s += sim.speed * dt;
  }
}

function sync(sims: Map<string, Sim>, state: JunctionState) {
  const seen = new Set<string>();
  for (const d of DIRECTIONS) {
    const lane = [...state.queues[d].vehicles].sort(
      (a, b) => a.arrived_at.localeCompare(b.arrived_at) || a.vehicle_id.localeCompare(b.vehicle_id),
    );
    lane.forEach((v, slot) => {
      seen.add(v.vehicle_id);
      const existing = sims.get(v.vehicle_id);
      if (existing) {
        existing.slot = slot;
        return;
      }
      const turn = turnFor(v.vehicle_id);
      const path = PATHS[`${d}:${turn}`];
      let s = 0;
      for (const o of sims.values()) if (o.dir === d && !o.released) s = Math.min(s, o.s - SLOT);
      sims.set(v.vehicle_id, {
        entry: { id: v.vehicle_id, vehicle: v, turn, init: transformAt(path, s) },
        dir: d,
        path,
        s,
        speed: CRUISE,
        slot,
        released: false,
        order: 1e9 + counter++,
      });
    });
  }
  for (const [id, sim] of sims) {
    if (!seen.has(id) && !sim.released) {
      sim.released = true;
      sim.order = counter++;
    }
  }
}

function Cars({ state }: { state: JunctionState }) {
  const [cars, setCars] = useState<CarEntry[]>([]);
  const latest = useRef(state);
  const sims = useRef(new Map<string, Sim>());
  const els = useRef(new Map<string, SVGGElement>());
  const key = useRef("");

  useEffect(() => {
    latest.current = state;
  });

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      sync(sims.current, latest.current);
      step(sims.current, dt);
      for (const [id, sim] of sims.current) {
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
          {c.turn !== "STRAIGHT" && <circle className="blink" cx={c.turn === "LEFT" ? 15 : -15} cy={18} r={3} />}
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

type Countdown = { text: string; color: Signal | null };

function TrafficLight({ d, state, note, countdown }: { d: Direction; state: JunctionState; note: string; countdown: Countdown }) {
  const { x, y, lx, ly, anchor, bx, by } = LIGHTS[d];
  const actual = state.actual_signals[d];
  const desired = state.desired_signals[d];
  return (
    <g>
      <rect x={x} y={y} width={22} height={64} rx={5} fill="#15181b" stroke="#4a5058" strokeWidth={2} />
      {ORDER.map((color, i) => (
        <g key={color}>
          <circle cx={x + 11} cy={y + 13 + i * 19} r={7} fill={actual === color ? LIT[color] : OFF[color]} />
          {desired === color && desired !== actual && (
            <circle cx={x + 11} cy={y + 13 + i * 19} r={9.5} fill="none" stroke="#fff" strokeWidth={1.5} strokeDasharray="3 2" />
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
      <text x={lx} y={ly} textAnchor={anchor} className="scene-label">
        {d}
      </text>
      <text x={lx} y={ly + 16} textAnchor={anchor} className="scene-label count">
        {state.queues[d].count} waiting
      </text>
      <text x={lx} y={ly + 32} textAnchor={anchor} className="scene-label timer">
        {note}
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
}: {
  state: JunctionState;
  junctionId: string;
  run: (action: () => Promise<unknown>) => Promise<void>;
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

  const seconds = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1);
  const groupOf = (d: Direction) => (d === "NORTH" || d === "SOUTH" ? "NORTH_SOUTH" : "EAST_WEST");
  const due = state.transition_due_at ? Date.parse(state.transition_due_at) : null;
  const signalNote = (d: Direction) => {
    const color = state.actual_signals[d];
    const elapsed = now - (since[d]?.at ?? now);
    if (color === "GREEN") return `Green for ${seconds(elapsed)}s`;
    if (color === "YELLOW") {
      return due !== null && state.transition_stage === "YELLOW_CLEARANCE" ? `Red in ${seconds(due - now)}s` : "Yellow, waiting";
    }
    const target = state.transition_target_phase;
    if (due !== null && state.transition_stage === "ALL_RED_CLEARANCE" && target?.startsWith(groupOf(d))) {
      return `Green in ${seconds(due - now)}s`;
    }
    return `Red for ${seconds(elapsed)}s`;
  };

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
  const reply = (r: Parameters<typeof sendControllerReply>[1]) =>
    commandId && run(() => sendControllerReply(commandId, r));

  return (
    <section className="card">
      <div className="status-row">
        <h2>{state.junction.name}</h2>
        <span className={`badge ${state.mode}`}>{state.mode}</span>
        <span className="badge neutral">Controller {state.controller.status}</span>
        <span className="badge neutral">{state.transition_stage}</span>
      </div>

      <svg viewBox="0 0 600 600" className="scene" role="img" aria-label="Junction with moving vehicles">
        <rect className="floor" width={600} height={600} />
        <rect className="road" x={240} width={120} height={600} />
        <rect className="road" y={240} width={600} height={120} />
        <rect className="box" x={240} y={240} width={120} height={120} />
        <path className="lane" d="M300 0V240M300 360V600M0 300H240M360 300H600" strokeWidth={3} strokeDasharray="14 10" />
        <path className="stop" d="M300 236H360M240 364H300M364 300V360M236 240V300" strokeWidth={5} />
        {DIRECTIONS.map((d) => (
          <TrafficLight key={d} d={d} state={state} note={signalNote(d)} countdown={countdown(d)} />
        ))}
        <Cars state={state} />
      </svg>
      <p className="muted">
        Vehicles drive on the left, stop at the line, and move off when their light is green. Lit lamp = actual signal; dashed ring = desired signal while it differs.
      </p>

      <div className="controller-panel">
        <label className="row">
          <input type="checkbox" checked={autoAck} onChange={(e) => run(() => setAutoAck(junctionId, e.target.checked))} />
          Controller confirms changes automatically
        </label>
        {!autoAck && (
          <>
            <span className="muted">
              {commandId ? `Command ${commandId.slice(0, 8)} waiting. Answer within 3 seconds.` : "Nothing waiting for the controller"}
            </span>
            <div className="row">
              <button disabled={!commandId} onClick={() => reply({ status: "ACK" })}>ACK</button>
              <button disabled={!commandId} onClick={() => reply({ status: "NACK" })}>NACK</button>
              <button disabled={!commandId} onClick={() => reply({ status: "OFFLINE" })}>OFFLINE</button>
              <button disabled={!commandId} onClick={() => reply({ status: "DELAYED_ACK", delay_ms: 1500 })}>Delayed ACK</button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
