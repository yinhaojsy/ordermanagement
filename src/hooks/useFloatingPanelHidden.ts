import { useCallback, useSyncExternalStore } from "react";

export const RATES_PANEL_HIDDEN_KEY = "referenceRatesPanel.hidden";
export const PROFIT_PANEL_HIDDEN_KEY = "profitPanel.hidden";

const listeners = new Set<() => void>();
const cache = new Map<string, boolean>();

const readHidden = (key: string) => {
  let hidden = false;
  try {
    hidden = localStorage.getItem(key) === "1";
  } catch {
    hidden = false;
  }
  const prev = cache.get(key);
  if (prev === hidden) return prev;
  cache.set(key, hidden);
  return hidden;
};

const emit = () => {
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== RATES_PANEL_HIDDEN_KEY && event.key !== PROFIT_PANEL_HIDDEN_KEY) return;
    if (event.key) cache.delete(event.key);
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
};

export function useFloatingPanelHidden(key: string) {
  const hidden = useSyncExternalStore(subscribe, () => readHidden(key), () => false);

  const toggle = useCallback(() => {
    const next = !readHidden(key);
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {
      /* ignore */
    }
    cache.set(key, next);
    emit();
  }, [key]);

  return { hidden, toggle };
}
