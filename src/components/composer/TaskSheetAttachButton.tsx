import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { IconButton } from '../IconButton';
import { useTheme } from '../theme/ThemeProvider';

export interface TaskSheetAttachButtonProps {
  /** The task sheet's draft (`create:<projectId>` or `edit:<taskId>`), or null before the sheet knows its project. */
  draftKey: string | null;
  projectId: string | null;
  /**
   * False on a desktop that takes no files from this phone, and on Edit task
   * for a workflow task (design 6: a workflow task takes none, as on the
   * desktop). The paperclip then stays, dimmed and inert, rather than
   * disappearing.
   */
  available: boolean;
  testID: string;
}

/**
 * The paperclip on New task and Edit task (task #172, design 6), left of the
 * confirm button in the same 44 dp row. It opens the source sheet, titled
 * "Attach to the task", OVER this sheet: picked files go onto the task, and
 * reach its agent in its first message, as on the desktop.
 */
export function TaskSheetAttachButton({ draftKey, projectId, available, testID }: TaskSheetAttachButtonProps): React.JSX.Element {
  const router = useRouter();
  const live = available && draftKey !== null && projectId !== null;
  return (
    <IconButton
      iconName="attach"
      variant="raised"
      testID={testID}
      accessibilityLabel={available ? 'Attach a file to the task' : 'Attach a file to the task, not available here'}
      dimmed={!live}
      onPress={() => {
        if (!live || draftKey === null || projectId === null) return;
        router.push({ pathname: '/attach-source', params: { draftKey, projectId, delivery: 'hold' } });
      }}
    />
  );
}

export interface TaskSheetConfirmRowProps {
  /** The paperclip's props; it sits left of the confirm button. */
  attach: TaskSheetAttachButtonProps;
  /** The confirm button (Create task, Save changes), which takes the rest of the row. */
  children: React.ReactNode;
}

/**
 * New task's and Edit task's confirm row (planning pick on #169): the
 * paperclip beside the confirm button, so picking nothing costs the sheet no
 * height. One component, so the two sheets keep one layout.
 */
export function TaskSheetConfirmRow({ attach, children }: TaskSheetConfirmRowProps): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={[styles.confirmRow, { gap: theme.spacing.sm }]}>
      <TaskSheetAttachButton {...attach} />
      <View style={styles.confirmButton}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  confirmRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  confirmButton: {
    flex: 1,
  },
});
