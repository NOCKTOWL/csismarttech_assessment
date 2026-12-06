import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { JunctionNotFoundError } from "../application/errors.js";
import type { JunctionService } from "../application/junction.service.js";

const CHECK_MS = 100; // how often subscribed junctions are compared with what clients last saw
const SCORE_REFRESH_MS = 500; // time-derived score terms are pushed at most this often

interface Client {
  junctionId: string | null;
  structure: string;
  sentAt: number;
}

/**
 * Pushes junction state over WebSocket. Clients send {"type":"subscribe","junction_id":"..."}
 * and receive {"type":"state","state":{...}} whenever anything structural changes
 * (immediately after a write via poke(), or when a background timer moves the junction),
 * plus a score refresh every SCORE_REFRESH_MS. The REST API stays the source of truth.
 */
export class LiveFeed {
  private readonly clients = new Map<WebSocket, Client>();
  private readonly wss: WebSocketServer;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(server: Server, private readonly service: JunctionService) {
    this.wss = new WebSocketServer({ server, path: "/ws", maxPayload: 1024 });
    this.wss.on("connection", (socket) => {
      this.clients.set(socket, { junctionId: null, structure: "", sentAt: 0 });
      socket.on("message", (raw) => {
        try {
          const message = JSON.parse(raw.toString()) as { type?: string; junction_id?: unknown };
          if (message.type === "subscribe" && typeof message.junction_id === "string") {
            this.clients.set(socket, { junctionId: message.junction_id, structure: "", sentAt: 0 });
            void this.poke();
          }
        } catch {
          // ignore malformed client frames
        }
      });
      socket.on("close", () => this.clients.delete(socket));
      socket.on("error", () => this.clients.delete(socket));
    });
    this.timer = setInterval(() => void this.poke(), CHECK_MS);
  }

  /** Check subscribed junctions now, e.g. right after a write request. */
  async poke(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const ids = new Set<string>();
      for (const client of this.clients.values()) if (client.junctionId) ids.add(client.junctionId);
      await Promise.all([...ids].map((id) => this.publish(id)));
    } finally {
      this.running = false;
    }
  }

  private async publish(junctionId: string): Promise<void> {
    let state: Awaited<ReturnType<JunctionService["getSharedState"]>>;
    try {
      state = await this.service.getSharedState(junctionId);
    } catch (error) {
      const gone = error instanceof JunctionNotFoundError;
      for (const [socket, client] of this.clients) {
        if (client.junctionId === junctionId && socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ type: "error", code: gone ? "JUNCTION_NOT_FOUND" : "INTERNAL_ERROR" }));
        }
      }
      return;
    }
    const { scheduling, updated_at: _updatedAt, ...rest } = state as Record<string, unknown>;
    void scheduling;
    void _updatedAt;
    const structure = JSON.stringify(rest);
    const now = Date.now();
    let payload: string | null = null;
    for (const [socket, client] of this.clients) {
      if (client.junctionId !== junctionId || socket.readyState !== socket.OPEN) continue;
      if (client.structure === structure && now - client.sentAt < SCORE_REFRESH_MS) continue;
      payload ??= JSON.stringify({ type: "state", state });
      client.structure = structure;
      client.sentAt = now;
      socket.send(payload);
    }
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.wss.close();
  }
}
