// Loaded in <head> as a classic script so a saved theme applies before first paint; app.js wires the controls.
(() => {
  const KEY = 'inktrail.reading';
  const THEMES = {
    paper: ['Paper', '#262820', '#f5f1e7'],
    night: ['Night', '#f3f0e8', '#141414'],
    midnight: ['Midnight blue', '#e5e7eb', '#111827'],
    slate: ['Slate', '#d9dde3', '#2a2f36'],
    forest: ['Forest', '#dde7d8', '#18231d'],
    parchment: ['Parchment', '#efe3c4', '#2b241b'],
    sepia: ['Sepia', '#4b3a28', '#efe2c6'],
    contrast: ['High contrast', '#ffffff', '#000000']
  };
  const OPTIONS = {
    view: [['reading', 'Reading'], ['compare', 'Compare with source']],
    textSize: [['16px', 'Small'], ['18px', 'Medium'], ['20px', 'Comfort'], ['22px', 'Large'], ['24px', 'Extra large'], ['28px', 'Huge'], ['32px', 'Largest']],
    lineWidth: [['640px', 'Narrow'], ['704px', 'Comfortable'], ['780px', 'Balanced'], ['860px', 'Wide'], ['940px', 'Extra wide']],
    lineHeight: [['1.5', 'Tight'], ['1.65', 'Normal'], ['1.72', 'Comfortable'], ['1.85', 'Relaxed'], ['2', 'Wide']],
    font: [['serif', 'Serif'], ['sans', 'Sans serif']],
    theme: [['system', 'Match system'], ...Object.entries(THEMES).map(([value, [label]]) => [value, label]), ['custom', 'Custom']]
  };
  const FONTS = { serif: 'Georgia, "Times New Roman", serif', sans: 'system-ui, sans-serif' };
  const DEFAULTS = { view: 'reading', textSize: '18px', lineWidth: '704px', lineHeight: '1.65', font: 'serif', theme: 'paper', text: '#262820', background: '#f5f1e7' };
  const HEX = /^#[0-9a-f]{6}$/i;
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

  function load() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { /* unreadable settings fall back to defaults */ }
    const settings = { ...DEFAULTS };
    for (const [name, choices] of Object.entries(OPTIONS)) {
      if (choices.some(([value]) => value === saved[name])) settings[name] = saved[name];
    }
    for (const name of ['text', 'background']) if (HEX.test(saved[name] ?? '')) settings[name] = saved[name];
    return settings;
  }

  function save(settings) {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode: settings last for this page only */ }
  }

  function colors(settings) {
    const theme = settings.theme === 'system' ? (systemDark.matches ? 'night' : 'paper') : settings.theme;
    if (theme === 'custom') return { theme, text: settings.text, background: settings.background };
    const [, text, background] = THEMES[theme];
    return { theme, text, background };
  }

  function luminance(hex) {
    const [r, g, b] = hex.slice(1).match(/.{2}/g).map((channel) => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  }

  function apply(settings) {
    const root = document.documentElement;
    const { theme, text, background } = colors(settings);
    root.dataset.theme = theme;
    root.dataset.view = settings.view;
    root.dataset.tone = luminance(background) > 0.42 ? 'light' : 'dark';
    root.style.setProperty('--ink', text);
    root.style.setProperty('--paper', background);
    root.style.setProperty('--reader-size', settings.textSize);
    root.style.setProperty('--reader-measure', settings.lineWidth);
    root.style.setProperty('--reader-leading', settings.lineHeight);
    root.style.setProperty('--reader-font', FONTS[settings.font]);
  }

  window.inkTrailReading = { DEFAULTS, OPTIONS, load, save, apply, colors, systemDark };
  apply(load());
})();
