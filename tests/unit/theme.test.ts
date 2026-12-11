import { describe, expect, it } from 'vitest';
import { detectThemeKind, themePalette } from '../../webview/src/theme';

function mockBody(...classes: string[]) {
  const set = new Set(classes);
  return { classList: { contains: (value: string) => set.has(value) } as DOMTokenList };
}

function relativeLuminance(hex: string): number {
  const value = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

describe('webview theme detection and semantic contrast', () => {
  it('detects VS Code dark, light, and high-contrast body classes with host fallback', () => {
    expect(detectThemeKind(mockBody())).toBe('dark');
    expect(detectThemeKind(mockBody(), 'light')).toBe('light');
    expect(detectThemeKind(mockBody('vscode-dark'), 'light')).toBe('dark');
    expect(detectThemeKind(mockBody('vscode-light'))).toBe('light');
    expect(detectThemeKind(mockBody('vscode-high-contrast'))).toBe('hc-dark');
    expect(detectThemeKind(mockBody('vscode-high-contrast', 'vscode-high-contrast-light'))).toBe('hc-light');
  });

  it('switches React Flow colorMode and export theme for light themes', () => {
    expect(themePalette('dark')).toMatchObject({ colorMode: 'dark', exportTheme: 'dark' });
    expect(themePalette('light')).toMatchObject({ colorMode: 'light', exportTheme: 'light' });
    expect(themePalette('hc-dark')).toMatchObject({ colorMode: 'dark', exportTheme: 'dark' });
    expect(themePalette('hc-light')).toMatchObject({ colorMode: 'light', exportTheme: 'light' });
  });

  it('keeps accent and pointer colors at WCAG AA contrast (>= 4.5:1) against theme surfaces', () => {
    const dark = themePalette('dark');
    expect(contrastRatio(dark.accent, '#1a202a')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.pointer, '#1a202a')).toBeGreaterThanOrEqual(4.5);

    const light = themePalette('light');
    expect(contrastRatio(light.accent, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.accent, '#f3f3f3')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.pointer, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.pointer, '#f3f3f3')).toBeGreaterThanOrEqual(4.5);

    const hcLight = themePalette('hc-light');
    expect(contrastRatio(hcLight.accent, '#ffffff')).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(hcLight.pointer, '#ffffff')).toBeGreaterThanOrEqual(7);
  });
});
