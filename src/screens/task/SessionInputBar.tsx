import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, Text, useTheme } from '@/components';
import { ComposerBar } from '@/components/composer/ComposerBar';
import { QuickKeyBar } from '@/components/terminal/QuickKeyBar';
import { TERMINAL_FILE_NOT_SENT } from '@/attachments/attachmentRules';
import { sessionDraftKey, type SessionAttach } from '@/attachments/attachmentTargets';
import { selectTerminalAttachState, useAttachmentStore } from '@/state/attachmentStore';
import { selectAttachmentsOffered, useBoardStore, useGranted } from '@/state/boardStore';
import { SessionModeToggle, type SessionMode } from './SessionModeToggle';

export interface SessionInputBarProps {
  sessionId: string | null;
  /**
   * The project the session's files go to (task #172): the task's, or the
   * Command Terminal's. Its board says whether the desktop takes files from
   * this phone; null leaves the paperclip dimmed.
   */
  projectId?: string | null;
  /**
   * The session a paused task's Chat composer sends to, when the desktop names
   * one this footer is not bound to (SessionScreen's heldSessionId). It replaces
   * `sessionId` for the composer alone, and is what puts a composer on a footer
   * with no session; the quick keys never read it.
   */
  composerSessionId?: string | null;
  mode: SessionMode;
  onModeChange: (mode: SessionMode) => void;
  chatAttention: boolean;
  /**
   * True while the footer is held on a session that has ended and its
   * successor has not bound (SessionScreen's quiet swap window). The mode row
   * stays exactly as it looked - no dimming, nothing new to read - but takes
   * no touches and leaves the accessibility tree: a key to a dead PTY is
   * silently swallowed and the composer would show an error. The mode pill
   * stays live in every case; it is the way out to Changes.
   */
  suspended?: boolean;
  /**
   * True in the swap window's waiting phase (past the quiet deadline with no
   * successor bound): the footer is the switcher alone, in every mode. Keys
   * and messages have nowhere to go, and the switcher is what keeps the
   * transcript and the diff one tap away from the wait, and the way back
   * from them.
   */
  switcherOnly?: boolean;
  /**
   * True while the terminal lens shows the Resume panel (a paused session):
   * the quick keys go, since there is no live session to type into. Chat's
   * composer and the switcher are unaffected.
   */
  quickKeysHidden?: boolean;
  /**
   * A one-line notice above everything else in the footer: a failed Resume's
   * line ("Session could not be resumed."), which the terminal lens shows in
   * its Resume panel and every other lens would otherwise not show at all.
   * Muted caption, as the desktop draws that line (TaskDetailBody.tsx's
   * `text-xs text-fg-muted`), and as the Resume panel does. Null draws nothing.
   *
   * The Terminal lens also uses the line itself, in danger, for a file that did
   * not reach the agent ("File not sent", task #172 design 4): that lens shows
   * no chip, so the line is the only place the failure can be read.
   */
  notice?: string | null;
  /**
   * True while nothing typed may reach the session: a Command Terminal before
   * the desktop has classified its agent (protocol 0.20.0, see TerminalPane's
   * `inputEnabled`), and one whose start failed. The quick keys and the
   * composer stay in place but take no touches and leave the accessibility
   * tree, exactly as `suspended` holds them; `dimmed` also fades them, for a
   * row that will not come back (the failed start the design draws greyed).
   */
  inputLocked?: boolean;
  dimmed?: boolean;
}

/**
 * The session's ONE mode-aware footer, anchored by the surface switcher as
 * the LAST row in every mode - toggling never moves it. Above it sits one
 * mode row: the quick keys in terminal, the composer (which owns chat's send,
 * dictation and paperclip) in chat, nothing in changes. Since task #172 (G2)
 * the two rows are NOT the same height: Chat's composer is two rows, the field
 * over its buttons, so a Terminal-to-Chat switch grows the footer and the pane
 * above it gives way. The Terminal lens's fit does not follow Chat's shorter
 * box: TerminalPane ignores a layout taken while its lens is not showing,
 * once the Terminal lens has a height of its own. Typing in terminal happens
 * directly in the terminal (tap it to raise the keyboard).
 *
 * With no session (a first start before its agent exists, or a paused task
 * the desktop names no session for) the footer is the switcher alone, as in
 * the swap window's waiting phase: there is nothing to type into, but the
 * task's diff and its Resume panel are a lens away, and a screen that opened
 * on a remembered Chat lens (which reads "No active session" there) has no
 * other way back to them. A paused task the desktop does name a session for
 * keeps its Chat composer, live on that session whether or not this screen was
 * ever bound to it (protocol 0.26.0 holds the message for the task's next
 * agent, and 0.27.0 names the session; `composerSessionId`).
 */
