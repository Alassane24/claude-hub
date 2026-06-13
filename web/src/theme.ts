// Mission-control theme system. Three palettes, switchable + saved per device
// (the same pattern as SPACESTATION Control Center). Each theme is a block of
// CSS-variable overrides in styles.css keyed on html[data-theme]; this module
// only persists the choice and toggles the attribute.

export type ThemeId = "deco" | "slate" | "blackout";

export const THEMES: Array<{ id: ThemeId; label: string; swatch: string }> = [
  { id: "deco", label: "Deco Gold", swatch: "#d9a94e" },
  { id: "slate", label: "Slate NOC", swatch: "#46b4ff" },
  { id: "blackout", label: "Blackout", swatch: "#2bf598" },
];

const KEY = "hub_theme";

export function getTheme(): ThemeId {
  const t = localStorage.getItem(KEY);
  return t === "slate" || t === "blackout" || t === "deco" ? t : "deco";
}

export function applyTheme(t: ThemeId): void {
  document.documentElement.dataset.theme = t;
}

export function setTheme(t: ThemeId): void {
  localStorage.setItem(KEY, t);
  applyTheme(t);
}
