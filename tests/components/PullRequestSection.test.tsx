import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { BoardTaskWire, CapabilityVerb, PullRequestCheckWire, PullRequestChecksWire } from '@kangentic/protocol';
import { CapabilityError } from '@/channel';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { boardSnapshotFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { PullRequestSection } from '@/screens/task/PullRequestSection';
import { useBoardStore } from '@/state/boardStore';
import { useChannelStore } from '@/state/channelStore';

const mockReadChecks = jest.fn<Promise<PullRequestChecksWire | null>, [unknown]>();
const mockSendProblems = jest.fn<Promise<'sent' | 'held'>, [unknown]>();
jest.mock('@/connection/actions', () => ({
  readPullRequestChecks: (input: unknown) => mockReadChecks(input),
  sendPullRequestProblems: (input: unknown) => mockSendProblems(input),
}));

const mockOpenURL = jest.fn().mockResolvedValue(true);
jest.mock('expo-linking', () => ({
  openURL: (url: string) => mockOpenURL(url),
}));

const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

const PULL_REQUEST_URL = 'https://github.com/acme/checkout/pull/38';
const CHECKS_PAGE_URL = `${PULL_REQUEST_URL}/checks`;

function check(id: string, status: PullRequestCheckWire['status'], overrides: Partial<PullRequestCheckWire> = {}): PullRequestCheckWire {
  return { id, name: `Check ${id}`, group: 'CI', url: `https://github.com/acme/checkout/runs/${id}`, status, ...overrides };
}

function checksOf(checks: PullRequestCheckWire[], overrides: Partial<PullRequestChecksWire> = {}): PullRequestChecksWire {
  return { checks, checksPageUrl: CHECKS_PAGE_URL, ...overrides };
}

const ALL_PASSED = checksOf([check('1', 'passed'), check('2', 'passed'), check('3', 'skipped')]);
const ONE_FAILED = checksOf([check('1', 'passed'), check('2', 'failed'), check('3', 'pending')]);
const ONE_PENDING = checksOf([check('1', 'passed'), check('2', 'pending')]);

function seed({
  task = {},
  offered = true,
  grantedCapabilities,
}: { task?: Partial<BoardTaskWire>; offered?: boolean; grantedCapabilities?: CapabilityVerb[] } = {}): void {
  useBoardStore.getState().applyBoardSnapshot(
    boardSnapshotFixture({
      projectId: 'project-1',
      tasks: [boardTaskFixture({ id: 'task-1', pr_number: 38, pr_url: PULL_REQUEST_URL, pr_state: 'open', ...task })],
      pullRequestChecksOffered: offered,
      ...(grantedCapabilities === undefined ? {} : { grantedCapabilities }),
    }),
  );
}

function section(isActive = true): React.JSX.Element {
  return (
    <ThemeProvider>
      <PullRequestSection taskId="task-1" projectId="project-1" isActive={isActive} />
    </ThemeProvider>
  );
}

async function renderSection(isActive = true): ReturnType<typeof render> {
  return render(section(isActive));
}

/** The body's rows, top to bottom. */
function bodyOrder(): string[] {
  const rowTestIDs = /^pull-request-(conflict|failed-\d+|send|pending-\d+|sign-in|passed)$/;
  return within(screen.getByTestId('pull-request-body'))
    .getAllByTestId(rowTestIDs)
    .map((row) => row.props.testID as string);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockReadChecks.mockResolvedValue(null);
  mockSendProblems.mockResolvedValue('sent');
  useChannelStore.setState({ established: true });
});

afterEach(async () => {
  await cleanup();
  useBoardStore.getState().reset();
  jest.useRealTimers();
});

