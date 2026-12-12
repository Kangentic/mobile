import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ExternalLink } from 'lucide-react-native';
import { ArtifactPlatformLogo, SheetActionRow, SheetScrollerSlot, Stack, Text, useTheme } from '@/components';
import { LINK_OPEN_FAILED_MESSAGE } from '@/lib/openLink';
import { LINKS_SHEET_RESERVED_HEIGHT, LIST_FLOOR_HEIGHT, clampSheetContentHeight } from '@/lib/sheetContentHeights';
import type { TaskIssueLink } from '@/lib/taskIssues';
import { reportHandledError } from '@/observability/crashReporting';
import { openIssueLink, useTaskIssueLinks } from './issues/taskIssueLinks';

/** The hub's glyph size (SheetActionRow's icons). */
const ROW_GLYPH_SIZE = 20;
const TRAILING_GLYPH_SIZE = 16;

/**
 * A task's issue links (protocol 0.35.0) as a native form sheet: the desktop's
 * issue menu (`IssueChip`'s `LinkListMenu`), for a task with more than one.
 * Opened from a card's issue pill and from the long-press hub's Issues row
 * (task #185, decision B1); a single issue opens from either directly. The same
 * form as the Artifacts sheet.
 *
 * One raised row per issue, as the desktop's `IssueRowContent` draws it: the
 * tracker's logo (decision A1), the tracker's id in gray, then the title. An
 * issue whose title the desktop could not look up shows its id alone. A
 * tracker with no logo wears the plain link icon, as on the desktop. A tap
 * opens it in the OS handler and closes the sheet; a link the OS refuses keeps
 * the sheet open and says so. A capped ScrollView: the desktop sends at most 20
 * issues a task.
 */
export function TaskIssuesScreen(): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { taskId } = useLocalSearchParams<{ taskId?: string }>();
  const links = useTaskIssueLinks(taskId !== undefined && taskId.length > 0 ? taskId : null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // The same frame as the Artifacts sheet: a title, a list and an error line.
  const listMaxHeight = clampSheetContentHeight({
    windowHeight,
    reservedHeight: LINKS_SHEET_RESERVED_HEIGHT + insets.bottom,
    floorHeight: LIST_FLOOR_HEIGHT,
  });

  // A late open resolving after the sheet was swiped away must not pop
  // whatever screen is on top by then.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const openLink = useCallback(
    (link: TaskIssueLink) => {
      setErrorMessage(null);
      openIssueLink(link).then(
        () => {
          if (mountedRef.current && router.canGoBack()) router.back();
        },
        (error: unknown) => {
          reportHandledError('task-issue-open', error);
          if (mountedRef.current) setErrorMessage(LINK_OPEN_FAILED_MESSAGE);
        },
      );
    },
    [router],
  );

  return (
    <View
      style={[styles.container, { backgroundColor: theme.colors.surfaceOverlay, padding: theme.spacing.lg, paddingBottom: theme.spacing.xl + insets.bottom }]}
      testID="task-issues-sheet"
    >
      <Stack gap="sm">
        <Text variant="title">Issues</Text>
        <SheetScrollerSlot>
          <ScrollView style={{ maxHeight: listMaxHeight }} keyboardShouldPersistTaps="handled" testID="task-issues-list">
            <Stack gap="xs">
              {links.map((link, index) => (
                <SheetActionRow
                  key={`${index}-${link.url}`}
                  labelLead={link.title === null ? null : link.displayId}
                  label={link.title ?? link.displayId}
                  glyph={
                    <ArtifactPlatformLogo
                      platformId={link.platformId}
                      size={ROW_GLYPH_SIZE}
                      color={theme.colors.textSecondary}
                      testID={`task-issues-row-${index}-logo`}
                    />
                  }
                  trailing={<ExternalLink size={TRAILING_GLYPH_SIZE} color={theme.colors.textMuted} />}
                  singleLineLabel
                  accessibilityRole="link"
                  onPress={() => openLink(link)}
                  disabled={false}
                  testID={`task-issues-row-${index}`}
                />
              ))}
            </Stack>
          </ScrollView>
        </SheetScrollerSlot>
        {errorMessage !== null ? (
          <Text variant="caption" color="danger" testID="task-issues-error">
            {errorMessage}
          </Text>
        ) : null}
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    // Not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
});
