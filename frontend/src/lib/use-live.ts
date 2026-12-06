import { useEffect, useRef, useState } from "react";
import { API_URL, type JunctionState } from "./api";

/**
 * Subscribes to the backend WebSocket feed for one junction and calls onState for every push.
 * Returns true while the socket is open. Reconnects with backoff; callers keep a slow REST
 * poll as a fallback for the time it is down.
 */
export function useLiveState(junctionId: string | null, onState: (state: JunctionState) => void): boolean {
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
      socket = new WebSocket(API_URL.replace(/^http/, "ws") + "/ws");
      socket.onopen = () => {
        attempt = 0;
        setConnected(true);
        socket?.send(JSON.stringify({ type: "subscribe", junction_id: junctionId }));
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data as string) as { type: string; state?: JunctionState };
          if (message.type === "state" && message.state) handler.current(message.state);
        } catch {
          // ignore malformed frames
        }
      };
      socket.onclose = () => {
        setConnected(false);
        if (!stopped) retry = setTimeout(connect, Math.min(5000, 300 * 2 ** attempt++));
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
