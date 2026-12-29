export type ThemePick = "dark" | "light" | "auto";

const STORAGE_KEY = "mstream-theme";

function systemIsLight(): boolean {
  return window.matchMedia("(prefers-color-scheme: light)").matches;
}

export function savedTheme(): ThemePick {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === "dark" || value === "light" || value === "auto") return value;
  } catch {
    // localStorage can be blocked; the default is fine.
  }
  return "dark";
}

/** Apply the theme to <html>. Follows the system when the pick is "auto". */
export function applyTheme(pick: ThemePick) {
  const light = pick === "light" || (pick === "auto" && systemIsLight());
  document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", light ? "#f4f7f9" : "#12181f");
}

export function saveTheme(pick: ThemePick) {
  try {
    localStorage.setItem(STORAGE_KEY, pick);
  } catch {
    // Not saved, but the theme still applies for this run.
  }
  applyTheme(pick);
}

export function nextTheme(pick: ThemePick): ThemePick {
  return pick === "dark" ? "light" : pick === "light" ? "auto" : "dark";
}

export function themeLabel(pick: ThemePick): string {
  return pick === "dark" ? "Theme: Dark" : pick === "light" ? "Theme: Light" : "Theme: Match This Device";
}
