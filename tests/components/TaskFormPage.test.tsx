import React from 'react';
import { Keyboard, StyleSheet, type KeyboardEvent, type KeyboardEventName, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text, ThemeProvider } from '@/components';
import { coveredDescriptionHeight, TaskFormPage } from '@/screens/taskForm/TaskFormPage';

/**
 * New task's and Edit task's page (task #180, item 24). The keyboard lies over
 * the rows under the description, and the description alone gives up what the
 * keyboard covers of IT, so the line being typed stays in view.
 */
jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ back: mockBack }) }));

type KeyboardListener = (event: KeyboardEvent) => void;
const listeners = new Map<KeyboardEventName, KeyboardListener>();

async function keyboardEvent(eventName: KeyboardEventName, screenY: number): Promise<void> {
  await act(() => {
    listeners.get(eventName)?.({ endCoordinates: { screenX: 0, screenY, width: 400, height: 300 } } as KeyboardEvent);
  });
}

async function layOut(testID: string, height: number): Promise<void> {
  await fireEvent(screen.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height } } });
}

function descriptionMargin(): unknown {
  return (StyleSheet.flatten(screen.getByTestId('create-task-description-slot').props.style as StyleProp<ViewStyle>) as ViewStyle).marginBottom;
}

beforeEach(async () => {
  jest.clearAllMocks();
  listeners.clear();
  jest.spyOn(Keyboard, 'addListener').mockImplementation((eventName, listener) => {
    listeners.set(eventName, listener);
    return { remove: () => listeners.delete(eventName) } as ReturnType<typeof Keyboard.addListener>;
  });
  jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
  await render(
    <ThemeProvider>
      <TaskFormPage
        idPrefix="create-task"
        heading="New task"
        title={{ value: '', onChangeText: () => undefined, placeholder: 'Title' }}
        description={{ value: '', onChangeText: () => undefined, placeholder: 'Description' }}
        confirmRow={<Text variant="body">confirm</Text>}
      >
        <Text variant="body">rows</Text>
      </TaskFormPage>
    </ThemeProvider>,
  );
  await layOut('create-task-sheet', 800);
  await layOut('create-task-bottom', 250);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('TaskFormPage and the keyboard', () => {
  it('takes nothing from the description while the keyboard is down', () => {
    expect(descriptionMargin()).toBe(0);
  });

  it.each<KeyboardEventName>(['keyboardWillShow', 'keyboardDidShow'])('gives up what the keyboard covers past the rows on %s', async (eventName) => {
    // It reaches 320 up from the page's bottom, and the rows are 250 of that.
    await keyboardEvent(eventName, 480);
    expect(descriptionMargin()).toBe(70);
  });

  it.each<KeyboardEventName>(['keyboardWillHide', 'keyboardDidHide'])('takes it back on %s', async (eventName) => {
    await keyboardEvent('keyboardDidShow', 480);
    await keyboardEvent(eventName, 800);
    expect(descriptionMargin()).toBe(0);
  });

  it('leaves the description alone for a keyboard shorter than the rows', async () => {
    await keyboardEvent('keyboardDidShow', 600);
    expect(descriptionMargin()).toBe(0);
  });

  it('follows the rows as they grow (a picked file, an error line)', async () => {
    await keyboardEvent('keyboardDidShow', 480);
    await layOut('create-task-bottom', 310);
    expect(descriptionMargin()).toBe(10);
  });

  it('ignores a keyboard that reports no place (iOS, cross-fading in under Reduce Motion)', async () => {
    await keyboardEvent('keyboardWillShow', 0);
    expect(descriptionMargin()).toBe(0);
  });

  it('puts the keyboard away on a tap outside the text', async () => {
    await fireEvent.press(screen.getByTestId('create-task-page'));
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
  });

  // An accessible wrapper folds every field and button into one element.
  it('keeps that tap area out of the accessibility tree', () => {
    expect(screen.getByTestId('create-task-page').props.accessible).toBe(false);
  });

  it('stops listening when it closes', async () => {
    await screen.unmount();
    expect(listeners.size).toBe(0);
  });
});

it('closes on its X', async () => {
  await fireEvent.press(screen.getByTestId('create-task-close'));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

describe('coveredDescriptionHeight', () => {
  it.each([
    ['with the keyboard down', { pageHeight: 800, bottomHeight: 250, keyboardTop: null }, 0],
    ['past the rows', { pageHeight: 800, bottomHeight: 250, keyboardTop: 480 }, 70],
    ['never less than nothing', { pageHeight: 800, bottomHeight: 250, keyboardTop: 700 }, 0],
    ['before the page is laid out', { pageHeight: 0, bottomHeight: 0, keyboardTop: 480 }, 0],
  ])('%s', (_label, input, expected) => {
    expect(coveredDescriptionHeight(input)).toBe(expected);
  });
});
