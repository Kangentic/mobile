import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { EmptyState, Screen, SegmentedSwitcher, useTheme } from '@/components';
import { loadTranscriptTail } from '@/connection/actions';
import { lastAssistantMessage } from '@/conversation/lastAssistantMessage';
import { useReportedLens } from '@/navigation/screenTracking';
import { findArchivedTaskById, useBoardStore, useGranted } from '@/state/boardStore';
import { useTranscriptStore } from '@/state/transcriptStore';
import { completedModeOptions, completedModeShown, type CompletedMode } from './completed/completedModes';
import { DescriptionPane } from './completed/DescriptionPane';
import { SummaryPane } from './completed/SummaryPane';
import { useCompletedTaskReport } from './completed/useCompletedTaskReport';
import { ConversationTab } from './task/ConversationTab';
import { TaskHeader } from './task/TaskHeader';
import { useTranscriptTail } from './task/useTranscriptTail';

export function CompletedTaskScreen(): React.JSX.Element {
  const { taskId, projectId } = useLocalSearchParams<{ taskId?: string; projectId?: string }>();
  // Select the STORED slice and derive from it. findArchivedTaskById builds a
  // fresh { projectId, task, summary } object per call, so calling it inside
  // the selector hands useSyncExternalStore a new snapshot on every render -
  // "getSnapshot should be cached", then an infinite update loop that takes
  // the screen down on open. The same trap bit CreateTaskScreen's column list.
  const archivedByProjectId = useBoardStore((state) => state.archivedByProjectId);
  const found = useMemo(
    () => (taskId ? findArchivedTaskById({ archivedByProjectId }, taskId) : null),
    [archivedByProjectId, taskId],
  );
  const [chosenMode, setMode] = useState<CompletedMode>('conversation');
  const onModeChange = useCallback((next: CompletedMode) => setMode(next), []);
  // Conversation reads through read-stream and Summary through board-tool-read
  // (protocol 0.33.0). Each dims without its verb, and the screen shows the
  // first segment it may: derived, never written, so a regrant returns there.
  const streamGranted = useGranted('read-stream');
  const reportGranted = useGranted('board-tool-read');
  const grant = useMemo(() => ({ conversation: streamGranted, summary: reportGranted }), [streamGranted, reportGranted]);
  const mode = completedModeShown(chosenMode, grant);
  const modeOptions = useMemo(() => completedModeOptions(grant), [grant]);
  // Which lens a crash report says this screen was on. Up here, above the
  // not-found early return below, because a hook cannot sit after one.
  useReportedLens('/completed-task', mode);
  const theme = useTheme();

  /**
   * The FIRST transcript fetch, which nothing else will do for a completed
   * task.
   *
   * An open session's comes from `openSessionScreen`, and a completed task is
   * deliberately never subscribed: its agent is gone, and read-stream still
   * requires a live session for every action except the transcript window.
   * Sent on EVERY open, not only when `useTranscriptTail` finds no window: a
   * window kept from the running session can be behind, and with no stream no
   * delta would ever say so. Summary reads the agent's last message from the
   * same window, so it is fetched whichever segment is showing.
   */
  const anchorSessionId = found?.summary?.sessionId ?? null;
  useEffect(() => {
    // A transcript window is a read-stream read: not sent without the verb,
    // and sent on a regrant.
    if (anchorSessionId === null || !streamGranted) return;
    // RETAIN BEFORE FETCHING. applyWindow drops any window for a session that
    // is not retained - a memory guard so background sessions cannot pile up
    // transcripts - and retention is normally declared by openSessionScreen,
    // which this screen must never call (that subscribes a stream, and this
    // session's agent is gone). Without this the desktop returns the whole
    // transcript and the store discards it, which looks exactly like a
    // desktop that returned nothing.
    useTranscriptStore.getState().retainSession(anchorSessionId);
    void loadTranscriptTail(anchorSessionId).catch((error: unknown) => {
      if (__DEV__) console.warn('[completed-task] transcript unavailable:', error);
    });
  }, [anchorSessionId, streamGranted]);
  // This screen has no ChatPane, so it asks again itself when that fetch fails.
  useTranscriptTail(anchorSessionId);

  // The stored session slice, not a value derived inside the selector (the
  // same snapshot-caching rule as `archivedByProjectId` above).
  const transcriptSession = useTranscriptStore((state) =>
    anchorSessionId === null ? undefined : state.bySessionId[anchorSessionId],
  );
  const lastMessage = useMemo(
    () => (transcriptSession === undefined ? null : lastAssistantMessage(transcriptSession.entries)),
    [transcriptSession],
  );

  // `found.projectId` is the project's id, which is what the bridge resolves
  // `project` by; the route's own param can be absent. Read on open, whichever
  // segment shows: the desktop's completed view reads the same report on open
  // (its strip sits above its tabs), and waiting for a Summary visit would show
  // the skeleton for the whole read, up to the desktop's 8 s index wait.
  const reportRead = useCompletedTaskReport(found?.projectId ?? null, found?.task.id ?? null);

  if (!found) {
    return (
      <Screen testID="completed-task-screen">
        <TaskHeader taskTitle="Completed task" sessionId={null} displayId={null} />
        <EmptyState
          testID="completed-task-missing"
          title="Task unavailable"
          caption="Open the Board's Done column to load it."
          overseerSize={54}
        />
      </Screen>
    );
  }

  const { task, summary } = found;

  return (
    <Screen testID="completed-task-screen">
      <TaskHeader taskTitle={task.title} sessionId={null} displayId={task.display_id} />

      <View style={styles.body}>
        {mode === 'conversation' ? (
          // The anchor is the summary's sessionId, not task.session_id: the
          // move to Done nulls the task's session while preserving the session
          // RECORDS the transcript is stitched from. With no summary there is
          // no anchor, which means the task never ran an agent.
          summary ? (
            <ConversationTab taskId={task.id} sessionId={summary.sessionId} projectId={projectId ?? null} />
          ) : (
            <EmptyState
              testID="completed-task-no-conversation"
              title="No conversation"
              caption="This task was completed without an agent."
              overseerSize={54}
            />
          )
        ) : mode === 'summary' ? (
          <SummaryPane task={task} summary={summary} read={reportRead} lastMessage={lastMessage} />
        ) : (
          <DescriptionPane description={task.description} />
        )}
      </View>

      <View style={[styles.footer, { paddingHorizontal: theme.spacing.md, paddingBottom: theme.spacing.md }]}>
        <SegmentedSwitcher<CompletedMode>
          testIDPrefix="completed-mode"
          options={modeOptions}
          mode={mode}
          onModeChange={onModeChange}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: {
    flex: 1,
  },
  footer: {
    // Matches the session screen's switcher placement, so the control lands in
    // the same spot whichever kind of task was opened.
    paddingTop: 0,
  },
});
