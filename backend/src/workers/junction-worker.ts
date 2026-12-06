import { JunctionService } from "../application/junction.service.js";

const TICK_INTERVAL_MS = 50;

export class JunctionWorker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private running = false;
  private rerun = false;

  constructor(private readonly service: JunctionService) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.schedule(0);
  }

  /** Run a tick as soon as possible, e.g. right after a write request. */
  kick(): void {
    if (!this.started) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.schedule(0);
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), delayMs);
  }

  private async run(): Promise<void> {
    this.timer = null;
    this.running = true;
    this.rerun = false;
    try {
      await this.service.tickAll();
    } catch (error) {
      console.error("Junction worker tick failed", error);
    } finally {
      this.running = false;
      if (this.started) this.schedule(this.rerun ? 0 : TICK_INTERVAL_MS);
    }
  }
}
