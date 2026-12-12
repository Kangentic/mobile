import React from 'react';
import { Dimensions, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';
import type { BoardTaskWire } from '@kangentic/protocol';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { ProjectPickerScreen } from '@/screens/ProjectPickerScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { boardTaskFixture, streamSnapshotFixture } from '@/devsupport/desktopFixtures';
import {
  clampSheetContentHeight,
  LIST_FLOOR_HEIGHT,
  PICKER_FILTER_EXTRA_HEIGHT,
  PICKER_SHEET_RESERVED_HEIGHT,
  SHEET_CONTENT_CEILING,
  SHEET_KEYBOARD_ALLOWANCE,
} from '@/lib/sheetContentHeights';

/**
 * Returns the nearest HOST ancestor of a queried host node, so the caller can
 * assert that ancestor IS the SheetScrollerSlot's View rather than merely that
 * a slot exists somewhere above it. Test Renderer (RNTL 14) only exposes host
 * instances, so `parent` is already the nearest host: there are no composite
 * wrapper layers to skip any more, which the previous react-test-renderer
 * helper had to walk past. Stopping at anything but the nearest host would let
 * a slot that wraps the wrong element (e.g. the whole Stack, which is exactly
 * the misplacement SheetScrollerSlot's own invariant comment warns against)
 * pass this check by accident.
 */
function nearestHostAncestor(instance: TestInstance): TestInstance {
  const hostAncestor = instance.parent;
  if (hostAncestor === null) {
    throw new Error('expected a host ancestor');
  }
  return hostAncestor;
}

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), back: mockBack, push: jest.fn() }),
}));

function renderProjectPicker(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <ProjectPickerScreen />
    </ThemeProvider>,
  );
}

describe('ProjectPickerScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useBoardStore.getState().reset();
    useBoardStore.setState({
      projects: [
        { id: 'project-1', name: 'Alpha' },
        { id: 'project-2', name: 'Beta' },
      ],
    });
  });

  /** With nothing chosen yet the board shows the first project, so the picker must agree. */
  it('marks the first project selected before an explicit choice', async () => {
    await renderProjectPicker();
    expect(screen.getByTestId('board-project-project-1').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('board-project-project-2').props.accessibilityState.selected).toBe(false);
  });

  /**
   * Regression cover for task #113 change 5: the rows were bare text on the
   * sheet, with the current project the only one drawn at all (an accent wash
   * and no outline). Every row is a raised button now, and the selected one
   * takes the accent wash with the muted accent outline.
   */
  it('draws an unselected row raised, with a hairline outline', async () => {
    await renderProjectPicker();

    const unselectedRow = StyleSheet.flatten(screen.getByTestId('board-project-project-2').props.style as StyleProp<ViewStyle>) as ViewStyle;
    expect(unselectedRow.backgroundColor).toBe(darkTerminalTheme.colors.surfaceRaised);
    expect(unselectedRow.borderColor).toBe(darkTerminalTheme.colors.border);
    expect(unselectedRow.borderWidth).toBe(StyleSheet.hairlineWidth);
  });

  it('draws the selected row with the accent wash and the muted accent outline', async () => {
    await renderProjectPicker();

    const selectedRow = StyleSheet.flatten(screen.getByTestId('board-project-project-1').props.style as StyleProp<ViewStyle>) as ViewStyle;
    expect(selectedRow.backgroundColor).toBe(darkTerminalTheme.colors.accentSubtle);
    expect(selectedRow.borderColor).toBe(darkTerminalTheme.colors.accentMuted);
    expect(selectedRow.borderWidth).toBe(StyleSheet.hairlineWidth);
  });

  it('writes the choice to the store and dismisses', async () => {
    await renderProjectPicker();

    await fireEvent.press(screen.getByTestId('board-project-project-2'));

    expect(useBoardStore.getState().selectedProjectId).toBe('project-2');
    expect(mockBack).toHaveBeenCalled();
  });

  it('reflects an already-selected project', async () => {
    useBoardStore.getState().selectProject('project-2');
    await renderProjectPicker();

    expect(screen.getByTestId('board-project-project-2').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('board-project-project-1').props.accessibilityState.selected).toBe(false);
  });

  /**
   * The groups list and the project list are two separate desktop reads, so
   * they can legitimately arrive out of step: a project can carry a groupId
   * the phone has never seen a group for. Dropping it would make a paired
   * project unreachable from the only screen that can switch to it.
   */
  it('still shows a project whose groupId matches no known group, rather than dropping it', async () => {
    useBoardStore.setState({
      projects: [
        { id: 'project-1', name: 'Alpha', groupId: 'real-group', position: 0 },
        { id: 'project-2', name: 'Beta', groupId: 'ghost-group', position: 1 },
      ],
      projectGroups: [{ id: 'real-group', name: 'Real Group', position: 0 }],
    });

    await renderProjectPicker();

    expect(screen.getByTestId('board-project-project-1')).toBeTruthy();
    expect(screen.getByTestId('board-project-project-2')).toBeTruthy();
  });

  /**
   * The null-groupId bucket and every orphaned-group bucket are concatenated
   * and then re-sorted by position TOGETHER, not left in Map insertion
   * order. The fixture below deliberately lists the higher-position project
   * FIRST (so it is the first key the Map sees) and the lower-position
   * orphaned-group project SECOND, which is the one arrangement Map
   * insertion order and position order actually disagree on.
   */
  it('orders the ungrouped section by position across the null bucket and orphan buckets combined', async () => {
    useBoardStore.setState({
      projects: [
        { id: 'project-late', name: 'Late (position 5)', groupId: null, position: 5 },
        { id: 'project-early', name: 'Early (position 1)', groupId: 'ghost-group', position: 1 },
      ],
      projectGroups: [],
    });

    await renderProjectPicker();

    const rows = screen.getAllByRole('radio');
    expect(rows.map((row) => row.props.testID)).toEqual(['board-project-project-early', 'board-project-project-late']);
  });
});

