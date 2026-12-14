import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { TestInstance } from 'test-renderer';
import type { BoardTaskWire } from '@kangentic/protocol';
import * as Reanimated from 'react-native-reanimated';
import {
  Ban,
  ChevronDown,
  CircleCheck,
  CircleExclamationPoint,
  CirclePause,
  Clock,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LinkHorizontal,
  LoaderCircle,
} from 'lucide-react-native';
import { ThemeProvider } from '@/components';
import { ScreenMotionOverride } from '@/components/motion/ScreenMotion';
import { hexWithAlpha } from '@/components/theme/color';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { TaskCard, type TaskCardProps } from '@/components/board/TaskCard';
import { AUTOMATIONS_PAUSED_DESCRIPTION, WORKFLOW_AUTOMATIONS_PAUSED_DESCRIPTION } from '@/components/board/CardStrip';
import type { CardLinks } from '@/components/board/CardLinkRow';
import { COLUMN_STRIP_HEIGHT } from '@/components/board/ColumnStrip';
import { PR_READINESS_FRESHNESS_CAVEAT } from '@/components/board/prChipPresentation';
import { boardColumnFixture, boardTaskFixture, usageFixture } from '@/devsupport/desktopFixtures';
import type { CardPriorityLevel } from '@/lib/priority';
import { getLucideGlyph, lucideGlyphs } from '../helpers/lucideGlyphs';
import { workflowWireFixture } from '../helpers/workflows';

const BASE_TEST_ID = 'task-card';

/** The top of a five-level scale (the desktop's default None, Low, Medium, High, Urgent). */
const URGENT: CardPriorityLevel = { label: 'Urgent', color: '#ef4444', level: 4, levelCount: 5 };

async function renderTaskCard(overrides: Partial<TaskCardProps> = {}): Promise<void> {
  const props: TaskCardProps = {
    testID: BASE_TEST_ID,
    task: boardTaskFixture(),
    statusKind: null,
    showTicketNumbers: false,
    sessionDisplay: { kind: 'none' },
    usage: null,
    bodyText: 'A task worth doing.',
    onPress: jest.fn(),
    ...overrides,
  };
  await render(
    <ThemeProvider>
      <TaskCard {...props} />
    </ThemeProvider>,
  );
}

/**
 * The labels Row never carries its own testID (only its children do), so
 * the only way to reach it and fire its onLayout handler is to start from a
 * rendered label and walk up the tree to the nearest ancestor that actually
 * owns the handler.
 */
function findAncestorWithLayoutHandler(instance: TestInstance): TestInstance {
  let currentInstance: TestInstance | null = instance;
  while (currentInstance !== null) {
    if (typeof currentInstance.props.onLayout === 'function') return currentInstance;
    currentInstance = currentInstance.parent;
  }
  throw new Error('No ancestor with an onLayout handler was found.');
}

