import React, { useCallback, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { Badge, Button, Card, Row, Stack, StatusSpinner, Text, useTheme } from '@/components';
import { answersOnOneTap, sendQuestionRound } from '@/connection/questionActions';
import { triggerHaptic } from '@/lib/haptics';
import type { PendingPromptDescriptor } from '@/conversation/transcriptCells';
import { parseAskUserQuestionInput, type AskUserQuestionQuestion } from '@/conversation/pendingPromptSummary';
import { hasTestedQuestionKeys } from '@/conversation/promptKeystrokes';
import { useGranted } from '@/state/boardStore';
import { isRoundOpen, selectQuestionRound, useQuestionRoundStore, type QuestionRoundPhase } from '@/state/questionRoundStore';
import { useTerminalUiStore } from '@/state/terminalUiStore';
import { PermissionPromptCard } from './PermissionPromptCard';
import { PromptOptionRow } from './PromptOptionRow';

export interface AskUserQuestionCardProps {
  sessionId: string;
  prompt: PendingPromptDescriptor;
}

/** The TUI digit select covers options 1-9, so only the first 9 options are tappable here. */
const MAX_SELECTABLE_OPTION_INDEX = 8;

/**
 * How long after the question changes a tap is ignored. A tap on a one-pick
 * answer moves on by itself, so the second half of a double tap would land on
 * the next question and answer it unseen, or go from Next straight to Send.
 */
const QUESTION_CHANGE_GUARD_MS = 300;

/**
 * The pending AskUserQuestion, answered from Chat: one question at a time, and
 * every answer sent together at the end, so leaving part-way leaves nothing
 * half answered on the desktop. An agent whose dialog the keys were not tested
 * against shows its question here and is answered in the Terminal: the same
 * keys could pick another option there. Malformed input falls back to the
 * generic permission card so the prompt always stays answerable, and that
 * card's Approve and Deny are typed for any agent, as on every other prompt.
 */
export function AskUserQuestionCard({ sessionId, prompt }: AskUserQuestionCardProps): React.JSX.Element {
  const parsedInput = prompt.input === null ? null : parseAskUserQuestionInput(prompt.input);
  if (parsedInput === null) {
    return <PermissionPromptCard sessionId={sessionId} prompt={prompt} answerKind="question" />;
  }
  // Keyed because FlashList recycles this card into another prompt.
  return (
    <QuestionRoundCard
      key={prompt.promptId}
      sessionId={sessionId}
      promptId={prompt.promptId}
      questions={parsedInput.questions}
      keysTested={hasTestedQuestionKeys(prompt.agentName)}
    />
  );
}

/** Holds taps for `QUESTION_CHANGE_GUARD_MS` after `start`. Read at press time, never while rendering. */
function useQuestionChangeGuard(): { start: () => void; isHolding: () => boolean } {
  const changedAtRef = useRef(0);
  const start = useCallback(() => {
    changedAtRef.current = Date.now();
  }, []);
  const isHolding = useCallback(() => Date.now() - changedAtRef.current < QUESTION_CHANGE_GUARD_MS, []);
  return { start, isHolding };
}

/**
 * What a send that did not finish says, or null. A failed one says nothing once
 * the round is handed over: Send is gone then, so there is no "Try again".
 */
function unfinishedSendNote(phase: QuestionRoundPhase, handedOver: boolean): { text: string; color: 'danger' | 'secondary' } | null {
  if (phase === 'failed') return handedOver ? null : { text: 'Could not send. Try again.', color: 'danger' };
  if (phase === 'stopped') return { text: 'Only part of it was sent.', color: 'danger' };
  if (phase === 'answered-elsewhere') return { text: 'Already answered on the desktop', color: 'secondary' };
  return null;
}

interface QuestionRoundCardProps {
  sessionId: string;
  promptId: string;
  questions: AskUserQuestionQuestion[];
  /** False when the phone does not know which keys this agent's dialog takes, so it types none. */
  keysTested: boolean;
}

function QuestionRoundCard({ sessionId, promptId, questions, keysTested }: QuestionRoundCardProps): React.JSX.Element {
  const theme = useTheme();
  const round = useQuestionRoundStore((state) => selectQuestionRound(state, promptId));
  const answerGranted = useGranted('answer-permission-prompt');
  const terminalInputGranted = useGranted('interactive-terminal');
  const changeGuard = useQuestionChangeGuard();

  const isRound = questions.length > 1;
  const oneTap = answersOnOneTap(questions);
  // A phone that may not answer sees where the agent starts, not where it had got to.
  const step = answerGranted ? Math.min(round.step, questions.length - 1) : 0;
  const question = questions[step];
  const picks = round.picks[step] ?? [];
  const isLastQuestion = step === questions.length - 1;
  const inFlight = round.phase === 'sending' || round.phase === 'sent';
  const handedOver = round.handedToTerminal && !oneTap && round.phase !== 'sent' && round.phase !== 'answered-elsewhere';
  const finishInTerminal = !keysTested || handedOver || round.phase === 'stopped';
  const canPick = isRoundOpen(round) && !finishInTerminal;
  // What went out stays lit. Handed over, it is no longer known to be the answer.
  const keepPicksLit = (inFlight || round.phase === 'stopped') && !handedOver;

  const goToStep = (nextStep: number): void => {
    changeGuard.start();
    useQuestionRoundStore.getState().goToStep(promptId, nextStep);
  };

  const send = (): void => {
    triggerHaptic('promptAnswered');
    void sendQuestionRound(sessionId, promptId, questions);
  };

  const pickOption = (optionIndex: number): void => {
    if (changeGuard.isHolding()) return;
    const store = useQuestionRoundStore.getState();
    if (question.multiSelect) {
      triggerHaptic('modeToggled');
      store.togglePick(promptId, step, optionIndex);
      return;
    }
    store.setPick(promptId, step, optionIndex);
    if (oneTap) {
      send();
      return;
    }
    triggerHaptic('modeToggled');
    if (!isLastQuestion) goToStep(step + 1);
  };

  const openTerminal = (): void => {
    // One place answers a question. A one-tap answer has nothing half-done to
    // protect, so it stays answerable here after a look at the Terminal.
    if (!oneTap) useQuestionRoundStore.getState().handOver(promptId);
    useTerminalUiStore.getState().requestSessionMode(sessionId, 'terminal', { focusKeyboard: true });
  };

  const sendButton = (
    <Button
      label={round.phase === 'sending' ? 'Sending...' : round.phase === 'sent' ? 'Sent' : 'Send'}
      testID="ask-send"
      disabled={inFlight || questions.some((_question, questionIndex) => (round.picks[questionIndex] ?? []).length === 0)}
      leading={
        round.phase === 'sending' ? <StatusSpinner size={16} color={theme.colors.onAccent} testID="ask-send-spinner" /> : undefined
      }
      onPress={() => {
        if (!changeGuard.isHolding()) send();
      }}
    />
  );
  const nextButton = (
    <Button
      label="Next"
      testID="ask-next"
      disabled={picks.length === 0}
      onPress={() => {
        if (!changeGuard.isHolding()) goToStep(step + 1);
      }}
    />
  );
  // A one-pick question moves on by itself, so it needs Next only once Back has returned to it.
  const forwardButton = isLastQuestion ? sendButton : question.multiSelect || picks.length > 0 ? nextButton : null;

  /** The buttons under the options, or null when there is nothing to press but an option. */
  const renderActions = (): React.JSX.Element | null => {
    if (finishInTerminal) {
      return <Button label="Finish in terminal" testID="ask-finish-in-terminal" dimmed={!terminalInputGranted} onPress={openTerminal} />;
    }
    if (!answerGranted || oneTap || round.phase === 'answered-elsewhere') return null;
    if (!isRound) return sendButton;
    if (step === 0 && forwardButton === null) return null;
    // Each button keeps its own half, whether or not the other is there: Back
    // never moves, and no tap lands on a different button.
    return (
      <Row gap="sm">
        <View style={styles.half} testID="ask-back-half">
          {step > 0 ? (
            <Button
              label="Back"
              variant="tinted"
              testID="ask-back"
              disabled={inFlight}
              onPress={() => {
                if (!changeGuard.isHolding()) goToStep(step - 1);
              }}
            />
          ) : null}
        </View>
        <View style={styles.half} testID="ask-forward-half">
          {forwardButton}
        </View>
      </Row>
    );
  };
  const note = unfinishedSendNote(round.phase, handedOver);

  return (
    <View style={{ paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm }}>
      {/* The permission card's amber frame and accent ink: both ask for the
          user's answer, so they wear the one attention hue (task #113, H1).
          The caution yellow is for warnings only. */}
      <Card testID="ask-user-question-card" style={{ borderColor: theme.colors.accentMuted, borderWidth: 1 }}>
        <Stack gap="sm">
          {isRound ? (
            <Row>
              {question.header !== null ? <Badge label={question.header} color="accent" align="center" /> : null}
              <Text variant="caption" color="secondary" style={styles.stepCount} testID="ask-step-count">
                {`${step + 1} of ${questions.length}`}
              </Text>
            </Row>
          ) : question.header !== null ? (
            <Badge label={question.header} color="accent" />
          ) : null}
          <Text variant="bodyStrong" color="primary">
            {question.question}
          </Text>
          <Stack gap="xs">
            {question.options.map((option, optionIndex) => {
              // One tap answers a lone question, so its row lights only while that answer is going out.
              const picked = picks.includes(optionIndex) && (!oneTap || inFlight);
              return (
                <PromptOptionRow
                  key={`${step}-${optionIndex}`}
                  label={option.label}
                  description={option.description ?? undefined}
                  mark={oneTap ? undefined : question.multiSelect ? 'square' : 'circle'}
                  picked={picked}
                  keepLit={picked && keepPicksLit}
                  testID={`ask-option-${step}-${optionIndex}`}
                  disabled={!canPick || optionIndex > MAX_SELECTABLE_OPTION_INDEX}
                  dimmed={!answerGranted}
                  onPress={() => pickOption(optionIndex)}
                />
              );
            })}
          </Stack>
          {renderActions()}
          {note !== null ? (
            <Text variant="caption" color={note.color}>
              {note.text}
            </Text>
          ) : null}
          {/* The agent-agnostic escape hatch for the TUI's implicit "type
              your own answer" option: one tap lands the user at the real
              prompt in the terminal lens. Free text is NEVER sent as
              keystrokes into a numbered select. It stays live through a send
              and after one, as the way out if the desktop's dialog did not
              take the answer. */}
          <PromptOptionRow
            label="Type your own answer..."
            description={isRound ? 'Opens the terminal' : 'Opens the terminal at this prompt'}
            muted
            testID="ask-answer-in-terminal"
            disabled={round.phase === 'answered-elsewhere'}
            dimmed={!terminalInputGranted}
            onPress={() => {
              // The next question can be shorter, which puts this row under
              // the second half of a double tap, and a hand-over is for good.
              if (!changeGuard.isHolding()) openTerminal();
            }}
          />
        </Stack>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  /** Against the right edge, with or without a header badge beside it. */
  stepCount: {
    marginLeft: 'auto',
  },
  half: {
    flex: 1,
  },
});