describe('where it is drawn', () => {
  it.each([
    ['the desktop does not offer it', { offered: false }],
    ['the task has no pull request', { task: { pr_url: null, pr_number: null, pr_state: null } }],
    ['this phone lost read-diff', { grantedCapabilities: ['read-board', 'send-user-message'] as CapabilityVerb[] }],
  ])('is not drawn, and reads nothing, when %s', async (_label, options) => {
    seed(options);
    await renderSection();

    expect(screen.queryByTestId('pull-request-section')).toBeNull();
    expect(mockReadChecks).not.toHaveBeenCalled();
  });

  it.each(['merged', 'closed'] as const)('is a header and its link alone once the pull request is %s', async (state) => {
    seed({ task: { pr_state: state, pr_merge_readiness: 'conflicting' } });
    await renderSection();

    expect(screen.getByTestId('pull-request-header')).toHaveTextContent('Pull request');
    expect(screen.queryByTestId('pull-request-toggle')).toBeNull();
    expect(screen.queryByTestId('pull-request-body')).toBeNull();
    expect(mockReadChecks).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('pull-request-open'));
    expect(mockOpenURL).toHaveBeenCalledWith(PULL_REQUEST_URL);
  });

  /** A session swap can take the row off the board for a second or two, and the tabs under this must not jump. */
  it('holds through a swap that takes the task off the board', async () => {
    seed();
    mockReadChecks.mockResolvedValue(ALL_PASSED);
    await renderSection();
    await act(async () => {
      useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', tasks: [], pullRequestChecksOffered: true }));
    });

    expect(screen.getByTestId('pull-request-progress')).toHaveTextContent('2/2');
  });
});

describe('opening and closing', () => {
  it('is one line when nothing needs fixing, and opens on a tap', async () => {
    seed();
    mockReadChecks.mockResolvedValue(ALL_PASSED);
    await renderSection();

    // The skipped check counts in neither number.
    expect(screen.getByTestId('pull-request-progress')).toHaveTextContent('2/2');
    expect(screen.queryByTestId('pull-request-body')).toBeNull();
    expect(screen.getByTestId('pull-request-toggle').props.accessibilityState.expanded).toBe(false);

    await fireEvent.press(screen.getByTestId('pull-request-toggle'));
    expect(bodyOrder()).toEqual(['pull-request-passed']);
    expect(screen.getByTestId('pull-request-toggle').props.accessibilityState.expanded).toBe(true);
    await fireEvent.press(screen.getByTestId('pull-request-passed'));
    expect(mockOpenURL).toHaveBeenCalledWith(CHECKS_PAGE_URL);
  });

  it('opens by itself for a failed check, and counts it in red', async () => {
    seed();
    mockReadChecks.mockResolvedValue(ONE_FAILED);
    await renderSection();

    expect(screen.getByTestId('pull-request-problem-count')).toHaveTextContent('1');
    expect(screen.getByTestId('pull-request-problem-count')).toHaveStyle({ backgroundColor: darkTerminalTheme.colors.danger });
    expect(screen.queryByTestId('pull-request-progress')).toBeNull();
    expect(screen.getByTestId('pull-request-body')).toBeTruthy();
  });

  it('opens by itself for a conflict, before any check is read', async () => {
    seed({ task: { pr_merge_readiness: 'conflicting', base_branch: 'develop' } });
    mockReadChecks.mockReturnValue(new Promise(() => undefined));
    await renderSection();

    expect(bodyOrder()).toEqual(['pull-request-conflict', 'pull-request-send']);
    expect(screen.getByTestId('pull-request-conflict')).toHaveTextContent('Conflicts with develop');
    expect(screen.getByTestId('pull-request-problem-count')).toHaveTextContent('1');
  });

  /**
   * A collapse lasts until the problems are gone, so a section put away does
   * not spring back on every read, and the next failure still shows itself.
   * Mutation seen failing: dropping the reset of `collapsedWhileProblems`.
   */
  it('stays closed once closed, until the problems are gone and a new one comes', async () => {
    seed({ task: { pr_merge_readiness: 'failing' } });
    mockReadChecks.mockResolvedValue(ONE_FAILED);
    await renderSection();
    await fireEvent.press(screen.getByTestId('pull-request-toggle'));
    expect(screen.queryByTestId('pull-request-body')).toBeNull();

    await act(async () => seed({ task: { pr_merge_readiness: 'conflicting' } }));
    expect(screen.getByTestId('pull-request-problem-count')).toHaveTextContent('2');
    expect(screen.queryByTestId('pull-request-body')).toBeNull();

    mockReadChecks.mockResolvedValue(ALL_PASSED);
    await act(async () => seed({ task: { pr_merge_readiness: 'ready' } }));
    expect(screen.queryByTestId('pull-request-problem-count')).toBeNull();
    expect(screen.queryByTestId('pull-request-body')).toBeNull();

    mockReadChecks.mockResolvedValue(ONE_FAILED);
    await act(async () => seed({ task: { pr_merge_readiness: 'failing' } }));
    expect(screen.getByTestId('pull-request-body')).toBeTruthy();
  });

  it('spins its count for running checks only while closed, where no row says so', async () => {
    seed();
    mockReadChecks.mockResolvedValue(ONE_PENDING);
    await renderSection();
    expect(screen.getByTestId('pull-request-progress')).toHaveTextContent('1/2');
    expect(screen.getByTestId('pull-request-progress-spinner')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('pull-request-toggle'));
    expect(screen.queryByTestId('pull-request-progress-spinner')).toBeNull();
    expect(bodyOrder()).toEqual(['pull-request-pending-0', 'pull-request-passed']);
  });

  /**
   * Changes stays mounted behind Terminal and Chat, where a spin is frames
   * nobody sees. Only the still spinner has no style of its own. Mutation seen
   * failing: the section without its `ScreenMotionGate`.
   */
  it('holds that spinner still while another lens is showing', async () => {
    seed();
    mockReadChecks.mockResolvedValue(ONE_PENDING);
    const view = await renderSection();
    expect(screen.getByTestId('pull-request-progress-spinner').props.style).toBeDefined();

    await view.rerender(section(false));
    expect(screen.getByTestId('pull-request-progress-spinner').props.style).toBeUndefined();
  });

  it('opens on the sign-in line alone when the desktop cannot read the host', async () => {
    seed();
    mockReadChecks.mockResolvedValue({ checks: [], checksPageUrl: null, signInRequired: { host: 'gitlab.acme.dev' } });
    await renderSection();
    await fireEvent.press(screen.getByTestId('pull-request-toggle'));

    expect(bodyOrder()).toEqual(['pull-request-sign-in']);
    expect(screen.getByTestId('pull-request-sign-in')).toHaveTextContent('Connect gitlab.acme.dev in Backlog > Import Tasks');
  });
});

