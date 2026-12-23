// What a card can be set to: presets, defaults, extra sizes and Move & scale. No page elements here.

const LS_SETTINGS = 'janimate:last-settings';

export const PRESETS = {
  'mobile-tiny': { quality: 55, effort: 3, max_colors: 96 },
  balanced: { quality: 80, effort: 2, max_colors: null },
  high: { quality: 92, effort: 3, max_colors: null },
  lossless: { quality: 100, effort: 3, max_colors: null },
};
export const DEFAULTS = {
  preset: 'balanced', formats: ['apng', 'webp', 'dotlottie'], quality: 80, fps: 24, loop_count: 1, effort: 2,
  width: null, height: null, scale_pct: null, fit: 'contain', target_kb: null, max_colors: null, dither: 'ordered',
  lottie_image: 'auto', lottie_detail: 0, delta: true, dedupe: true, reverse: false, pingpong: false, flatten: false, background: '#ffffff',
  sizes: '', scale_unit: 'pct', lock_aspect: true, thumb: 'm', frames_view: 'grid', base_density: 1, densities: [], skip_main: false,
};
// Fields that do not change encoding quality, so editing them keeps the chosen preset.
export const NON_PRESET = ['paste', 'lottie_detail', 'limit_size', 'base', 'density', 'preset', 'fmt', 'loop_count', 'fps', 'width', 'height', 'scale', 'scale_unit', 'sizes', 'fit', 'flatten', 'background', 'reverse', 'pingpong'];
// Kept on each card when settings are pasted: how this person looks at frames, not what is exported.
export const VIEW_ONLY = ['thumb', 'frames_view'];
export const EXPORT_KEYS = Object.keys(DEFAULTS).filter((k) => !VIEW_ONLY.includes(k));

/** Longest side of an output; bigger sizes shrink in proportion, as the server does. */
export const MAX_SIDE = 4096;
export const limitSize = (w, h) => { const k = Math.min(1, MAX_SIDE / Math.max(w, h)); return [w, h].map((v) => Math.max(1, Math.round(v * k))); };

/**
 * Extra export sizes as typed → tokens: "0.5, 25%, 2x" are scales, "W90" / "90px wide" a width and "H200" a height
 * in pixels. Invalid parts are dropped. Tokens are kept as text ("0.5", "w90"), so a width stays that width when
 * the main size changes.
 */
export const parseSizes = (txt) => String(txt || '').toLowerCase()
  .replace(/\b(w|h)(?:idth|eight)?\s*[:=]?\s*(\d+)\s*(?:px)?/g, ' $1$2 ')
  .replace(/(^|[\s,])(\d+)\s*(?:px)?\s*(w|h)(?:ide|idth|igh|eight)?\b/g, '$1$3$2 ')
  .split(/[,\s]+/).filter(Boolean).map((t) => {
    if (/^[wh]\d+$/.test(t)) { const v = Number(t.slice(1)); return v >= 1 && v <= MAX_SIDE ? `${t[0]}${v}` : null; }
    if (!/^@?\d*\.?\d+[%x×]?$/.test(t)) return null;
    const v = parseFloat(t.replace('@', '')) / (t.endsWith('%') ? 100 : 1);
    return v > 0 && v <= 4 ? String(+v.toFixed(4)) : null;
  }).filter(Boolean);
/** A size token as a multiplier of the main size; pixel sizes need the frames to be known. */
export const sizeFactor = (t, want) => (t[0] === 'w' ? want && Number(t.slice(1)) / want[0] : t[0] === 'h' ? want && Number(t.slice(1)) / want[1] : Number(t));
export const sizeLabel = (t) => (/^[wh]/.test(t) ? `${t[0].toUpperCase()} ${t.slice(1)} px` : `${t}x`);

/** Move & scale of a card: scale around the centre, x/y as fractions of the output size. */
export const normPlace = (p) => {
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  let r = ((n(p?.rotate, 0) % 360) + 360) % 360; if (r > 180) r -= 360;
  return { scale: Math.min(20, Math.max(0.05, n(p?.scale, 1))), x: Math.min(2, Math.max(-2, n(p?.x, 0))), y: Math.min(2, Math.max(-2, n(p?.y, 0))), rotate: Math.round(r * 10) / 10 };
};
export const isIdentityPlace = (p) => Math.abs(p.scale - 1) < 1e-4 && Math.abs(p.x) < 1e-5 && Math.abs(p.y) < 1e-5 && Math.abs(p.rotate || 0) < 1e-3;

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
    // Loop used to start on; it now starts off. Settings saved before that change start off once too.
    if (!saved.loop_v2) { delete saved.loop_count; saved.loop_v2 = true; }
    return { ...DEFAULTS, ...saved };
  } catch { return { ...DEFAULTS, loop_v2: true }; }
}
export function saveSettings(s) { try { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); } catch { /* private mode */ } }
