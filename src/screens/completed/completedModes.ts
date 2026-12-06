import { ClipboardList, FileText, MessagesSquare } from 'lucide-react-native';
import type { SegmentOption } from '@/components';

export type CompletedMode = 'conversation' | 'summary' | 'description';

/**
 * A completed task has its own three surfaces, not the session's
 * Terminal, Chat and Changes.
 *
 * Terminal is impossible - the PTY is gone, and the desktop suspends it on the
 * move to Done. Changes is deliberately absent rather than empty: archiving
 * DELETES the worktree, and read-diff falls back to the project checkout when
 * a task has none, so a Changes tab here would render the repository's current
 * state and label it as this task's work. What the task changed is in Summary,
 * read from git on the desktop by its task report.
 *
 * Description is its own segment, as the desktop's completed view gives it a
 * tab, and the usage figures sit at the end of Summary. Three segments is also
 * the most this switcher fits: "Conversation" is 71 pt at 12 pt semibold (93 pt
 * at 130% text) against 112 pt per segment on a 360 pt phone, and four wrap it
 * at large text sizes (task #130's design review).
 */
export const COMPLETED_MODE_OPTIONS: SegmentOption<CompletedMode>[] = [
  { mode: 'conversation', label: 'Conversation', accessibilityLabel: 'Conversation view', Icon: MessagesSquare },
  { mode: 'summary', label: 'Summary', accessibilityLabel: 'Summary view', Icon: ClipboardList },
  { mode: 'description', label: 'Description', accessibilityLabel: 'Description view', Icon: FileText },
];

/** Which of a completed task's segments this phone may read (protocol 0.33.0). Description needs no verb. */
export interface CompletedSegmentGrant {
  conversation: boolean;
  summary: boolean;
}

function completedSegmentGranted(mode: CompletedMode, grant: CompletedSegmentGrant): boolean {
  if (mode === 'conversation') return grant.conversation;
  if (mode === 'summary') return grant.summary;
  return true;
}

/** The switcher's options, each one this phone may not read dimmed; the shared array when every one is live. */
export function completedModeOptions(grant: CompletedSegmentGrant): SegmentOption<CompletedMode>[] {
  if (grant.conversation && grant.summary) return COMPLETED_MODE_OPTIONS;
  return COMPLETED_MODE_OPTIONS.map((option) => ({ ...option, disabled: !completedSegmentGranted(option.mode, grant) }));
}

/** The segment shown: the person's pick when it is live, else the first live one in switcher order (Description always is). */
export function completedModeShown(chosen: CompletedMode, grant: CompletedSegmentGrant): CompletedMode {
  if (completedSegmentGranted(chosen, grant)) return chosen;
  return COMPLETED_MODE_OPTIONS.find((option) => completedSegmentGranted(option.mode, grant))?.mode ?? 'description';
}
