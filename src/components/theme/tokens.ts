import { mixHex } from './color';

/**
 * Design tokens for the dark, terminal-native brand theme ("Warm Craft").
 *
 * This module is the ONLY place in the app allowed to carry hardcoded hex
 * values (generated asset data under src/brand/ is the one other exception).
 * It stays pure data with no react-native import so vitest can assert the
 * palette's contrast guarantees (tests/unit/tokensContrast.test.ts).
 *
 * TWO-HUE RULE (load-bearing, tested):
 * - Amber is the brand and the attention hue: `accent`, `statusNeedsYou`.
 * - Green is the terminal-native positive hue: `statusWorking`, `success`,
 *   diff adds, `ansiGreen`.
 * - `warning` is a true yellow (also `ansiYellow`) so amber never has to mean
 *   both "brand" and "caution" at once. Never point a warning role back at
 *   amber or a positive role at amber/yellow.
 */

export interface ColorTokens {
  background: string;
  surface: string;
  surfaceRaised: string;
  /**
   * One shade BELOW `surface`: a band set into a card rather than raised off
   * it. The Agents row's column strip is the consumer, and the value mirrors
   * the desktop's own strip (kangentic #732: the layer below the card at 30%
   * over the card), so the two read as the same object.
   */
  surfaceInset: string;
  /** Sheets and modal surfaces: the highest elevation step, above surfaceRaised. */
  surfaceOverlay: string;
  border: string;
  backdrop: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentMuted: string;
  /** Barely-there accent wash for selected rows and subtle emphasis fills. */
  accentSubtle: string;
  /** Text/glyph color guaranteed readable on an accent (or semantic) fill. */
  onAccent: string;
  statusNeedsYou: string;
  statusWorking: string;
  statusIdle: string;
  success: string;
  warning: string;
  danger: string;
  dangerMuted: string;
  /**
   * Merge conflicts, and anything else that is stuck rather than failed. The
   * brand rust, promoted to a semantic role so it can sit beside `danger`
   * without reading as it: a conflicting PR is still open and still landable,
   * a closed one is not. Deliberately NOT amber, which the two-hue rule keeps
   * for the brand and for attention.
   */
  conflict: string;
  /** Neutral informational tint (hints, callouts) distinct from all status hues. */
  info: string;
  /** A merged pull request, the desktop's own purple: done, and neither a pass nor a status. */
  merged: string;
  diffAddBackground: string;
  diffAddText: string;
  diffRemoveBackground: string;
  diffRemoveText: string;
  /** A diff line picked for a comment, per what it sits on: the amber tint over the line's own fill. */
  diffPickedBackground: string;
  diffAddPickedBackground: string;
  diffRemovePickedBackground: string;
  codeBackground: string;
  terminalBackground: string;
}

/**
 * The 16 standard ANSI colors, tuned to the dark terminal theme. Consumed by
 * terminal-style renderers (and later an xterm.js theme object) so escape-coded
 * output matches the rest of the design system.
 */
export interface TerminalPalette {
  ansiBlack: string;
  ansiRed: string;
  ansiGreen: string;
  ansiYellow: string;
  ansiBlue: string;
  ansiMagenta: string;
  ansiCyan: string;
  ansiWhite: string;
  ansiBrightBlack: string;
  ansiBrightRed: string;
  ansiBrightGreen: string;
  ansiBrightYellow: string;
  ansiBrightBlue: string;
  ansiBrightMagenta: string;
  ansiBrightCyan: string;
  ansiBrightWhite: string;
}

/**
 * The six categorical colors a workflow's glyph wears, in slot order (slot 1 is
 * index 0): the desktop's dark-theme `--kng-chart-1..6`, copied as they are so
 * a workflow is the same color on both screens. The phone has no light theme,
 * so the desktop's light values are not needed.
 *
 * Used on the workflow glyph and nowhere else. Slots 2 to 4 sit near the green
 * and amber this file reserves for "working" and "needs you" (the two-hue rule
 * above), which is safe only because they never color a status.
 */
export type WorkflowSlotPalette = readonly [string, string, string, string, string, string];

/**
 * The fixed brand identity colors from @kangentic/branding ("Warm Craft"
 * generation). These are NEVER project-overridden: the per-project accent
 * overlay (projectAccent.ts) replaces only the accent family in ColorTokens
 * and leans on these as its guardrail anchors (step toward cream, ink for
 * on-accent text).
 */
export interface BrandTokens {
  amber: string;
  rust: string;
  cream: string;
  ink: string;
}

