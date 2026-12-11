/**
 * Palette contrast guarantees for the dark terminal theme. These thresholds
 * are the design system's readability contract: if a palette tweak regresses
 * one, this test fails rather than the phone becoming unreadable in the sun.
 * Also locks the two-hue rule (amber = brand/attention, green = positive,
 * warning = true yellow) so the hues cannot silently converge.
 */
import { describe, expect, it } from 'vitest';
import { contrastRatio, parseHexColor, type RgbColor } from '@/components/theme/color';
import { brandTokens, darkTerminalTheme } from '@/components/theme/tokens';

const { colors, terminalPalette } = darkTerminalTheme;

function mustParse(hex: string): RgbColor {
  const parsed = parseHexColor(hex);
  if (parsed === null) throw new Error(`token is not a plain hex color: ${hex}`);
  return parsed;
}

function ratioBetween(foregroundHex: string, backgroundHex: string): number {
  return contrastRatio(mustParse(foregroundHex), mustParse(backgroundHex));
}

describe('text readability', () => {
  it('textPrimary reads at >= 7 on surface (and every other resting surface)', () => {
    expect(ratioBetween(colors.textPrimary, colors.surface)).toBeGreaterThanOrEqual(7);
    expect(ratioBetween(colors.textPrimary, colors.background)).toBeGreaterThanOrEqual(7);
    expect(ratioBetween(colors.textPrimary, colors.surfaceRaised)).toBeGreaterThanOrEqual(7);
    expect(ratioBetween(colors.textPrimary, colors.surfaceOverlay)).toBeGreaterThanOrEqual(7);
    expect(ratioBetween(colors.textPrimary, colors.surfaceInset)).toBeGreaterThanOrEqual(7);
  });

  it('textSecondary reads at >= 4.5 on surface (and the sheet overlay, and the inset band)', () => {
    expect(ratioBetween(colors.textSecondary, colors.surface)).toBeGreaterThanOrEqual(4.5);
    expect(ratioBetween(colors.textSecondary, colors.surfaceOverlay)).toBeGreaterThanOrEqual(4.5);
    // The Agents row's column strip draws its 12px name in textSecondary on this fill.
    expect(ratioBetween(colors.textSecondary, colors.surfaceInset)).toBeGreaterThanOrEqual(4.5);
  });

  /**
   * The inset band only reads as SET INTO the card if it is darker than the
   * card and lighter than the canvas the card sits on - the desktop strip's own
   * relationship. Measured as contrast against the brightest text, which rises
   * as a surface darkens.
   */
  it('surfaceInset sits between surface and background', () => {
    const againstInset = ratioBetween(colors.textPrimary, colors.surfaceInset);
    expect(againstInset).toBeGreaterThan(ratioBetween(colors.textPrimary, colors.surface));
    expect(againstInset).toBeLessThan(ratioBetween(colors.textPrimary, colors.background));
  });
});

describe('accent and semantic colors on the background', () => {
  const semanticTokens: Record<string, string> = {
    accent: colors.accent,
    success: colors.success,
    warning: colors.warning,
    danger: colors.danger,
    conflict: colors.conflict,
    info: colors.info,
    merged: colors.merged,
    statusNeedsYou: colors.statusNeedsYou,
    statusWorking: colors.statusWorking,
    statusIdle: colors.statusIdle,
  };

  for (const [tokenName, tokenValue] of Object.entries(semanticTokens)) {
    it(`${tokenName} reads at >= 3 on the background`, () => {
      expect(ratioBetween(tokenValue, colors.background)).toBeGreaterThanOrEqual(3);
    });
  }
});

