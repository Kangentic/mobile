import React from 'react';
import { Dimensions, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { darkTerminalTheme } from '@/components/theme/tokens';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { TaskFieldScreen } from '@/screens/TaskFieldScreen';
import { useBoardStore } from '@/state/boardStore';
import { useTaskFieldStore, type TaskFieldPicks } from '@/state/taskFieldStore';

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
let mockParams: { field?: string; draftKey?: string; projectId?: string; taskId?: string } = {};
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack }),
}));

const CREATE_KEY = 'create:project-1';
const EDIT_KEY = 'edit:task-1';

function seedBoard(columnNames: string[] = ['To Do', 'Doing']): void {
  useBoardStore.setState({
    projects: [{ id: 'project-1', name: 'Alpha' }],
    boardsByProjectId: {
      'project-1': {
        columns: columnNames.map((name, position) => boardColumnFixture({ id: `lane-${position}`, name, position })),
        tasksById: {
          'task-1': boardTaskFixture({ id: 'task-1', priority: 1, labels: ['ui'] }),
          'task-2': boardTaskFixture({ id: 'task-2', labels: ['bug', 'api'] }),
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
        priorities: [
          { label: 'None', color: '#888888' },
          { label: 'Low', color: '#22aa44' },
          { label: 'Urgent', color: '#ff0000' },
        ],
      },
    },
    pendingMoves: [],
  });
}

function renderTaskFieldScreen(): ReturnType<typeof render> {
  return render(
    <ThemeProvider>
      <TaskFieldScreen />
    </ThemeProvider>,
  );
}

function picks(draftKey = CREATE_KEY): TaskFieldPicks | undefined {
  return useTaskFieldStore.getState().picksByDraftKey[draftKey];
}

/** The rows' names, in the order drawn. */
function optionNames(): string[] {
  return within(screen.getByTestId('task-field-list'))
    .queryAllByTestId(/^task-field-option-/)
    .map((row) => String(row.props.testID).replace('task-field-option-', ''));
}

function stateOf(name: string): unknown {
  return screen.getByTestId(`task-field-option-${name}`).props.accessibilityState;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { field: 'column', draftKey: CREATE_KEY, projectId: 'project-1' };
  useBoardStore.getState().reset();
  useTaskFieldStore.getState().reset();
  seedBoard();
});

