import React from 'react';
import {
  Archive,
  ArrowBigUp,
  ArrowBigUpDash,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Ban,
  Bot,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  CircleDot,
  CirclePause,
  CirclePlay,
  Columns3Cog,
  File,
  GitPullRequest,
  History,
  Image,
  ListFilter,
  MessageSquareText,
  Mic,
  Move,
  Paperclip,
  Plus,
  RotateCw,
  Search,
  Send,
  Settings,
  ShieldHalf,
  Shrink,
  SquarePen,
  SquareTerminal,
  Trash,
  User,
  X,
  type LucideIcon,
} from 'lucide-react-native';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from './theme/ThemeProvider';
import { colorForTextRole, type TextColorRole } from './Text';

/** The closed set of glyphs the app actually uses, backed by lucide. */
export type IconName =
  | 'chevron-forward'
  | 'chevron-back'
  | 'chevron-down'
  | 'chevron-up'
  | 'settings'
  | 'radio-button-on'
  | 'radio-button-off'
  | 'shield-half'
  | 'swap-horizontal'
  | 'create'
  | 'archive'
  | 'trash'
  | 'mic'
  | 'add'
  | 'send'
  | 'contract'
  | 'to-latest'
  | 'user'
  | 'agent'
  | 'git-pull-request'
  | 'filter'
  | 'resume'
  | 'pause'
  | 'terminal'
  | 'disable-automations'
  | 'enable-automations'
  | 'history'
  | 'shift'
  | 'shift-locked'
  | 'arrows'
  | 'arrow-left'
  | 'arrow-up'
  | 'arrow-down'
  | 'arrow-right'
  | 'attach'
  | 'photo'
  | 'camera'
  | 'file'
  | 'close'
  | 'retry'
  | 'conversation'
  | 'search';

const ICON_REGISTRY: Record<IconName, LucideIcon> = {
  'chevron-forward': ChevronRight,
  'chevron-back': ChevronLeft,
  'chevron-down': ChevronDown,
  'chevron-up': ChevronUp,
  settings: Settings,
  'radio-button-on': CircleDot,
  'radio-button-off': Circle,
  'shield-half': ShieldHalf,
  'swap-horizontal': ArrowLeftRight,
  create: SquarePen,
  archive: Archive,
  // `Trash`, not the old `Trash2`: lucide 1.41 folded the two glyphs together
  // and kept `Trash2` only as a deprecated alias of the same module.
  trash: Trash,
  mic: Mic,
  add: Plus,
  send: Send,
  contract: Shrink,
  'to-latest': ArrowDownToLine,
  user: User,
  agent: Bot,
  'git-pull-request': GitPullRequest,
  filter: ListFilter,
  resume: CirclePlay,
  // The desktop task header's own pair: CirclePause beside CirclePlay.
  pause: CirclePause,
  // The session switcher's Terminal glyph (SquareTerminal), so "Open terminal"
  // on a terminal's long-press sheet names the lens it opens.
  terminal: SquareTerminal,
  // The desktop card menu's automations switch (TaskContextMenu.tsx): Ban to
  // hold a task, Columns3Cog to release it.
  'disable-automations': Ban,
  'enable-automations': Columns3Cog,
  // The desktop Command Terminal rail's Earlier row glyph (CommandTerminalRail.tsx).
  history: History,
  // The terminal quick keys' Shift (task #169, F2): ArrowBigUp, and the caps
  // lock form with its bar beneath once a double tap holds it on.
  shift: ArrowBigUp,
  'shift-locked': ArrowBigUpDash,
  // The quick keys' arrows key, which swaps in the four arrows (#169, E2),
  // and the four arrows themselves (QuickKeyBar's SendKey says why glyphs).
  arrows: Move,
  'arrow-left': ArrowLeft,
  'arrow-up': ArrowUp,
  'arrow-down': ArrowDown,
  'arrow-right': ArrowRight,
  attach: Paperclip,
  // The paperclip's source sheet rows (task #172, design 3), and a chip's
  // remove and retry (design 2 and 4), as the design draws them.
  photo: Image,
  camera: Camera,
  file: File,
  close: X,
  retry: RotateCw,
  // A finished task's View conversation row, the desktop menu's own glyph.
  conversation: MessageSquareText,
  search: Search,
};

export interface IconProps {
  name: IconName;
  color?: TextColorRole;
  /**
   * A raw theme color that overrides `color`, for the rare glyph outside the
   * semantic role system (e.g. a FAB icon on an accent fill, which needs
   * `theme.colors.onAccent` - the same escape hatch `Button` and
   * `ConnectionBanner` use for onAccent text).
   */
  colorOverride?: string;
  size?: number;
  /** Stroke thickness, matching the direct-lucide call sites' default. */
  strokeWidth?: number;
  /**
   * Fills the glyph's closed shapes (lucide's default is none), for a glyph
   * whose filled form is a state of its own: the quick keys' locked Shift.
   */
  fill?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function Icon({
  name,
  color = 'primary',
  colorOverride,
  size = 20,
  strokeWidth = 2,
  fill,
  testID,
  style,
}: IconProps): React.JSX.Element {
  const theme = useTheme();
  const colorValue = colorOverride ?? colorForTextRole(color, theme.colors);
  const LucideComponent = ICON_REGISTRY[name];
  // `fill` is passed only when set: lucide's Icon (read in its Icon.mjs)
  // spreads the caller's props over the Svg AFTER its own `fill="none"`, so
  // an explicit undefined would replace that default on every outline glyph.
  const fillProps = fill === undefined ? {} : { fill };
  const glyph = <LucideComponent size={size} color={colorValue} strokeWidth={strokeWidth} {...fillProps} style={style} />;
  // lucide forwards `testID` as the web-only `data-testid` prop, which is
  // inert in React Native - passing it straight through leaves a selector
  // neither RNTL nor Maestro can ever match. A wrapping View carries it
  // instead, and only when asked for, so icons without one keep their exact
  // previous layout.
  return testID === undefined ? glyph : <View testID={testID}>{glyph}</View>;
}
