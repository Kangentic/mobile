/**
 * The hole in the Agents list (task #195): the feed came back with its first
 * header and card drawn, an empty space about two cards tall, then the rest,
 * and it stayed that way until a refresh.
 *
 * FlashList draws the rows around the offset it BELIEVES the list is at. When
 * that parts from the native offset, the rows really on screen are no longer
 * drawn, and one that is already mounted stays only until a row of its own
 * type needs its view. So this drives the real FlashList, the real screen and
 * the real stores, and keeps a separate native offset to compare against. Only
 * the native half is scripted:
 *
 *  - what each row measures;
 *  - `scrollBy`, FlashList's correction, and the scroll commands, which move
 *    the native offset and report back as scroll events;
 *  - Android's throttle, copied from `ReactScrollViewHelper.emitScrollEvent`
 *    (react-native 0.88): an event too close to the last one is dropped, and
 *    nothing is sent in its place;
 *  - a hidden tab. On Android its views are detached (react-native-screens'
 *    `TabsContainer`), and a detached scroll view does not follow corrections
 *    (`ReactScrollView.onDetachedFromWindow` stops the helper that does).
 *
 * What it cannot show is that the native half behaves this way on a device:
 * that is read from those sources. An emulator did not show the gap, with the
 * fix or without it.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { ScreenMotionOverride } from '@/components/motion/ScreenMotion';
import { TriageHomeScreen } from '@/screens/TriageHomeScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';
import { useSettingsStore } from '@/state/settingsStore';
import { boardTaskFixture } from '@/devsupport/desktopFixtures';

// One object, as expo-router's is: the screen's long-press handler depends on it.
jest.mock('expo-router', () => {
  const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
  return { useRouter: () => mockRouter };
});

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('react-native-safe-area-context/jest/mock').default,
);

jest.mock('@/connection/actions', () => ({
  refreshSnapshots: jest.fn().mockResolvedValue(undefined),
  peekAwaitedPrompt: jest.fn().mockResolvedValue(null),
  peekLastAssistantMessage: jest.fn().mockResolvedValue(null),
  peekLastTerminalLine: jest.fn().mockResolvedValue(null),
  answerPermissionPrompt: jest.fn().mockResolvedValue(undefined),
}));

const LIST_WIDTH = 400;
const WINDOW_HEIGHT = 680;

interface MockRow {
  kind: string;
  title?: string;
  entry?: { sessionId: string };
}

const mockList: {
  rows: readonly MockRow[];
  scrollEventThrottle: number;
  renderItem: unknown;
  /** The last one the screen handed over; it flips with the focus. */
  maintainVisibleContentPosition: unknown;
  signalFirstPaint: () => void;
} = {
  rows: [],
  scrollEventThrottle: 0,
  renderItem: undefined,
  maintainVisibleContentPosition: undefined,
  signalFirstPaint: () => undefined,
};
/** What each mounted cell container holds and where it sits. */
const mockCells = new Map<object, { index: number; top: number }>();
/** Native scroll work asked for and not yet done: a correction, or a scroll command. */
const mockNativeQueue: ({ by: number } | { to: number })[] = [];

function mockHeightOf(index: number): number {
  const row = mockList.rows[index];
  if (row === undefined) return 0;
  return row.kind === 'section-header' ? 45 : row.kind === 'terminal' ? 155 : 147;
}

jest.mock('@shopify/flash-list/dist/recyclerview/utils/measureLayout', () => ({
  ...jest.requireActual('@shopify/flash-list/dist/recyclerview/utils/measureLayout'),
  measureParentSize: () => ({ width: 400, height: 680 }),
  measureFirstChildLayout: () => ({ x: 0, y: 0, width: 400, height: 0 }),
  measureItemLayout: (cell: { scriptedIndex: number }) => ({ x: 0, y: 0, width: 400, height: mockHeightOf(cell.scriptedIndex) }),
}));

jest.mock('@shopify/flash-list/dist/recyclerview/components/ScrollAnchor', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  return {
    ScrollAnchor: ({ scrollAnchorRef }: { scrollAnchorRef: React.Ref<{ scrollBy: (offset: number) => void }> }) => {
      ReactModule.useImperativeHandle(scrollAnchorRef, () => ({ scrollBy: (offset: number) => mockNativeQueue.push({ by: offset }) }), []);
      return null;
    },
  };
});

