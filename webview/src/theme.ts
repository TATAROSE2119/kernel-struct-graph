import { useEffect, useState } from 'react';
import type { ThemeKind } from '../../shared/types';
import { onThemeChanged } from './bridge';

export type { ThemeKind };
export type ExportTheme = 'dark' | 'light';

export interface ExportColors {
  canvas: string;
  grid: string;
  cardFill: string;
  raised: string;
  cardBorder: string;
  rootBorder: string;
  rowDivider: string;
  paddingFill: string;
  paddingStripe: string;
  title: string;
  heading: string;
  text: string;
  detail: string;
  muted: string;
  footer: string;
  accent: string;
  accentBg: string;
  accentBorder: string;
  pointer: string;
  fnPointer: string;
  array: string;
  embedded: string;
  embeddedBg: string;
  embeddedGuide: string;
  paddingText: string;
  warningBg: string;
  stripScalar: string;
  stripPointer: string;
  stripEmbedded: string;
  stripFnPointer: string;
  shadow: string;
  shadowOpacity: number;
}

export interface ThemePalette {
  kind: ThemeKind;
  colorMode: 'dark' | 'light';
  exportTheme: ExportTheme;
  accent: string;
  pointer: string;
  minimapNode: string;
  exportColors: ExportColors;
}

export const defaultExportPalettes: Record<ExportTheme, ExportColors> = {
  dark: {
    canvas: '#12171e',
    grid: '#2b3441',
    cardFill: '#1a202a',
    raised: '#202733',
    cardBorder: '#323c4b',
    rootBorder: '#54c5b4',
    rowDivider: '#323c4b',
    paddingFill: '#282522',
    paddingStripe: '#6b5e43',
    title: '#d7dfeb',
    heading: '#54c5b4',
    text: '#d7dfeb',
    detail: '#95a3b6',
    muted: '#95a3b6',
    footer: '#8e9bae',
    accent: '#54c5b4',
    accentBg: '#1d2d30',
    accentBorder: '#316260',
    pointer: '#a59ae8',
    fnPointer: '#e0b96e',
    array: '#7fb8da',
    embedded: '#54c5b4',
    embeddedBg: '#1c262f',
    embeddedGuide: '#54c5b4',
    paddingText: '#e0be74',
    warningBg: '#2e2b24',
    stripScalar: '#567b94',
    stripPointer: '#6e6a9c',
    stripEmbedded: '#3b837c',
    stripFnPointer: '#927c4f',
    shadow: '#000000',
    shadowOpacity: 0.28,
  },
  light: {
    canvas: '#f6f8fa',
    grid: '#d3dbe6',
    cardFill: '#ffffff',
    raised: '#edf1f6',
    cardBorder: '#cfd7e3',
    rootBorder: '#0f7266',
    rowDivider: '#dfe5ee',
    paddingFill: '#f9f1e2',
    paddingStripe: '#c7ab7c',
    title: '#1b2430',
    heading: '#0f7266',
    text: '#1b2430',
    detail: '#526071',
    muted: '#526071',
    footer: '#5c6b7c',
    accent: '#0f7266',
    accentBg: '#e6f2f0',
    accentBorder: '#97c7c0',
    pointer: '#5b4bc4',
    fnPointer: '#9a6209',
    array: '#1b6fa8',
    embedded: '#0f7266',
    embeddedBg: '#f1f7f6',
    embeddedGuide: '#0f7266',
    paddingText: '#945b04',
    warningBg: '#f6efe2',
    stripScalar: '#5693be',
    stripPointer: '#867ad3',
    stripEmbedded: '#4d968d',
    stripFnPointer: '#b58a47',
    shadow: '#0f172a',
    shadowOpacity: 0.1,
  },
};

const palettes: Record<ThemeKind, ThemePalette> = {
  dark: {
    kind: 'dark',
    colorMode: 'dark',
    exportTheme: 'dark',
    accent: '#54c5b4',
    pointer: '#a59ae8',
    minimapNode: '#7772a3',
    exportColors: defaultExportPalettes.dark,
  },
  light: {
    kind: 'light',
    colorMode: 'light',
    exportTheme: 'light',
    accent: '#0f7266',
    pointer: '#5b4bc4',
    minimapNode: '#6a5cc9',
    exportColors: defaultExportPalettes.light,
  },
  'hc-dark': {
    kind: 'hc-dark',
    colorMode: 'dark',
    exportTheme: 'dark',
    accent: '#76f4dc',
    pointer: '#c4bcff',
    minimapNode: '#9b91f2',
    exportColors: defaultExportPalettes.dark,
  },
  'hc-light': {
    kind: 'hc-light',
    colorMode: 'light',
    exportTheme: 'light',
    accent: '#0a5c52',
    pointer: '#3f2fa8',
    minimapNode: '#4e3ec2',
    exportColors: defaultExportPalettes.light,
  },
};

