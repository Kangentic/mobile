import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { TranscriptEntryWire } from '@kangentic/protocol';
import { ThemeProvider } from '@/components';
import { ConversationSearchBar } from '@/components/conversation/ConversationSearchBar';

const ENTRIES: TranscriptEntryWire[] = ['retry first', 'nothing here', 'retry second', 'retry third'].map((text, index) => ({
  kind: 'user',
  uuid: `user-${index}`,
  ts: index,
  text,
}));

const onNavigate = jest.fn();

function bar(entries: TranscriptEntryWire[] = ENTRIES): React.JSX.Element {
  return (
    <ThemeProvider>
      <ConversationSearchBar entries={entries} onNavigate={onNavigate} />
    </ThemeProvider>
  );
}

async function search(query: string): Promise<void> {
  await fireEvent.changeText(screen.getByTestId('conversation-search-input'), query);
  await act(async () => {
    jest.advanceTimersByTime(120);
  });
}

async function next(): Promise<void> {
  await fireEvent.press(screen.getByTestId('conversation-search-next'));
}

async function previous(): Promise<void> {
  await fireEvent.press(screen.getByTestId('conversation-search-previous'));
}

describe('ConversationSearchBar', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    onNavigate.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('is only the field until something is searched', async () => {
    await render(bar());

    expect(screen.getByPlaceholderText('Search this conversation')).toBeTruthy();
    expect(screen.queryByTestId('conversation-search-count')).toBeNull();
    expect(screen.queryByTestId('conversation-search-next')).toBeNull();
  });

  it('waits for the typing to stop', async () => {
    await render(bar());

    await fireEvent.changeText(screen.getByTestId('conversation-search-input'), 'retry');
    await act(async () => {
      jest.advanceTimersByTime(119);
    });
    expect(screen.queryByTestId('conversation-search-count')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('conversation-search-count')).toHaveTextContent('0 of 3');
  });

  it('steps down from the first match and wraps', async () => {
    await render(bar());
    await search('retry');

    for (const [count, cellKey] of [['1 of 3', 'user-0'], ['2 of 3', 'user-2'], ['3 of 3', 'user-3'], ['1 of 3', 'user-0']]) {
      await next();
      expect(screen.getByTestId('conversation-search-count')).toHaveTextContent(count);
      expect(onNavigate).toHaveBeenLastCalledWith(cellKey);
    }
  });

  it('steps up from the last match and wraps', async () => {
    await render(bar());
    await search('retry');

    for (const cellKey of ['user-3', 'user-2', 'user-0', 'user-3']) {
      await previous();
      expect(onNavigate).toHaveBeenLastCalledWith(cellKey);
    }
  });

  it('goes to the next match on the keyboard\'s search key, which stays up', async () => {
    await render(bar());
    await search('retry');

    const input = screen.getByTestId('conversation-search-input');
    expect(input.props.submitBehavior).toBe('submit');
    await fireEvent(input, 'submitEditing');
    expect(onNavigate).toHaveBeenLastCalledWith('user-0');
  });

  /** Both seen failing before the fix: the key stepped through the last query's matches. */
  describe('the search key pressed before the typing has been searched', () => {
    async function typeAndSubmit(query: string): Promise<void> {
      await render(bar());
      await search('retry');
      await next();
      await fireEvent.changeText(screen.getByTestId('conversation-search-input'), query);
      await fireEvent(screen.getByTestId('conversation-search-input'), 'submitEditing');
    }

    it('goes to the first match of what the field says', async () => {
      await typeAndSubmit('retry third');
      expect(onNavigate).toHaveBeenLastCalledWith('user-3');
      expect(screen.getByTestId('conversation-search-count')).toHaveTextContent('1 of 1');

      // The wait it beat does not then let go of the match.
      await act(async () => {
        jest.advanceTimersByTime(120);
      });
      expect(onNavigate).toHaveBeenLastCalledWith('user-3');
    });

    it('lets go of the old match when the field matches nothing', async () => {
      await typeAndSubmit('absent');
      expect(onNavigate).toHaveBeenLastCalledWith(null);
      expect(screen.getByTestId('conversation-search-count')).toHaveTextContent('No results');
    });
  });

  it('says when nothing matches, with both arrows off', async () => {
    await render(bar());
    await search('absent');

    expect(screen.getByTestId('conversation-search-count')).toHaveTextContent('No results');
    expect(screen.getByTestId('conversation-search-next')).toBeDisabled();
    expect(screen.getByTestId('conversation-search-previous')).toBeDisabled();
  });

  it('lets go of the match when the query changes', async () => {
    await render(bar());
    await search('retry');
    await next();
    await search('retry s');

    expect(onNavigate).toHaveBeenLastCalledWith(null);
    expect(screen.getByTestId('conversation-search-count')).toHaveTextContent('0 of 1');
  });

  /** An older page loads above while a match is on screen: the match is the same one, further down the count. */
  it('keeps the match when older messages load above it', async () => {
    const view = await render(bar());
    await search('retry');
    await next();
    onNavigate.mockClear();

    await view.rerender(bar([{ kind: 'user', uuid: 'older', ts: 0, text: 'retry, older' }, ...ENTRIES]));

    expect(screen.getByTestId('conversation-search-count')).toHaveTextContent('2 of 4');
    expect(onNavigate).not.toHaveBeenCalled();
  });
});
