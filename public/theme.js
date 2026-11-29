// Appearance preferences: persisted locally, and synced to the account when signed in.
export const DEFAULT_PREFERENCES = Object.freeze({
  style: 'umbrella',
  accent: 'crimson',
  density: 'comfortable',
  radius: 'sharp',
  font: 'sans',
  effects: true,
  motion: true,
  blur: true,
});

export const STYLE_PRESETS = Object.freeze({
  umbrella: { label: '保护伞', description: '红黑警示 · 工业控制台', theme: 'dark', accent: 'crimson' },
  cosmos: { label: '深空', description: '玻璃 · 极光 · 深色', theme: 'dark', accent: 'mint' },
  aurora: { label: '极光蓝', description: '深海靛蓝 · 冰青光感', theme: 'dark', accent: 'azure' },
  obsidian: { label: '曜石', description: '纯黑高对比 · 极简', theme: 'dark', accent: 'mint' },
  nord: { label: '北欧', description: '冷灰雾蓝 · 护眼柔和', theme: 'dark', accent: 'azure' },
  terminal: { label: '终端', description: '等宽 · 网格 · 霓虹', theme: 'dark', accent: 'lime' },
  gilded: { label: '鎏金', description: '衬线 · 金色 · 克制', theme: 'dark', accent: 'champagne' },
  paper: { label: '纸境', description: '编辑排版 · 暖白', theme: 'light', accent: 'amber' },
  dawn: { label: '晨曦', description: '现代冷白 · 清爽明朗', theme: 'light', accent: 'azure' },
});

export const ACCENTS = Object.freeze({
  crimson: { label: '猩红', color: '#d42a33', second: '#ff525b' },
  mint: { label: '薄荷', color: '#34e6c6', second: '#8b8bff' },
  azure: { label: '天青', color: '#5ba8ff', second: '#7c8bff' },
  violet: { label: '紫罗兰', color: '#a78bfa', second: '#f0abfc' },
  amber: { label: '琥珀', color: '#ffb85c', second: '#ff8f5c' },
  rose: { label: '玫瑰', color: '#ff7fa3', second: '#c084fc' },
  champagne: { label: '香槟', color: '#e6c48a', second: '#f3ddb0' },
  lime: { label: '青柠', color: '#7cffb2', second: '#2dd4bf' },
});

export const RADIUS_OPTIONS = Object.freeze([
  { value: 'sharp', label: '锐利' },
  { value: 'soft', label: '柔和' },
  { value: 'pill', label: '圆润' },
]);

export const FONT_OPTIONS = Object.freeze([
  { value: 'sans', label: '现代' },
  { value: 'mono', label: '等宽' },
  { value: 'serif', label: '衬线' },
]);

const STORAGE_KEY = 'eleganza.preferences';

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

export function normalizePreferences(input, base = DEFAULT_PREFERENCES) {
  const source = input && typeof input === 'object' ? input : {};
  const merged = { ...DEFAULT_PREFERENCES, ...base, ...source };
  // Older versions stored only dark/light; map them into a full visual style.
  const style = merged.style ? oneOf(merged.style, Object.keys(STYLE_PRESETS), 'cosmos')
    : (merged.theme === 'light' ? 'paper' : 'cosmos');
  return {
    style,
    accent: oneOf(merged.accent, Object.keys(ACCENTS), STYLE_PRESETS[style].accent),
    density: oneOf(merged.density, ['comfortable', 'compact'], 'comfortable'),
    radius: oneOf(merged.radius, ['sharp', 'soft', 'pill'], 'soft'),
    font: oneOf(merged.font, ['sans', 'mono', 'serif'], 'sans'),
    effects: merged.effects !== false,
    motion: merged.motion !== false,
    blur: merged.blur !== false,
  };
}

export function loadPreferences() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    return normalizePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(preferences) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizePreferences(preferences)));
  } catch {
    // storage can be unavailable in private browsing; appearance still works for the session
  }
}

export function accentColor(preferences = DEFAULT_PREFERENCES) {
  return (ACCENTS[preferences.accent] || ACCENTS.mint).color;
}

export function accentSecondColor(preferences = DEFAULT_PREFERENCES) {
  return (ACCENTS[preferences.accent] || ACCENTS.mint).second;
}

export function applyPreferences(preferences) {
  const prefs = normalizePreferences(preferences);
  const style = STYLE_PRESETS[prefs.style] || STYLE_PRESETS.cosmos;
  const root = document.documentElement;
  root.dataset.style = prefs.style;
  root.dataset.theme = style.theme;
  root.dataset.accent = prefs.accent;
  root.dataset.density = prefs.density;
  root.dataset.radius = prefs.radius;
  root.dataset.font = prefs.font;
  root.dataset.effects = prefs.effects ? 'on' : 'off';
  root.dataset.motion = prefs.motion ? 'on' : 'off';
  root.dataset.blur = prefs.blur ? 'on' : 'off';
  root.style.colorScheme = style.theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const colors = { cosmos: '#07090d', paper: '#f4efe5', terminal: '#020604', gilded: '#07080d' };
    meta.setAttribute('content', colors[prefs.style] || '#07090d');
  }
  return prefs;
}