/** A cubic bezier easing curve as pure data: (x1, y1, x2, y2) control points. */
export interface MotionEasingBezier {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Motion timings as pure data (milliseconds and curve control points), so the
 * motion module (reanimated presets, skeletons) shares one timing vocabulary
 * and vitest can import it without react-native. The Overseer mascot's own
 * timings are not here: they are generated output from the shared branding
 * package's motion manifest (src/brand/overseerFrames.generated.ts), so they
 * cannot drift from the assets they animate.
 */
export interface MotionTokens {
  durations: {
    instant: number;
    fast: number;
    base: number;
    slow: number;
  };
  easing: {
    /** General-purpose ease for on-screen movement. */
    standard: MotionEasingBezier;
    /** Entering elements: fast start, gentle settle. */
    decelerate: MotionEasingBezier;
    /** Exiting elements: gentle start, fast leave. */
    accelerate: MotionEasingBezier;
  };
  /** Pressed-state scale for touchables (PressScale wraps Card/Button/IconButton later). */
  pressedScale: number;
  /**
   * The loading placeholder's pulse. `holdAfterMs` bounds it: a skeleton that
   * has been on screen that long stops pulsing and rests at the mid opacity,
   * still reading as "loading". A load normally lands in a second or two, but
   * a stalled one does not, and a tween draws a whole window frame per vsync
   * for as long as it runs (measured 2026-09-18 on the release build: a board
   * stranded on its skeleton drew 60 frames a second for the ninety seconds
   * the stall lasted, read off the emulator's per-second frame stats). The
   * bound is the same shape as the swap veil's quiet deadline.
   */
  skeletonPulse: {
    durationMs: number;
    opacityMin: number;
    opacityMax: number;
    holdAfterMs: number;
  };
  /**
   * The session screen's swap veil: a scrim over the last terminal frame that
   * breathes while a session swap is in flight. Slower than the skeleton (a
   * transition, not a loading placeholder) and never far from opaque, so the
   * dead frame under it can be seen to still be there but never read as live.
   */
  swapVeilPulse: {
    durationMs: number;
    opacityMin: number;
    opacityMax: number;
  };
  /**
   * The wait cursor: one cell-sized block blinking at the empty terminal's
   * origin once the swap veil has cleared the pane, the terminal's own idiom
   * for waiting with nothing to show. A BLINK, not a breath: a two-state
   * toggle committed on a JS interval, never a tween, because a tween draws a
   * whole window frame per vsync however small the view that changed.
   * Measured on the release build (emulator, 2026-09-18): a breathing cursor
   * drew 57 frames a second at 24-28% of a core, the same cost the
   * full-screen scrim breath had, while the same veil held still drew
   * nothing at 1.5-4%. The scrim itself holds static there
   * for the same reason, and because its breath over the empty grid moves
   * each channel by less than one unit (the two backgrounds are three units
   * apart). `intervalMs` is a half-period, lit for one and dim for the next,
   * xterm.js's own cursor cadence; the dim state stays faintly visible so the
   * grid's origin never vanishes.
   */
  waitCursorBlink: {
    intervalMs: number;
    opacityMin: number;
    opacityMax: number;
  };
  /**
   * The terminal pane's own wait, from opening a session until the desktop's
   * first frame paints: the same cursor as `waitCursorBlink`, on the same
   * timing. Unlike the swap veil's, this blink is BOUNDED, as `skeletonPulse`
   * is: past `holdAfterMs` the cursor holds still, because a loop must stop
   * even when what it waits for never comes (motion-conventions.md). Longer
   * than the pane's own blank recovery (two attempts, five seconds apart),
   * so a wait that recovery can still end keeps blinking through it.
   */
  terminalWaitCursor: {
    holdAfterMs: number;
  };
  /**
   * The Agents feed's section-landing pulse: a row that just changed section
   * tints with the accent and fades, so the eye can track the move. A one-shot
   * fade, mounted only for its own window and unmounted on a JS timer
   * (`durationMs + unmountMarginMs`) rather than trusted to its last frame:
   * see src/screens/home/SectionLandingPulse.tsx for the stuck-tint report
   * that requires it.
   */
  sectionPulse: {
    /** A row that mounts this long after its section change no longer pulses. */
    windowMs: number;
    opacityMax: number;
    /** The fade from `opacityMax` to 0, on the `accelerate` curve: the tint is leaving while the user watches. */
    durationMs: number;
    /**
     * Added to the fade for the unmount timer. Covers the gap between the JS
     * mount and the UI runtime starting the fade, so a healthy fade has reached
     * 0 before the cut. A JS timer only ever fires late, never early.
     */
    unmountMarginMs: number;
  };
  /**
   * The task card footer's spinner (preparing, starting, resuming): one full
   * turn, linear. The desktop card's own value - its footer spins lucide's
   * Loader2 with Tailwind's `animate-spin`, a 1s linear turn. A queued card
   * draws a still clock instead, as the desktop's does.
   *
   * Two departures from the desktop's, both in StatusSpinner: it respects
   * reduced motion, and `holdAfterMs` BOUNDS it, as `skeletonPulse` is bounded.
   * An agent that never reports a model reads "Starting agent..." for as long
   * as it runs, so an unbounded turn would keep the app drawing frames for the
   * whole wait
   * (motion-conventions.md: a loop must stop even when what it waits for never
   * comes). Past the bound the glyph holds still. Longer than the two waits
   * that are already bounded at 20 s (a respawn's step, and a Resume once the
   * desktop accepts it), so neither normally freezes mid-wait; a Resume whose
   * accept is slow can still outlast it.
   */
  statusSpinner: {
    turnMs: number;
    holdAfterMs: number;
  };
}

export interface TypographyToken {
  fontSize: number;
  lineHeight: number;
  fontWeight: '400' | '500' | '600' | '700';
}

export interface TypographyTokens {
  body: TypographyToken;
  bodyStrong: TypographyToken;
  caption: TypographyToken;
  title: TypographyToken;
  display: TypographyToken;
  heading: TypographyToken;
}

export interface SpacingTokens {
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
  xxl: number;
}

export interface RadiusTokens {
  sm: number;
  md: number;
  lg: number;
  /** Stadium/pill shape: fully rounded ends regardless of element height. */
  full: number;
}

export interface Theme {
  colors: ColorTokens;
  terminalPalette: TerminalPalette;
  workflowSlots: WorkflowSlotPalette;
  brand: BrandTokens;
  motion: MotionTokens;
  typography: TypographyTokens;
  spacing: SpacingTokens;
  radii: RadiusTokens;
  minTouchSize: number;
  /**
   * A control that is there but not usable now, and not waiting on anything
   * the person can do here: the paperclip on a desktop that takes no files,
   * and every control a narrowed phone was not granted (protocol 0.33.0). It
   * stays in place so the phone still shows what Kangentic can do. Below a
   * disabled button's 0.5, which waits on input.
   */
  dimmedOpacity: number;
  fontFamilyMono: string;
}

export const brandTokens: BrandTokens = {
  amber: '#e8a33d',
  rust: '#c0562f',
  cream: '#fdfbf7',
  ink: '#24201b',
};

export const motionTokens: MotionTokens = {
  durations: {
    instant: 80,
    fast: 140,
    base: 220,
    slow: 320,
  },
  easing: {
    standard: { x1: 0.2, y1: 0, x2: 0, y2: 1 },
    decelerate: { x1: 0, y1: 0, x2: 0.2, y2: 1 },
    accelerate: { x1: 0.3, y1: 0, x2: 1, y2: 1 },
  },
  pressedScale: 0.97,
  skeletonPulse: {
    durationMs: 1200,
    opacityMin: 0.4,
    opacityMax: 0.8,
    // Well past any load that is going to land (a full board reads in under
    // five seconds on the hosted relay; the capability timeout is ten).
    holdAfterMs: 10_000,
  },
  waitCursorBlink: {
    intervalMs: 600,
    opacityMin: 0.15,
    opacityMax: 1,
  },
  terminalWaitCursor: {
    holdAfterMs: 30_000,
  },
  // Design values, tuned by eye on a release build rather than measured: the
  // max is the switching overlay's own scrim opacity, the min keeps the frame
  // underneath dimmed enough never to read as live output.
  swapVeilPulse: {
    durationMs: 1600,
    opacityMin: 0.8,
    opacityMax: 0.92,
  },
  // Window, strength and fade duration carried over unchanged from the values
  // the pulse shipped with (a subtle tint). The fade's accelerate curve (it
  // used Reanimated's default before) and the margin are new with the
  // JS-timer unmount.
  sectionPulse: {
    windowMs: 3000,
    opacityMax: 0.16,
    durationMs: 700,
    unmountMarginMs: 300,
  },
  statusSpinner: {
    turnMs: 1000,
    holdAfterMs: 30_000,
  },
};

/** Warm near-black canvas; every neutral below tints toward the brand ink, not gray. */
const BACKGROUND = '#0f0d0a';

/** The card surface; named because `surfaceInset` is derived from it. */
const SURFACE = '#16120d';

/** What a diff line sits on, named because a picked line's fill is mixed from each. */
const CODE_BACKGROUND = '#13100b';
const DIFF_ADD_BACKGROUND = '#10291b';
const DIFF_REMOVE_BACKGROUND = '#301518';

/**
 * Body text floors at 14, dense/caption text floors at 12, and nothing goes
 * below 11 without an explicit UI-conventions exception (.claude/rules/ui-conventions.md).
 *
 * The accent family's muted/subtle steps derive from the same background mix
 * the per-project accent overlay uses (projectAccent.ts, 55% and 85% toward
 * the background), so applying the brand amber as a project accent reproduces
 * this exact base family.
 */
export const darkTerminalTheme: Theme = {
  colors: {
    background: BACKGROUND,
    surface: SURFACE,
    surfaceRaised: '#1d1812',
    surfaceInset: mixHex(SURFACE, BACKGROUND, 0.3),
    surfaceOverlay: '#262019',
    border: '#332b21',
    backdrop: 'rgba(0, 0, 0, 0.6)',
    textPrimary: '#f0e9dd',
    textSecondary: '#b5a892',
    textMuted: '#7b7263',
    accent: brandTokens.amber,
    accentMuted: mixHex(brandTokens.amber, BACKGROUND, 0.55),
    accentSubtle: mixHex(brandTokens.amber, BACKGROUND, 0.85),
    onAccent: brandTokens.ink,
    statusNeedsYou: brandTokens.amber,
    statusWorking: '#3ddc84',
    statusIdle: '#7b7263',
    success: '#3ddc84',
    warning: '#d9b83f',
    danger: '#e05d5d',
    /** Danger's tinted fill, mixed the same way accentMuted is, for destructive controls that need a findable surface rather than only red lettering. */
    dangerMuted: mixHex('#e05d5d', BACKGROUND, 0.75),
    conflict: brandTokens.rust,
    info: '#5da9e0',
    merged: '#c084fc',
    // Diff tints are solid dark blends (not alpha overlays) so mono 12px text
    // keeps full contrast regardless of what the row sits on.
    diffAddBackground: DIFF_ADD_BACKGROUND,
    diffAddText: '#7ee2a8',
    diffRemoveBackground: DIFF_REMOVE_BACKGROUND,
    diffRemoveText: '#f09a9a',
    diffPickedBackground: mixHex(brandTokens.amber, CODE_BACKGROUND, 0.84),
    diffAddPickedBackground: mixHex(brandTokens.amber, DIFF_ADD_BACKGROUND, 0.84),
    diffRemovePickedBackground: mixHex(brandTokens.amber, DIFF_REMOVE_BACKGROUND, 0.84),
    codeBackground: CODE_BACKGROUND,
    terminalBackground: '#0c0a07',
  },
  terminalPalette: {
    ansiBlack: '#16120d',
    ansiRed: '#e05d5d',
    ansiGreen: '#3ddc84',
    ansiYellow: '#d9b83f',
    ansiBlue: '#5da9e0',
    ansiMagenta: '#c792ea',
    ansiCyan: '#56c8d8',
    ansiWhite: '#d8cfbf',
    ansiBrightBlack: '#7b7263',
    ansiBrightRed: '#f08a8a',
    ansiBrightGreen: '#7ee2a8',
    ansiBrightYellow: '#ecd47c',
    ansiBrightBlue: '#8cc4ec',
    ansiBrightMagenta: '#dcb8f2',
    ansiBrightCyan: '#8adbe6',
    ansiBrightWhite: '#f0e9dd',
  },
  workflowSlots: ['#3987e5', '#199e70', '#c98500', '#008300', '#9085e9', '#e66767'],
  brand: brandTokens,
  motion: motionTokens,
  typography: {
    body: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
    bodyStrong: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
    caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
    title: { fontSize: 18, lineHeight: 24, fontWeight: '600' },
    heading: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
    // For a value the screen exists to display - today the pairing SAS, which
    // the user compares digit by digit against another screen. `heading` sat
    // 4px and one weight above `title`, which is not a hierarchy: the code and
    // its instruction line read as equals.
    display: { fontSize: 40, lineHeight: 48, fontWeight: '700' },
  },
  spacing: {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
    xxl: 32,
  },
  radii: {
    sm: 4,
    md: 8,
    lg: 12,
    full: 999,
  },
  minTouchSize: 44,
  dimmedOpacity: 0.4,
  fontFamilyMono: 'monospace',
};
