import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { SystemDividerCell, type SystemDividerCellProps } from '@/components/conversation/SystemDividerCell';

async function renderDivider(subtype: SystemDividerCellProps['cell']['subtype'], text: string): Promise<void> {
  await render(
    <ThemeProvider>
      <SystemDividerCell cell={{ kind: 'system-divider', key: 'divider-1', subtype, text }} />
    </ThemeProvider>,
  );
}

/**
 * A session boundary's text is ready to read (the desktop's ConversationView
 * draws it as it is), so the phone draws the words it was sent. Through v1.9.0
 * it drew "new session" for every one of them, which hid the desktop's notice
 * that the start of a long transcript is left out.
 *
 * Seen failing against that label: "Unable to find an element with text:
 * Resumed session".
 */
describe('SystemDividerCell', () => {
  it.each(['New session', 'Resumed session', 'Earlier messages are not shown (4.2 MB left out)'])(
    'draws a session boundary in the words the desktop sent: %s',
    async (text) => {
      await renderDivider('session_boundary', text);
      expect(screen.getByText(text)).toBeTruthy();
    },
  );

  it('falls back to "New session" for a boundary that arrived blank', async () => {
    await renderDivider('session_boundary', '  ');
    expect(screen.getByText('New session')).toBeTruthy();
  });

  it('names a compaction rather than drawing the agent\'s raw payload', async () => {
    await renderDivider('compaction', 'Conversation compacted (auto, 168420 tokens before compaction)');
    expect(screen.getByText('Conversation compacted', { exact: true })).toBeTruthy();
  });

  it('shows a command as it was typed', async () => {
    await renderDivider('command', '/model opus');
    expect(screen.getByText('/model opus')).toBeTruthy();
  });
});