/**
 * Each row carries its project's live agent status. A task's agent reaches its
 * project session -> task -> board; a Command Terminal (protocol 0.20.0) has no
 * task at all, so it must be attributed by the project it was registered
 * under. The terminal's project here has NO board and no task, so a count can
 * only have come from the terminal path and never from a task lookup.
 */
describe('ProjectPickerScreen per-project agent counts', () => {
  beforeEach(() => {
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
    useBoardStore.setState({
      projects: [
        { id: 'project-1', name: 'Alpha' },
        { id: 'project-2', name: 'Beta' },
      ],
      boardsByProjectId: {
        'project-1': {
          columns: [],
          tasksById: { 'task-1': boardTaskFixture({ id: 'task-1' }) },
          snapshotAt: 0,
          showTicketNumbers: true,
          view: 'full',
          taskCountsByColumnId: {},
          commandTerminals: [],
          commandTerminalsOffered: false,
          earlierConversationsOffered: false,
          resumeOnOpenOffered: false,
          pullRequestChecksOffered: false,
          attachmentsOffered: false,
          showTaskPriority: true,
          showTaskLabels: true,
          showTaskPullRequests: true,
          showTaskArtifacts: true,
          showTaskIssues: true,
          priorities: null,
        },
      },
    });
  });

  afterEach(() => {
    // The activity store outlives the render, and the describes below this one
    // count nothing: an entry left here would put a badge on their rows.
    useActivityStore.getState().reset();
  });

  function observeTaskAgent(): void {
    useActivityStore.getState().registerSession('session-1', 'task-1', 'project-1');
    useActivityStore
      .getState()
      .applySnapshot('session-1', 'task-1', 'project-1', streamSnapshotFixture({ activity: { state: 'thinking', reason: null } }));
  }

  function observeCommandTerminal(state: 'thinking' | 'permission' | 'idle'): void {
    useActivityStore.getState().registerCommandTerminal('terminal-1', 'project-2');
    useActivityStore
      .getState()
      .applySnapshot('terminal-1', '', 'project-2', streamSnapshotFixture({ activity: { state, reason: null } }));
  }

  it('counts a Command Terminal that needs you toward its own project, beside a task agent counted the usual way', async () => {
    observeTaskAgent();
    observeCommandTerminal('permission');
    await renderProjectPicker();

    // The control: the task's agent still resolves through its task to project 1.
    expect(screen.getByTestId('board-project-project-1').props.accessibilityLabel).toBe('Alpha, current project, 1 working');
    // The terminal reaches project 2 with no task to resolve through.
    const terminalProjectRow = screen.getByTestId('board-project-project-2');
    expect(terminalProjectRow.props.accessibilityLabel).toBe('Beta, 1 idle');
    expect(within(terminalProjectRow).getByText('1')).toBeTruthy();
  });

  it('counts a working Command Terminal as working in its own project, and none in another', async () => {
    observeCommandTerminal('thinking');
    await renderProjectPicker();

    expect(screen.getByTestId('board-project-project-2').props.accessibilityLabel).toBe('Beta, 1 working');
    expect(screen.getByTestId('board-project-project-1').props.accessibilityLabel).toBe('Alpha, current project');
  });

  /** The desktop counts its terminals apart from its agents. Mutation seen failing: the `command-terminal` test dropped from `countFor`. */
  it('counts no Command Terminal that is at rest', async () => {
    observeCommandTerminal('idle');
    await renderProjectPicker();

    expect(screen.getByTestId('board-project-project-2').props.accessibilityLabel).toBe('Beta');
  });

  function seedProjectOneTasks(tasks: BoardTaskWire[]): void {
    useBoardStore.setState((state) => ({
      boardsByProjectId: {
        'project-1': { ...state.boardsByProjectId['project-1'], tasksById: Object.fromEntries(tasks.map((task) => [task.id, task])) },
      },
    }));
  }

  function observeTaskSession(
    taskId: string,
    state: 'idle' | 'thinking' | 'permission',
    sessionStatus: 'running' | 'queued' | 'suspended' = 'running',
  ): void {
    const sessionId = `session-${taskId}`;
    useActivityStore.getState().registerSession(sessionId, taskId, 'project-1');
    useActivityStore
      .getState()
      .applySnapshot(sessionId, taskId, 'project-1', streamSnapshotFixture({ activity: { state, reason: null }, sessionStatus }));
  }

  /**
   * The desktop sidebar's envelope (ProjectListItem.tsx): every running agent
   * that is not working, whether it asked something or finished its turn.
   * Seen failing against the count that took only the questions: "Alpha,
   * current project, 1 needing you, 1 working".
   */
  it('counts a finished turn with the questions, and leaves out what is not running', async () => {
    seedProjectOneTasks(['asking', 'finished', 'working', 'queued', 'suspended', 'unseen'].map((id) => boardTaskFixture({ id })));
    observeTaskSession('asking', 'permission');
    observeTaskSession('finished', 'idle');
    observeTaskSession('working', 'thinking');
    observeTaskSession('queued', 'idle', 'queued');
    observeTaskSession('suspended', 'idle', 'suspended');
    // Named by the board, its first snapshot still on the way: nothing is known of it yet.
    useActivityStore.getState().registerSession('session-unseen', 'unseen', 'project-1');
    await renderProjectPicker();

    const row = screen.getByTestId('board-project-project-1');
    expect(row.props.accessibilityLabel).toBe('Alpha, current project, 2 idle, 1 working');
    expect(within(screen.getByTestId('board-project-project-1-idle')).getByText('2')).toBeTruthy();
  });

  it('drops a session that ended', async () => {
    observeTaskAgent();
    useActivityStore.getState().applyActivityEvent({ kind: 'activity', sessionId: 'session-1', taskId: 'task-1', payload: { type: 'session-ended', intentional: false } });
    await renderProjectPicker();

    expect(screen.getByTestId('board-project-project-1').props.accessibilityLabel).toBe('Alpha, current project');
  });

  it('draws the paused cards last, counting only one that offers Resume and waits on nothing else', async () => {
    seedProjectOneTasks([
      boardTaskFixture({ id: 'paused-one', paused: true, resumable: true }),
      boardTaskFixture({ id: 'paused-two', paused: true, resumable: true }),
      boardTaskFixture({ id: 'cannot-resume', paused: true, resumable: false }),
      boardTaskFixture({ id: 'start-failed', resumable: true, start_blocked_reason: 'worktree-missing' }),
      boardTaskFixture({ id: 'starting', resumable: true, spawn_progress: 'Creating worktree...' }),
      boardTaskFixture({ id: 'in-done', resumable: true, archived_at: '2026-12-01T00:00:00.000Z' }),
      boardTaskFixture({ id: 'task-1' }),
    ]);
    observeTaskAgent();
    await renderProjectPicker();

    const row = screen.getByTestId('board-project-project-1');
    expect(row.props.accessibilityLabel).toBe('Alpha, current project, 1 working, 2 paused');
    const renderOrder = screen.container.queryAll(() => true);
    expect(renderOrder.indexOf(screen.getByTestId('board-project-project-1-working'))).toBeLessThan(
      renderOrder.indexOf(screen.getByTestId('board-project-project-1-paused')),
    );
  });
});

