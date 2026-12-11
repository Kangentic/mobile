/**
 * GENERATED FILE. Do not hand-edit. Regenerate with: node scripts/syncBranding.mjs
 * Source: the @kangentic/branding package (assets change there, never here).
 * This file carries brand asset data, the one sanctioned exception to the
 * "hex values live only in src/components/theme/tokens.ts" rule.
 */

/**
 * The activity status marks as typed shape data, parsed from
 * @kangentic/branding/assets/activity/*.svg and its activity.json contract.
 * Structured elements rather than inlined XML, because the working mark
 * MOVES: the spin animates a transform matrix on a group around its ring,
 * and an animated prop needs a real addressable node, which an SvgXml blob
 * cannot give.
 *
 * Every mark is currentColor, so the consumer supplies the tone and no hex
 * appears here. Dashes are the manifest's USER-UNIT form, never the
 * pathLength ratio: react-native-svg does not honour pathLength, and a "75"
 * dash covers the 56-unit agent ring entirely, so the motion disappears.
 * pathLength is dropped by construction - this module emits typed
 * attributes rather than passing SVG through.
 */

export type ActivityMarkName = 'agent-idle' | 'agent-working' | 'agent-question' | 'agent-approval' | 'agent-stopped' | 'agent-paused' | 'terminal-idle' | 'terminal-new' | 'control-stop-idle' | 'control-stop-working';

/** How a mark renders when the OS asks for reduced motion. */
export type ActivityRestRendering = 'static' | 'keep-dash' | 'drop-dash';

/**
 * Set on a shape inside the group a motion turns (the `kng-spin` group in the
 * source SVG). A renderer moves exactly these and holds the rest still, which
 * is what keeps the stop control's square from spinning with its ring.
 */
export interface ActivityShapeMotion {
  moving?: true;
}

export interface ActivityRectShape extends ActivityShapeMotion {
  kind: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
  /** Drawn as a solid fill in the mark's colour rather than an outline (the stop control's square). */
  filled?: true;
}

export interface ActivityCircleShape extends ActivityShapeMotion {
  kind: 'circle';
  cx: number;
  cy: number;
  r: number;
  /** The user-unit stroke dash, present only on the outline that animates. */
  dash?: readonly [number, number];
}

export interface ActivityPathShape extends ActivityShapeMotion {
  kind: 'path';
  d: string;
}

export type ActivityShape = ActivityRectShape | ActivityCircleShape | ActivityPathShape;

export interface ActivityMarchMotion {
  durationMs: number;
  /** One full dash cycle in user units: how far the offset travels per pass. */
  periodUserUnits: number;
}

/**
 * One full turn per period. There is no distance to carry the way the march
 * has one: a rotation travels 360 degrees whatever the outline measures.
 */
export interface ActivitySpinMotion {
  durationMs: number;
}

export interface ActivityMark {
  shapes: readonly ActivityShape[];
  /** Present only on a marching mark. Mutually exclusive with `spin`. */
  march?: ActivityMarchMotion;
  /** Present only on a spinning mark. Mutually exclusive with `march`. */
  spin?: ActivitySpinMotion;
  restRendering: ActivityRestRendering;
  /** Below this rendered size, draw a dot instead of the mark. */
  minPx: number;
}

export const ACTIVITY_VIEW_BOX = '0 0 24 24';
export const ACTIVITY_STROKE_WIDTH = 2;
export const ACTIVITY_STROKE_LINECAP = 'round';
export const ACTIVITY_STROKE_LINEJOIN = 'round';

export const activityMarks: Record<ActivityMarkName, ActivityMark> = {
  'agent-idle': {
    shapes: [
      { kind: 'rect', x: 3, y: 4, width: 18, height: 16, rx: 2 },
      { kind: 'path', d: 'M3 7 L12 12.1566 L21 7' },
    ],
    restRendering: 'static',
    minPx: 12,
  },
  'agent-working': {
    shapes: [
      { kind: 'circle', cx: 12, cy: 12, r: 9, dash: [42.4115, 14.1372], moving: true },
    ],
    spin: { durationMs: 1400 },
    restRendering: 'keep-dash',
    minPx: 12,
  },
  'agent-question': {
    shapes: [
      { kind: 'path', d: 'M5 3 H19 A2 2 0 0 1 21 5 V15 A2 2 0 0 1 19 17 H11 L8 21 V17 H5 A2 2 0 0 1 3 15 V5 A2 2 0 0 1 5 3 Z' },
    ],
    restRendering: 'static',
    minPx: 12,
  },
  'agent-approval': {
    shapes: [
      { kind: 'path', d: 'M3 6 A1 1 0 0 1 4 5 A12.1667 12.1667 0 0 0 12 2 A12.1667 12.1667 0 0 0 20 5 A1 1 0 0 1 21 6 V11 A11.2222 11.2222 0 0 1 12 22 A11.2222 11.2222 0 0 1 3 11 Z' },
      { kind: 'path', d: 'M11 2.7846 V11 M9.4 3.736 V11 M7.8 4.3914 V11 M6.2 4.7994 V11 M4.6 4.9852 V11 M3 11 H11 M13 13 V21.7497 M14.6 13 V21.1333 M16.2 13 V20.2029 M17.8 13 V18.8474 M19.4 13 V16.775 M13 13 H20.8203' },
    ],
    restRendering: 'static',
    minPx: 12,
  },
  'agent-stopped': {
    shapes: [
      { kind: 'path', d: 'M3 21 V3 H21 L17 8 L21 13 H3' },
    ],
    restRendering: 'static',
    minPx: 12,
  },
  'agent-paused': {
    shapes: [
      { kind: 'circle', cx: 12, cy: 12, r: 9 },
      { kind: 'rect', x: 7.5, y: 7.5, width: 3, height: 9, rx: 1.5, filled: true },
      { kind: 'rect', x: 13.5, y: 7.5, width: 3, height: 9, rx: 1.5, filled: true },
    ],
    restRendering: 'static',
    minPx: 12,
  },
  'terminal-idle': {
    shapes: [
      { kind: 'rect', x: 3, y: 3, width: 18, height: 18, rx: 3 },
      { kind: 'path', d: 'M7.5 9.5 L10.5 12 L7.5 14.5' },
      { kind: 'path', d: 'M12.5 14.5 H16.5' },
    ],
    restRendering: 'static',
    minPx: 12,
  },
  'terminal-new': {
    shapes: [
      { kind: 'rect', x: 3, y: 3, width: 18, height: 18, rx: 3 },
      { kind: 'path', d: 'M12 8.5 V15.5' },
      { kind: 'path', d: 'M8.5 12 H15.5' },
    ],
    restRendering: 'static',
    minPx: 12,
  },
  'control-stop-idle': {
    shapes: [
      { kind: 'circle', cx: 12, cy: 12, r: 10 },
      { kind: 'rect', x: 7.2, y: 7.2, width: 9.6, height: 9.6, rx: 2.4, filled: true },
    ],
    restRendering: 'static',
    minPx: 16,
  },
  'control-stop-working': {
    shapes: [
      { kind: 'circle', cx: 12, cy: 12, r: 10, dash: [47.1239, 15.708], moving: true },
      { kind: 'rect', x: 7.2, y: 7.2, width: 9.6, height: 9.6, rx: 2.4, filled: true },
    ],
    spin: { durationMs: 1400 },
    restRendering: 'keep-dash',
    minPx: 16,
  },
};
