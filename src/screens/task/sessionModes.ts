import { GitCompareArrows, MessagesSquare, SquareTerminal } from 'lucide-react-native';
import type { SegmentOption } from '@/components';

export type SessionMode = 'terminal' | 'chat' | 'changes';

/**
 * The three surfaces of one session, in display order.
 *
 * Deliberately only the surfaces. Move used to ride along here as a fourth
 * entry, which made a command look like a place you could be; it now lives on
 * the header's current-column chip (tap = the move sheet, long-press = the
 * actions hub).
 */
export const SESSION_MODE_OPTIONS: SegmentOption<SessionMode>[] = [
  { mode: 'terminal', label: 'Terminal', accessibilityLabel: 'Terminal view', Icon: SquareTerminal },
  { mode: 'chat', label: 'Chat', accessibilityLabel: 'Chat view', Icon: MessagesSquare },
  { mode: 'changes', label: 'Changes', accessibilityLabel: 'Changes view', Icon: GitCompareArrows },
];

/** Which surfaces this phone may show (protocol 0.33.0's grant): Terminal and Chat read the stream, Changes reads the diff. */
export interface SessionSurfaceGrant {
  stream: boolean;
  diff: boolean;
}

/** Whether a surface is one this phone may show. */
export function sessionModeGranted(mode: SessionMode, grant: SessionSurfaceGrant): boolean {
  return mode === 'changes' ? grant.diff : grant.stream;
}

/** The switcher's options with the surfaces this phone may not show dimmed. The shared array when every one is granted. */
export function sessionModeOptions(grant: SessionSurfaceGrant): SegmentOption<SessionMode>[] {
  if (grant.stream && grant.diff) return SESSION_MODE_OPTIONS;
  return SESSION_MODE_OPTIONS.map((option) => ({ ...option, disabled: !sessionModeGranted(option.mode, grant) }));
}

/**
 * The surface a session shows when `mode` is one this phone may not show: the
 * other kind if it may show that (Changes for Terminal and Chat, Terminal for
 * Changes). With neither granted it stays where it is, and the pane says
 * Agent output is off instead.
 */
export function grantedSessionMode(mode: SessionMode, grant: SessionSurfaceGrant): SessionMode {
  if (sessionModeGranted(mode, grant)) return mode;
  if (mode === 'changes') return grant.stream ? 'terminal' : mode;
  return grant.diff ? 'changes' : mode;
}
