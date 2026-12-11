import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Stack as RouterStack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { FlashList } from '@shopify/flash-list';
import type { ReadDiffScope } from '@kangentic/protocol';
import { MonoText, Screen, Skeleton, Stack, Text, useTheme } from '@/components';
import { DiffCommentBar } from '@/components/diff/DiffCommentBar';
import { DiffLineCell } from '@/components/diff/DiffLineCell';
import { buildDiffCommentMessage, movePickEnd, pickAt, pickTitle, type DiffPick } from '@/diff/diffComment';
import { buildUnifiedDiffLines, maxLineLength, type DiffLine } from '@/diff/diffLines';
import { selectTaskRow, useBoardStore } from '@/state/boardStore';
import { diffKeyFor, useDiffStore } from '@/state/diffStore';
import { fetchDiffFileContent } from '@/connection/actions';
import { pausedComposerSessionId } from './task/sessionResolution';

const DIFF_CONTEXT_LINES = 3;
/** Approximate monospace advance width at the 12px caption size, for horizontal-scroll sizing. */
const MONO_CHARACTER_WIDTH_PX = 7.2;
/** Two line-number gutter columns (34px each) plus their padding. */
const LINE_NUMBER_GUTTER_TOTAL_WIDTH_PX = 76;
/**
 * Varying widths (percent of the pane) for the loading skeleton's mono lines,
 * shaped like a code diff rather than uniform bars. Fixed, not random, so the
 * loading state never shimmers differently between visits.
 */
const LOADING_SKELETON_LINE_WIDTHS = ['92%', '68%', '80%', '44%', '74%', '58%', '86%', '38%', '70%', '62%', '50%', '78%'] as const;
/** Skeleton bar height matching the 12px mono diff line. */
const LOADING_SKELETON_LINE_HEIGHT = 12;

function isReadDiffScope(value: string | undefined): value is ReadDiffScope {
  return value === 'working' || value === 'staged' || value === 'branch';
}

/**
 * The per-file unified diff: fetched once on mount into the diff store,
 * computed with jsdiff, rendered as a FlashList of DiffLineCell rows inside a
 * horizontal ScrollView sized to the longest line (lines never wrap).
 *
 * On a task with an agent to tell, a tap picks a line and the comment bar
 * sends the agent the picked lines with what was written about them (task
 * #180 item 20, the desktop's Changes comment). The project folder's diff has
 * no task, and so no agent.
 */
