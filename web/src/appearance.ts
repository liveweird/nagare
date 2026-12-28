export type Appearance = "system" | "light" | "dark";

const STORAGE_KEY = "nagare.appearance";

function isAppearance(value: string | null): value is Appearance {
  return value === "system" || value === "light" || value === "dark";
}

function readStoredAppearance(): Appearance {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isAppearance(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

let activeAppearance = readStoredAppearance();
const systemScheme = window.matchMedia("(prefers-color-scheme: dark)");

export function readAppearance(): Appearance {
  return activeAppearance;
}

function applyAppearance(): void {
  const systemAppearance = systemScheme.matches ? "dark" : "light";
  document.documentElement.dataset.appearance = activeAppearance === "system" ? systemAppearance : activeAppearance;
}

export function saveAppearance(appearance: Appearance): void {
  activeAppearance = appearance;
  applyAppearance();
  try {
    window.localStorage.setItem(STORAGE_KEY, appearance);
  } catch {
    // Appearance still applies for this page when browser storage is unavailable.
  }
}

applyAppearance();
systemScheme.addEventListener("change", applyAppearance);