/**
 * The iOS form-sheet fix (SheetScrollerSlot) works by owning the scroller's
 * layout slot (see the component's invariant comment); a future refactor
 * that unwraps the ScrollView from its slot would silently reopen the bug
 * the wrapper exists to fix, and nothing else here would notice. This locks
 * the WIRING (the slot actually sits between the Stack and the list), not
 * the slot's own structural behavior, which SheetScrollerSlot.test.tsx
 * already covers.
 */
describe('ProjectPickerScreen scroller slot wiring', () => {
  beforeEach(() => {
    useBoardStore.getState().reset();
    useBoardStore.setState({
      projects: [
        { id: 'project-1', name: 'Alpha' },
        { id: 'project-2', name: 'Beta' },
      ],
    });
  });

  it('renders the project list inside a SheetScrollerSlot', async () => {
    await renderProjectPicker();

    const scroller = screen.getByTestId('board-project-list');
    const slotHost = nearestHostAncestor(scroller);

    expect(slotHost.props.collapsable).toBe(false);
    expect(StyleSheet.flatten(slotHost.props.style)).toMatchObject({ overflow: 'hidden' });
  });
});

/**
 * The project list's height cap is derived from the window, not fixed: a
 * fixed maxHeight: 420 shipped first and pushed rows below the fold on small
 * phones (the 2026-08-15 iOS tester recording). These tests pin the WIRING
 * (windowHeight + insets.bottom + the screen's own budget, plus the extra
 * reserve the filter field and its keyboard allowance add once the project
 * count crosses SEARCH_THRESHOLD) reach the rendered style, not the
 * derivation math itself, which is pinned separately in
 * tests/unit/sheetContentHeights.test.ts.
 */