jest.mock('@shopify/flash-list', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  const { StyleSheet, View } = require('react-native');
  const ActualFlashListModule = jest.requireActual('@shopify/flash-list');
  const ScriptedCell = ReactModule.forwardRef(function ScriptedCell(
    { index, ...viewProps }: { index: number; style: object },
    forwardedRef: React.Ref<{ scriptedIndex: number }>,
  ) {
    const [container] = ReactModule.useState(() => ({}));
    ReactModule.useImperativeHandle(forwardedRef, () => ({ scriptedIndex: index }), [index]);
    ReactModule.useLayoutEffect(() => {
      mockCells.set(container, { index, top: StyleSheet.flatten(viewProps.style)?.top ?? 0 });
      return () => {
        mockCells.delete(container);
      };
    });
    return ReactModule.createElement(View, viewProps);
  });
  const ScriptedFlashList = ReactModule.forwardRef(function ScriptedFlashList(
    props: {
      data: readonly MockRow[];
      scrollEventThrottle?: number;
      renderItem?: unknown;
      maintainVisibleContentPosition?: unknown;
    },
    forwardedRef: unknown,
  ) {
    mockList.rows = props.data;
    mockList.renderItem = props.renderItem;
    mockList.maintainVisibleContentPosition = props.maintainVisibleContentPosition;
    mockList.scrollEventThrottle = props.scrollEventThrottle ?? 0;
    ReactModule.useImperativeHandle(forwardedRef, () => ({
      scrollToOffset: ({ offset }: { offset: number }) => mockNativeQueue.push({ to: offset }),
    }));
    return ReactModule.createElement(ActualFlashListModule.FlashList, {
      ...props,
      CellRendererComponent: ScriptedCell,
      onLoad: () => mockList.signalFirstPaint(),
    });
  });
  return { ...ActualFlashListModule, FlashList: ScriptedFlashList };
});

/** The native scroll view: where the list really is. */
const native = { offset: 0, attached: true, contentHeight: 0, lastEventAt: 0 };

function contentHeight(): number {
  return mockList.rows.reduce((total, _row, index) => total + mockHeightOf(index), 0);
}

async function nativeScrollTo(offset: number): Promise<void> {
  const settled = Math.min(Math.max(0, offset), Math.max(0, contentHeight() - WINDOW_HEIGHT));
  if (settled === native.offset) return;
  native.offset = settled;
  const now = Date.now();
  if (mockList.scrollEventThrottle >= Math.max(17, now - native.lastEventAt)) return;
  native.lastEventAt = now;
  await fireEvent.scroll(screen.getByTestId('triage-home-list'), {
    nativeEvent: {
      contentOffset: { x: 0, y: settled },
      contentSize: { width: LIST_WIDTH, height: contentHeight() },
      layoutMeasurement: { width: LIST_WIDTH, height: WINDOW_HEIGHT },
    },
  });
}

/** Does the native work a render asked for, and reports it back, until nothing is left. */
async function settleNative(): Promise<void> {
  for (let pass = 0; pass < 10; pass += 1) {
    const height = contentHeight();
    if (mockNativeQueue.length === 0 && height === native.contentHeight) return;
    for (const work of mockNativeQueue.splice(0)) {
      if ('to' in work) await nativeScrollTo(work.to);
      else if (native.attached) await nativeScrollTo(native.offset + work.by);
    }
    if (height !== native.contentHeight) {
      native.contentHeight = height;
      await fireEvent(screen.getByTestId('triage-home-list'), 'contentSizeChange', LIST_WIDTH, height);
    }
  }
  throw new Error('the list never stopped asking to scroll');
}

async function wait(milliseconds: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
  });
}

/** One change to the stores, drawn and settled, with the time a person takes to look at it. */
async function change(mutate: () => void): Promise<void> {
  await act(async () => {
    mutate();
  });
  await settleNative();
  await wait(120);
  await settleNative();
}

function setAgent(sessionId: string, state: 'idle' | 'thinking'): void {
  useActivityStore.getState().applyActivityEvent({
    kind: 'activity',
    sessionId,
    taskId: sessionId === 'terminal-1' ? '' : `task-${sessionId}`,
    payload: { type: 'activity', state, reason: state === 'idle' ? { kind: 'idle' } : { kind: 'turn-active' } },
  });
}

/** An agent as a board snapshot introduces it: idle until its own stream answers. */
function agentArrives(sessionId: string): void {
  useActivityStore.getState().registerSession(sessionId, `task-${sessionId}`, 'project-1');
}