describe('TaskCard', () => {
  it('every sub-part testID is queryable - regression guard for lucide forwarding testID as the web-only data-testid, which RNTL cannot select unless the glyph is wrapped', async () => {
    await renderTaskCard({
      task: boardTaskFixture({ pr_number: 42 }),
      links: { issues: null, pullRequest: { onOpen: null }, artifacts: null },
      statusKind: 'working',
      showTicketNumbers: true,
      sessionDisplay: { kind: 'running', resuming: false },
      usage: usageFixture(),
      columnStrip: {
        column: boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null, icon: 'code' }),
        track: [{ columnId: 'lane-doing', name: 'Doing', color: '#3fb950', state: 'current' }],
        projectName: 'Kangentic Mobile',
        waitingSinceMs: null,
      },
      bodyText: 'A live inbox-style snippet.',
    });

    expect(screen.getByTestId(`${BASE_TEST_ID}-pr`)).toBeTruthy();
    expect(screen.getByTestId(`${BASE_TEST_ID}-usage`)).toBeTruthy();
    expect(screen.getByTestId(`${BASE_TEST_ID}-column-project`)).toBeTruthy();
    expect(screen.getByTestId(`${BASE_TEST_ID}-column-icon`)).toBeTruthy();
    expect(screen.getByTestId(`${BASE_TEST_ID}-display-id`)).toBeTruthy();
    expect(screen.getByTestId(`${BASE_TEST_ID}-status`)).toBeTruthy();
    expect(screen.getByTestId(`${BASE_TEST_ID}-snippet`)).toBeTruthy();
  });

  it('renders the utility strip for an over-budget usage report instead of hiding it - desktop parity for a critical, not untrustworthy, state', async () => {
    // Kills a restoration of the old hide-when-over-budget gate
    // (`isContextWindowKnown(usage) && usedTokens <= contextWindowSize`):
    // that mutation stays green against every other fixture in this file,
    // which all report usedTokens comfortably under contextWindowSize.
    await renderTaskCard({
      sessionDisplay: { kind: 'running', resuming: false },
      usage: usageFixture({
        contextWindow: {
          usedPercentage: 92,
          usedTokens: 210_000,
          cacheTokens: 800,
          totalInputTokens: 3200,
          totalOutputTokens: 500,
          contextWindowSize: 200_000,
        },
      }),
    });

    expect(screen.getByTestId(`${BASE_TEST_ID}-usage`)).toBeTruthy();
  });

  it('showMetaRow={false} suppresses the labels row and the link row - its only coverage, since no caller passes this yet', async () => {
    await renderTaskCard({
      task: boardTaskFixture({ pr_number: 42, labels: ['backend', 'p0'] }),
      links: { issues: null, pullRequest: { onOpen: null }, artifacts: null },
      showMetaRow: false,
    });

    expect(screen.queryByTestId(`${BASE_TEST_ID}-pr`)).toBeNull();
    expect(screen.queryByText('backend')).toBeNull();
    expect(screen.queryByText('p0')).toBeNull();
  });

  /**
   * The footer is a port of the desktop card's bottom-bar switch
   * (kangentic TaskCard.tsx): every in-between state shows here, as faint text
   * beside a 12 dp glyph, and nowhere else on the card. Strings are the
   * desktop's, verbatim.
   */
  describe('the footer (the desktop card\'s bottom bar)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const STATUS_BAR = `${BASE_TEST_ID}-status-bar`;
    /** A footer that spins: a respawn's step. The spinner tests below drive it, since a queued card no longer spins. */
    const SPINNING_STEP = { kind: 'preparing' as const, label: 'Creating worktree...' };
    const unknownWindowUsage = usageFixture({
      contextWindow: { usedPercentage: 0, usedTokens: 0, cacheTokens: 0, totalInputTokens: 0, totalOutputTokens: 0, contextWindowSize: 0 },
    });

    it('shows "Starting agent..." with a spinner while a running session has not reported its model', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'running', resuming: false }, usage: null });
      expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Starting agent...');
      expect(getLucideGlyph(screen.getByTestId(`${STATUS_BAR}-spinner`), LoaderCircle)).toBeTruthy();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-usage`)).toBeNull();
    });

    /**
     * Protocol 0.16.0's `resuming`: the desktop card reads "Resuming agent..."
     * where it would read "Starting agent..." for a session spawned as a resume
     * (desktop TaskCard.tsx's spinnerLabel), until the agent reports a model.
     */
    it('shows "Resuming agent..." for a resumed session that has not reported its model', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'running', resuming: true }, usage: null });
      expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Resuming agent...');
      expect(getLucideGlyph(screen.getByTestId(`${STATUS_BAR}-spinner`), LoaderCircle)).toBeTruthy();
    });

    it('shows the usage bar, not "Resuming agent...", once a resumed session reports its model', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'running', resuming: true }, usage: usageFixture() });
      expect(screen.getByTestId(`${BASE_TEST_ID}-usage`)).toBeTruthy();
      expect(screen.queryByTestId(STATUS_BAR)).toBeNull();
    });

    /**
     * The desktop shows the human model name or nothing, never a raw id. A usage
     * report whose display name is blank has not told the card its model, so it
     * reads as still starting rather than drawing a nameless bar.
     */
    it('shows "Starting agent..." for a usage report whose model has no display name, never the raw id', async () => {
      const unnamedModelUsage = usageFixture({ model: { id: 'claude-opus-4-8', displayName: '' } });
      await renderTaskCard({ sessionDisplay: { kind: 'running', resuming: false }, usage: unnamedModelUsage });
      expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Starting agent...');
      expect(screen.queryByTestId(`${BASE_TEST_ID}-usage`)).toBeNull();
      expect(screen.queryByText(/claude-opus-4-8/)).toBeNull();
    });

    /**
     * The desktop draws the full usage footer as soon as the model is known,
     * at 0% until the window size lands, so the card never grows when it
     * does. The phone used to draw nothing until then.
     */
    it('shows the model at 0% over an empty bar once the model is known but the window size is not', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'running', resuming: false }, usage: unknownWindowUsage });
      const usageBar = screen.getByTestId(`${BASE_TEST_ID}-usage`);
      expect(usageBar).toHaveTextContent(new RegExp(unknownWindowUsage.model.displayName));
      expect(usageBar).toHaveTextContent(/0%/);
      expect(screen.getByTestId(`${BASE_TEST_ID}-usage-fill`)).toHaveStyle({ width: '0%' });
      expect(screen.queryByTestId(STATUS_BAR)).toBeNull();
    });

    /**
     * The desktop's queued footer (task-card-view.tsx `QueuedFooter`): a still
     * lucide Clock at 12, never a spinner, because waiting is not loading and a
     * queue can last minutes (task #141).
     *
     * Mutation seen failing: the queued arm drawing `glyph="spinner"` again
     * (the footer before #141): "Unable to find an element with testID:
     * task-card-status-bar-queued".
     */
    it('shows "Queued..." with a still clock for a queued session, and no usage bar even when usage is known', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'queued' }, usage: usageFixture() });
      expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Queued...');
      expect(getLucideGlyph(screen.getByTestId(`${STATUS_BAR}-queued`), Clock)).toBeTruthy();
      expect(screen.queryByTestId(`${STATUS_BAR}-spinner`)).toBeNull();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-usage`)).toBeNull();
    });

    /**
     * The mechanism under the still clock: nothing animates, so a queued card
     * registers no mapper beyond the card's own press feedback, exactly as a
     * paused card does. A spinner would add one.
     */
    it('registers no animated mapper for the queued footer beyond a paused card\'s', async () => {
      const animatedStyleSpy = jest.spyOn(Reanimated, 'useAnimatedStyle');
      await renderTaskCard({ sessionDisplay: { kind: 'suspended' } });
      const pausedCardCalls = animatedStyleSpy.mock.calls.length;
      await renderTaskCard({ sessionDisplay: { kind: 'queued' } });
      expect(animatedStyleSpy.mock.calls.length - pausedCardCalls).toBe(pausedCardCalls);
    });

    /**
     * No status line draws a track under it (task #141, decision A1): the
     * desktop's `CardStatusBar` dropped its empty context track in d0aff06d4.
     * The usage bar keeps its own, which is the only track a card draws.
     *
     * Mutation seen failing: the 4 dp track View restored under StatusBar's
     * label row: each case found one track where none was expected.
     */
    it.each([
      ['starting', { kind: 'running' as const, resuming: false }],
      ['resuming', { kind: 'running' as const, resuming: true }],
      ['preparing', { kind: 'preparing' as const, label: 'Switching model...' }],
      ['queued', { kind: 'queued' as const }],
      ['suspended', { kind: 'suspended' as const }],
    ])('draws no track under the %s status line', async (_name, sessionDisplay) => {
      await renderTaskCard({ sessionDisplay, usage: null });
      expect(statusBarTrackCount()).toBe(0);
    });

    it('draws no track under a workflow task\'s wait', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'none' }, waiting: { label: 'Blocked by #14...', paused: false } });
      expect(statusBarTrackCount()).toBe(0);
    });

    /** The host views 4 dp tall (the track's height) inside the rendered status bar. */
    function statusBarTrackCount(): number {
      return screen
        .getByTestId(STATUS_BAR)
        .queryAll((node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>)?.height === 4).length;
    }

    /**
     * Protocol 0.28.0: the row's `queue_place` words the queued footer, and the
     * desktop's hover tip becomes the status bar's accessibility label.
     *
     * Mutations seen failing: `queuedCardLabel` ignoring the position (every
     * case read "Queued..."), and the card passing `queuePlace: null` (same).
     */
    describe('the queued footer\'s place in line', () => {
      const columnPlace = (position: number): NonNullable<BoardTaskWire['queue_place']> => ({
        kind: 'column',
        position,
        total: 5,
        column_name: 'Merge',
        max_agents: 1,
      });

      it.each([
        [1, 'Next in line...'],
        [2, '1 task ahead...'],
        [4, '3 tasks ahead...'],
      ])('reads position %i as "%s"', async (position, expectedLabel) => {
        await renderTaskCard({
          task: boardTaskFixture({ queue_place: columnPlace(position) }),
          sessionDisplay: { kind: 'queued' },
        });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent(expectedLabel);
      });

      it('reads "Queued..." and carries no accessibility label when the row has no place', async () => {
        await renderTaskCard({ task: boardTaskFixture({ queue_place: null }), sessionDisplay: { kind: 'queued' } });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Queued...');
        expect(screen.getByTestId(STATUS_BAR).props.accessibilityLabel).toBeUndefined();
      });

      it('labels a column place with the column it waits on', async () => {
        await renderTaskCard({ task: boardTaskFixture({ queue_place: columnPlace(2) }), sessionDisplay: { kind: 'queued' } });
        expect(screen.getByTestId(STATUS_BAR).props.accessibilityLabel).toBe('1 task ahead... Waiting for a slot in Merge.');
      });

      it('labels a global place as waiting for a free agent slot', async () => {
        await renderTaskCard({
          task: boardTaskFixture({ queue_place: { kind: 'global', position: 1, total: 2, column_name: null, max_agents: 3 } }),
          sessionDisplay: { kind: 'queued' },
        });
        expect(screen.getByTestId(STATUS_BAR).props.accessibilityLabel).toBe('Next in line... Waiting for a free agent slot.');
      });
    });

    /**
     * Protocol 0.28.0: a start that never reached an agent. The reason words the
     * footer in its warning tone in place of "Paused".
     *
     * Mutations seen failing: the suspended arm ignoring `startBlockedReason`
     * ("Paused" where "Worktree missing" was expected), the none/exited arm
     * ignoring it, and the none/exited arm checking `waiting` first.
     */
    describe('a blocked start', () => {
      const WORKTREE_MISSING_LABEL = 'Worktree missing. Its worktree folder is gone. Resume makes it again from the branch.';

      it('shows "Worktree missing" in place of "Paused" for a suspended session', async () => {
        await renderTaskCard({
          task: boardTaskFixture({ start_blocked_reason: 'worktree-missing' }),
          sessionDisplay: { kind: 'suspended' },
        });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Worktree missing');
        expect(screen.queryByText('Paused')).toBeNull();
        expect(getLucideGlyph(screen.getByTestId(`${STATUS_BAR}-start-blocked`), CircleExclamationPoint)).toBeTruthy();
        expect(screen.queryByTestId(`${STATUS_BAR}-paused`)).toBeNull();
        expect(screen.getByTestId(STATUS_BAR).props.accessibilityLabel).toBe(WORKTREE_MISSING_LABEL);
      });

      it('still says "Paused" for a reason this phone does not know', async () => {
        await renderTaskCard({
          task: boardTaskFixture({ start_blocked_reason: 'a-reason-from-a-newer-desktop' }),
          sessionDisplay: { kind: 'suspended' },
        });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Paused');
        expect(screen.queryByTestId(`${STATUS_BAR}-start-blocked`)).toBeNull();
      });

      it.each([['none' as const], ['exited' as const]])('shows the reason on a %s card too', async (kind) => {
        await renderTaskCard({ task: boardTaskFixture({ start_blocked_reason: 'worktree-missing' }), sessionDisplay: { kind } });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Worktree missing');
        expect(screen.getByTestId(STATUS_BAR).props.accessibilityLabel).toBe(WORKTREE_MISSING_LABEL);
      });

      it.each([['none' as const], ['exited' as const]])('draws no footer for a %s card with no reason and no wait', async (kind) => {
        await renderTaskCard({ task: boardTaskFixture({ start_blocked_reason: null }), sessionDisplay: { kind }, waiting: null });
        expect(screen.queryByTestId(STATUS_BAR)).toBeNull();
      });

      it('lets the reason beat a workflow task\'s waiting footer', async () => {
        await renderTaskCard({
          task: boardTaskFixture({ start_blocked_reason: 'worktree-missing' }),
          sessionDisplay: { kind: 'none' },
          waiting: { label: 'Blocked by #14...', paused: false },
        });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Worktree missing');
        expect(screen.queryByText('Blocked by #14...')).toBeNull();
      });
    });

    it('shows "Paused" with the branding paused mark for a suspended session', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'suspended' }, usage: usageFixture() });
      expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Paused');
      const mark = screen.getByTestId(`${STATUS_BAR}-paused-mark`);
      expect([mark.props.width, mark.props.color]).toEqual([16, darkTerminalTheme.colors.textMuted]);
      expect(lucideGlyphs(screen.getByTestId(`${STATUS_BAR}-paused`), CirclePause)).toHaveLength(0);
      expect(screen.queryByTestId(`${STATUS_BAR}-spinner`)).toBeNull();
    });

    /**
     * Who paused it (protocol 0.29.0's `paused_by`, desktop 4fe1dfbdb): the
     * idle timeout's pause reads "Paused while idle", every other pause and an
     * older desktop keep "Paused". Same glyph either way. Mutations seen
     * failing: TaskCard not passing `paused_by` through (the idle case), and
     * the footer using `pausedFooterLabel` ahead of the blocked start (the
     * blocked case).
     */
    describe('who paused it', () => {
      it('reads "Paused while idle" for the idle timeout\'s pause, under the same mark', async () => {
        await renderTaskCard({ task: boardTaskFixture({ paused: true, paused_by: 'idle' }), sessionDisplay: { kind: 'suspended' } });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Paused while idle', { exact: true });
        expect(screen.getByTestId(`${STATUS_BAR}-paused-mark`)).toBeTruthy();
      });

      it.each([
        ['a person\'s pause', 'held'],
        ['the desktop\'s own pause', 'system'],
        ['a desktop before 0.29.0', null],
        ['a value this phone does not know', 'scheduled'],
      ])('keeps "Paused" for %s', async (_label, pausedBy) => {
        await renderTaskCard({ task: boardTaskFixture({ paused: true, paused_by: pausedBy }), sessionDisplay: { kind: 'suspended' } });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Paused', { exact: true });
      });

      it('keeps "Paused" for a row with no key at all', async () => {
        const rowWithoutKey: BoardTaskWire = boardTaskFixture({ paused: true });
        delete rowWithoutKey.paused_by;
        await renderTaskCard({ task: rowWithoutKey, sessionDisplay: { kind: 'suspended' } });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Paused', { exact: true });
      });

      it('lets a blocked start\'s words beat an idle pause', async () => {
        await renderTaskCard({
          task: boardTaskFixture({ paused: true, paused_by: 'idle', start_blocked_reason: 'worktree-missing' }),
          sessionDisplay: { kind: 'suspended' },
        });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Worktree missing');
        expect(screen.queryByText('Paused while idle')).toBeNull();
      });
    });

    it('shows the desktop\'s own step, verbatim, for a respawn in flight', async () => {
      await renderTaskCard({ sessionDisplay: { kind: 'preparing', label: 'Switching model...' }, usage: usageFixture() });
      expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Switching model...');
      expect(screen.getByTestId(`${STATUS_BAR}-spinner`)).toBeTruthy();
    });

    it.each([['none' as const], ['exited' as const]])('draws no footer at all for %s', async (kind) => {
      await renderTaskCard({ sessionDisplay: { kind }, usage: usageFixture() });
      expect(screen.queryByTestId(STATUS_BAR)).toBeNull();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-usage`)).toBeNull();
    });

    /**
     * A workflow task waiting in To Do (protocol 0.21.0, `workflowWaitingFooter`)
     * has no session, so the footer's `none` and `exited` arms - which draw
     * nothing - draw its wait instead, as the desktop card does. The glyph is
     * Loader2's shape AT REST (a task waiting on another is not loading), or
     * the pause circle while its workflow is paused. A session's own state always
     * outranks it.
     */
    describe('a workflow task\'s wait in To Do', () => {
      const BLOCKED = { label: 'Blocked by #14...', paused: false };
      const PAUSED = { label: 'Paused', paused: true };

      /**
       * Mutation seen failing: the `none`/`exited` arm returning null whatever
       * `waiting` holds (the pre-workflow footer): "Unable to find an element
       * with testID: task-card-status-bar-label", for all three cases here.
       */
      it.each([['none' as const], ['exited' as const]])(
        'draws the label over a still, non-spinning glyph for %s',
        async (kind) => {
          await renderTaskCard({ sessionDisplay: { kind }, waiting: BLOCKED });

          expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Blocked by #14...');
          expect(getLucideGlyph(screen.getByTestId(`${STATUS_BAR}-waiting`), LoaderCircle)).toBeTruthy();
          expect(screen.queryByTestId(`${STATUS_BAR}-spinner`)).toBeNull();
          expect(screen.queryByTestId(`${STATUS_BAR}-paused`)).toBeNull();
        },
      );

      /**
       * Mutations seen failing: drawing the animated spinner for the waiting
       * footer (`task-card-status-bar-waiting` not found, with
       * `task-card-status-bar-spinner` in the dump), and swapping the two glyph
       * arms (`task-card-status-bar-paused` not found, with the still `-waiting`
       * mark in the dump).
       */
      it('draws the lucide pause circle, as the desktop keeps for a workflow, and not the paused mark or the still loader', async () => {
        await renderTaskCard({ sessionDisplay: { kind: 'none' }, waiting: PAUSED });

        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Paused');
        expect(getLucideGlyph(screen.getByTestId(`${STATUS_BAR}-paused`), CirclePause)).toBeTruthy();
        expect(screen.queryByTestId(`${STATUS_BAR}-paused-mark`)).toBeNull();
        expect(screen.queryByTestId(`${STATUS_BAR}-waiting`)).toBeNull();
        expect(screen.queryByTestId(`${STATUS_BAR}-spinner`)).toBeNull();
      });

      it('draws no footer when the card waits on nothing', async () => {
        await renderTaskCard({ sessionDisplay: { kind: 'none' }, waiting: null });

        expect(screen.queryByTestId(STATUS_BAR)).toBeNull();
      });

      /**
       * A running session ignores `waiting`. The assertions name the footer the
       * SESSION draws (its label, its mark), not merely that some bar exists,
       * because "Starting agent..." is a status bar too.
       *
       * Mutation seen failing: the `running` arm drawing `waiting` first: the
       * label read "Blocked by #14..." where "Starting agent..." was expected.
       */
      it('lets a running session\'s own footer win over the wait', async () => {
        await renderTaskCard({ sessionDisplay: { kind: 'running', resuming: false }, usage: null, waiting: BLOCKED });
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Starting agent...');
        expect(screen.getByTestId(`${STATUS_BAR}-spinner`)).toBeTruthy();
        expect(screen.queryByTestId(`${STATUS_BAR}-waiting`)).toBeNull();
        await screen.unmount();

        await renderTaskCard({ sessionDisplay: { kind: 'running', resuming: false }, usage: usageFixture(), waiting: BLOCKED });
        expect(screen.getByTestId(`${BASE_TEST_ID}-usage`)).toBeTruthy();
        expect(screen.queryByTestId(STATUS_BAR)).toBeNull();
      });

      it.each([
        ['queued', { kind: 'queued' as const }, 'Queued...'],
        ['suspended', { kind: 'suspended' as const }, 'Paused'],
        ['preparing', { kind: 'preparing' as const, label: 'Switching model...' }, 'Switching model...'],
      ])('lets a %s session\'s own footer win over the wait', async (_name, sessionDisplay, expectedLabel) => {
        await renderTaskCard({ sessionDisplay, waiting: BLOCKED });

        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent(expectedLabel);
        expect(screen.queryByText('Blocked by #14...')).toBeNull();
        expect(screen.queryByTestId(`${STATUS_BAR}-waiting`)).toBeNull();
      });
    });

    it('spins with the desktop\'s 1s linear turn, looping forever', async () => {
      const withTimingSpy = jest.spyOn(Reanimated, 'withTiming');
      const withRepeatSpy = jest.spyOn(Reanimated, 'withRepeat');
      await renderTaskCard({ sessionDisplay: SPINNING_STEP });
      expect(withTimingSpy).toHaveBeenCalledWith(1, expect.objectContaining({ duration: darkTerminalTheme.motion.statusSpinner.turnMs }));
      expect(withRepeatSpy).toHaveBeenCalledWith(expect.anything(), -1, false);
    });

    /**
     * On Reanimated 4.5.1 idle CPU scaled with REGISTERED mappers (~0.47 points
     * each on a release build; 4.7.1 measures them free), and a mapper's writes
     * outlive a FlashList recycle, so the spin's hook exists only on a spinning row.
     * Counted against a paused card's own baseline, since the card's press
     * feedback (PressScale) registers one of its own.
     */
    it('registers exactly one more animated mapper for a spinning footer than for a paused one', async () => {
      const animatedStyleSpy = jest.spyOn(Reanimated, 'useAnimatedStyle');
      await renderTaskCard({ sessionDisplay: { kind: 'suspended' } });
      const pausedCardCalls = animatedStyleSpy.mock.calls.length;
      await renderTaskCard({ sessionDisplay: SPINNING_STEP });
      expect(animatedStyleSpy.mock.calls.length - pausedCardCalls).toBe(pausedCardCalls + 1);
    });

    it('holds the spinner still under reduced motion, which the desktop does not, registering no extra mapper', async () => {
      jest.spyOn(Reanimated, 'useReducedMotion').mockReturnValue(true);
      const animatedStyleSpy = jest.spyOn(Reanimated, 'useAnimatedStyle');
      await renderTaskCard({ sessionDisplay: { kind: 'suspended' } });
      const pausedCardCalls = animatedStyleSpy.mock.calls.length;
      await renderTaskCard({ sessionDisplay: SPINNING_STEP });
      expect(getLucideGlyph(screen.getByTestId(`${STATUS_BAR}-spinner`), LoaderCircle)).toBeTruthy();
      expect(animatedStyleSpy.mock.calls.length - pausedCardCalls).toBe(pausedCardCalls);
    });

    it('holds the spinner still while the screen is blurred', async () => {
      const withTimingSpy = jest.spyOn(Reanimated, 'withTiming');
      await render(
        <ThemeProvider>
          <ScreenMotionOverride active={false}>
            <TaskCard
              testID={BASE_TEST_ID}
              task={boardTaskFixture()}
              statusKind={null}
              showTicketNumbers={false}
              sessionDisplay={SPINNING_STEP}
              usage={null}
              bodyText="A task worth doing."
              onPress={jest.fn()}
            />
          </ScreenMotionOverride>
        </ThemeProvider>,
      );
      expect(screen.getByTestId(`${STATUS_BAR}-spinner`)).toBeTruthy();
      expect(withTimingSpy).not.toHaveBeenCalled();
    });

    /**
     * The spin is BOUNDED by `statusSpinner.holdAfterMs`: an agent that never
     * reports a model reads "Starting agent..." for as long as it runs, and a
     * spin that never ends keeps the app drawing frames for as long as the row
     * is mounted (motion-conventions.md). Past the bound the glyph takes the
     * same still branch as reduced motion.
     *
     * A still glyph renders correctly either way, so these assert the
     * mechanism: the animated wrapper carries a `style` (the rotate) and the
     * still branch's plain View carries none, `useAnimatedStyle` registers no
     * mapper once it is still, and `cancelAnimation` (the spinning wrapper's
     * unmount cleanup) runs.
     */
    describe('the spin is bounded', () => {
      const holdAfterMs = darkTerminalTheme.motion.statusSpinner.holdAfterMs;
      const onPress = jest.fn();

      function stepCard(testID: string): React.JSX.Element {
        return (
          <ThemeProvider>
            <TaskCard
              testID={testID}
              task={boardTaskFixture()}
              statusKind={null}
              showTicketNumbers={false}
              sessionDisplay={SPINNING_STEP}
              usage={null}
              bodyText="A task worth doing."
              onPress={onPress}
            />
          </ThemeProvider>
        );
      }

      beforeEach(() => {
        // Before any render, so the spinner's expiry timer is the faked one.
        jest.useFakeTimers();
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('holds the glyph still once the bound passes, under the same testID, registering no animated mapper', async () => {
        await render(stepCard(BASE_TEST_ID));
        const spinnerTestID = `${STATUS_BAR}-spinner`;
        // Control: it IS spinning to begin with, so the still assertions below
        // cannot pass merely because it never spun.
        expect(screen.getByTestId(spinnerTestID).props.style).toBeDefined();
        const animatedStyleSpy = jest.spyOn(Reanimated, 'useAnimatedStyle');
        const cancelAnimationSpy = jest.spyOn(Reanimated, 'cancelAnimation');

        await act(() => {
          jest.advanceTimersByTime(holdAfterMs - 1);
        });
        expect(screen.getByTestId(spinnerTestID).props.style).toBeDefined();
        expect(cancelAnimationSpy).not.toHaveBeenCalled();

        await act(() => {
          jest.advanceTimersByTime(1);
        });
        const stillSpinner = screen.getByTestId(spinnerTestID);
        expect(stillSpinner.props.style).toBeUndefined();
        expect(getLucideGlyph(stillSpinner, LoaderCircle)).toBeTruthy();
        expect(animatedStyleSpy).not.toHaveBeenCalled();
        expect(cancelAnimationSpy).toHaveBeenCalled();
      });

      /**
       * FlashList recycles a row's instance into another row, so the expiry is
       * keyed on the testID (which carries the session) rather than held as a
       * plain flag: the new row starts its own spin and its own full window
       * instead of inheriting a stopped one. `rerender` keeps the SAME
       * instance, which is the whole point: a second `render` would be a fresh
       * tree with fresh state and could not tell the two designs apart.
       */
      it('spins again, for a full window of its own, when the instance is recycled into another row', async () => {
        const { rerender } = await render(stepCard('card-first'));
        await act(() => {
          jest.advanceTimersByTime(holdAfterMs + 1);
        });
        expect(screen.getByTestId('card-first-status-bar-spinner').props.style).toBeUndefined();

        const withRepeatSpy = jest.spyOn(Reanimated, 'withRepeat');
        await rerender(stepCard('card-second'));
        const recycledTestID = 'card-second-status-bar-spinner';
        expect(screen.getByTestId(recycledTestID).props.style).toBeDefined();
        expect(withRepeatSpy).toHaveBeenCalledWith(expect.anything(), -1, false);

        await act(() => {
          jest.advanceTimersByTime(holdAfterMs - 1);
        });
        expect(screen.getByTestId(recycledTestID).props.style).toBeDefined();
        await act(() => {
          jest.advanceTimersByTime(1);
        });
        expect(screen.getByTestId(recycledTestID).props.style).toBeUndefined();
      });

      /**
       * The OTHER way one instance is reused: the SAME card (same testID) moves
       * from one footer step to the next. A respawn's step can outlast the
       * whole window, and the "Starting agent..." that follows is a new step
       * the user is waiting on, so it spins for a window of its own. The footer
       * keys the spinner on its label to get that; without the key the card's
       * one StatusBar and StatusSpinner survive the step change and the new
       * step inherits the window the last one already used up, drawing a still
       * glyph from its first frame. The testID does not change between the two,
       * so the testID-keyed expiry cannot help here, and `rerender` keeps the
       * instance so only the key can tell them apart. (This once ran from
       * "Queued...", which is a still clock since task #141.)
       */
      it('spins again, for a full window of its own, when the same card moves from a step to "Starting agent..."', async () => {
        const footerCard = (sessionDisplay: TaskCardProps['sessionDisplay']): React.JSX.Element => (
          <ThemeProvider>
            <TaskCard
              testID={BASE_TEST_ID}
              task={boardTaskFixture()}
              statusKind={null}
              showTicketNumbers={false}
              sessionDisplay={sessionDisplay}
              usage={null}
              bodyText="A task worth doing."
              onPress={onPress}
            />
          </ThemeProvider>
        );
        const spinnerTestID = `${STATUS_BAR}-spinner`;

        const { rerender } = await render(footerCard(SPINNING_STEP));
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent(SPINNING_STEP.label);
        await act(() => {
          jest.advanceTimersByTime(holdAfterMs + 1);
        });
        // Control: the step's spin really is spent, so what follows cannot be
        // a window that was simply never used up.
        expect(screen.getByTestId(spinnerTestID).props.style).toBeUndefined();

        await rerender(footerCard({ kind: 'running', resuming: false }));
        expect(screen.getByTestId(`${STATUS_BAR}-label`)).toHaveTextContent('Starting agent...');
        expect(screen.getByTestId(spinnerTestID).props.style).toBeDefined();

        await act(() => {
          jest.advanceTimersByTime(holdAfterMs - 1);
        });
        expect(screen.getByTestId(spinnerTestID).props.style).toBeDefined();
        await act(() => {
          jest.advanceTimersByTime(1);
        });
        expect(screen.getByTestId(spinnerTestID).props.style).toBeUndefined();
      });
    });
  });

  describe('the column strip (Agents only)', () => {
    it('draws no strip when the caller passes none - the Board, where the column is the page being viewed', async () => {
      await renderTaskCard();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-column`)).toBeNull();
    });

    it('draws the strip, keyed off the card testID, when the Agents feed passes one', async () => {
      await renderTaskCard({
        columnStrip: {
          column: boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null }),
          track: [{ columnId: 'lane-doing', name: 'Doing', color: '#3fb950', state: 'current' }],
          projectName: 'Alpha',
          waitingSinceMs: null,
        },
      });
      expect(screen.getByTestId(`${BASE_TEST_ID}-column`)).toBeTruthy();
      expect(screen.getByTestId(`${BASE_TEST_ID}-column-project`)).toHaveTextContent('Alpha');
      expect(screen.getByTestId(`${BASE_TEST_ID}-column-marker`)).toBeTruthy();
    });

    /**
     * The project moved from a pill in the title row into the band: the title
     * row is the board's, and the pill was taking characters from the title.
     * The project must appear exactly once, in the band.
     */
    it('names the project once, in the band, never as a title-row pill', async () => {
      await renderTaskCard({
        columnStrip: { column: boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null }), track: [], projectName: 'Alpha', waitingSinceMs: null },
      });
      expect(screen.getAllByText('Alpha')).toHaveLength(1);
      expect(screen.queryByTestId(`${BASE_TEST_ID}-project`)).toBeNull();
    });

    /**
     * The section-change pulse is an absolutely positioned overlay, and the
     * strip's fill is opaque: whichever renders later paints on top. Rendered
     * before the strip, the pulse would tint the whole card except its top
     * band - invisible in any static render, so this pins the sibling order.
     */
    it('paints the overlay after the strip, so the pulse tints the band too', async () => {
      await render(
        <ThemeProvider>
          <TaskCard
            testID={BASE_TEST_ID}
            task={boardTaskFixture()}
            statusKind={null}
            showTicketNumbers={false}
            sessionDisplay={{ kind: 'none' }}
            usage={null}
            bodyText="A task worth doing."
            onPress={jest.fn()}
            columnStrip={{ column: boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null }), track: [], projectName: 'Alpha', waitingSinceMs: null }}
            overlay={<View testID="task-card-overlay" />}
          />
        </ThemeProvider>,
      );
      // Pre-order over the whole tree is render order, and neither node
      // contains the other, so a later index is a later-painted sibling branch.
      const renderOrder = screen.container.queryAll(() => true);
      const stripIndex = renderOrder.indexOf(screen.getByTestId(`${BASE_TEST_ID}-column`));
      const overlayIndex = renderOrder.indexOf(screen.getByTestId('task-card-overlay'));
      expect(stripIndex).toBeGreaterThanOrEqual(0);
      expect(overlayIndex).toBeGreaterThan(stripIndex);
    });

    it('still draws the band for an unlocated task, with no marker', async () => {
      await renderTaskCard({ columnStrip: { column: null, track: [], projectName: 'Alpha', waitingSinceMs: null } });
      expect(screen.getByTestId(`${BASE_TEST_ID}-column`)).toBeTruthy();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-column-marker`)).toBeNull();
    });
  });

  /**
   * The desktop card's link row (kangentic #1317, #1342; task #180 item 13;
   * task #185): the issue, the artifacts and then the pull request, under the
   * title, each an equal share, two to a row. What each PR state looks like is
   * `prCardPresentation`'s, pinned in its own unit test; these pin that the
   * card draws it.
   */
  describe('the link row', () => {
    const OPEN_PR = boardTaskFixture({ pr_number: 42, pr_url: 'https://github.com/example/repo/pull/42', pr_state: 'open', pr_merge_readiness: 'ready' });

    function pillStyle(testID: string): ViewStyle {
      return StyleSheet.flatten(screen.getByTestId(testID).props.style as StyleProp<ViewStyle>) ?? {};
    }

    it('draws no row for a card with no links', async () => {
      await renderTaskCard({ task: OPEN_PR, links: null });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-links`)).toBeNull();
    });

    it('draws the number, the state icon and the word, in the state\'s color', async () => {
      await renderTaskCard({ task: OPEN_PR, links: { issues: null, pullRequest: { onOpen: jest.fn() }, artifacts: null } });

      const pill = screen.getByTestId(`${BASE_TEST_ID}-pr`);
      expect(pill).toHaveTextContent('#42Ready');
      expect(getLucideGlyph(pill, GitPullRequest).props.stroke).toBe(darkTerminalTheme.colors.success);
      expect(getLucideGlyph(pill, CircleCheck).props.stroke).toBe(darkTerminalTheme.colors.success);
      expect(pillStyle(`${BASE_TEST_ID}-pr`)).toMatchObject({
        backgroundColor: hexWithAlpha(darkTerminalTheme.colors.success, 0.1),
        borderColor: hexWithAlpha(darkTerminalTheme.colors.success, 0.2),
      });
    });

    it('reads the readiness off a row that omits the field as plain open', async () => {
      // The key is DELETED, not set to undefined: that is the shape the wire
      // really sends, since the field is optional from protocol 0.13.1.
      const task = boardTaskFixture({ pr_number: 42, pr_url: 'https://github.com/example/repo/pull/42', pr_state: 'open' });
      delete task.pr_merge_readiness;
      await renderTaskCard({ task, links: { issues: null, pullRequest: { onOpen: jest.fn() }, artifacts: null } });

      expect(screen.getByTestId(`${BASE_TEST_ID}-pr`)).toHaveTextContent('#42Open');
    });

    it.each([
      ['merged', GitMerge, darkTerminalTheme.colors.merged, '#42Merged'],
      ['closed', GitPullRequestClosed, darkTerminalTheme.colors.textSecondary, '#42Closed'],
      ['draft', GitPullRequestDraft, darkTerminalTheme.colors.textSecondary, '#42Draft'],
    ] as const)('draws a %s pull request as its own glyph, and never its stale verdict', async (prState, glyph, color, text) => {
      await renderTaskCard({
        task: boardTaskFixture({ pr_number: 42, pr_url: 'https://github.com/example/repo/pull/42', pr_state: prState, pr_merge_readiness: 'ready' }),
        links: { issues: null, pullRequest: { onOpen: jest.fn() }, artifacts: null },
      });

      const pill = screen.getByTestId(`${BASE_TEST_ID}-pr`);
      expect(getLucideGlyph(pill, glyph).props.stroke).toBe(color);
      expect(lucideGlyphs(pill, CircleCheck)).toHaveLength(0);
      expect(pill).toHaveTextContent(text);
    });

    it('says the number, the state and how fresh it is to a screen reader', async () => {
      await renderTaskCard({ task: OPEN_PR, links: { issues: null, pullRequest: { onOpen: jest.fn() }, artifacts: null } });
      expect(screen.getByTestId(`${BASE_TEST_ID}-pr`).props.accessibilityLabel).toBe(
        `Pull request #42 ready to merge, ${PR_READINESS_FRESHNESS_CAVEAT}`,
      );
    });

    it('names one artifact with no chevron, and several by the first with one', async () => {
      await renderTaskCard({ links: { issues: null, pullRequest: null, artifacts: { firstName: 'Sign-in flow', firstPlatformId: null, count: 1, onOpen: jest.fn() } } });
      expect(screen.getByTestId(`${BASE_TEST_ID}-artifacts`)).toHaveTextContent('Sign-in flow');
      expect(lucideGlyphs(screen.getByTestId(`${BASE_TEST_ID}-artifacts`), ChevronDown)).toHaveLength(0);

      await renderTaskCard({ links: { issues: null, pullRequest: null, artifacts: { firstName: 'Redirect review', firstPlatformId: null, count: 2, onOpen: jest.fn() } } });
      expect(screen.getByTestId(`${BASE_TEST_ID}-artifacts`)).toHaveTextContent('Redirect review');
      expect(lucideGlyphs(screen.getByTestId(`${BASE_TEST_ID}-artifacts`), ChevronDown)).toHaveLength(1);
    });

    /**
     * Decision A1 (task #184): the artifact wears its tool's logo, the desktop
     * card's `ArtifactPlatformLogo`, and the plain link icon for any other
     * site. The pull request keeps its own glyph. Mutation seen failing:
     * CardLinkRow handing the logo no platform ("Unable to find an element
     * with testID: task-card-artifacts-logo-mark").
     */
    it('wears the first artifact\'s tool logo, and the pull request keeps its own glyph', async () => {
      await renderTaskCard({
        task: OPEN_PR,
        links: { issues: null, pullRequest: { onOpen: jest.fn() }, artifacts: { firstName: 'Checkout', firstPlatformId: 'figma', count: 1, onOpen: jest.fn() } },
      });
      const pill = screen.getByTestId(`${BASE_TEST_ID}-artifacts`);
      expect(screen.getByTestId(`${BASE_TEST_ID}-artifacts-logo-mark`)).toBeTruthy();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-artifacts-logo-link`)).toBeNull();
      expect(lucideGlyphs(pill, LinkHorizontal)).toHaveLength(0);
      expect(getLucideGlyph(screen.getByTestId(`${BASE_TEST_ID}-pr`), GitPullRequest)).toBeTruthy();
    });

    it('wears the plain link icon for a site with no logo', async () => {
      await renderTaskCard({ links: { issues: null, pullRequest: null, artifacts: { firstName: 'Notes', firstPlatformId: null, count: 1, onOpen: jest.fn() } } });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-artifacts-logo-mark`)).toBeNull();
      expect(lucideGlyphs(screen.getByTestId(`${BASE_TEST_ID}-artifacts-logo-link`), LinkHorizontal)).toHaveLength(1);
    });

    it('draws the artifacts before the pull request, as the desktop does, each an equal share', async () => {
      await renderTaskCard({
        task: OPEN_PR,
        links: { issues: null, pullRequest: { onOpen: jest.fn() }, artifacts: { firstName: 'Sign-in flow', firstPlatformId: null, count: 1, onOpen: jest.fn() } },
      });
      const renderOrder = screen.container.queryAll(() => true);
      const indexOf = (testID: string): number => renderOrder.indexOf(screen.getByTestId(testID));
      expect(indexOf(`${BASE_TEST_ID}-artifacts`)).toBeLessThan(indexOf(`${BASE_TEST_ID}-pr`));
      for (const testID of [`${BASE_TEST_ID}-artifacts`, `${BASE_TEST_ID}-pr`]) {
        expect(pillStyle(testID)).toMatchObject({ flexGrow: 1, flexShrink: 1, flexBasis: 0 });
      }
    });

    it('opens the pill\'s own link on a tap and the card\'s menu on a hold, never the card', async () => {
      const onPress = jest.fn();
      const onLongPress = jest.fn();
      const onOpen = jest.fn();
      await renderTaskCard({ task: OPEN_PR, onPress, onLongPress, links: { issues: null, pullRequest: { onOpen }, artifacts: null } });

      await fireEvent.press(screen.getByTestId(`${BASE_TEST_ID}-pr`));
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onPress).not.toHaveBeenCalled();

      await fireEvent(screen.getByTestId(`${BASE_TEST_ID}-pr`), 'longPress');
      expect(onLongPress).toHaveBeenCalledTimes(1);
    });

    it('gives the 22 pt pill a 44 pt touch area', async () => {
      await renderTaskCard({ task: OPEN_PR, links: { issues: null, pullRequest: { onOpen: jest.fn() }, artifacts: null } });
      const pill = screen.getByTestId(`${BASE_TEST_ID}-pr`);
      expect((pillStyle(`${BASE_TEST_ID}-pr`).minHeight as number) + pill.props.hitSlop.top + pill.props.hitSlop.bottom).toBe(44);
    });

    it('draws a pull request with no https link, and does not press', async () => {
      const onPress = jest.fn();
      await renderTaskCard({ task: boardTaskFixture({ pr_number: 42, pr_state: 'open' }), onPress, links: { issues: null, pullRequest: { onOpen: null }, artifacts: null } });
      expect(screen.getByTestId(`${BASE_TEST_ID}-pr`)).toHaveTextContent('#42Open');
      expect(screen.getByTestId(`${BASE_TEST_ID}-pr`).props.accessibilityRole).toBeUndefined();
      expect(screen.getByTestId(BASE_TEST_ID).props.accessibilityActions).toBeUndefined();
    });

    it('offers each link as an action on the card, which is one node to VoiceOver', async () => {
      const openPullRequest = jest.fn();
      const openArtifacts = jest.fn();
      await renderTaskCard({
        task: OPEN_PR,
        links: { issues: null, pullRequest: { onOpen: openPullRequest }, artifacts: { firstName: 'Sign-in flow', firstPlatformId: null, count: 2, onOpen: openArtifacts } },
      });
      const card = screen.getByTestId(BASE_TEST_ID);
      expect((card.props.accessibilityActions as { label: string }[]).map((action) => action.label)).toEqual(['Open artifacts', 'Open pull request']);

      await fireEvent(card, 'accessibilityAction', { nativeEvent: { actionName: 'open-pull-request' } });
      expect(openPullRequest).toHaveBeenCalledTimes(1);
      expect(openArtifacts).not.toHaveBeenCalled();
    });

    /**
     * The issue pill (task #185): the desktop's `IssueChip` card variant, ahead
     * of the artifacts. Mutations seen failing: `prOnOwnRow` held false (the
     * three-pill case found no PR row), the issue pill drawn after the
     * artifacts (the order case), and the chevron drawn for one issue.
     */
    describe('the issue pill', () => {
      function issueLinks(overrides: Partial<NonNullable<CardLinks['issues']>> = {}): NonNullable<CardLinks['issues']> {
        return {
          firstLabel: 'Sign-in drops the return path',
          firstDisplayId: '#212',
          firstTitle: 'Sign-in drops the return path',
          firstPlatformId: 'github',
          count: 1,
          onOpen: jest.fn(),
          ...overrides,
        };
      }
      const artifactLinks = (): NonNullable<CardLinks['artifacts']> => ({
        firstName: 'Sign-in flow',
        firstPlatformId: 'figma',
        count: 2,
        onOpen: jest.fn(),
      });

      it('names one issue with no chevron, and several by the first with one', async () => {
        await renderTaskCard({ links: { issues: issueLinks(), pullRequest: null, artifacts: null } });
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues`)).toHaveTextContent('Sign-in drops the return path');
        expect(lucideGlyphs(screen.getByTestId(`${BASE_TEST_ID}-issues`), ChevronDown)).toHaveLength(0);

        await renderTaskCard({ links: { issues: issueLinks({ count: 2 }), pullRequest: null, artifacts: null } });
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues`)).toHaveTextContent('Sign-in drops the return path');
        expect(lucideGlyphs(screen.getByTestId(`${BASE_TEST_ID}-issues`), ChevronDown)).toHaveLength(1);
      });

      it('shows the id it is given for an issue with no title, a cross-repository merge request\'s `!12` included', async () => {
        await renderTaskCard({
          links: { issues: issueLinks({ firstLabel: '!12', firstDisplayId: '!12', firstTitle: null, firstPlatformId: 'gitlab' }), pullRequest: null, artifacts: null },
        });
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues`)).toHaveTextContent('!12');
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues`).props.accessibilityLabel).toBe('Open issue !12');
      });

      it('wears the tracker\'s logo (decision A1), and the plain link icon for a tracker with none', async () => {
        await renderTaskCard({ links: { issues: issueLinks(), pullRequest: null, artifacts: null } });
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues-logo-mark`)).toBeTruthy();

        await renderTaskCard({ links: { issues: issueLinks({ firstPlatformId: null }), pullRequest: null, artifacts: null } });
        expect(screen.queryByTestId(`${BASE_TEST_ID}-issues-logo-mark`)).toBeNull();
        expect(lucideGlyphs(screen.getByTestId(`${BASE_TEST_ID}-issues-logo-link`), LinkHorizontal)).toHaveLength(1);
      });

      it('tells a screen reader the issue and its title, or how many there are', async () => {
        await renderTaskCard({ links: { issues: issueLinks(), pullRequest: null, artifacts: null } });
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues`).props.accessibilityLabel).toBe('Open issue #212, Sign-in drops the return path');

        await renderTaskCard({ links: { issues: issueLinks({ count: 3 }), pullRequest: null, artifacts: null } });
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues`).props.accessibilityLabel).toBe('3 issues');
      });

      it('draws the issue, then the artifacts, then the pull request', async () => {
        await renderTaskCard({ task: OPEN_PR, links: { issues: issueLinks(), pullRequest: { onOpen: jest.fn() }, artifacts: artifactLinks() } });
        const renderOrder = screen.container.queryAll(() => true);
        const indexOf = (testID: string): number => renderOrder.indexOf(screen.getByTestId(testID));
        expect(indexOf(`${BASE_TEST_ID}-issues`)).toBeLessThan(indexOf(`${BASE_TEST_ID}-artifacts`));
        expect(indexOf(`${BASE_TEST_ID}-artifacts`)).toBeLessThan(indexOf(`${BASE_TEST_ID}-pr`));
      });

      it('puts the pull request on a row of its own when all three are there, as the desktop does', async () => {
        await renderTaskCard({ task: OPEN_PR, links: { issues: issueLinks(), pullRequest: { onOpen: jest.fn() }, artifacts: artifactLinks() } });
        const prRow = screen.getByTestId(`${BASE_TEST_ID}-links-pr-row`);
        expect(within(prRow).getByTestId(`${BASE_TEST_ID}-pr`)).toBeTruthy();
        expect(within(prRow).queryByTestId(`${BASE_TEST_ID}-issues`)).toBeNull();
        expect(within(prRow).queryByTestId(`${BASE_TEST_ID}-artifacts`)).toBeNull();
      });

      it.each([
        ['an issue and a pull request', { artifacts: null }],
        ['an issue and artifacts', { pullRequest: null }],
      ] as const)('keeps %s on one row', async (_label, absent) => {
        await renderTaskCard({ task: OPEN_PR, links: { issues: issueLinks(), pullRequest: { onOpen: jest.fn() }, artifacts: artifactLinks(), ...absent } });
        expect(screen.queryByTestId(`${BASE_TEST_ID}-links-pr-row`)).toBeNull();
        expect(screen.getByTestId(`${BASE_TEST_ID}-issues`)).toBeTruthy();
      });

      it('opens the issue on a tap and the card\'s menu on a hold, never the card', async () => {
        const onPress = jest.fn();
        const onLongPress = jest.fn();
        const issues = issueLinks();
        await renderTaskCard({ onPress, onLongPress, links: { issues, pullRequest: null, artifacts: null } });

        await fireEvent.press(screen.getByTestId(`${BASE_TEST_ID}-issues`));
        expect(issues.onOpen).toHaveBeenCalledTimes(1);
        expect(onPress).not.toHaveBeenCalled();

        await fireEvent(screen.getByTestId(`${BASE_TEST_ID}-issues`), 'longPress');
        expect(onLongPress).toHaveBeenCalledTimes(1);
      });

      it('offers the issue first among the card\'s actions, in the row\'s order', async () => {
        const issues = issueLinks({ count: 2 });
        await renderTaskCard({ task: OPEN_PR, links: { issues, pullRequest: { onOpen: jest.fn() }, artifacts: artifactLinks() } });
        const card = screen.getByTestId(BASE_TEST_ID);
        expect((card.props.accessibilityActions as { label: string }[]).map((action) => action.label)).toEqual([
          'Open issues',
          'Open artifacts',
          'Open pull request',
        ]);

        await fireEvent(card, 'accessibilityAction', { nativeEvent: { actionName: 'open-issues' } });
        expect(issues.onOpen).toHaveBeenCalledTimes(1);
      });

      it('names the action for one issue in the singular', async () => {
        await renderTaskCard({ links: { issues: issueLinks(), pullRequest: null, artifacts: null } });
        expect((screen.getByTestId(BASE_TEST_ID).props.accessibilityActions as { label: string }[]).map((action) => action.label)).toEqual(['Open issue']);
      });
    });
  });

  /**
   * The title row since kangentic #1160 (task #159): status mark, title, `#N`,
   * then the priority meter, each drawn only when it applies, as the desktop's
   * `task-card-priority.spec.ts` pins its own row. Mutations seen
   * failing: the meter rendered ahead of `#N` (every order case with both), and
   * the meter left in the labels row (the order cases and the no-labels case).
   */
  describe('the title row', () => {
    const TITLE_ROW_PARTS = ['status', 'title', 'display-id', 'priority'] as const;

    /** The title row's parts that rendered, in render order. */
    function titleRowOrder(): string[] {
      const renderOrder = screen.container.queryAll(() => true);
      return TITLE_ROW_PARTS.map((part) => ({ part, index: renderOrder.findIndex((instance) => instance.props.testID === `${BASE_TEST_ID}-${part}`) }))
        .filter(({ index }) => index >= 0)
        .sort((left, right) => left.index - right.index)
        .map(({ part }) => part);
    }

    const FULL_ROW: Partial<TaskCardProps> = {
      statusKind: 'working',
      sessionDisplay: { kind: 'running', resuming: false },
      showTicketNumbers: true,
      priorityLevel: URGENT,
    };

    it('reads status, title, #N, meter when every slot applies', async () => {
      await renderTaskCard(FULL_ROW);
      expect(titleRowOrder()).toEqual(['status', 'title', 'display-id', 'priority']);
    });

    it.each([
      { slot: 'no status mark', overrides: { statusKind: null }, expected: ['title', 'display-id', 'priority'] },
      { slot: 'Ticket Numbers off', overrides: { showTicketNumbers: false }, expected: ['status', 'title', 'priority'] },
      { slot: 'no priority (the scale bottom)', overrides: { priorityLevel: null }, expected: ['status', 'title', 'display-id'] },
    ])('keeps the order and closes up with $slot', async ({ overrides, expected }) => {
      await renderTaskCard({ ...FULL_ROW, ...overrides });
      expect(titleRowOrder()).toEqual(expected);
    });

    it("names the level for a screen reader on the meter's wrapper", async () => {
      await renderTaskCard({ priorityLevel: URGENT });
      expect(screen.getByTestId(`${BASE_TEST_ID}-priority`).props.accessibilityLabel).toBe('Priority: Urgent');
    });

    it('draws no meter with the rest of the reference chrome when showMetaRow is false', async () => {
      await renderTaskCard({ priorityLevel: URGENT, showMetaRow: false });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-priority`)).toBeNull();
    });

    it('closes up with the desktop\'s Priority switch off, as for a task with no priority', async () => {
      await renderTaskCard({ ...FULL_ROW, showPriority: false });
      expect(titleRowOrder()).toEqual(['status', 'title', 'display-id']);
    });
  });

  /**
   * The desktop's Settings > Task > Cards switches (protocol 0.29.0,
   * desktop 18f351747): Priority off hides the meter, Labels off hides the
   * labels row, and neither touches the link row or the attachment count,
   * which is why they are not `showMetaRow`. Mutations seen failing: either
   * switch left out of its gate (the off cases), and either switch wired
   * through `showMetaRow` (the link row and attachment case).
   */
  describe('the desktop\'s card switches', () => {
    const LABELLED_PRIORITY_TASK = boardTaskFixture({ labels: ['backend'], pr_number: 42, pr_state: 'open' });

    it('draws the meter and the labels by default', async () => {
      await renderTaskCard({ task: LABELLED_PRIORITY_TASK, priorityLevel: URGENT });
      expect(screen.getByTestId(`${BASE_TEST_ID}-priority`)).toBeTruthy();
      expect(screen.getByTestId(`${BASE_TEST_ID}-labels`)).toHaveTextContent('backend');
    });

    it('hides only the meter with Priority off', async () => {
      await renderTaskCard({ task: LABELLED_PRIORITY_TASK, priorityLevel: URGENT, showPriority: false });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-priority`)).toBeNull();
      expect(screen.getByTestId(`${BASE_TEST_ID}-labels`)).toHaveTextContent('backend');
    });

    it('hides only the labels row with Labels off', async () => {
      await renderTaskCard({ task: LABELLED_PRIORITY_TASK, priorityLevel: URGENT, showLabels: false });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-labels`)).toBeNull();
      expect(screen.queryByText('backend')).toBeNull();
      expect(screen.getByTestId(`${BASE_TEST_ID}-priority`)).toBeTruthy();
    });

    it('keeps the link row and the attachment count with both off', async () => {
      await renderTaskCard({
        task: boardTaskFixture({ labels: ['backend'], pr_number: 42, pr_state: 'open', attachment_count: 2 }),
        links: { issues: null, pullRequest: { onOpen: null }, artifacts: null },
        priorityLevel: URGENT,
        showPriority: false,
        showLabels: false,
      });
      expect(screen.getByTestId(`${BASE_TEST_ID}-pr`)).toBeTruthy();
      expect(screen.getByTestId(`${BASE_TEST_ID}-attachments`)).toBeTruthy();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-priority`)).toBeNull();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-labels`)).toBeNull();
    });
  });

  /**
   * The meter's bars, from meter.json's rules (src/lib/priorityMeter.ts, whose
   * unit test runs the package's own tables): one bar per level above the
   * bottom, lit from the left, unlit at 0.3, in the level's color.
   */
  describe('the priority meter', () => {
    function barStyle(bar: TestInstance): ViewStyle {
      return StyleSheet.flatten(bar.props.style as StyleProp<ViewStyle>) ?? {};
    }

    function barOpacities(): number[] {
      const opacities: number[] = [];
      for (let barIndex = 0; ; barIndex += 1) {
        const bar = screen.queryByTestId(`${BASE_TEST_ID}-priority-bar-${barIndex}`);
        if (bar === null) return opacities;
        opacities.push(barStyle(bar).opacity as number);
      }
    }

    it('lights every bar of a five-level scale for Urgent, in its color', async () => {
      await renderTaskCard({ priorityLevel: URGENT });
      expect(barOpacities()).toEqual([1, 1, 1, 1]);
      expect(barStyle(screen.getByTestId(`${BASE_TEST_ID}-priority-bar-0`)).backgroundColor).toBe(URGENT.color);
    });

    it('lights one bar for Low and leaves the rest at the unlit opacity', async () => {
      await renderTaskCard({ priorityLevel: { label: 'Low', color: '#3b82f6', level: 1, levelCount: 5 } });
      expect(barOpacities()).toEqual([1, 0.3, 0.3, 0.3]);
    });

    it('lights every bar for a level past the end of the scale', async () => {
      await renderTaskCard({ priorityLevel: { label: 'P7', color: '#6b7280', level: 7, levelCount: 5 } });
      expect(barOpacities()).toEqual([1, 1, 1, 1]);
    });
  });

  /**
   * A card with a priority and no labels has no labels row: the priority moved
   * to the title row. Mutation seen failing: `|| priorityShown` put back into
   * `hasMetaRow`, which mounts an empty row.
   */
  describe('the labels row', () => {
    it('is absent on a card with a priority and no labels', async () => {
      await renderTaskCard({ priorityLevel: URGENT, task: boardTaskFixture({ labels: [] }) });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-labels`)).toBeNull();
    });

    it('draws the labels alone, with no priority inside it', async () => {
      await renderTaskCard({ priorityLevel: URGENT, task: boardTaskFixture({ labels: ['backend'] }) });
      const labelsRow = screen.getByTestId(`${BASE_TEST_ID}-labels`);
      expect(labelsRow).toHaveTextContent('backend');
      const priorityInsideRow = screen.container
        .queryAll((instance) => instance.props.testID === `${BASE_TEST_ID}-priority`)
        .some((instance) => {
          for (let ancestor = instance.parent; ancestor !== null; ancestor = ancestor.parent) {
            if (ancestor === labelsRow) return true;
          }
          return false;
        });
      expect(priorityInsideRow).toBe(false);
    });
  });

  describe('label overflow', () => {
    const manyLabels = ['backend', 'notifications', 'migration', 'breaking-change', 'p0'];

    it('shows the fallback limit (3) before the labels row has been measured', async () => {
      await renderTaskCard({ task: boardTaskFixture({ labels: manyLabels }) });

      expect(screen.getByText('backend')).toBeTruthy();
      expect(screen.getByText('notifications')).toBeTruthy();
      expect(screen.getByText('migration')).toBeTruthy();
      expect(screen.queryByText('breaking-change')).toBeNull();
      expect(screen.queryByText('p0')).toBeNull();
      expect(screen.getByText('+2')).toBeTruthy();
    });

    it('recomputes the visible count once the labels row reports its real width', async () => {
      await renderTaskCard({ task: boardTaskFixture({ labels: manyLabels }) });

      const labelsRow = findAncestorWithLayoutHandler(screen.getByText('backend'));
      await fireEvent(labelsRow, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 24 } } });

      // At 300px, computeVisibleLabelCount fits exactly 2 (see labelFit.test.ts).
      expect(screen.getByText('backend')).toBeTruthy();
      expect(screen.getByText('notifications')).toBeTruthy();
      expect(screen.queryByText('migration')).toBeNull();
      expect(screen.getByText('+3')).toBeTruthy();
    });
  });

  /**
   * The labels have their row to themselves now that the priority is a meter
   * in the title row (task #159), so a card with a priority fits exactly as
   * many labels as the same card without one. Mutation seen failing: the old
   * pill reserve put back (`FALLBACK_LABEL_LIMIT - 1` before measuring, and
   * 84px off the measured width).
   */
  describe('label overflow on a card with a priority', () => {
    const manyLabels = ['backend', 'notifications', 'migration', 'breaking-change', 'p0'];

    it('shows the full fallback limit before the row is measured', async () => {
      await renderTaskCard({ priorityLevel: URGENT, task: boardTaskFixture({ labels: manyLabels }) });

      expect(screen.getByText('backend')).toBeTruthy();
      expect(screen.getByText('notifications')).toBeTruthy();
      expect(screen.getByText('migration')).toBeTruthy();
      expect(screen.getByText('+2')).toBeTruthy();
    });

    it('fits the labels to the whole measured width', async () => {
      await renderTaskCard({ priorityLevel: URGENT, task: boardTaskFixture({ labels: manyLabels }) });

      const labelsRow = findAncestorWithLayoutHandler(screen.getByText('backend'));
      // At 300px two labels fit (see 'label overflow'), priority or not.
      await fireEvent(labelsRow, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 24 } } });

      expect(screen.getByText('backend')).toBeTruthy();
      expect(screen.getByText('notifications')).toBeTruthy();
      expect(screen.getByText('+3')).toBeTruthy();
    });
  });

  /**
   * The desktop's attachment count (#159 decision A1): a paperclip and the
   * number in the footer slot, only on a task with no session at all and no
   * other footer (task-card-view.tsx: `attachment_count > 0 &&
   * displayState.kind === 'none' && !idleFooter`), and not on an archived row,
   * which the desktop draws as its compact Done card. Mutations seen failing:
   * the `session_id` gate dropped (the ended-session case), the archived gate
   * dropped (the archived case), and the status footer no longer winning (the
   * waiting and start-blocked cases).
   */
  describe('the attachment count', () => {
    it('shows the count on a task with no session', async () => {
      await renderTaskCard({ task: boardTaskFixture({ attachment_count: 2 }) });
      const attachments = screen.getByTestId(`${BASE_TEST_ID}-attachments`);
      expect(attachments.props.accessibilityLabel).toBe('2 attachments');
      expect(screen.getByTestId(`${BASE_TEST_ID}-attachments-count`)).toHaveTextContent('2');
    });

    it('says one attachment in the singular', async () => {
      await renderTaskCard({ task: boardTaskFixture({ attachment_count: 1 }) });
      expect(screen.getByTestId(`${BASE_TEST_ID}-attachments`).props.accessibilityLabel).toBe('1 attachment');
    });

    it.each<{ case: string; overrides: Partial<TaskCardProps> }>([
      { case: 'no attachments', overrides: { task: boardTaskFixture({ attachment_count: 0 }) } },
      {
        case: 'an ended session the phone holds no entry for (the desktop calls it exited)',
        overrides: { task: boardTaskFixture({ attachment_count: 2, session_id: 'session-ended' }) },
      },
      {
        case: 'an archived task (the desktop draws its compact Done card)',
        overrides: { task: boardTaskFixture({ attachment_count: 2, archived_at: '2026-11-20T00:00:00.000Z' }) },
      },
      { case: 'a running session', overrides: { task: boardTaskFixture({ attachment_count: 2 }), sessionDisplay: { kind: 'running', resuming: false } } },
      { case: 'a paused session', overrides: { task: boardTaskFixture({ attachment_count: 2 }), sessionDisplay: { kind: 'suspended' } } },
      { case: 'the reference chrome off', overrides: { task: boardTaskFixture({ attachment_count: 2 }), showMetaRow: false } },
    ])('draws nothing for $case', async ({ overrides }) => {
      await renderTaskCard(overrides);
      expect(screen.queryByTestId(`${BASE_TEST_ID}-attachments`)).toBeNull();
    });

    it("gives the footer to a workflow task's wait, as the desktop's idle footer wins", async () => {
      await renderTaskCard({ task: boardTaskFixture({ attachment_count: 2 }), waiting: { label: 'Blocked by #14...', paused: false } });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-attachments`)).toBeNull();
      expect(screen.getByTestId(`${BASE_TEST_ID}-status-bar`)).toBeTruthy();
    });

    it('gives the footer to a start that never reached its agent', async () => {
      await renderTaskCard({ task: boardTaskFixture({ attachment_count: 2, start_blocked_reason: 'worktree-missing' }) });
      expect(screen.queryByTestId(`${BASE_TEST_ID}-attachments`)).toBeNull();
      expect(screen.getByTestId(`${BASE_TEST_ID}-status-bar`)).toBeTruthy();
    });
  });

  describe('the elapsed-wait label (in the band, since the card-composition review)', () => {
    const MINUTE = 60_000;
    const BODY_HEIGHT = 32;

    /**
     * Outside a NowTickProvider `useNowTick` freezes at mount, so "now" is
     * whatever Date.now() returns during render. Fake timers pin it, which is
     * what lets these assert an exact string rather than a regex.
     */
    async function renderWithWait(waitedMs: number | null): Promise<void> {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-09-13T12:00:00Z'));
      await renderTaskCard({
        bodyMinHeight: BODY_HEIGHT,
        bodyNumberOfLines: 2,
        columnStrip: {
          column: boardColumnFixture({ id: 'lane-doing', name: 'Doing', role: null }),
          track: [],
          projectName: 'Alpha',
          waitingSinceMs: waitedMs === null ? null : Date.now() - waitedMs,
        },
      });
    }

    afterEach(() => {
      jest.useRealTimers();
    });

    it('renders how long the session has been waiting, at its unchanged <card>-wait testID', async () => {
      await renderWithWait(4 * 60 * MINUTE + 7 * MINUTE);
      expect(screen.getByTestId(`${BASE_TEST_ID}-wait`)).toHaveTextContent('4h 7m');
    });

    /**
     * It moved from the end of the body line into the band. A label back on
     * the body line would put amber at the card's right edge again, under the
     * PR icon, which is the stacking the review removed.
     */
    it('renders inside the band, not on the body line', async () => {
      await renderWithWait(26 * MINUTE);
      const wait = screen.getByTestId(`${BASE_TEST_ID}-wait`);
      expect(screen.getByTestId(`${BASE_TEST_ID}-column`).queryAll(() => true)).toContain(wait);
      expect(findAncestorWithHeight(wait, BODY_HEIGHT)).toBeNull();
    });

    it('spells the span out for a screen reader, since "4h 7m" read alone says nothing', async () => {
      await renderWithWait(4 * 60 * MINUTE + 7 * MINUTE);
      expect(screen.getByTestId(`${BASE_TEST_ID}-wait`).props.accessibilityLabel).toBe('Waiting 4 hours 7 minutes');
    });

    /**
     * A row that has only just gone idle is not "waiting" in any sense the user
     * cares about, and a label blinking on at every turn boundary is exactly
     * the status filler the Agents feed deliberately has none of.
     */
    it('renders nothing at all below a minute - never "0m"', async () => {
      await renderWithWait(45_000);
      expect(screen.queryByTestId(`${BASE_TEST_ID}-wait`)).toBeNull();
      expect(screen.queryByText('0m')).toBeNull();
    });

    it('renders nothing for a working row, which passes null', async () => {
      await renderWithWait(null);
      expect(screen.queryByTestId(`${BASE_TEST_ID}-wait`)).toBeNull();
    });

    /**
     * The card's fixed body slot exists so a feed never moves under a reading
     * thumb; the wait label rides in the fixed-height band for the same reason.
     * A session crossing its first minute must not change the slot.
     */
    it('keeps the fixed body slot at exactly its reserved height', async () => {
      await renderWithWait(12 * MINUTE);
      const snippet = screen.getByTestId(`${BASE_TEST_ID}-snippet`);
      const slot = findAncestorWithHeight(snippet, BODY_HEIGHT);
      expect(slot).toBeTruthy();
    });
  });

  /**
   * The desktop's "Automations paused" strip (protocol 0.22.0, renamed in
   * kangentic #923, AutomationsDisabledStrip.tsx): the column strip's own
   * shell, the Ban glyph in the muted text color with no hue of its own, and
   * the desktop's tooltip as what a screen reader hears, since a phone has no
   * hover.
   */
  describe('automations strip', () => {
    const AUTOMATIONS_STRIP = `${BASE_TEST_ID}-automations-disabled`;

    it('draws the desktop strip across a held card', async () => {
      await renderTaskCard({ automationsDisabled: true });
      const strip = screen.getByTestId(AUTOMATIONS_STRIP);
      expect(strip).toHaveTextContent('Automations paused');
      expect(strip.props.accessibilityLabel).toBe(AUTOMATIONS_PAUSED_DESCRIPTION);
      const glyph = getLucideGlyph(screen.getByTestId(`${AUTOMATIONS_STRIP}-icon`), Ban);
      expect(glyph.props.stroke).toBe(darkTerminalTheme.colors.textMuted);
      expect(glyph.props.strokeWidth).toBe(2);
    });

    it("wears the column strip's shell, so the two bands cannot drift", async () => {
      await renderTaskCard({ automationsDisabled: true });
      const strip = StyleSheet.flatten(screen.getByTestId(AUTOMATIONS_STRIP).props.style as StyleProp<ViewStyle>) as ViewStyle;
      expect(strip.height).toBe(COLUMN_STRIP_HEIGHT);
      expect(strip.backgroundColor).toBe(darkTerminalTheme.colors.surfaceInset);
    });

    /**
     * The desktop's `cardStripBleedClass`: one wrapper takes the card's edges, so no strip carries a margin.
     *
     * Seen failing with `marginBottom: STRIP_GAP_BELOW` deleted from the bleed's
     * style: "Expected: 8, Received: undefined" on marginBottom.
     */
    it('sits in the bleed that cancels the card padding, carrying no margin of its own', async () => {
      await renderTaskCard({ automationsDisabled: true });
      const bleed = StyleSheet.flatten(screen.getByTestId(`${BASE_TEST_ID}-strips`).props.style as StyleProp<ViewStyle>) as ViewStyle;
      expect(bleed.marginTop).toBe(-darkTerminalTheme.spacing.md);
      expect(bleed.marginHorizontal).toBe(-darkTerminalTheme.spacing.md);
      // The bleed also owns the desktop's 8 below the strips (its STRIP_GAP_BELOW), the clip that rounds the first strip's fill, and the card's inner top radii.
      expect(bleed.marginBottom).toBe(8);
      expect(bleed.overflow).toBe('hidden');
      expect(bleed.borderTopLeftRadius).toBe(darkTerminalTheme.radii.md - StyleSheet.hairlineWidth);
      expect(bleed.borderTopRightRadius).toBe(darkTerminalTheme.radii.md - StyleSheet.hairlineWidth);
      const strip = StyleSheet.flatten(screen.getByTestId(AUTOMATIONS_STRIP).props.style as StyleProp<ViewStyle>) as ViewStyle;
      expect(strip.marginTop).toBeUndefined();
      expect(strip.marginBottom).toBeUndefined();
    });

    it('draws no strip, and no bleed, for a board task whose automations run', async () => {
      await renderTaskCard();
      expect(screen.queryByTestId(AUTOMATIONS_STRIP)).toBeNull();
      expect(screen.queryByTestId(`${BASE_TEST_ID}-strips`)).toBeNull();
    });

    /**
     * The Agents feed's held card, as the desktop's Agent Monitor card draws it
     * (kangentic #877): the automations strip on top, the column strip under
     * it, flush in one bleed.
     *
     * Seen failing, one mutation at a time: the one-slot rule this replaced
     * (`automationsDisabled && !columnStrip`; the bleed held only the column
     * strip), and the two strips swapped (the order read column first).
     */
    it('stacks the automations strip above the column strip when a card passes both', async () => {
      await renderTaskCard({
        automationsDisabled: true,
        columnStrip: { column: null, track: [], projectName: 'storefront-web', waitingSinceMs: null },
      });
      const stripOrder = screen
        .getByTestId(`${BASE_TEST_ID}-strips`)
        .children.filter((child): child is TestInstance => typeof child !== 'string')
        .map((child) => child.props.testID as string);
      expect(stripOrder).toEqual([AUTOMATIONS_STRIP, `${BASE_TEST_ID}-column`]);
      expect(screen.getByTestId(AUTOMATIONS_STRIP).props.accessibilityLabel).toBe(AUTOMATIONS_PAUSED_DESCRIPTION);
    });

    /**
     * A held workflow card (kangentic #923): the paused strip over the
     * workflow strip in one bleed, and the desktop's workflow tip, which says
     * the workflow leaves the task alone too. Mutation seen failing: passing
     * `inWorkflow={false}` from TaskCard read the ordinary tip instead.
     */
    it("stacks over a workflow strip and speaks the workflow's tip on a held workflow card", async () => {
      await renderTaskCard({
        task: boardTaskFixture({ automations_disabled: true, workflow: workflowWireFixture() }),
        automationsDisabled: true,
        columnStrip: {
          column: null,
          track: [],
          projectName: null,
          workflow: { title: 'Ship the checkout', colorSlot: 2, paused: false },
          waitingSinceMs: null,
        },
      });
      const stripOrder = screen
        .getByTestId(`${BASE_TEST_ID}-strips`)
        .children.filter((child): child is TestInstance => typeof child !== 'string')
        .map((child) => child.props.testID as string);
      expect(stripOrder).toEqual([AUTOMATIONS_STRIP, `${BASE_TEST_ID}-column`]);
      expect(screen.getByTestId(`${BASE_TEST_ID}-column-workflow-name`)).toHaveTextContent('Ship the checkout');
      expect(screen.getByTestId(AUTOMATIONS_STRIP).props.accessibilityLabel).toBe(WORKFLOW_AUTOMATIONS_PAUSED_DESCRIPTION);
    });

    /**
     * A held workflow card on the Agents feed (task #184, decision C3): three
     * strips in the one bleed, the paused strip, then the project, then the
     * workflow. Mutation seen failing: TaskCard not passing `splitWorkflow`
     * through to the band left two.
     */
    it('stacks three strips on a held Agents workflow card, the workflow last', async () => {
      await renderTaskCard({
        task: boardTaskFixture({ automations_disabled: true, workflow: workflowWireFixture() }),
        automationsDisabled: true,
        columnStrip: {
          column: null,
          track: [],
          projectName: 'storefront-web',
          workflow: { title: 'Ship the checkout', colorSlot: 2, paused: false },
          splitWorkflow: true,
          waitingSinceMs: null,
        },
      });
      const stripOrder = screen
        .getByTestId(`${BASE_TEST_ID}-strips`)
        .children.filter((child): child is TestInstance => typeof child !== 'string')
        .map((child) => child.props.testID as string);
      expect(stripOrder).toEqual([AUTOMATIONS_STRIP, `${BASE_TEST_ID}-column`, `${BASE_TEST_ID}-column-workflow-strip`]);
    });
  });
});

/** Walks up from a node to the ancestor whose style fixes the given height. */
function findAncestorWithHeight(instance: TestInstance, height: number): TestInstance | null {
  let currentInstance: TestInstance | null = instance;
  while (currentInstance !== null) {
    const style: unknown = currentInstance.props.style;
    if (style !== null && typeof style === 'object' && (style as { height?: number }).height === height) {
      return currentInstance;
    }
    currentInstance = currentInstance.parent;
  }
  return null;
}