export function SessionInputBar({
  sessionId,
  projectId = null,
  composerSessionId = null,
  mode,
  onModeChange,
  chatAttention,
  suspended = false,
  switcherOnly = false,
  quickKeysHidden = false,
  notice = null,
  inputLocked = false,
  dimmed = false,
}: SessionInputBarProps): React.JSX.Element {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // The one control a narrowed phone does not see dimmed (design A's
  // exception, protocol 0.33.0): without Messages, Chat's footer is the
  // switcher alone, and the transcript above it reads as before.
  const messagesGranted = useGranted('send-user-message');
  const modeRowShown =
    mode !== 'changes' && !switcherOnly && !(mode === 'terminal' && quickKeysHidden) && !(mode === 'chat' && !messagesGranted);
  const modeRowInert = suspended || inputLocked;
  const modeRowSessionId = mode === 'chat' ? (composerSessionId ?? sessionId) : sessionId;
  // The paperclip (task #172): live where the desktop takes files, dimmed
  // otherwise. A paused task's held composer dims it too: files go only to a
  // session that is running, and a held message waits for the next agent.
  const attachmentsOffered = useBoardStore((state) => selectAttachmentsOffered(state, projectId));
  const quickKeyAttach: SessionAttach = { projectId, available: attachmentsOffered && projectId !== null };
  const composerAttach: SessionAttach = { ...quickKeyAttach, available: quickKeyAttach.available && composerSessionId === null };
  const terminalAttachState = useAttachmentStore((state) =>
    selectTerminalAttachState(state, sessionId === null ? null : sessionDraftKey(sessionId)),
  );
  const fileNotSent = mode === 'terminal' && terminalAttachState === 'failed';
  const footerNotice = fileNotSent ? TERMINAL_FILE_NOT_SENT : notice;
  return (
    <Stack
      gap="sm"
      testID="session-input-bar"
      style={{
        backgroundColor: theme.colors.surface,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border,
        paddingHorizontal: theme.spacing.sm,
        paddingTop: theme.spacing.xs,
        // The session screen has no tab bar beneath: the footer owns the
        // gesture-nav inset so the segment labels never sit under the
        // pill - but only the clearance actually needed, or the full inset
        // reads as a dead band under the labels.
        paddingBottom: Math.max(theme.spacing.xs, insets.bottom - theme.spacing.sm),
      }}
    >
      {footerNotice !== null ? (
        <Text
          variant="caption"
          color={fileNotSent ? 'danger' : 'muted'}
          style={{ paddingHorizontal: theme.spacing.xs }}
          testID="session-footer-notice"
        >
          {footerNotice}
        </Text>
      ) : null}
      {/* Rendered only when a mode row exists: an empty wrapper would add a
          `gap` slot above the pill in changes mode, and past the end of the
          session the pill is the whole footer. */}
      {modeRowSessionId !== null && modeRowShown ? (
        <View
          testID="session-input-row"
          pointerEvents={modeRowInert ? 'none' : 'auto'}
          accessibilityElementsHidden={modeRowInert}
          importantForAccessibility={modeRowInert ? 'no-hide-descendants' : 'auto'}
          style={dimmed ? { opacity: theme.dimmedOpacity } : undefined}
        >
          {mode === 'terminal' ? <QuickKeyBar sessionId={modeRowSessionId} attach={quickKeyAttach} /> : null}
          {mode === 'chat' ? <ComposerBar sessionId={modeRowSessionId} attach={composerAttach} /> : null}
        </View>
      ) : null}
      <SessionModeToggle mode={mode} onModeChange={onModeChange} chatAttention={chatAttention} />
    </Stack>
  );
}
