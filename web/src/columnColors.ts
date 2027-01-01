import { useCallback, useMemo, useSyncExternalStore } from "react";
import { STATUSES, type Status } from "./types";
import "./column-colors.css";

export const COLUMN_COLORS = {
  neutral: "Neutral",
  teal: "Teal",
  blue: "Blue",
  green: "Green",
  amber: "Amber",
  violet: "Violet",
  rose: "Rose",
} as const;

type ColumnColor = keyof typeof COLUMN_COLORS;
type ColumnColors = Partial<Record<Status, ColumnColor>>;

const temporaryChoices = new Map<string, string>();

function storageKey(project: string): string {
  return `nagare.column-colors.${encodeURIComponent(project)}`;
}

function changeEvent(key: string): string {
  return `${key}:changed`;
}

function isColumnColor(value: unknown): value is ColumnColor {
  return typeof value === "string" && Object.hasOwn(COLUMN_COLORS, value);
}

function read(key: string): string {
  const temporary = temporaryChoices.get(key);
  if (temporary !== undefined) return temporary;
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function parse(stored: string): ColumnColors {
  const colors: ColumnColors = {};
  if (!stored) return colors;
  try {
    const saved: unknown = JSON.parse(stored);
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return colors;
    const choices = saved as Record<string, unknown>;
    for (const status of STATUSES) {
      const color = choices[status];
      if (isColumnColor(color)) colors[status] = color;
    }
  } catch {
    // Discard malformed preferences and render the defaults.
  }
  return colors;
}

function save(key: string, colors: ColumnColors): void {
  const stored = Object.keys(colors).length ? JSON.stringify(colors) : "";
  try {
    if (stored) window.localStorage.setItem(key, stored);
    else window.localStorage.removeItem(key);
    temporaryChoices.delete(key);
  } catch {
    // Keep selections usable on this page even if storage is blocked.
    temporaryChoices.set(key, stored);
  }
  window.dispatchEvent(new Event(changeEvent(key)));
}

export function useColumnColors(project: string): ColumnColors {
  const key = storageKey(project);
  const subscribe = useCallback((listener: () => void) => {
    const storageChanged = (event: StorageEvent) => {
      if (event.key === key || event.key === null) listener();
    };
    window.addEventListener("storage", storageChanged);
    window.addEventListener(changeEvent(key), listener);
    return () => {
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener(changeEvent(key), listener);
    };
  }, [key]);
  const stored = useSyncExternalStore(subscribe, () => read(key), () => "");
  return useMemo(() => parse(stored), [stored]);
}

export function setColumnColor(project: string, status: Status, color: string): void {
  if (color !== "default" && !isColumnColor(color)) return;
  const key = storageKey(project);
  const current = parse(read(key));
  if (color === "default") delete current[status];
  else current[status] = color;
  save(key, current);
}

export function resetColumnColors(project: string): void {
  save(storageKey(project), {});
}
