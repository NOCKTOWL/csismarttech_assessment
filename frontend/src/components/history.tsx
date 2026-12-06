import { DIRECTIONS, EVENT_TYPES, MODES, type AuditEntry, type HistoryFilters } from "@/lib/api";

interface Props {
  items: AuditEntry[];
  filters: HistoryFilters;
  onChange: (filters: HistoryFilters) => void;
}

function Filter({ label, value, options, onChange }: { label: string; value: string; options: readonly string[]; onChange: (v: string) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All {label}</option>
      {options.map((o) => <option key={o}>{o}</option>)}
    </select>
  );
}

export default function History({ items, filters, onChange }: Props) {
  return (
    <section className="card history">
      <h2>Audit history</h2>
      <div className="row">
        <Filter label="events" value={filters.event_type} options={EVENT_TYPES} onChange={(v) => onChange({ ...filters, event_type: v })} />
        <Filter label="directions" value={filters.direction} options={DIRECTIONS} onChange={(v) => onChange({ ...filters, direction: v })} />
        <Filter label="modes" value={filters.mode} options={MODES} onChange={(v) => onChange({ ...filters, mode: v })} />
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Time</th><th>Event</th><th>Direction</th><th>Mode</th><th>Message</th></tr>
          </thead>
          <tbody>
            {items.length === 0 && <tr><td colSpan={5} className="muted">No matching entries</td></tr>}
            {items.map((e) => (
              <tr key={e.id}>
                <td>{new Date(e.created_at).toLocaleTimeString()}</td>
                <td>{e.event_type}</td>
                <td>{e.direction ?? "-"}</td>
                <td>{e.mode}</td>
                <td>{e.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