describe('its rows', () => {
  it('reads conflict, failed, send, running, passed, as the desktop does', async () => {
    seed({ task: { pr_merge_readiness: 'conflicting', base_branch: null } });
    mockReadChecks.mockResolvedValue(
      checksOf([check('1', 'pending'), check('2', 'passed'), check('3', 'failed'), check('4', 'skipped'), check('5', 'failed')]),
    );
    await renderSection();

    expect(bodyOrder()).toEqual([
      'pull-request-conflict',
      'pull-request-failed-0',
      'pull-request-failed-1',
      'pull-request-send',
      'pull-request-pending-0',
      'pull-request-passed',
    ]);
    expect(screen.getByTestId('pull-request-conflict')).toHaveTextContent('Conflicts with the base branch');
    expect(screen.getByTestId('pull-request-failed-0')).toHaveTextContent('CI / Check 3');
    expect(screen.getByTestId('pull-request-pending-0')).toHaveTextContent('CI / Check 1');
    expect(screen.getByTestId('pull-request-passed')).toHaveTextContent('1 passed');
    // Two failed checks and the conflict.
    expect(screen.getByTestId('pull-request-problem-count')).toHaveTextContent('3');
  });

  it('opens a check\'s own page, and is a plain line where it has none', async () => {
    seed();
    mockReadChecks.mockResolvedValue(
      checksOf([check('1', 'failed'), check('2', 'failed', { url: '', group: null }), check('3', 'failed', { url: 'http://ci.local/3' })]),
    );
    await renderSection();

    await fireEvent.press(screen.getByTestId('pull-request-failed-0'));
    expect(mockOpenURL).toHaveBeenCalledWith('https://github.com/acme/checkout/runs/1');
    expect(screen.getByTestId('pull-request-failed-0').props.accessibilityRole).toBe('link');
    expect(screen.getByTestId('pull-request-failed-1')).toHaveTextContent('Check 2');
    // Neither an empty link nor one that is not https opens anything.
    for (const testID of ['pull-request-failed-1', 'pull-request-failed-2']) {
      expect(screen.getByTestId(testID).props.accessibilityRole).toBeUndefined();
      await fireEvent.press(screen.getByTestId(testID));
    }
    expect(mockOpenURL).toHaveBeenCalledTimes(1);
  });

  it('says what each row is to a screen reader, which sees no icon', async () => {
    seed();
    mockReadChecks.mockResolvedValue(ONE_FAILED);
    await renderSection();

    expect(screen.getByTestId('pull-request-toggle').props.accessibilityLabel).toBe('Pull request, 1 problem');
    expect(screen.getByTestId('pull-request-failed-0').props.accessibilityLabel).toBe('Failed: CI, Check 2');
    expect(screen.getByTestId('pull-request-pending-0').props.accessibilityLabel).toBe('Running: CI, Check 3');
  });
});

