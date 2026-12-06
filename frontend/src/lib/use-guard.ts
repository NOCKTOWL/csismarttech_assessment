import { useCallback, useRef, useState } from "react";

/**
 * Anti-spam guard for actions. While an action with a given key is running, and for a
 * short cooldown after it, further calls with that key are ignored and isBusy(key) is true.
 */
export function useGuard(defaultCooldownMs = 400) {
  const locks = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const guard = useCallback(
    async <T,>(key: string, action: () => Promise<T>, cooldownMs = defaultCooldownMs): Promise<T | undefined> => {
      if (locks.current.has(key)) return undefined;
      locks.current.add(key);
      setBusy(new Set(locks.current));
      const started = Date.now();
      try {
        return await action();
      } finally {
        const wait = cooldownMs - (Date.now() - started);
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        locks.current.delete(key);
        setBusy(new Set(locks.current));
      }
    },
    [defaultCooldownMs],
  );

  const isBusy = useCallback((key: string) => busy.has(key), [busy]);
  return { guard, isBusy };
}