export function FileDiffScreen(): React.JSX.Element {
  const theme = useTheme();
  const params = useLocalSearchParams<{ taskId?: string; target?: string; projectId: string; path: string; scope: string }>();
  // A task's file, or the project folder's (a Command Terminal's Changes) when
  // the route says `target: 'project'`. Never inferred from a missing taskId:
  // a task route that lost its id must fail, not show the main checkout's
  // changes as the task's.
  const taskId = params.taskId !== undefined && params.taskId.length > 0 ? params.taskId : null;
  const projectFolder = taskId === null && params.target === 'project';
  const targetKnown = taskId !== null || projectFolder;
  const projectId = params.projectId ?? '';
  const filePath = params.path ?? '';
  const scope: ReadDiffScope = isReadDiffScope(params.scope) ? params.scope : 'working';
  const { width: windowWidth } = useWindowDimensions();
  const [fetchFailed, setFetchFailed] = useState(false);

  useEffect(() => {
    if (!targetKnown || projectId.length === 0 || filePath.length === 0) return;
    fetchDiffFileContent({ taskId, projectId, filePath, scope }).catch(() => setFetchFailed(true));
  }, [targetKnown, taskId, projectId, filePath, scope]);

  // Read only for a known target: an unknown one would key as the project
  // folder and could show a Command Terminal's cached diff under this route.
  const diffKey = diffKeyFor({ taskId, projectId });
  const content = useDiffStore((state) => (targetKnown ? (state.byKey[diffKey]?.contentByPath[filePath] ?? null) : null));

  const lines = useMemo<DiffLine[]>(
    () => (content === null ? [] : buildUnifiedDiffLines(content.original, content.modified, { context: DIFF_CONTEXT_LINES })),
    [content],
  );

  const taskRow = useBoardStore((state) => selectTaskRow(state, taskId));
  // The agent's session, or the one a paused task's messages are held for, as
  // Chat's composer sends to. Null through a session swap, and for a task
  // with no agent at all.
  const agentSessionId =
    taskRow === null
      ? null
      : (taskRow.session_id ??
        pausedComposerSessionId({
          row: taskRow,
          pausedSessionId: taskRow.paused_session_id ?? null,
          currentSessionId: taskRow.session_id,
        }));
  const canPick = agentSessionId !== null;

  // Held with the rows it was taken from: their indices mean nothing on others.
  const [picked, setPicked] = useState<{ lines: DiffLine[]; pick: DiffPick } | null>(null);
  const pick = picked !== null && picked.lines === lines ? picked.pick : null;
  const onPickLine = useCallback(
    (index: number) =>
      setPicked((previous) => {
        const nextPick = pickAt(lines, previous !== null && previous.lines === lines ? previous.pick : null, index);
        return nextPick === null ? null : { lines, pick: nextPick };
      }),
    [lines],
  );
  const pickMovedUp = pick === null ? null : movePickEnd(lines, pick, -1);
  const pickMovedDown = pick === null ? null : movePickEnd(lines, pick, 1);

  const renderLine = useCallback(
    ({ item, index, extraData }: { item: DiffLine; index: number; extraData?: DiffPick | null }) => (
      <DiffLineCell
        line={item}
        testID={`file-diff-line-${index}`}
        picked={extraData !== null && extraData !== undefined && index >= extraData.start && index <= extraData.end}
        onPress={canPick && item.kind !== 'hunk-header' ? () => onPickLine(index) : undefined}
      />
    ),
    [canPick, onPickLine],
  );

  const headerHeight = useHeaderHeight();

  const contentWidth = Math.max(
    Math.ceil(maxLineLength(lines) * MONO_CHARACTER_WIDTH_PX) + LINE_NUMBER_GUTTER_TOTAL_WIDTH_PX,
    windowWidth,
  );

  let body: React.JSX.Element;
  if (content === null && (fetchFailed || !targetKnown)) {
    body = (
      <Stack gap="sm" style={styles.centered}>
        <Text variant="body" color="danger">
          Could not load this diff
        </Text>
      </Stack>
    );
  } else if (content === null) {
    body = (
      <View
        testID="file-diff-skeleton"
        style={[
          styles.flex,
          { backgroundColor: theme.colors.codeBackground, padding: theme.spacing.md, gap: theme.spacing.sm },
        ]}
      >
        {LOADING_SKELETON_LINE_WIDTHS.map((lineWidth, lineIndex) => (
          <Skeleton key={`file-diff-skeleton-line-${lineIndex}`} width={lineWidth} height={LOADING_SKELETON_LINE_HEIGHT} />
        ))}
      </View>
    );
  } else if (lines.length === 0) {
    body = (
      <Stack gap="sm" style={styles.centered}>
        <Text variant="body" color="secondary">
          No changes in this file
        </Text>
      </Stack>
    );
  } else {
    body = (
      // Both scrollers pass a tap through to the line under it while the
      // comment's keyboard is up: the setting is not inherited.
      <ScrollView horizontal style={styles.flex} contentContainerStyle={styles.growingContent} keyboardShouldPersistTaps="handled">
        <View style={{ width: contentWidth, backgroundColor: theme.colors.codeBackground }}>
          <FlashList<DiffLine>
            testID="file-diff-lines"
            data={lines}
            keyExtractor={(_line, index) => String(index)}
            getItemType={(line) => line.kind}
            renderItem={renderLine}
            extraData={pick}
            keyboardShouldPersistTaps="handled"
          />
        </View>
      </ScrollView>
    );
  }

  // The header names the file; the banner keeps the full repo-relative path.
  const fileName = filePath.split('/').pop() ?? filePath;

  return (
    <Screen testID="file-diff-screen">
      {/*
        No headerBackTitle: back buttons are chevron-only app-wide
        (headerBackButtonDisplayMode 'minimal' in app/_layout.tsx), so a
        pinned label would never render and an explicit backTitle is the one
        combination with a history of defeating the minimal mode
        (react-native-screens #2809, fixed, but not worth re-owning). The
        long-press menu label borrows the previous route's title on its own.
      */}
      <RouterStack.Screen
        options={{
          title: fileName.length > 0 ? fileName : 'Changes',
        }}
      />
      {/* `padding` on both platforms, as the session screen: edge-to-edge
          Android never resizes the window for the keyboard. The header above
          is the navigator's own, which the view cannot measure. */}
      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
        <View style={{ paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm }}>
          <MonoText size="caption" color="secondary" numberOfLines={1} testID="file-diff-path">
            {filePath}
          </MonoText>
        </View>
        {body}
        {taskId !== null ? (
          <DiffCommentBar
            title={pick === null ? null : pickTitle(lines, pick)}
            sessionId={agentSessionId}
            buildMessage={(comment) =>
              pick === null
                ? comment
                : buildDiffCommentMessage({ comment, branch: taskRow?.branch_name ?? null, scope, filePath, lines, pick })
            }
            onMoveUp={pickMovedUp === null ? null : () => setPicked({ lines, pick: pickMovedUp })}
            onMoveDown={pickMovedDown === null ? null : () => setPicked({ lines, pick: pickMovedDown })}
            // Only the pick the bar had: a send can answer after other lines are picked.
            onClose={() => setPicked((current) => (current === picked ? null : current))}
          />
        ) : null}
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  growingContent: {
    flexGrow: 1,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
