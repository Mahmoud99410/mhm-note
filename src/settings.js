import { useSyncExternalStore, createContext, useContext } from 'react';
import { strings } from './i18n';

const KEY = 'mhm-note-settings';
const defaults = { lang: 'ar', theme: 'system', accent: 'green', autoLock: 5, scale: 1, grid: 'md', sortBy: 'updated' };
let settings = { ...defaults };
try {
  settings = { ...defaults, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
} catch {}
const ls = new Set();

export function setSettings(patch) {
  settings = { ...settings, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {}
  applyDocument();
  ls.forEach((l) => l());
}
export function useSettings() {
  return useSyncExternalStore(
    (l) => (ls.add(l), () => ls.delete(l)),
    () => settings
  );
}
export const getSettings = () => settings;

const mq = window.matchMedia('(prefers-color-scheme: dark)');
export function isDark(s = settings) {
  return s.theme === 'dark' || (s.theme === 'system' && mq.matches);
}
export function applyDocument() {
  const el = document.documentElement;
  el.lang = settings.lang;
  el.dir = settings.lang === 'ar' ? 'rtl' : 'ltr';
  el.dataset.theme = isDark() ? 'dark' : 'light';
  el.dataset.accent = settings.accent;
  el.style.setProperty('--z', String(settings.scale || 1));
  fitRoot();
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = isDark() ? '#0f1714' : settings.accent === 'yellow' ? '#f6c437' : '#17845a';
}
mq.addEventListener?.('change', () => {
  applyDocument();
  ls.forEach((l) => l());
});
applyDocument();

export const LangCtx = createContext(strings.ar);
export function useT() {
  return useContext(LangCtx);
}

// Older Android WebViews don't scale a zoomed element's height, which left an empty band
// at the bottom of the screen. Measure and correct so the app always fills the screen.
function fitRoot() {
  const root = document.getElementById('root');
  if (!root) return;
  const z = settings.scale || 1;
  // some engines scale a zoomed element's % height, others don't — pick whichever fills the screen
  root.style.height = '100%';
  const want = document.documentElement.clientHeight;
  const h = root.getBoundingClientRect().height;
  if (h > want + 2) root.style.height = `calc(100% / ${z})`;
}
window.addEventListener('resize', fitRoot);
window.addEventListener('load', fitRoot);