describe('Send to agent', () => {
  async function pressSend(): Promise<void> {
    await act(async () => {
      await fireEvent.press(screen.getByTestId('pull-request-send'));
    });
  }

  beforeEach(() => {
    seed();
    mockReadChecks.mockResolvedValue(ONE_FAILED);
  });

  it('is not there when nothing needs fixing', async () => {
    mockReadChecks.mockResolvedValue(ONE_PENDING);
    await renderSection();
    await fireEvent.press(screen.getByTestId('pull-request-toggle'));

    expect(screen.queryByTestId('pull-request-send')).toBeNull();
  });

  it('sends once, reads "Sending..." meanwhile, and reads the checks again after', async () => {
    let finish: (outcome: 'sent') => void = () => undefined;
    mockSendProblems.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await renderSection();
    expect(screen.getByTestId('pull-request-send')).toHaveTextContent('Send to agent');
    expect(mockReadChecks).toHaveBeenCalledTimes(1);

    await pressSend();
    expect(screen.getByTestId('pull-request-send')).toHaveTextContent('Sending...');
    expect(screen.getByTestId('pull-request-send')).toBeDisabled();
    await pressSend();
    expect(mockSendProblems).toHaveBeenCalledTimes(1);
    expect(mockSendProblems).toHaveBeenCalledWith({ taskId: 'task-1', projectId: 'project-1' });

    await act(async () => finish('sent'));
    expect(screen.getByTestId('pull-request-send')).toHaveTextContent('Send to agent');
    expect(screen.queryByTestId('pull-request-send-note')).toBeNull();
    expect(mockReadChecks).toHaveBeenCalledTimes(2);
  });

  it('says when no agent was there to take it', async () => {
    mockSendProblems.mockResolvedValueOnce('held');
    await renderSection();
    await pressSend();

    expect(screen.getByTestId('pull-request-send-note')).toHaveTextContent('Held for the next agent');
  });

  it('says when it failed, and reports it', async () => {
    const failure = new Error('some transport blip');
    mockSendProblems.mockRejectedValueOnce(failure);
    await renderSection();
    await pressSend();

    expect(screen.getByTestId('pull-request-send-note')).toHaveTextContent("Couldn't send the failed checks");
    expect(mockReportHandledError).toHaveBeenCalledWith('pull-request-send', failure);
    expect(screen.getByTestId('pull-request-send')).not.toBeDisabled();

    // The next try starts clean.
    await pressSend();
    expect(screen.queryByTestId('pull-request-send-note')).toBeNull();
  });

  it('does not report the desktop\'s own refusal, which is an answer', async () => {
    mockSendProblems.mockRejectedValueOnce(new CapabilityError('send-user-message', 'This pull request has nothing to fix.'));
    await renderSection();
    await pressSend();

    expect(screen.getByTestId('pull-request-send-note')).toHaveTextContent("Couldn't send the failed checks");
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  it('says nothing of a refusal this phone is not granted', async () => {
    mockSendProblems.mockRejectedValueOnce(new CapabilityError('send-user-message', 'Not authorized', 'not-granted'));
    await renderSection();
    await pressSend();

    expect(screen.queryByTestId('pull-request-send-note')).toBeNull();
    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  it('dims on a phone without Messages, and waits for the connection', async () => {
    seed({ grantedCapabilities: ['read-board', 'read-diff'] });
    await renderSection();
    expect(screen.getByTestId('pull-request-send')).toHaveStyle({ opacity: darkTerminalTheme.dimmedOpacity });
    await pressSend();
    expect(mockSendProblems).not.toHaveBeenCalled();

    await act(async () => {
      seed();
      useChannelStore.setState({ established: false });
    });
    expect(screen.getByTestId('pull-request-send')).toBeDisabled();
  });
});

describe('reading the checks', () => {
  it('reads only while Changes is showing', async () => {
    seed();
    const view = await renderSection(false);
    expect(mockReadChecks).not.toHaveBeenCalled();

    await view.rerender(section(true));
    expect(mockReadChecks).toHaveBeenCalledTimes(1);
    expect(mockReadChecks).toHaveBeenCalledWith({ taskId: 'task-1', projectId: 'project-1' });
  });

  it('reads again every 30 seconds while a check is running, and stops when none is', async () => {
    jest.useFakeTimers();
    seed();
    mockReadChecks.mockResolvedValue(ONE_PENDING);
    await renderSection();
    await act(async () => jest.advanceTimersByTime(29_000));
    expect(mockReadChecks).toHaveBeenCalledTimes(1);

    mockReadChecks.mockResolvedValue(ALL_PASSED);
    await act(async () => jest.advanceTimersByTime(1_000));
    expect(mockReadChecks).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('pull-request-progress')).toHaveTextContent('2/2');

    await act(async () => jest.advanceTimersByTime(120_000));
    expect(mockReadChecks).toHaveBeenCalledTimes(2);
  });

  it('stops when Changes is put away', async () => {
    jest.useFakeTimers();
    seed();
    mockReadChecks.mockResolvedValue(ONE_PENDING);
    const view = await renderSection();
    await view.rerender(section(false));
    await act(async () => jest.advanceTimersByTime(120_000));

    expect(mockReadChecks).toHaveBeenCalledTimes(1);
  });

  it('keeps what it had when a read fails, and tries again', async () => {
    jest.useFakeTimers();
    seed();
    mockReadChecks.mockResolvedValueOnce(ONE_PENDING).mockRejectedValueOnce(new Error('timed out')).mockResolvedValue(ALL_PASSED);
    await renderSection();
    await act(async () => jest.advanceTimersByTime(30_000));
    expect(mockReadChecks).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('pull-request-progress')).toHaveTextContent('1/2');

    await act(async () => jest.advanceTimersByTime(30_000));
    expect(screen.getByTestId('pull-request-progress')).toHaveTextContent('2/2');
  });

  it('does not ask again after the desktop refuses', async () => {
    jest.useFakeTimers();
    seed();
    mockReadChecks.mockRejectedValue(new CapabilityError('read-diff', 'No pull request'));
    await renderSection();
    await act(async () => jest.advanceTimersByTime(120_000));

    expect(mockReadChecks).toHaveBeenCalledTimes(1);
  });

  it('reads again when the desktop learns something new about the pull request', async () => {
    seed({ task: { pr_merge_readiness: 'running' } });
    await renderSection();
    await act(async () => seed({ task: { pr_merge_readiness: 'running' } }));
    expect(mockReadChecks).toHaveBeenCalledTimes(1);

    await act(async () => seed({ task: { pr_merge_readiness: 'failing' } }));
    expect(mockReadChecks).toHaveBeenCalledTimes(2);
  });

  /** Mutation seen failing: the answer held without the pull request it was for. */
  it('never shows one pull request\'s checks under another', async () => {
    seed();
    mockReadChecks.mockResolvedValueOnce(ONE_FAILED).mockReturnValue(new Promise(() => undefined));
    await renderSection();
    expect(screen.getByTestId('pull-request-body')).toBeTruthy();

    await act(async () => seed({ task: { pr_number: 39, pr_url: 'https://github.com/acme/checkout/pull/39' } }));
    expect(screen.queryByTestId('pull-request-body')).toBeNull();
    expect(screen.queryByTestId('pull-request-problem-count')).toBeNull();
  });
});
