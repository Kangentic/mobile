import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { isRecord, type JsonValue } from '@kangentic/protocol';
import type { AnalyticsPromptKind } from '@/analytics/analyticsVocabulary';
import { Badge, Button, Card, Icon, MarkdownBlock, MonoText, Row, Stack, Text, useTheme } from '@/components';
import { triggerHaptic } from '@/lib/haptics';
import { buildUnifiedDiffLines } from '@/diff/diffLines';
import type { PendingPromptDescriptor } from '@/conversation/transcriptCells';
import { approvePermissionKeystrokes, denyPermissionKeystrokes } from '@/conversation/promptKeystrokes';
import { useGranted } from '@/state/boardStore';
import { useTerminalUiStore } from '@/state/terminalUiStore';
import { PromptOptionRow } from './PromptOptionRow';
import { InlineDiff } from './InlineDiff';
import { MonoBlock } from './MonoBlock';
import { usePromptAnswer } from './usePromptAnswer';

export interface PermissionPromptCardProps {
  sessionId: string;
  prompt: PendingPromptDescriptor;
  /**
   * Which prompt the transcript cell is, for usage analytics. 'question' only
   * when an AskUserQuestion falls back to this card because its input did not
   * parse: it is still a question, whatever card shows it.
   */
  answerKind?: AnalyticsPromptKind;
}

const BODY_MAX_HEIGHT = 300;
const WRITE_PREVIEW_LINE_COUNT = 20;

function stringInputField(input: JsonValue | null, fieldName: string): string | null {
  if (input === null || !isRecord(input)) {
    return null;
  }
  const fieldValue = input[fieldName];
  return typeof fieldValue === 'string' ? fieldValue : null;
}

/** Renders EXACTLY what approving grants: the command, the diff, the file content, or the plan. */
function PermissionPromptBody({ toolName, input }: { toolName: string; input: JsonValue | null }): React.JSX.Element {
  const theme = useTheme();

  if (toolName === 'Bash') {
    const command = stringInputField(input, 'command');
    if (command !== null) {
      return <MonoBlock text={command} size="body" />;
    }
  }

  if (toolName === 'Edit') {
    const oldString = stringInputField(input, 'old_string');
    const newString = stringInputField(input, 'new_string');
    if (oldString !== null && newString !== null) {
      const filePath = stringInputField(input, 'file_path');
      return (
        <Stack gap="xs">
          {filePath !== null ? (
            <MonoText size="caption" color="secondary" numberOfLines={1}>
              {filePath}
            </MonoText>
          ) : null}
          <InlineDiff lines={buildUnifiedDiffLines(oldString, newString)} />
        </Stack>
      );
    }
  }

  if (toolName === 'Write') {
    const content = stringInputField(input, 'content');
    if (content !== null) {
      const filePath = stringInputField(input, 'file_path');
      const contentLines = content.split('\n');
      const previewText = contentLines.slice(0, WRITE_PREVIEW_LINE_COUNT).join('\n');
      return (
        <Stack gap="xs">
          {filePath !== null ? (
            <MonoText size="caption" color="secondary" numberOfLines={1}>
              {filePath}
            </MonoText>
          ) : null}
          <MonoBlock text={contentLines.length > WRITE_PREVIEW_LINE_COUNT ? `${previewText}\n...` : previewText} />
        </Stack>
      );
    }
  }

  if (toolName === 'ExitPlanMode') {
    const plan = stringInputField(input, 'plan');
    return (
      <Stack gap="xs">
        <Text variant="body" color="secondary">
          The agent wants to exit plan mode and start implementing.
        </Text>
        {plan !== null ? (
          <ScrollView
            style={{
              maxHeight: BODY_MAX_HEIGHT,
              backgroundColor: theme.colors.codeBackground,
              borderRadius: theme.radii.sm,
              padding: theme.spacing.sm,
            }}
            nestedScrollEnabled
          >
            <MarkdownBlock markdown={plan} testID="permission-plan-markdown" />
          </ScrollView>
        ) : null}
      </Stack>
    );
  }

  return <MonoBlock text={JSON.stringify(input, null, 2)} maxHeight={BODY_MAX_HEIGHT} color="secondary" />;
}

