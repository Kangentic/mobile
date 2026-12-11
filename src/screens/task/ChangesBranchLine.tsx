import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Folder, GitBranch } from 'lucide-react-native';
import { Text, useTheme } from '@/components';
import { useHeldTaskRow } from './useHeldTaskRow';

const LINE_HEIGHT = 32;
const GLYPH_SIZE = 14;
const CHIP_PADDING_HORIZONTAL = 6;

/**
 * Where a task's changes are, above the Changes tabs (task #180 item 22): its
 * branch, its base branch when it has one of its own, and "Project folder"
 * when it has no worktree. The desktop's Changes header, less the ahead and
 * behind counts, which are not on the wire.
 *
 * Read off the board's row, so the branch is the one the desktop recorded and
 * not live git.
 */
export function ChangesBranchLine({ taskId }: { taskId: string }): React.JSX.Element | null {
  const theme = useTheme();
  const task = useHeldTaskRow(taskId);
  if (task === null) return null;

  const branchName = task.branch_name;
  const baseBranch = task.base_branch;
  const inProjectFolder = task.worktree_path === null;
  if (branchName === null && baseBranch === null && !inProjectFolder) return null;

  return (
    <View
      testID="changes-branch-line"
      style={[
        styles.line,
        {
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.xs,
          backgroundColor: theme.colors.surface,
          borderBottomColor: theme.colors.border,
        },
      ]}
    >
      {branchName !== null ? (
        <>
          <GitBranch size={GLYPH_SIZE} color={theme.colors.textSecondary} />
          <Text
            variant="caption"
            numberOfLines={1}
            style={styles.branch}
            accessibilityLabel={`Branch ${branchName}`}
            testID="changes-branch-name"
          >
            {branchName}
          </Text>
        </>
      ) : null}
      {baseBranch !== null ? (
        <LineChip label={baseBranch} accessibilityLabel={`Base branch ${baseBranch}`} testID="changes-base-branch" />
      ) : null}
      {inProjectFolder ? (
        <LineChip
          label="Project folder"
          icon={<Folder size={GLYPH_SIZE} color={theme.colors.textSecondary} />}
          testID="changes-project-folder"
        />
      ) : null}
    </View>
  );
}

function LineChip({
  label,
  icon = null,
  accessibilityLabel,
  testID,
}: {
  label: string;
  icon?: React.ReactNode;
  accessibilityLabel?: string;
  testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={[styles.chip, { gap: theme.spacing.xs, borderColor: theme.colors.border, borderRadius: theme.radii.sm }]}>
      {icon}
      <Text
        variant="caption"
        color="secondary"
        numberOfLines={1}
        style={styles.chipText}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    minHeight: LINE_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  branch: {
    flexShrink: 1,
  },
  chip: {
    // The branch gives way before a chip does; the cap keeps a long base
    // branch from taking the whole line.
    flexShrink: 0,
    maxWidth: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 1,
    paddingHorizontal: CHIP_PADDING_HORIZONTAL,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: {
    flexShrink: 1,
  },
});
