import React, { useCallback, useEffect, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { ActivityMarkIcon, PressScale, Row, Text, useTheme } from '@/components';
import { fetchEarlierConversations, launchCommandTerminal } from '@/connection/actions';
import { useActivityStore } from '@/state/activityStore';
import {
  selectCommandTerminals,
  selectCommandTerminalsLive,
  selectCommandTerminalsOffered,
  selectEarlierConversationsLive,
  selectEarlierConversationsOffered,
  useBoardStore,
} from '@/state/boardStore';
import { selectEarlierList, useCommandTerminalStore } from '@/state/commandTerminalStore';
import {
  NO_EARLIER_CONVERSATIONS,
  commandTerminalTone,
  projectTerminals,
  terminalsButtonState,
  visibleEarlierConversations,
  type CommandTerminalTone,
} from './terminalDisplay';

const MARK_SIZE = 18;

/**
 * The Board header's Terminals button (design change 1, decision A1): the
 * project's Command Terminals at a glance, beside Settings.
 *
 * - Nothing running and nothing to resume: the desktop's "new terminal" mark
 *   alone. One tap starts a terminal and opens it (change 4), with no sheet in
 *   between.
 * - Nothing running, with Earlier conversations to resume (protocol 0.24.0,
 *   task #160 decision A1): the terminal mark at rest with no count, and a tap
 *   opens the sheet, where New terminal and the Earlier list both are.
 * - Running: the terminal mark and the count, amber when any terminal is idle
 *   or asking, green while all are working. A tap opens the sheet (change 2).
 *
 * It reads the project's Earlier list on mounting, so it knows which of the
 * first two it is before the tap; the desktop's `command-terminals-changed`
 * and every reconnect keep that list current from then on.
 *
 * Hidden unless the desktop offers Terminals (`commandTerminalsOffered`,
 * protocol 0.20.0) to a phone that knows no grant: there a false flag cannot
 * say whether the desktop lacks them or narrowed the phone. A desktop that
 * sends the grant (0.33.0) always has them, so a narrowed phone draws the
 * button dimmed and inert instead.
 */
export function TerminalsButton({ projectId }: { projectId: string }): React.JSX.Element | null {
  const theme = useTheme();
  const router = useRouter();
  const offered = useBoardStore((state) => selectCommandTerminalsOffered(state, projectId));
  // Drawn but dimmed and inert on a phone without `command-terminal` (protocol
  // 0.33.0), so the phone still shows what Kangentic can do.
  const live = useBoardStore((state) => selectCommandTerminalsLive(state, projectId));
  const earlierOffered = useBoardStore((state) => selectEarlierConversationsOffered(state, projectId));
  const earlierLive = useBoardStore((state) => selectEarlierConversationsLive(state, projectId));
  const listed = useBoardStore((state) => selectCommandTerminals(state, projectId));
  const launchesById = useCommandTerminalStore((state) => state.launchesById);
  // The held rows alone, not the list object: a read's loading and ready
  // flips leave the rows' array as it was, so they do not re-render the header.
  const earlierConversations = useCommandTerminalStore((state) => selectEarlierList(state, projectId)?.conversations ?? null);
  const launches = useMemo(() => Object.values(launchesById), [launchesById]);
  const terminals = useMemo(() => projectTerminals(listed, launches, projectId), [listed, launches, projectId]);
  const earlierRows = useMemo(
    () => (earlierOffered ? visibleEarlierConversations(earlierConversations, launches, projectId) : NO_EARLIER_CONVERSATIONS),
    [earlierOffered, earlierConversations, launches, projectId],
  );
  // A joined string rather than an array, so an activity event that changes no
  // terminal's tone does not re-render the header.
  const toneKey = useActivityStore((state) =>
    terminals.map((terminal) => commandTerminalTone(terminal.sessionId !== null ? (state.bySessionId[terminal.sessionId] ?? null) : null)).join(','),
  );
  const tones = useMemo(() => (toneKey.length === 0 ? [] : (toneKey.split(',') as CommandTerminalTone[])), [toneKey]);
  const buttonState = terminalsButtonState(tones, earlierRows.length);

  useEffect(() => {
    if (live && earlierLive) void fetchEarlierConversations(projectId);
  }, [earlierLive, live, projectId]);

  const onPress = useCallback(() => {
    if (buttonState.kind === 'new') {
      const launchId = launchCommandTerminal(projectId);
      router.push({ pathname: '/command-terminal', params: { launchId, projectId } });
      return;
    }
    router.push({ pathname: '/command-terminals', params: { projectId } });
  }, [buttonState.kind, projectId, router]);

  if (!offered) return null;

  const accessibilityLabel =
    buttonState.kind === 'new'
      ? 'New Command Terminal'
      : buttonState.kind === 'earlier'
        ? 'Command Terminals, none running'
        : `Command Terminals, ${buttonState.count} running${buttonState.tone === 'needs-you' ? ', one or more need you' : ''}`;

  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !live }}
      testID="header-terminals-button"
      disabled={!live}
      onPress={onPress}
      style={[
        styles.pill,
        {
          minHeight: theme.minTouchSize,
          minWidth: theme.minTouchSize,
          paddingHorizontal: buttonState.kind === 'running' ? theme.spacing.md : theme.spacing.sm,
          borderRadius: theme.minTouchSize / 2,
          backgroundColor: theme.colors.surfaceRaised,
          borderColor: theme.colors.border,
          opacity: live ? 1 : theme.dimmedOpacity,
        },
      ]}
    >
      {buttonState.kind === 'new' ? (
        <ActivityMarkIcon mark="terminal-new" tone="rest" size={MARK_SIZE} testID="header-terminals-new" />
      ) : buttonState.kind === 'earlier' ? (
        <ActivityMarkIcon mark="terminal-idle" tone="rest" size={MARK_SIZE} testID="header-terminals-earlier" />
      ) : (
        <Row gap="xs" style={styles.content}>
          <ActivityMarkIcon mark="terminal-idle" tone={buttonState.tone} size={MARK_SIZE} testID={`header-terminals-${buttonState.tone}`} />
          <Text variant="bodyStrong" testID="header-terminals-count">
            {buttonState.count}
          </Text>
        </Row>
      )}
    </PressScale>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  content: {
    alignItems: 'center',
  },
});
