import React from 'react';
import { Palette, Sparkles, Type, X } from 'lucide-react';
import { DECK_BACKGROUNDS, DECK_FONTS, DECK_THEMES } from './appearance.js';

export default function AppearancePopover({ appearance, onChange, onClose }) {
  return (
    <div className="pd-appearance-backdrop" onClick={onClose}>
      <section
        className="pd-appearance-popover"
        role="dialog"
        aria-modal="false"
        aria-label="Theme, font, and background settings"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="pd-appearance-head">
          <div>
            <span className="phone-editor-eyebrow">APPEARANCE</span>
            <h3>Studio look & motion</h3>
          </div>
          <button type="button" className="pd-icon-btn" onClick={onClose} aria-label="Close appearance settings">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="pd-appearance-group">
          <div className="pd-appearance-label">
            <Palette className="h-3.5 w-3.5" />
            <span>Theme</span>
          </div>
          <div className="pd-theme-grid" role="radiogroup" aria-label="Color theme">
            {DECK_THEMES.map((theme) => {
              const active = appearance.theme === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`pd-theme-chip${active ? ' is-active' : ''}`}
                  onClick={() => onChange({ ...appearance, theme: theme.id })}
                  title={theme.description}
                >
                  <span
                    className="pd-theme-swatch"
                    style={{ background: `linear-gradient(135deg, ${theme.swatch}, ${theme.secondary})` }}
                  />
                  <span>{theme.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pd-appearance-group">
          <div className="pd-appearance-label">
            <Type className="h-3.5 w-3.5" />
            <span>Font pairing</span>
          </div>
          <div className="pd-font-grid" role="radiogroup" aria-label="Font pairing">
            {DECK_FONTS.map((font) => {
              const active = appearance.font === font.id;
              return (
                <button
                  key={font.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`pd-font-chip${active ? ' is-active' : ''}`}
                  onClick={() => onChange({ ...appearance, font: font.id })}
                >
                  <strong style={{ fontFamily: font.fontCss }}>{font.sample}</strong>
                  <span>{font.label}</span>
                  <small>{font.description}</small>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pd-appearance-group">
          <div className="pd-appearance-label">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Background animation</span>
          </div>
          <div className="pd-bg-grid" role="radiogroup" aria-label="Background animation">
            {DECK_BACKGROUNDS.map((bg) => {
              const active = appearance.bg === bg.id;
              return (
                <button
                  key={bg.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`pd-bg-chip${active ? ' is-active' : ''}`}
                  onClick={() => onChange({ ...appearance, bg: bg.id })}
                  title={bg.description}
                >
                  <span>{bg.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