/** A whole board's worth of agents lands in Idle in one update, then each starts work and moves to Active. */
async function laterAgentsArriveAndStart(): Promise<void> {
  await change(() => LATER_AGENTS.forEach(agentArrives));
  for (const sessionId of LATER_AGENTS) await change(() => setAgent(sessionId, 'thinking'));
}

const FIRST_AGENTS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
const LATER_AGENTS = ['new-1', 'new-2', 'new-3', 'new-4', 'new-5', 'new-6'];

function seed(): void {
  useSettingsStore.setState({ collapsedTriageSections: [], hiddenTriageSections: [] });
  useChannelStore.setState({ pairedState: 'paired', transportState: 'connected', established: true });
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    hasHydratedSnapshot: true,
    boardsByProjectId: {
      'project-1': {
        columns: [],
        tasksById: Object.fromEntries(
          [...FIRST_AGENTS, ...LATER_AGENTS].map((sessionId) => [
            `task-${sessionId}`,
            boardTaskFixture({ id: `task-${sessionId}`, title: sessionId, session_id: sessionId }),
          ]),
        ),
        snapshotAt: 0,
        showTicketNumbers: true,
        view: 'full',
        taskCountsByColumnId: {},
        commandTerminals: [
          { sessionId: 'terminal-1', projectId: 'project-1', slot: 1, name: 'Command Terminal 1', named: false, activity: { state: null, reason: null } },
        ],
        commandTerminalsOffered: true,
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
    pendingMoves: [],
  });
  useActivityStore.getState().reset();
  for (const sessionId of FIRST_AGENTS) {
    agentArrives(sessionId);
    setAgent(sessionId, 'thinking');
  }
  useActivityStore.getState().registerCommandTerminal('terminal-1', 'project-1');
  setAgent('terminal-1', 'thinking');
  // One millisecond apart, so the order does not depend on how fast this ran:
  // newest first, which puts the terminal at the head of Active.
  useActivityStore.setState((state) => ({
    bySessionId: Object.fromEntries(
      Object.entries(state.bySessionId).map(([sessionId, entry], position) => [
        sessionId,
        { ...entry, enteredSectionAt: 1_000 + position },
      ]),
    ),
  }));
}

function Feed({ focused }: { focused: boolean }): React.JSX.Element {
  return (
    <ThemeProvider>
      <ScreenMotionOverride active={focused}>
        <TriageHomeScreen />
      </ScreenMotionOverride>
    </ThemeProvider>
  );
}

let rerenderFeed: (focused: boolean) => Promise<void>;

async function openFeed(): Promise<void> {
  const firstPaint = new Promise<void>((resolve) => {
    mockList.signalFirstPaint = resolve;
  });
  const rendered = await render(<Feed focused />);
  rerenderFeed = async (focused) => {
    await rendered.rerender(<Feed focused={focused} />);
  };
  await act(async () => {
    await firstPaint;
  });
  await settleNative();
  await wait(120);
}

/** To the Board tab: the screen blurs and its views are detached. */
async function leaveTab(): Promise<void> {
  await rerenderFeed(false);
  native.attached = false;
  await settleNative();
}

async function returnToTab(): Promise<void> {
  native.attached = true;
  await rerenderFeed(true);
  await settleNative();
  await wait(120);
  await settleNative();
}

function rowName(row: MockRow | undefined): string {
  if (row === undefined) return 'nothing';
  return row.kind === 'section-header' ? `[${row.title ?? ''}]` : (row.entry?.sessionId ?? row.kind);
}

/**
 * What the person sees, top to bottom: the rows drawn on screen, and the height
 * of any empty space between them. Read from where each cell really sits, not
 * from where its row ought to be: FlashList estimates the rows it has never
 * drawn, so everything below one is a few points off its true place and still
 * on screen.
 */
function visibleRows(): string[] {
  const windowBottom = Math.min(native.offset + WINDOW_HEIGHT, contentHeight());
  const cells = [...mockCells.values()]
    .map(({ index, top }) => ({ index, top, bottom: top + mockHeightOf(index) }))
    .filter((cell) => cell.bottom > native.offset && cell.top < windowBottom)
    .sort((left, right) => left.top - right.top);
  const seen: string[] = [];
  let coveredTo = native.offset;
  for (const cell of cells) {
    if (cell.top > coveredTo) seen.push(`EMPTY ${Math.round(cell.top - coveredTo)}`);
    seen.push(rowName(mockList.rows[cell.index]));
    coveredTo = Math.max(coveredTo, cell.bottom);
  }
  if (windowBottom > coveredTo) seen.push(`EMPTY ${Math.round(windowBottom - coveredTo)}`);
  return seen;
}