describe('TaskFieldScreen: Column', () => {
  it('lists the board columns, then Backlog, with the first one picked', async () => {
    await renderTaskFieldScreen();

    expect(screen.getByText('Column')).toBeTruthy();
    expect(optionNames()).toEqual(['To Do', 'Doing', 'Backlog']);
    expect(stateOf('To Do')).toEqual({ disabled: false, selected: true });
    expect(stateOf('Doing')).toEqual({ disabled: false, selected: false });
  });

  it('wears the sheets\' selected surface on the picked row alone', async () => {
    await renderTaskFieldScreen();
    const surface = (name: string): ViewStyle =>
      StyleSheet.flatten(screen.getByTestId(`task-field-option-${name}`).props.style as StyleProp<ViewStyle>) as ViewStyle;

    expect(surface('To Do').borderColor).not.toBe(surface('Doing').borderColor);
  });

  it('hands the pick to the form and closes', async () => {
    await renderTaskFieldScreen();

    await fireEvent.press(screen.getByTestId('task-field-option-Doing'));

    expect(picks()).toEqual({ columnName: 'Doing' });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  // The sheet is still on screen, sliding away, when the second tap lands: a
  // second back would close the form under it and lose what was typed.
  it('closes once however fast it is tapped', async () => {
    await renderTaskFieldScreen();

    await fireEvent.press(screen.getByTestId('task-field-option-Doing'));
    await fireEvent.press(screen.getByTestId('task-field-option-Backlog'));

    expect(picks()).toEqual({ columnName: 'Doing' });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('shows what was picked before', async () => {
    useTaskFieldStore.getState().pick(CREATE_KEY, { columnName: 'Backlog' });
    await renderTaskFieldScreen();

    expect(stateOf('Backlog')).toEqual({ disabled: false, selected: true });
    expect(stateOf('To Do')).toEqual({ disabled: false, selected: false });
  });

  it('lists a board that has a Backlog column of its own only once', async () => {
    seedBoard(['To Do', 'backlog']);
    await renderTaskFieldScreen();

    expect(optionNames()).toEqual(['To Do', 'backlog']);
  });
});

describe('TaskFieldScreen: Priority', () => {
  beforeEach(() => {
    mockParams = { field: 'priority', draftKey: EDIT_KEY, projectId: 'project-1', taskId: 'task-1' };
  });

  it("lists the whole scale, the bottom included, with the task's own picked", async () => {
    await renderTaskFieldScreen();

    expect(screen.getByText('Priority')).toBeTruthy();
    expect(optionNames()).toEqual(['None', 'Low', 'Urgent']);
    expect(stateOf('Low')).toEqual({ disabled: false, selected: true });
  });

  it('hands over the bottom of the scale as 0, not as nothing picked', async () => {
    await renderTaskFieldScreen();

    await fireEvent.press(screen.getByTestId('task-field-option-None'));

    expect(picks(EDIT_KEY)).toEqual({ priority: 0 });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe('TaskFieldScreen: Labels', () => {
  beforeEach(() => {
    mockParams = { field: 'labels', draftKey: EDIT_KEY, projectId: 'project-1', taskId: 'task-1' };
  });

  async function typeNewLabel(text: string): Promise<void> {
    await fireEvent.press(screen.getByTestId('task-field-new-label'));
    await fireEvent.changeText(screen.getByTestId('task-field-new-label-input'), text);
  }

  it("lists every label on the board, sorted, with the task's own ticked", async () => {
    await renderTaskFieldScreen();

    expect(screen.getByText('Labels')).toBeTruthy();
    expect(optionNames()).toEqual(['api', 'bug', 'ui']);
    expect(stateOf('ui')).toEqual({ disabled: false, checked: true });
    expect(stateOf('api')).toEqual({ disabled: false, checked: false });
  });

  it('takes several, and stays open', async () => {
    await renderTaskFieldScreen();

    await fireEvent.press(screen.getByTestId('task-field-option-api'));
    await fireEvent.press(screen.getByTestId('task-field-option-ui'));
    await fireEvent.press(screen.getByTestId('task-field-option-bug'));

    expect(picks(EDIT_KEY)).toEqual({ labels: ['api', 'bug'] });
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('adds what was typed on Enter and leaves the field open for another', async () => {
    await renderTaskFieldScreen();
    await typeNewLabel(' needs design ');
    await fireEvent(screen.getByTestId('task-field-new-label-input'), 'submitEditing');

    expect(picks(EDIT_KEY)).toEqual({ labels: ['ui', 'needs design'], addedLabels: ['needs design'] });
    expect(optionNames()).toEqual(['api', 'bug', 'needs design', 'ui']);
    expect(screen.getByTestId('task-field-new-label-input').props.value).toBe('');
  });

  it('closes the field on Enter with nothing typed', async () => {
    await renderTaskFieldScreen();
    await typeNewLabel('');
    await fireEvent(screen.getByTestId('task-field-new-label-input'), 'submitEditing');

    expect(screen.getByTestId('task-field-new-label')).toBeTruthy();
    expect(picks(EDIT_KEY)).toBeUndefined();
  });

  it('adds what was typed when the field is left', async () => {
    await renderTaskFieldScreen();
    await typeNewLabel('urgent');
    await fireEvent(screen.getByTestId('task-field-new-label-input'), 'blur');

    expect(picks(EDIT_KEY)?.labels).toEqual(['ui', 'urgent']);
    expect(screen.getByTestId('task-field-new-label')).toBeTruthy();
  });

  it('adds what was typed when the sheet is swiped away', async () => {
    const { unmount } = await renderTaskFieldScreen();
    await typeNewLabel('urgent');
    await act(async () => {
      await unmount();
    });

    expect(picks(EDIT_KEY)?.labels).toEqual(['ui', 'urgent']);
  });

  it('goes on listing a typed label after it is taken off', async () => {
    await renderTaskFieldScreen();
    await typeNewLabel('urgent');
    await fireEvent(screen.getByTestId('task-field-new-label-input'), 'blur');
    await fireEvent.press(screen.getByTestId('task-field-option-urgent'));

    expect(picks(EDIT_KEY)?.labels).toEqual(['ui']);
    expect(stateOf('urgent')).toEqual({ disabled: false, checked: false });
  });

  // The first tap must reach the row while the keyboard is up, not put it away.
  it('lets a tap through to a label while the keyboard is up', async () => {
    await renderTaskFieldScreen();

    expect(screen.getByTestId('task-field-list').props.keyboardShouldPersistTaps).toBe('handled');
  });

  it('shortens the list for the keyboard only while a label is being typed', async () => {
    const window = jest.spyOn(Dimensions, 'get').mockImplementation(() => ({ width: 400, height: 852, scale: 2, fontScale: 1 }));
    await renderTaskFieldScreen();
    const maxHeight = (): number =>
      Number((StyleSheet.flatten(screen.getByTestId('task-field-list').props.style as StyleProp<ViewStyle>) as ViewStyle).maxHeight);
    const resting = maxHeight();

    await fireEvent.press(screen.getByTestId('task-field-new-label'));
    expect(maxHeight()).toBeLessThan(resting);
    window.mockRestore();
  });

  it('is only New label on a board with no labels', async () => {
    mockParams = { field: 'labels', draftKey: CREATE_KEY, projectId: 'project-1' };
    await act(() => {
      useBoardStore.setState((state) => ({
        boardsByProjectId: { 'project-1': { ...state.boardsByProjectId['project-1'], tasksById: {} } },
      }));
    });
    await renderTaskFieldScreen();

    expect(screen.queryByTestId('task-field-list')).toBeNull();
    expect(screen.getByTestId('task-field-new-label')).toBeTruthy();
  });
});

it('paints the surface the form sheets share', async () => {
  await renderTaskFieldScreen();

  const style = StyleSheet.flatten(screen.getByTestId('task-field-sheet').props.style as StyleProp<ViewStyle>) as ViewStyle;
  expect(style.backgroundColor).toBe(darkTerminalTheme.colors.surfaceOverlay);
});