/** The Claude-Code-style framing line: say what approving actually does. */
function framingLineForTool(toolName: string): string {
  switch (toolName) {
    case 'Bash':
      return 'The agent wants to run this command';
    case 'Edit':
      return 'The agent wants to make this edit';
    case 'Write':
    case 'NotebookEdit':
      return 'The agent wants to write this file';
    case 'Read':
      return 'The agent wants to read this file';
    case 'ExitPlanMode':
      return 'The agent finished planning';
    default:
      return `The agent wants to use ${toolName}`;
  }
}

/**
 * The pending permission prompt, styled like the desktop's own prompt
 * moment rather than a form: an amber-bordered card (no rails - the
 * design avoids left accent bars) with a framing line ("The agent wants
 * to run this command"), the exact grant as the body, a full-width
 * Approve, and a deliberately quieter Deny (denying is the escape hatch,
 * not a co-equal call to action). Answers ride the `answer-permission-prompt`
 * verb (NOT `interactive-terminal`: the desktop binds the answer to a
 * specific live promptId and rejects a stale one) and disable once in flight.
 */
export function PermissionPromptCard({
  sessionId,
  prompt,
  answerKind = 'permission',
}: PermissionPromptCardProps): React.JSX.Element {
  const theme = useTheme();
  const { answering, answeredNote, errorNote, submit } = usePromptAnswer(sessionId, prompt.promptId, answerKind);
  const buttonsDisabled = answering || answeredNote !== null;
  // A narrowed phone (protocol 0.33.0) still sees the prompt; what it may not
  // do dims in place, and nothing says why (design A).
  const answerGranted = useGranted('answer-permission-prompt');
  const terminalInputGranted = useGranted('interactive-terminal');
  /**
   * Which button was pressed, so the in-flight label lands on THAT button.
   * `answering` is shared lifecycle state set by either action, so keying the
   * Approve label off it alone told a user who had just tapped Deny that their
   * rejection was "Approving..." - wrong in the one direction a permission UI
   * must never be wrong in. Observed on a Pixel against a live desktop.
   *
   * Reset on a new promptId for the same reason `usePromptAnswer` does: a
   * FlashList row can be recycled onto a different prompt.
   *
   * That reset is DEFENSIVE, not currently load-bearing, and deliberately has
   * no test: `submittedAction` is only ever read behind `answering &&`, and
   * `usePromptAnswer` independently clears `answering` on a promptId change,
   * so a stale value cannot reach the screen today. Deleting these two lines
   * would keep every test green. It is kept as insurance for the day the hook
   * stops resetting, or a label stops gating on `answering`. Do not "cover" it
   * with a test that would pass either way - see
   * .claude/rules/regression-tests-fail-first.md.
   */
  const [submittedAction, setSubmittedAction] = React.useState<'approve' | 'deny' | null>(null);
  const [trackedPromptId, setTrackedPromptId] = React.useState(prompt.promptId);
  if (trackedPromptId !== prompt.promptId) {
    setTrackedPromptId(prompt.promptId);
    setSubmittedAction(null);
  }
  /**
   * ONE-TAP ANSWERING REQUIRES STRUCTURED EVIDENCE.
   *
   * The only trustworthy description of a prompt is the transcript's own
   * `tool_use` block: real JSON out of the agent's session history, so
   * "Bash + {command}" is exact. `prompt.options` is the other thing we
   * receive, and it is SCRAPED off the desktop's terminal grid - which
   * produced, live, an option reading "Yes, and use auto mode" with half a
   * plan document glued to it. Screen-scraped text can be wrong in ways we
   * cannot detect, and answering sends a digit, so a wrong label means a
   * wrong answer with no way to tell. It is deliberately not rendered.
   *
   * So: a transcript-identified tool gets Approve/Deny (the frequent case,
   * worth the tap, resting on structured data). Everything else - an
   * AskUserQuestion, a plan approval, anything unrecognised - routes to the
   * terminal, which mirrors the desktop faithfully and cannot drift when
   * Claude Code changes its dialogs.
   */
  const identifiedTool = prompt.toolName;
  const kindUnknown = identifiedTool === null;

  return (
    <View style={{ paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm }}>
      <Card testID="permission-prompt-card" style={{ borderColor: theme.colors.accentMuted, borderWidth: 1 }}>
        <Stack gap="sm">
            <Row gap="sm" style={styles.headerRow}>
              <Icon name={kindUnknown ? 'agent' : 'shield-half'} color="accent" size={18} />
              <Text variant="bodyStrong" color="accent" style={styles.flex}>
                {kindUnknown ? 'The agent needs you' : 'Permission requested'}
              </Text>
              {prompt.toolName !== null ? <Badge label={prompt.toolName} color="secondary" /> : null}
            </Row>
            {identifiedTool === null ? (
              <Text variant="body" color="secondary">
                Open the terminal to see what it is asking.
              </Text>
            ) : (
              <>
                <Text variant="caption" color="secondary">
                  {framingLineForTool(identifiedTool)}
                </Text>
                <PermissionPromptBody toolName={identifiedTool} input={prompt.input} />
              </>
            )}
            {answeredNote !== null ? (
              <Text variant="caption" color="secondary">
                {answeredNote}
              </Text>
            ) : null}
            {errorNote !== null ? (
              <Text variant="caption" color="danger">
                {errorNote}
              </Text>
            ) : null}
            {kindUnknown ? (
              // No blind actions: a digit could answer the wrong question,
              // and dismissing is equally blind - it might cancel something
              // the user would have accepted. The terminal row below is the
              // only action.
              null
            ) : (
              // Equal-weight pair: approving and denying are both one tap on
              // a known permission request, so they share the row evenly.
              <Row gap="sm" style={styles.actionRow}>
                <View style={styles.flex}>
                  <Button
                    label={answering && submittedAction === 'approve' ? 'Approving...' : 'Approve'}
                    variant="primary"
                    testID="permission-approve"
                    disabled={buttonsDisabled}
                    dimmed={!answerGranted}
                    onPress={() => {
                      triggerHaptic('promptAnswered');
                      setSubmittedAction('approve');
                      submit(approvePermissionKeystrokes());
                    }}
                  />
                </View>
                <View style={styles.flex}>
                  <Button
                    label={answering && submittedAction === 'deny' ? 'Denying...' : 'Deny'}
                    variant="ghost"
                    testID="permission-deny"
                    disabled={buttonsDisabled}
                    dimmed={!answerGranted}
                    onPress={() => {
                      triggerHaptic('promptAnswered');
                      setSubmittedAction('deny');
                      submit(denyPermissionKeystrokes());
                    }}
                  />
                </View>
              </Row>
            )}
            {/* The agent-agnostic escape hatch: some dialogs carry options
                this card cannot see ("always allow", free text). One tap
                lands the user at the real prompt in the terminal lens. When
                the prompt is unidentified this is not a fallback - it is the
                only way to answer correctly, so it stops being muted. */}
            <PromptOptionRow
              label={kindUnknown ? 'Open in terminal' : 'More options in terminal'}
              description={kindUnknown ? 'See the prompt and answer it' : 'Opens the terminal at this prompt'}
              muted={!kindUnknown}
              testID="permission-answer-in-terminal"
              disabled={answering}
              // Answering there types into the terminal. An unidentified
              // prompt's row stays live: it is also how the phone SEES it.
              dimmed={!kindUnknown && !terminalInputGranted}
              onPress={() => useTerminalUiStore.getState().requestSessionMode(sessionId, 'terminal', { focusKeyboard: true })}
            />
        </Stack>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    alignItems: 'center',
  },
  actionRow: {
    alignItems: 'center',
  },
  flex: {
    flex: 1,
  },
});