const previewThemeClasses: Record<ThemeKind, string[]> = {
  dark: ['vscode-dark'],
  light: ['vscode-light'],
  'hc-dark': ['vscode-high-contrast'],
  'hc-light': ['vscode-high-contrast', 'vscode-high-contrast-light'],
};

/** Apply a `?theme=light|dark|hc-light|hc-dark` class only in standalone browser preview. */
export function applyPreviewTheme(doc: Document = document, win: Window = window): void {
  if (typeof win.acquireVsCodeApi === 'function') return;
  const param = new URLSearchParams(win.location.search).get('theme');
  if (!param || !(param in previewThemeClasses)) return;
  const classes = previewThemeClasses[param as ThemeKind];
  doc.body.classList.remove('vscode-dark', 'vscode-light', 'vscode-high-contrast', 'vscode-high-contrast-light');
  doc.body.classList.add(...classes);
}

export function detectThemeKind(
  body: Pick<HTMLElement, 'classList'> | null | undefined = typeof document !== 'undefined' ? document.body : undefined,
  fallback: ThemeKind = 'dark',
): ThemeKind {
  if (!body) return fallback;
  const classes = body.classList;
  if (classes.contains('vscode-high-contrast-light')) return 'hc-light';
  if (classes.contains('vscode-high-contrast')) return 'hc-dark';
  if (classes.contains('vscode-light')) return 'light';
  if (classes.contains('vscode-dark')) return 'dark';
  return fallback;
}

export function themePalette(kind: ThemeKind): ThemePalette {
  return palettes[kind];
}

