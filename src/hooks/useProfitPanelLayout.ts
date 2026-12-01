import { useCallback, useState } from "react";

const POSITION_KEY = "profitPanel.position";

/** Sits under the reference-rates panel, which defaults to y: 80. */
const DEFAULT_POSITION = { x: 16, y: 132 };

type Position = { x: number; y: number };

const readPosition = (): Position => {
  try {
    const raw = localStorage.getItem(POSITION_KEY);
    if (!raw) return DEFAULT_POSITION;
    const parsed = JSON.parse(raw) as Position;
    if (typeof parsed.x === "number" && typeof parsed.y === "number") return parsed;
  } catch {
    /* ignore */
  }
  return DEFAULT_POSITION;
};

export function useProfitPanelLayout() {
  const [position, setPosition] = useState<Position>(readPosition);

  const persistPosition = useCallback((pos: Position) => {
    setPosition(pos);
    localStorage.setItem(POSITION_KEY, JSON.stringify(pos));
  }, []);

  const clampPosition = useCallback((pos: Position, width: number, height: number) => {
    const maxX = Math.max(8, window.innerWidth - width - 8);
    const maxY = Math.max(8, window.innerHeight - height - 8);
    return {
      x: Math.min(Math.max(8, pos.x), maxX),
      y: Math.min(Math.max(8, pos.y), maxY),
    };
  }, []);

  return {
    position,
    persistPosition,
    clampPosition,
  };
}
