export const APPEARANCE_STORAGE_KEY = 'pulsedeck-appearance-v1';

export const DECK_THEMES = [
  { id: 'dusk', label: 'Dusk', swatch: '#a98bcf', secondary: '#70579a', description: 'Charcoal & dusty purple' },
  { id: 'midnight', label: 'Midnight', swatch: '#5ea8ff', secondary: '#3b4fd6', description: 'Deep slate & electric sky' },
  { id: 'ember', label: 'Ember', swatch: '#f08c54', secondary: '#b83c57', description: 'Obsidian & warm amber' },
  { id: 'emerald', label: 'Emerald', swatch: '#48c78e', secondary: '#1f8a9c', description: 'Forest dark & crisp mint' },
  { id: 'mono', label: 'Carbon', swatch: '#d6d6e4', secondary: '#6c6f82', description: 'Pure matte monochrome' },
];

export const DECK_FONTS = [
  { id: 'studio', label: 'Studio', sample: 'Aa', fontCss: '"Inter", system-ui, sans-serif', description: 'Inter + Doto' },
  { id: 'pixel', label: 'Hardware', sample: 'PD', fontCss: '"Space Grotesk", system-ui, sans-serif', description: 'Space Grotesk + Silkscreen' },
  { id: 'mono', label: 'Terminal', sample: '>_', fontCss: '"JetBrains Mono", monospace', description: 'JetBrains Mono' },
  { id: 'editorial', label: 'Editorial', sample: 'Ag', fontCss: '"Syne", "Plus Jakarta Sans", sans-serif', description: 'Syne + Jakarta Sans' },
];

export const DECK_BACKGROUNDS = [
  { id: 'aurora', label: 'Aurora', description: 'Drifting ambient orbs' },
  { id: 'grid', label: 'Pulse Grid', description: 'Sweeping dot matrix' },
  { id: 'waves', label: 'Orbits', description: 'Rotating conic glow' },
  { id: 'calm', label: 'Still', description: 'Static quiet canvas' },
];

export const DEFAULT_APPEARANCE = {
  theme: 'dusk',
  font: 'studio',
  bg: 'aurora',
};

const VALID_THEMES = new Set(DECK_THEMES.map((item) => item.id));
const VALID_FONTS = new Set(DECK_FONTS.map((item) => item.id));
const VALID_BGS = new Set(DECK_BACKGROUNDS.map((item) => item.id));

export function normalizeAppearance(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    theme: VALID_THEMES.has(value.theme) ? value.theme : DEFAULT_APPEARANCE.theme,
    font: VALID_FONTS.has(value.font) ? value.font : DEFAULT_APPEARANCE.font,
    bg: VALID_BGS.has(value.bg) ? value.bg : DEFAULT_APPEARANCE.bg,
  };
}

export function loadAppearance() {
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    return raw ? normalizeAppearance(JSON.parse(raw)) : { ...DEFAULT_APPEARANCE };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function saveAppearance(next) {
  const clean = normalizeAppearance(next);
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota or private-mode errors
  }
  return clean;
}