function emptySpace(): string[] {
  return visibleRows().filter((row) => row.startsWith('EMPTY'));
}

beforeEach(async () => {
  native.offset = 0;
  native.attached = true;
  native.contentHeight = 0;
  native.lastEventAt = 0;
  mockNativeQueue.length = 0;
  mockCells.clear();
  seed();
  await openFeed();
});

/**
 * Seen failing against the screen as it shipped: 441 points empty in the first,
 * 294 in the second (two cards, the gap that was reported), 235 in the third,
 * and everything under the header in the last.
 *
 * Mutations that redden these, one per part of the fix in TriageHomeScreen.tsx:
 * - key the lead header by its section again: the first. The feed then ends up
 *   927 points down the list, away from the rows that need you.
 * - leave `maintainVisibleContentPosition` on while the tab is hidden: the third.
 * - put `scrollEventThrottle` back to 64: the last.
 * The second goes red only with the first two of these made together: either part
 * of the fix alone keeps it green.
 */
describe('the Agents feed draws every row on screen', () => {
  it('while agents arrive together and start work, with the feed at the top', async () => {
    expect(visibleRows()).toEqual(['[Active]', 'terminal-1', 'i', 'h', 'g', 'f']);

    await change(() => LATER_AGENTS.forEach(agentArrives));
    expect(native.offset).toBe(0);
    expect(visibleRows()[0]).toBe('[Idle]');
    expect(emptySpace()).toEqual([]);

    for (const sessionId of LATER_AGENTS) await change(() => setAgent(sessionId, 'thinking'));
    expect(native.offset).toBe(0);
    expect(visibleRows()).toEqual(['[Active]', 'new-6', 'new-5', 'new-4', 'new-3', 'new-2']);
  });

  // The reported shape: the lead rows, a gap of two cards, then the rest.
  it('back on the tab after agents arrived and started work behind it', async () => {
    await leaveTab();
    await laterAgentsArriveAndStart();
    await returnToTab();

    expect(native.offset).toBe(0);
    expect(visibleRows()).toEqual(['[Active]', 'new-6', 'new-5', 'new-4', 'new-3', 'new-2']);
  });

  it('back on the tab at a place the person had scrolled to, after rows came and went above it', async () => {
    await nativeScrollTo(700);
    await wait(120);
    expect(emptySpace()).toEqual([]);

    await leaveTab();
    await laterAgentsArriveAndStart();
    await returnToTab();

    expect(native.offset).toBeGreaterThan(0);
    expect(emptySpace()).toEqual([]);
  });

  it('after a fast scroll back to the top, whose last event says where it stopped', async () => {
    await laterAgentsArriveAndStart();
    await nativeScrollTo(1500);
    await wait(120);
    // The event before it was 30 ms ago, inside a 64 ms throttle.
    native.lastEventAt = Date.now() - 30;
    await nativeScrollTo(0);
    await wait(120);

    expect(visibleRows()).toEqual(['[Active]', 'new-6', 'new-5', 'new-4', 'new-3', 'new-2']);
  });
});

/**
 * FlashList's `ViewHolder` memo compares `renderItem`, so a new one redraws
 * every mounted row.
 *
 * Mutations that redden this: replace the `useCallback` around `renderItem`
 * with the bare function (the focus half), or drop `collapsedTriageSections`
 * from its dependency list (the collapse half).
 */
describe('the Agents feed row renderer', () => {
  it('stays the same across a lost and regained focus, and changes when a section collapses', async () => {
    const drawRow = mockList.renderItem;
    const focusedPosition = mockList.maintainVisibleContentPosition;
    expect(drawRow).toBeDefined();

    await leaveTab();
    // The screen did render again, so an unchanged renderer means something.
    expect(mockList.maintainVisibleContentPosition).not.toBe(focusedPosition);
    expect(mockList.renderItem).toBe(drawRow);
    await returnToTab();
    expect(mockList.renderItem).toBe(drawRow);

    // Idle rows too, so that Active is not the lone section, which never collapses.
    await change(() => LATER_AGENTS.forEach(agentArrives));
    expect(mockList.renderItem).toBe(drawRow);
    await change(() => useSettingsStore.setState({ collapsedTriageSections: ['Active'] }));
    expect(mockList.renderItem).not.toBe(drawRow);
  });
});