export function resolveLiveThemePalette(
  kind: ThemeKind,
  body: HTMLElement | null | undefined = typeof document !== 'undefined' ? document.body : undefined,
): ThemePalette {
  const base = palettes[kind];
  if (!body || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return base;
  const bodyStyle = window.getComputedStyle(body);
  if (!bodyStyle.getPropertyValue('--accent').trim()) return base;

  const probe = body.ownerDocument.createElement('span');
  probe.style.position = 'fixed';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  body.appendChild(probe);

  const resolve = (expr: string, fallback: string): string => {
    probe.style.color = '';
    probe.style.color = expr;
    if (!probe.style.color) return fallback;
    const computed = window.getComputedStyle(probe).color;
    return computed && computed !== 'rgba(0, 0, 0, 0)' ? computed : fallback;
  };

  try {
    const exp = base.exportColors;
    const accent = resolve('var(--accent)', base.accent);
    const embedded = resolve('var(--embedded)', exp.embedded);
    const pointer = resolve('var(--pointer)', base.pointer);
    const fnPointer = resolve('var(--fn-pointer)', exp.fnPointer);
    const array = resolve('var(--array)', exp.array);
    const minimapNode = resolve('color-mix(in srgb, var(--pointer) 82%, var(--panel))', base.minimapNode);
    const canvas = resolve('var(--canvas)', exp.canvas);
    const grid = resolve('var(--grid)', exp.grid);
    const cardFill = resolve('var(--panel)', exp.cardFill);
    const raised = resolve('var(--raised)', exp.raised);
    const cardBorder = resolve('var(--border)', exp.cardBorder);
    const text = resolve('var(--text)', exp.text);
    const muted = resolve('var(--muted)', exp.muted);
    const warning = resolve('var(--warning)', exp.paddingText);
    const accentBg = resolve('color-mix(in srgb, var(--accent) var(--badge-bg-alpha), var(--panel))', exp.accentBg);
    const accentBorder = resolve('color-mix(in srgb, var(--accent) var(--badge-border-alpha), var(--panel))', exp.accentBorder);
    const warningBg = resolve('color-mix(in srgb, var(--warning) var(--badge-bg-alpha), var(--panel))', exp.warningBg);
    const embeddedBg = resolve('color-mix(in srgb, var(--embedded) var(--embedded-tint), var(--panel))', exp.embeddedBg);
    const paddingFill = resolve('color-mix(in srgb, var(--warning) var(--padding-row-alpha), var(--panel))', exp.paddingFill);
    const paddingStripe = resolve('color-mix(in srgb, var(--warning) var(--padding-strip-alpha), var(--canvas))', exp.paddingStripe);
    const stripScalar = resolve('color-mix(in srgb, var(--array) var(--strip-alpha), var(--canvas))', exp.stripScalar);
    const stripPointer = resolve('color-mix(in srgb, var(--pointer) var(--strip-alpha), var(--canvas))', exp.stripPointer);
    const stripEmbedded = resolve('color-mix(in srgb, var(--embedded) var(--strip-alpha), var(--canvas))', exp.stripEmbedded);
    const stripFnPointer = resolve('color-mix(in srgb, var(--fn-pointer) var(--strip-alpha), var(--canvas))', exp.stripFnPointer);
    return {
      ...base,
      accent,
      pointer,
      minimapNode,
      exportColors: {
        canvas,
        grid,
        cardFill,
        raised,
        cardBorder,
        rootBorder: accent,
        rowDivider: cardBorder,
        paddingFill,
        paddingStripe,
        title: text,
        heading: accent,
        text,
        detail: muted,
        muted,
        footer: muted,
        accent,
        accentBg,
        accentBorder,
        pointer,
        fnPointer,
        array,
        embedded,
        embeddedBg,
        embeddedGuide: embedded,
        paddingText: warning,
        warningBg,
        stripScalar,
        stripPointer,
        stripEmbedded,
        stripFnPointer,
        shadow: exp.shadow,
        shadowOpacity: exp.shadowOpacity,
      },
    };
  } finally {
    probe.remove();
  }
}

function samePalette(a: ThemePalette, b: ThemePalette): boolean {
  return a.kind === b.kind
    && a.colorMode === b.colorMode
    && a.accent === b.accent
    && a.pointer === b.pointer
    && a.minimapNode === b.minimapNode
    && a.exportColors.canvas === b.exportColors.canvas
    && a.exportColors.cardFill === b.exportColors.cardFill
    && a.exportColors.cardBorder === b.exportColors.cardBorder
    && a.exportColors.embedded === b.exportColors.embedded
    && a.exportColors.fnPointer === b.exportColors.fnPointer
    && a.exportColors.array === b.exportColors.array
    && a.exportColors.paddingText === b.exportColors.paddingText;
}

export function useThemePalette(): ThemePalette {
  const [palette, setPalette] = useState<ThemePalette>(() => resolveLiveThemePalette(detectThemeKind()));

  useEffect(() => {
    let hostTheme: ThemeKind | undefined;
    let managedBodyClasses = false;
    let frame = 0;

    const sync = () => {
      const kind = detectThemeKind(document.body, hostTheme ?? 'dark');
      const next = resolveLiveThemePalette(kind, document.body);
      setPalette((current) => samePalette(current, next) ? current : next);
    };

    const scheduleSync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };

    sync();

    const unsubscribeHost = onThemeChanged((theme) => {
      hostTheme = theme;
      const body = document.body;
      if (body) {
        const hasHostClasses = body.classList.contains('vscode-light')
          || body.classList.contains('vscode-dark')
          || body.classList.contains('vscode-high-contrast');
        if (!hasHostClasses || managedBodyClasses) {
          body.classList.remove('vscode-dark', 'vscode-light', 'vscode-high-contrast', 'vscode-high-contrast-light');
          body.classList.add(...previewThemeClasses[theme]);
          managedBodyClasses = true;
        }
      }
      scheduleSync();
    });

    let bodyObserver: MutationObserver | undefined;
    let rootObserver: MutationObserver | undefined;
    if (typeof MutationObserver !== 'undefined') {
      if (document.body) {
        bodyObserver = new MutationObserver(scheduleSync);
        bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-kind', 'style'] });
      }
      if (document.documentElement) {
        rootObserver = new MutationObserver(scheduleSync);
        rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
      }
    }

    return () => {
      cancelAnimationFrame(frame);
      unsubscribeHost();
      bodyObserver?.disconnect();
      rootObserver?.disconnect();
    };
  }, []);

  return palette;
}