describe('ProjectPickerScreen project list height cap', () => {
  // A non-zero, non-default gesture-bar-shaped inset: with the safe-area
  // mock's default of 0, a screen that forgot to add insets.bottom would
  // pass every assertion below by coincidence.
  const BOTTOM_INSET = 34;
  const HISTORICAL_FIXED_CAP = 420; // the bug this module's derivation replaced

  beforeEach(() => {
    // Deliberately independent of the sibling describe above: do not rely on
    // whatever store state its last test happened to leave behind.
    useBoardStore.getState().reset();
    useBoardStore.setState({
      projects: [
        { id: 'project-1', name: 'Alpha' },
        { id: 'project-2', name: 'Beta' },
      ],
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockWindowHeight(height: number): void {
    jest.spyOn(Dimensions, 'get').mockImplementation(() => ({ width: 400, height, scale: 2, fontScale: 1 }));
  }

  function renderWithInsets(): ReturnType<typeof render> {
    return render(
      <ThemeProvider>
        <SafeAreaProvider
          initialMetrics={{
            frame: { x: 0, y: 0, width: 400, height: 800 },
            insets: { top: 0, left: 0, right: 0, bottom: BOTTOM_INSET },
          }}
        >
          <ProjectPickerScreen />
        </SafeAreaProvider>
      </ThemeProvider>,
    );
  }

  /** Mirrors exactly what ProjectPickerScreen derives listMaxHeight from. */
  function expectedListMaxHeight(windowHeight: number, showSearch: boolean): number {
    return clampSheetContentHeight({
      windowHeight,
      reservedHeight:
        PICKER_SHEET_RESERVED_HEIGHT +
        BOTTOM_INSET +
        (showSearch ? PICKER_FILTER_EXTRA_HEIGHT + SHEET_KEYBOARD_ALLOWANCE : 0),
      floorHeight: LIST_FLOOR_HEIGHT,
    });
  }

  /** Below SEARCH_THRESHOLD (8): no filter field, so no filter/keyboard reserve. */
  it('reserves only the base budget when there is no filter field', async () => {
    mockWindowHeight(500);
    // This describe's own beforeEach seeds 2 projects, below SEARCH_THRESHOLD.
    await renderWithInsets();

    expect(screen.queryByTestId('board-project-search')).toBeNull();
    const style = StyleSheet.flatten(screen.getByTestId('board-project-list').props.style);
    const expectedMaxHeight = expectedListMaxHeight(500, false);

    expect(expectedMaxHeight).not.toBe(HISTORICAL_FIXED_CAP);
    expect(style.maxHeight).toBe(expectedMaxHeight);
  });

  /** Above SEARCH_THRESHOLD (8): the filter field and its keyboard allowance join the reserve. */
  it('reserves the filter field and its keyboard allowance once past SEARCH_THRESHOLD projects', async () => {
    useBoardStore.setState({
      projects: Array.from({ length: 9 }, (_, projectIndex) => ({
        id: `project-${projectIndex}`,
        name: `Project ${projectIndex}`,
      })),
    });
    mockWindowHeight(850);
    await renderWithInsets();

    expect(screen.getByTestId('board-project-search')).toBeTruthy();
    const style = StyleSheet.flatten(screen.getByTestId('board-project-list').props.style);
    const expectedMaxHeight = expectedListMaxHeight(850, true);

    // Sanity: this window keeps the clamp strictly between the floor and the
    // ceiling (which also proves it is not the historical fixed 420).
    expect(expectedMaxHeight).toBeGreaterThan(LIST_FLOOR_HEIGHT);
    expect(expectedMaxHeight).toBeLessThan(SHEET_CONTENT_CEILING);
    expect(style.maxHeight).toBe(expectedMaxHeight);
  });
});
