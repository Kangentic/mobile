import { useEffect } from 'react';
import { useTerminalUiStore } from '@/state/terminalUiStore';

/**
 * Shows the lens a prompt card asked for. The cards sit deep in Chat, and their
 * "Answer in terminal" raises a one-shot request through the terminal UI store.
 *
 * Both session screens listen here (a task's and a Command Terminal's). The
 * request is consumed as it is read, so going back to Chat is not undone by it.
 * A request made before the screen mounted cannot exist, since the cards are
 * drawn inside it.
 *
 * `onRequested` must be stable: a new one each render would subscribe again
 * each render.
 */
export function useRequestedLensMode(sessionId: string | null, onRequested: (mode: 'terminal' | 'chat') => void): void {
  useEffect(() => {
    if (sessionId === null) return;
    return useTerminalUiStore.subscribe((state) => {
      const requested = state.requestedModeBySessionId[sessionId];
      if (requested === undefined) return;
      useTerminalUiStore.getState().consumeRequestedMode(sessionId);
      onRequested(requested);
    });
  }, [sessionId, onRequested]);
}
