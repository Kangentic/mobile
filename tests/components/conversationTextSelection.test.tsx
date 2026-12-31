/**
 * Text in the Chat lens is the phone's to select and copy (task #180 item 23):
 * a press and hold, with no override. The agent's own prose is already
 * selectable, through the markdown view.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { MonoBlock } from '@/components/conversation/MonoBlock';
import { ThinkingCell } from '@/components/conversation/ThinkingCell';
import { ToolResultBlock } from '@/components/conversation/ToolResultCell';
import { UserMessageCell } from '@/components/conversation/UserMessageCell';

function renderInTheme(element: React.JSX.Element): ReturnType<typeof render> {
  return render(<ThemeProvider>{element}</ThemeProvider>);
}

describe('selecting text in the Chat lens', () => {
  it('selects a message you sent', async () => {
    await renderInTheme(
      <UserMessageCell
        cell={{
          kind: 'user-message',
          key: 'user-1',
          entry: { kind: 'user', uuid: 'user-1', ts: 1, text: 'Fix the login bug' },
          turn: { role: 'user', position: 'middle' },
        }}
      />,
    );
    expect(screen.getByText('Fix the login bug').props.selectable).toBe(true);
  });

  it('selects the code in a tool or prompt card', async () => {
    await renderInTheme(<MonoBlock text="npm run lint" />);
    expect(screen.getByText('npm run lint').props.selectable).toBe(true);
  });

  /**
   * A Text inside a Pressable cannot be selected on either platform: the press
   * wins. So an open result keeps its tap on the row above it.
   */
  it('selects an open tool result, whose tap is on the row above it', async () => {
    await renderInTheme(<ToolResultBlock content={'line one\nline two\nline three'} isError={false} testID="result" />);
    await fireEvent.press(screen.getByTestId('result'));

    const content = screen.getByTestId('result-content');
    expect(content.props.selectable).toBe(true);
    await fireEvent.press(content);
    expect(screen.getByTestId('result-content')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('result'));
    expect(screen.queryByTestId('result-content')).toBeNull();
    expect(screen.getByText('line one\nline two\nline three').props.numberOfLines).toBe(2);
  });

  /**
   * Mutation that reddens this: drop `selectable` from the expanded text. The
   * press on the text goes red with the text moved inside the toggle's Pressable.
   */
  it('selects open thinking text, whose tap is on the row above it', async () => {
    await renderInTheme(
      <ThinkingCell
        cell={{
          kind: 'thinking',
          key: 'thinking:1',
          entryUuid: 'thinking',
          text: 'The guard runs before the session loads.',
          turn: { role: 'assistant', position: 'middle' },
        }}
      />,
    );
    await fireEvent.press(screen.getByTestId('thinking-toggle-thinking-1'));

    const content = screen.getByText('The guard runs before the session loads.');
    expect(content.props.selectable).toBe(true);
    await fireEvent.press(content);
    expect(screen.getByText('The guard runs before the session loads.')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('thinking-toggle-thinking-1'));
    expect(screen.queryByText('The guard runs before the session loads.')).toBeNull();
  });
});
