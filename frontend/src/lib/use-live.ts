import { useEffect, useRef, useState } from "react";
import type { JunctionState } from "./api";

type LiveMessage =
  | { type: "state"; state: JunctionState }
  | { type: "error"; code: string };

export function useLiveState(
  junctionId: string | null,
  onState: (state: JunctionState) => void,
): boolean {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onState);

  useEffect(() => {
    handler.current = onState;
  });

  useEffect(() => {
    if (!junctionId) return;

    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let stopped = false;

    const connect = () => {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
      socket.onopen = () => {
        attempt = 0;
        setConnected(true);
        socket?.send(JSON.stringify({ type: "subscribe", junction_id: junctionId }));
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as LiveMessage;
          if (message.type === "state") handler.current(message.state);
          if (message.type === "error" && message.code === "JUNCTION_NOT_FOUND") {
            stopped = true;
            socket?.close();
          }
        } catch (error) {
          console.error("Invalid live update", error);
          socket?.close();
        }
      };
      socket.onclose = () => {
        setConnected(false);
        if (!stopped) {
          retry = setTimeout(connect, Math.min(5000, 300 * 2 ** attempt++));
        }
      };
      socket.onerror = () => socket?.close();
    };

    connect();

    return () => {
      stopped = true;
      clearTimeout(retry);
      setConnected(false);
      socket?.close();
    };
  }, [junctionId]);

  return connected;
}
