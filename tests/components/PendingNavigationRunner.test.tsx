/**
 * The React half of navigation published from outside React.
 *
 * Callers that cannot safely touch expo-router (a notification tap handler at
 * bundle-entry scope, a desktop revocation in the connection lifecycle) publish
 * to a module-level slot; this component consumes it from inside the mounted
 * navigator and performs the call. That split exists because `router.push` and
 * `router.navigate` only ENQUEUE: the queue is drained by a React effect that
 * throws when no navigator has mounted yet, which crashed iOS on a cold-start
 * notification tap in 0.6.3 build 13.
 *
 * NOTE the crash itself cannot be reproduced at this tier. expo-router supplies
 * INITIAL_METRICS when NODE_ENV === 'test' (ExpoRoot.js), so the
 * SafeAreaProvider gate that opens the window on device does not exist here.
 * These cases therefore pin the INVARIANT - one publish performs exactly once,
 * and only from inside React - which is what makes the fix non-regressible.
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';
import { PendingNavigationRunner } from '@/navigation/PendingNavigationRunner';
import { consumePendingNavigation, publishPendingNavigation } from '@/navigation/pendingNavigation';
import { claimTaskOpen, resetTaskOpenIntentForTests } from '@/navigation/taskOpenIntent';
import { routeFromPushResponse } from '@/notifications/tapRouter';
import { useBoardStore } from '@/state/boardStore';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockRouterPush = jest.fn();
const mockRouterNavigate = jest.fn();
const mockRouterDismissAll = jest.fn();
const mockRouterCanDismiss = jest.fn();
// Delegates rather than capturing: the factory is evaluated during import
// hoisting, before the consts above are initialised, so a direct reference
// binds undefined.
jest.mock('expo-router', () => ({
  router: {
    push: (href: unknown) => mockRouterPush(href),
    navigate: (href: unknown) => mockRouterNavigate(href),
    dismissAll: () => mockRouterDismissAll(),
    canDismiss: () => mockRouterCanDismiss(),
  },
}));

// tapRouter pulls these in at module scope; neither has a usable native side
// under jest, and neither is exercised here.
jest.mock('@notifee/react-native', () => ({
  __esModule: true,
  default: { onForegroundEvent: jest.fn(), onBackgroundEvent: jest.fn() },
  EventType: { PRESS: 1 },
}));
jest.mock('expo-notifications', () => ({
  addNotificationResponseReceivedListener: jest.fn(),
  getLastNotificationResponseAsync: jest.fn(() => Promise.resolve(null)),
}));

// Usage analytics' door is a no-op under jest (`__DEV__`), so the call is
// recorded instead (task #173): the runner counts a notification tap.
const mockTrackAnalyticsEvent = jest.fn();
jest.mock('@/analytics/analytics', () => ({
  trackAnalyticsEvent: (name: string, data: unknown) => mockTrackAnalyticsEvent(name, data),
}));

const mockDecryptPushBlob = jest.fn();
jest.mock('@/notifications/pushDecrypt', () => ({
  ...jest.requireActual('@/notifications/pushDecrypt'),
  decryptPushBlob: (blob: string) => mockDecryptPushBlob(blob),
}));

const DECRYPTED = {
  title: 'Agent needs your input',
  body: 'Ship the release',
  category: 'input-required',
  data: { taskId: 'task-1', projectId: 'project-1', sessionId: 'sess-1' },
};

/**
 * A tap NAVIGATES (never pushes, which stacked a second session screen for the
 * task already on top) and carries NO `mode`: the session screen resolves the
 * lens itself, so a tap lands on the lens the user last chose for that task. A
 * forced `mode: 'chat'` here used to override that for every push category.
 * Mutations that redden this: restoring `mode: 'chat'`, or `router.push`.
 * Whether NAVIGATE actually de-duplicates is the reducer's behaviour, pinned
 * against the real router in PendingNavigationDedupe.test.tsx.
 */
const EXPECTED_NAVIGATION = {
  pathname: '/task/[taskId]',
  params: { taskId: 'task-1', projectId: 'project-1', sessionId: 'sess-1' },
};

/**
 * Publishes through the REAL tapRouter rather than writing the slot directly,
 * so the subscriber notification these cases depend on is the shipping one.
 * Platform independent: routeFromPushResponse is not behind the Platform gate
 * that registerNotificationTapHandlers is, which matters because jest runs this
 * file under both the ios and android projects.
 */
async function publishTap(identifier: string): Promise<void> {
  await routeFromPushResponse({
    notification: { request: { identifier, content: { data: { blob: 'sealed-blob' } } } },
  } as unknown as Parameters<typeof routeFromPushResponse>[0]);
}

