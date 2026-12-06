import { DIRECTIONS, EVENT_TYPES, MODES, type AuditEntry, type HistoryFilters } from "@/lib/api";
import { ui } from "@/lib/ui";

interface Props {
  items: AuditEntry[];
  filters: HistoryFilters;
  onChange: (filters: HistoryFilters) => void;
}

const pretty = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replaceAll("_", " ");
const th = "sticky top-0 z-10 border-b border-line/45 bg-surface-2 px-3.5 py-2 text-left text-[11px] font-medium uppercase tracking-wider text-muted";
const td = "whitespace-nowrap border-b border-line/45 px-3.5 py-2 align-top text-[13px]";

function Filter({ label, value, options, onChange }: { label: string; value: string; options: readonly string[]; onChange: (v: string) => void }) {
  return (
    <label>
      <span className="sr-only">Filter by {label}</span>
      <select className={`${ui.field} cursor-pointer pr-7`} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All {label}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {pretty(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function History({ items, filters, onChange }: Props) {
  const filtered = Boolean(filters.event_type || filters.direction || filters.mode);
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-labelledby="history-title">
      <header className="mb-3 flex flex-wrap items-center gap-2.5">
        <h2 id="history-title" className={ui.panelTitle}>
          Audit log
        </h2>
        <span className="text-xs text-muted">{items.length} entries</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Filter label="events" value={filters.event_type} options={EVENT_TYPES} onChange={(v) => onChange({ ...filters, event_type: v })} />
          <Filter label="directions" value={filters.direction} options={DIRECTIONS} onChange={(v) => onChange({ ...filters, direction: v })} />
          <Filter label="modes" value={filters.mode} options={MODES} onChange={(v) => onChange({ ...filters, mode: v })} />
          {filtered && (
            <button type="button" className={ui.btnGhost} onClick={() => onChange({ event_type: "", direction: "", mode: "" })}>
              Clear filters
            </button>
          )}
        </div>
      </header>
      <div className="scroll-pretty min-h-0 flex-1 rounded-lg bg-surface-2">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={th}>Time</th>
              <th scope="col" className={th}>Event</th>
              <th scope="col" className={th}>Direction</th>
              <th scope="col" className={th}>Mode</th>
              <th scope="col" className={th}>Detail</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={5} className={`${td} p-8 text-center text-muted`}>
                  {filtered ? "No entries match these filters." : "No events recorded yet."}
                </td>
              </tr>
            )}
            {items.map((e) => (
              <tr key={e.id} className="hover:bg-surface-3/60">
                <td className={`${td} font-mono text-xs`}>{new Date(e.created_at).toLocaleTimeString()}</td>
                <td className={td}>
                  <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11px]">{e.event_type}</span>
                </td>
                <td className={td}>{e.direction ? pretty(e.direction) : "—"}</td>
                <td className={td}>{pretty(e.mode)}</td>
                <td className={`${td} min-w-64 whitespace-normal text-muted`}>{e.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
