import type { VehicleType } from "@/lib/api";

export function VehicleShape({ type }: { type: VehicleType }) {
  switch (type) {
    case "TRUCK":
      return (
        <g>
          <rect x={-14} y={-31} width={28} height={40} rx={3} fill="#f1f3f5" stroke="#6b7580" strokeWidth={1.5} />
          <path d="M-9 -24H9M-9 -16H9M-9 -8H9" stroke="#c3c9cf" strokeWidth={1.5} />
          <rect x={-13} y={10} width={26} height={21} rx={4} fill="#ef7d1a" stroke="#a24f05" strokeWidth={1.5} />
          <rect x={-10} y={21} width={20} height={6} rx={1.5} fill="#a9dcf5" />
          <circle cx={-8} cy={31} r={2} fill="#ffe27a" />
          <circle cx={8} cy={31} r={2} fill="#ffe27a" />
        </g>
      );
    case "FORKLIFT":
      return (
        <g>
          <rect x={-11} y={-18} width={22} height={9} rx={2} fill="#3a3f45" />
          <rect x={-11} y={-11} width={22} height={24} rx={5} fill="#f5b800" stroke="#9c7300" strokeWidth={1.5} />
          <rect x={-8} y={-5} width={16} height={13} rx={2} fill="none" stroke="#2b2f33" strokeWidth={2.5} />
          <rect x={-8} y={13} width={4} height={18} fill="#8d959d" stroke="#555d65" />
          <rect x={4} y={13} width={4} height={18} fill="#8d959d" stroke="#555d65" />
          <rect x={-3} y={14} width={6} height={2} fill="#2b2f33" />
        </g>
      );
    case "EMERGENCY":
      return (
        <g>
          <rect x={-13} y={-28} width={26} height={56} rx={6} fill="#ffffff" stroke="#c0392b" strokeWidth={2} />
          <rect x={-13} y={4} width={26} height={5} fill="#c0392b" />
          <rect x={-3} y={-19} width={6} height={18} fill="#c0392b" />
          <rect x={-9} y={-13} width={18} height={6} fill="#c0392b" />
          <rect x={-9} y={15} width={18} height={8} rx={2} fill="#a9dcf5" />
          <circle className="animate-flash fill-[#e5534b] [animation-duration:0.5s]" cx={-7} cy={10} r={3.5} />
          <circle className="animate-flash fill-[#3b82f6] [animation-duration:0.5s] [animation-direction:reverse]" cx={7} cy={10} r={3.5} />
        </g>
      );
    default:
      return (
        <g>
          <rect x={-12} y={-23} width={24} height={46} rx={8} fill="#2f6fdb" stroke="#1b4590" strokeWidth={1.5} />
          <rect x={-9} y={7} width={18} height={9} rx={2} fill="#bfe3f7" />
          <rect x={-9} y={-17} width={18} height={7} rx={2} fill="#9cc3e6" />
          <rect x={-8} y={-8} width={16} height={12} rx={3} fill="#2a63c4" />
          <circle cx={-8} cy={22} r={2} fill="#ffe27a" />
          <circle cx={8} cy={22} r={2} fill="#ffe27a" />
        </g>
      );
  }
}

export function VehicleIcon({ type, size = 36 }: { type: VehicleType; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-34 -34 68 68" aria-hidden="true">
      <VehicleShape type={type} />
    </svg>
  );
}