/**
 * Publishes a second, newer intent from a `useLayoutEffect`, which React runs
 * before any passive effect in the same commit. Rendered as a sibling of
 * `PendingNavigationRunner` so this lands in the exact window between the
 * runner's render (which still closes over whatever was in the slot at render
 * time) and its `useEffect` flush (which reads the slot fresh via
 * `consumePendingNavigation()`).
 */
function PublishNewerIntentDuringLayout(): null {
  React.useLayoutEffect(() => {
    publishPendingNavigation({ kind: 'reset-to-root' });
  }, []);
  return null;
}

describe('PendingNavigationRunner', () => {
  beforeEach(() => {
    mockRouterPush.mockClear();
    mockRouterNavigate.mockClear();
    mockRouterDismissAll.mockClear();
    mockRouterCanDismiss.mockReset();
    mockRouterCanDismiss.mockReturnValue(false);
    mockDecryptPushBlob.mockReset();
    mockDecryptPushBlob.mockResolvedValue(DECRYPTED);
    mockTrackAnalyticsEvent.mockClear();
    // The slot is module state and vitest-style resetModules is not in play
    // here, so drain anything a previous case left behind.
    //
    // HAZARD for anyone adding a case: this drains the SLOT, but it does not
    // and cannot reset tapRouter's dedupe latch, which is separate module state
    // keyed on the notification identifier. Reuse an identifier across cases and
    // the publish is silently swallowed, which reads as a broken consumer rather
    // than a test-setup mistake. Give every case its own identifier.
    consumePendingNavigation();
    resetTaskOpenIntentForTests();
    // The cold-start shape: nothing has arrived from the desktop yet, so the
    // project list is empty and no project is selected.
    useBoardStore.getState().reset();
  });

  /**
   * The cold-start shape: the tap was delivered and published while the bundle
   * was still evaluating, so the value is already waiting when React mounts.
   */
  it('performs a navigation published before it mounted, exactly once', async () => {
    await publishTap('cold-start-notification');

    await render(<PendingNavigationRunner />);

    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith(EXPECTED_NAVIGATION);
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  /**
   * The slot has to be CLEARED on consumption, not merely read. A plain
   * re-render cannot show this - the effect is keyed on the pending value and
   * its reference is stable, so it never re-fires - but a remount runs the
   * effect again against module state that outlives the component. Leaving the
   * value in place navigates to the same task screen a second time.
   */
  it('does not perform the same navigation again when it remounts', async () => {
    await publishTap('remount-notification');

    await (await render(<PendingNavigationRunner />)).unmount();
    await render(<PendingNavigationRunner />);

    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
  });

  /**
   * The warm shape, and a genuinely different path: the component is already
   * mounted with an empty slot, so routing depends on the publisher's notify
   * loop reaching useSyncExternalStore. A refactor that dropped the
   * notification would leave the cold-start case above still green.
   */
  it('performs a navigation published while it is already mounted', async () => {
    await render(<PendingNavigationRunner />);

    expect(mockRouterNavigate).not.toHaveBeenCalled();

    await act(async () => {
      await publishTap('warm-notification');
    });

    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith(EXPECTED_NAVIGATION);
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  /**
   * A Command Terminal opens by its SESSION (protocol 0.20.0), on its own route
   * with exactly `sessionId` and `projectId`. Its made-up task id has no home
   * here: opening it through '/task/[taskId]' is the blank "Task" screen that
   * never connects. NAVIGATE, not push, for the reason the task case gives: a
   * second tap for the terminal already on top replaces its params.
   *
   * Mutations that redden this: dropping the `open-command-terminal` branch in
   * performPendingNavigation (the intent falls through to '/task/[taskId]' and
   * reads `undefined` ids), `router.push`, or a different pathname.
   */
  it('performs an open-command-terminal intent as one navigate to the terminal route', async () => {
    publishPendingNavigation({ kind: 'open-command-terminal', projectId: 'project-1', sessionId: 'terminal-sess-1' });

    await render(<PendingNavigationRunner />);

    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith({
      pathname: '/command-terminal',
      params: { sessionId: 'terminal-sess-1', projectId: 'project-1' },
    });
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(mockRouterDismissAll).not.toHaveBeenCalled();
  });

  it('carries a decrypted Command Terminal push tap through to the terminal route, once, and not on remount', async () => {
    mockDecryptPushBlob.mockResolvedValue({
      title: 'Agent went idle',
      body: 'Fix The Flaky Test',
      category: 'turn-complete',
      data: { taskId: 'made-up-terminal-task', projectId: 'project-1', sessionId: 'terminal-sess-2', sessionKind: 'command-terminal' },
    });
    await render(<PendingNavigationRunner />);

    await act(async () => {
      await publishTap('terminal-warm-notification');
    });

    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith({
      pathname: '/command-terminal',
      params: { sessionId: 'terminal-sess-2', projectId: 'project-1' },
    });
    // The made-up task id never reaches the router, as a param or a path.
    expect(JSON.stringify(mockRouterNavigate.mock.calls)).not.toContain('made-up-terminal-task');

    await (await render(<PendingNavigationRunner />)).unmount();
    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
  });

  /**
   * A workflow-complete tap (protocol 0.21.0) names no task, only the
   * workflow's HOME project, so it selects that project and lands on the Board
   * tab. Published BEFORE mount with an EMPTY project list, which is the
   * cold-start shape: the selection is made unconditionally rather than waiting
   * for a list that has not arrived, and the Board resolves it once the list
   * does. Sheets are dismissed first, as for a reset, so the Board is what the
   * user sees.
   *
   * Mutations that redden this: dropping the `open-project-board` branch in
   * performPendingNavigation (the intent falls through to '/task/[taskId]'),
   * skipping selectProject, or gating it on the project being in the list.
   */
  it('selects the home project and navigates to the Board for an intent published before mount, with no projects yet', async () => {
    mockRouterCanDismiss.mockReturnValue(true);
    expect(useBoardStore.getState().projects).toEqual([]);
    publishPendingNavigation({ kind: 'open-project-board', projectId: 'home-project' });

    await render(<PendingNavigationRunner />);

    expect(useBoardStore.getState().selectedProjectId).toBe('home-project');
    expect(mockRouterDismissAll).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith('/board');
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it('skips dismissAll for an open-project-board intent when there is nothing to dismiss', async () => {
    mockRouterCanDismiss.mockReturnValue(false);
    publishPendingNavigation({ kind: 'open-project-board', projectId: 'home-project' });

    await render(<PendingNavigationRunner />);

    expect(mockRouterDismissAll).not.toHaveBeenCalled();
    expect(useBoardStore.getState().selectedProjectId).toBe('home-project');
    expect(mockRouterNavigate).toHaveBeenCalledWith('/board');
  });

  /**
   * End to end through the shipping tap router, warm: a decrypted
   * workflow-complete envelope with EMPTY task and session ids opens the Board
   * on its home project, once, and never reaches '/task/[taskId]'.
   */
  it('carries a decrypted workflow-complete push tap through to the Board, once, and not on remount', async () => {
    mockDecryptPushBlob.mockResolvedValue({
      title: 'Workflow complete',
      body: 'Checkout hardening - All 6 tasks are in Done.',
      category: 'workflow-complete',
      data: { taskId: '', projectId: 'home-project', sessionId: '', category: 'workflow-complete' },
    });
    await render(<PendingNavigationRunner />);

    await act(async () => {
      await publishTap('workflow-warm-notification');
    });

    expect(useBoardStore.getState().selectedProjectId).toBe('home-project');
    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith('/board');
    expect(JSON.stringify(mockRouterNavigate.mock.calls)).not.toContain('/task/[taskId]');

    await (await render(<PendingNavigationRunner />)).unmount();
    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
  });

  /**
   * The second publisher: a desktop revocation resets to root. This used to
   * call router.navigate('/') directly from connectionManager, behind a
   * try/catch whose comment named the one case it could not handle.
   */
  it('resets to root for a reset-to-root intent, dismissing an open sheet first', async () => {
    mockRouterCanDismiss.mockReturnValue(true);
    publishPendingNavigation({ kind: 'reset-to-root' });

    await render(<PendingNavigationRunner />);

    expect(mockRouterDismissAll).toHaveBeenCalledTimes(1);
    expect(mockRouterNavigate).toHaveBeenCalledWith('/');
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it('skips dismissAll when there is nothing to dismiss', async () => {
    mockRouterCanDismiss.mockReturnValue(false);
    publishPendingNavigation({ kind: 'reset-to-root' });

    await render(<PendingNavigationRunner />);

    expect(mockRouterDismissAll).not.toHaveBeenCalled();
    expect(mockRouterNavigate).toHaveBeenCalledWith('/');
  });

  /**
   * The lost-update regression. A newer intent published in the window
   * between this render's commit and the passive-effect flush must be what
   * gets performed, not the older intent this render closed over - the slot's
   * documented "a newer intent supersedes an older one" invariant. Fixed by
   * performing what `consumePendingNavigation()` RETURNS inside the effect,
   * never the render's closed-over `pending`; see the comment in
   * `usePendingNavigation`. The real case: a desktop revocation reset landing
   * just behind a notification tap must not be swallowed by the tap's stale
   * task screen.
   *
   * Publishes the superseded intent directly through `publishPendingNavigation`
   * rather than through `publishTap`, so this case is about the runner's
   * consume/perform ordering, not about tapRouter's own dedupe latch.
   */
  it('performs a newer reset-to-root published mid-commit, not the older open-task it superseded', async () => {
    mockRouterCanDismiss.mockReturnValue(false);
    publishPendingNavigation({
      kind: 'open-task',
      taskId: 'superseded-task',
      projectId: 'superseded-project',
      sessionId: 'superseded-session',
    });

    await render(
      <>
        <PendingNavigationRunner />
        <PublishNewerIntentDuringLayout />
      </>,
    );

    expect(mockRouterNavigate).toHaveBeenCalledWith('/');
    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  /**
   * A performed open-task is an OPEN of the task (protocol 0.28.0's resume on
   * open), noted where the navigation is performed. Only that kind: a terminal,
   * a Board and a reset are not opens of a task's session screen.
   *
   * Mutation: dropping the `noteTaskOpened(navigation.taskId)` call in the
   * runner's open-task branch.
   */
  it('records an open of the task when it performs an open-task intent', async () => {
    publishPendingNavigation({ kind: 'open-task', taskId: 'task-1', projectId: 'project-1', sessionId: 'sess-1' });

    await render(<PendingNavigationRunner />);

    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(claimTaskOpen('task-1')).toBe(true);
    // Spent by the first claim.
    expect(claimTaskOpen('task-1')).toBe(false);
  });

  it('records an open for a push tap too, through the shipping tap router', async () => {
    await render(<PendingNavigationRunner />);

    await act(async () => {
      await publishTap('open-recorded-notification');
    });

    expect(claimTaskOpen('task-1')).toBe(true);
  });

  it.each([
    ['open-command-terminal', { kind: 'open-command-terminal', projectId: 'project-1', sessionId: 'terminal-sess-1' }],
    ['open-project-board', { kind: 'open-project-board', projectId: 'project-1' }],
    ['reset-to-root', { kind: 'reset-to-root' }],
  ] as const)('records no open when it performs a %s intent', async (_kind, intent) => {
    publishPendingNavigation(intent);

    await render(<PendingNavigationRunner />);

    expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
    expect(claimTaskOpen('task-1')).toBe(false);
    expect(claimTaskOpen('terminal-sess-1')).toBe(false);
  });

  it('navigates nowhere when nothing was ever published', async () => {
    await render(<PendingNavigationRunner />);

    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(mockRouterNavigate).not.toHaveBeenCalled();
  });

  /**
   * `notification_opened` (task #173). Counted HERE, where the tap is
   * performed, because the tap router lives in a directory that may not import
   * the analytics door: it passes the category out on the intent instead.
   */
  describe('usage analytics', () => {
    it('counts a notification tap once, with its category, when the tap is performed', async () => {
      mockDecryptPushBlob.mockResolvedValue({ ...DECRYPTED, data: { ...DECRYPTED.data, category: 'input-required' } });
      await publishTap('analytics-category-notification');

      await (await render(<PendingNavigationRunner />)).unmount();
      await render(<PendingNavigationRunner />);

      expect(mockTrackAnalyticsEvent).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('notification_opened', { category: 'input-required' });
    });

    it('counts a tap on an alert that names no category with no data', async () => {
      await publishTap('analytics-no-category-notification');

      await render(<PendingNavigationRunner />);

      expect(mockTrackAnalyticsEvent).toHaveBeenCalledWith('notification_opened', {});
    });

    it.each([
      ['open-task', { kind: 'open-task', taskId: 'task-1', projectId: 'project-1', sessionId: 'sess-1' }],
      ['open-command-terminal', { kind: 'open-command-terminal', projectId: 'project-1', sessionId: 'terminal-sess-1' }],
      ['open-project-board', { kind: 'open-project-board', projectId: 'project-1' }],
      ['reset-to-root', { kind: 'reset-to-root' }],
    ] as const)('counts nothing for a %s intent that is not a tap', async (_kind, intent) => {
      publishPendingNavigation(intent);

      await render(<PendingNavigationRunner />);

      expect(mockRouterNavigate).toHaveBeenCalledTimes(1);
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('counts nothing for a tap superseded in the slot before it was performed', async () => {
      publishPendingNavigation({
        kind: 'open-task',
        taskId: 'superseded-task',
        projectId: 'superseded-project',
        sessionId: 'superseded-session',
        fromNotification: { category: 'turn-complete' },
      });

      await render(
        <>
          <PendingNavigationRunner />
          <PublishNewerIntentDuringLayout />
        </>,
      );

      expect(mockRouterNavigate).toHaveBeenCalledWith('/');
      expect(mockTrackAnalyticsEvent).not.toHaveBeenCalled();
    });
  });
});