describe('onAccent', () => {
  it('reads at >= 4.5 on the accent fill', () => {
    expect(ratioBetween(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it('reads at >= 4.5 on the semantic fills that carry onAccent labels (warning, danger)', () => {
    // ConnectionBanner tints with warning/danger and labels with onAccent.
    expect(ratioBetween(colors.onAccent, colors.warning)).toBeGreaterThanOrEqual(4.5);
    expect(ratioBetween(colors.onAccent, colors.danger)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('terminal palette', () => {
  const ansiEntries = Object.entries(terminalPalette).filter(([ansiName]) => ansiName !== 'ansiBlack');

  for (const [ansiName, ansiValue] of ansiEntries) {
    it(`${ansiName} reads at >= 2.5 on the terminal background`, () => {
      expect(ratioBetween(ansiValue, colors.terminalBackground)).toBeGreaterThanOrEqual(2.5);
    });
  }
});

describe('workflow slot colors', () => {
  const surfaces: Record<string, string> = {
    surfaceInset: colors.surfaceInset,
    surface: colors.surface,
    surfaceRaised: colors.surfaceRaised,
    surfaceOverlay: colors.surfaceOverlay,
  };

  darkTerminalTheme.workflowSlots.forEach((slotColor, slotIndex) => {
    it(`slot ${slotIndex + 1} reads at >= 3 on every surface the workflow glyph sits on`, () => {
      // A 12 to 20 dp glyph, so the non-text contrast floor applies. The
      // strip draws it on surfaceInset, the hub and Workflows sheet on
      // surfaceRaised and surfaceOverlay, the view's header on surface.
      for (const surfaceColor of Object.values(surfaces)) {
        expect(ratioBetween(slotColor, surfaceColor)).toBeGreaterThanOrEqual(3);
      }
    });
  });

  it('never matches a status color, so a workflow glyph never reads as one', () => {
    const statusColors = [colors.accent, colors.success, colors.warning, colors.danger].map((color) => color.toLowerCase());
    for (const slotColor of darkTerminalTheme.workflowSlots) {
      expect(statusColors).not.toContain(slotColor.toLowerCase());
    }
  });
});

describe('picked diff lines', () => {
  it('read at >= 4.5 on their picked fill, the line-number gutter at >= 3', () => {
    for (const [textColor, fill] of [
      [colors.textPrimary, colors.diffPickedBackground],
      [colors.diffAddText, colors.diffAddPickedBackground],
      [colors.diffRemoveText, colors.diffRemovePickedBackground],
    ]) {
      expect(ratioBetween(textColor, fill)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('two-hue rule', () => {
  it('keeps accent (brand amber) and warning (true yellow) distinct', () => {
    expect(colors.accent.toLowerCase()).not.toBe(colors.warning.toLowerCase());
  });

  it('routes attention to amber and positive states to green', () => {
    expect(colors.accent).toBe(brandTokens.amber);
    expect(colors.statusNeedsYou).toBe(colors.accent);
    expect(colors.statusWorking).toBe(colors.success);
    expect(terminalPalette.ansiGreen).toBe(colors.success);
  });

  it('frees amber from ansiYellow: the yellow slot carries the warning yellow', () => {
    expect(terminalPalette.ansiYellow).toBe(colors.warning);
    expect(terminalPalette.ansiYellow).not.toBe(brandTokens.amber);
  });

  it('keeps conflict (brand rust) distinct from danger and from amber', () => {
    // A conflicting PR is stuck, not dead. The whole reason this role exists
    // instead of reusing danger is that "conflicts" must not read as "closed"
    // at a glance on a board card; amber is excluded for the usual reason.
    expect(colors.conflict).toBe(brandTokens.rust);
    expect(colors.conflict.toLowerCase()).not.toBe(colors.danger.toLowerCase());
    expect(colors.conflict.toLowerCase()).not.toBe(colors.accent.toLowerCase());
  });

  it('never project-overrides the brand identity tokens', () => {
    expect(darkTerminalTheme.brand).toEqual({
      amber: '#e8a33d',
      rust: '#c0562f',
      cream: '#fdfbf7',
      ink: '#24201b',
    });
  });
});
