import React from 'react';
import { act, render, screen, within } from '@testing-library/react-native';
import type { BoardTaskWire, PriorityLevelWire } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { TaskDetailsScreen } from '@/screens/TaskDetailsScreen';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { boardColumnFixture, boardTaskFixture, streamSnapshotFixture, usageFixture } from '@/devsupport/desktopFixtures';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ taskId: 'task-1' }),
}));

const SCALE: PriorityLevelWire[] = [
  { label: 'None', color: '#6b7280' },
  { label: 'Low', color: '#3b82f6' },
  { label: 'High', color: '#f97316' },
];

function seedTask(overrides: Partial<BoardTaskWire> = {}): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: [boardColumnFixture()],
        tasksById: {
          'task-1': boardTaskFixture({
            id: 'task-1',
            title: 'Fix the login bug',
            description: 'The **whole** story.',
            session_id: 'sess-1',
            ...overrides,
          }),
        },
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
        priorities: SCALE,
      },
    },
  });
}

function reportCost(totalCostUsd: number): void {
  useActivityStore.getState().applySnapshot(
    'sess-1',
    'task-1',
    'project-1',
    streamSnapshotFixture({ usage: usageFixture({ cost: { totalCostUsd, totalDurationMs: 0 } }), sessionStatus: 'running' }),
  );
}

async function renderSheet(): Promise<void> {
  await render(
    <ThemeProvider>
      <TaskDetailsScreen />
    </ThemeProvider>,
  );
}

describe('TaskDetailsScreen', () => {
  beforeEach(() => {
    useBoardStore.getState().reset();
    useActivityStore.getState().reset();
  });

  it('shows the priority, the labels, the whole description and the cost', async () => {
    seedTask({ priority: 2, labels: ['api', 'ux'] });
    reportCost(1.234);
    await renderSheet();

    expect(screen.getByTestId('task-details-title')).toHaveTextContent('Fix the login bug');
    const priority = screen.getByTestId('task-details-priority');
    expect(within(priority).getByText('High')).toBeTruthy();
    expect(within(priority).getByTestId('task-details-priority-meter')).toBeTruthy();
    expect(within(screen.getByTestId('task-details-label-api')).getByText('api')).toBeTruthy();
    expect(within(screen.getByTestId('task-details-label-ux')).getByText('ux')).toBeTruthy();
    expect(screen.getByTestId('task-details-description').props.markdown).toBe('The **whole** story.');
    expect(within(screen.getByTestId('task-details-cost')).getByText('$1.23')).toBeTruthy();
  });

  it('leaves out what the task has none of', async () => {
    seedTask({ priority: 0, labels: [], description: '  ' });
    await renderSheet();

    expect(screen.queryByTestId('task-details-priority')).toBeNull();
    expect(screen.queryByTestId('task-details-cost')).toBeNull();
    expect(screen.queryByTestId('task-details-description')).toBeNull();
    expect(screen.getByTestId('task-details-no-description')).toHaveTextContent('No description');
  });

  /** The 'sessions' projection drops a row with no session, which a move gives a task for a second or two. */
  it('keeps what it showed while the task is off the board', async () => {
    seedTask({ labels: ['api'] });
    await renderSheet();

    await act(async () => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: { 'project-1': { ...state.boardsByProjectId['project-1'], tasksById: {} } },
      }));
    });

    expect(screen.getByTestId('task-details-title')).toHaveTextContent('Fix the login bug');
    expect(screen.getByTestId('task-details-label-api')).toBeTruthy();
  });
});
