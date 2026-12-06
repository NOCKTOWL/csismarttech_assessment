import type { TelemetryEvent } from "../domain/types.js";
import { JunctionSerialQueue } from "../infrastructure/concurrency/junction-serial-queue.js";

export type TelemetryStatus = "ACCEPTED" | "DUPLICATE" | "STALE" | "NOT_QUEUED";

export interface TelemetryResult {
  status: TelemetryStatus;
  eventId: string;
  queueCount?: number;
  mode?: string;
}

export interface TelemetryStore {
  ingest(event: TelemetryEvent): Promise<TelemetryResult>;
}

export class TelemetryService {
  constructor(
    private readonly store: TelemetryStore,
    private readonly queue = new JunctionSerialQueue(),
  ) {}

  ingest(event: TelemetryEvent): Promise<TelemetryResult> {
    return this.queue.run(event.junctionId, () => this.store.ingest(event));
  }
}
