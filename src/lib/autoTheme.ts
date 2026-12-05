// R-708: Auto theme. Dark from 7 pm, light from 7 am, by this computer's clock, and it switches by itself while the
// app is open. Per device like the rest of Appearance: the choice is a localStorage key beside `clienthub_dark`.
// Choosing Light or Dark (in Settings, the header button or the rail menu) turns Auto off.

export const AUTO_THEME_KEY = "clienthub_theme_auto";
/** The event Settings sends when Auto is turned on or off; App owns the theme and listens. */
export const AUTO_THEME_EVENT = "theme-auto-change";
/** The hour dark starts and the hour light starts, on the 24-hour clock. */
export const DARK_FROM_HOUR = 19;
export const LIGHT_FROM_HOUR = 7;

/** Whether Auto shows dark at this moment. */
export function darkAt(d: Date): boolean {
  const h = d.getHours();
  return h >= DARK_FROM_HOUR || h < LIGHT_FROM_HOUR;
}

export function autoThemeOn(): boolean {
  try { return localStorage.getItem(AUTO_THEME_KEY) === "1"; } catch { return false; }
}

export function saveAutoTheme(on: boolean) {
  try { localStorage.setItem(AUTO_THEME_KEY, on ? "1" : "0"); } catch { /* storage blocked: it lasts this session */ }
}
