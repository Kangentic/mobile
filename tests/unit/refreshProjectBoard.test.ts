/**
 * refreshProjectBoard: the re-read a New task Create that timed out asks for
 * (Sentry MOBILE-P). It must reach the active connection's subscription manager
 * for that project, and be a quiet no-op when there is no connection, because the
 * caller is a timeout handler that has nowhere to surface a second failure.
 *
 * connectionManager is mocked the way commandTerminalActions.test.ts does it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshProjectBoard } from '@/connection/actions';

const mocks = vi.hoisted(() => ({
  getActiveConnection: vi.fn(),
  refreshBoard: vi.fn(),
}));

vi.mock('@/observability/crashReporting', () => ({ reportHandledError: vi.fn() }));
vi.mock('@/connection/connectionManager', () => ({
  NotConnectedError: class NotConnectedError extends Error {},
  getActiveConnection: mocks.getActiveConnection,
  reconnectNow: vi.fn(),
  requireSubscriptions: vi.fn(),
  requireVerbClient: vi.fn(),
}));
vi.mock('@/connection/bootstrap', () => ({ runBootstrap: vi.fn() }));
vi.mock('@/connection/storeFeed', () => ({ reconcileSessionsFromBoards: vi.fn() }));
// @/connection/actions imports settingsStore, which persists via expo-secure-store.
vi.mock('expo-secure-store', () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
}));

describe('refreshProjectBoard', () => {
  beforeEach(() => {
    mocks.getActiveConnection.mockReset();
    mocks.refreshBoard.mockReset();
  });

  it('asks the active connection to re-read that project board once', () => {
    mocks.getActiveConnection.mockReturnValue({ subscriptions: { refreshBoard: mocks.refreshBoard } });

    refreshProjectBoard('project-1');

    expect(mocks.refreshBoard).toHaveBeenCalledTimes(1);
    expect(mocks.refreshBoard).toHaveBeenCalledWith('project-1');
  });

  it('does nothing and does not throw when there is no active connection', () => {
    mocks.getActiveConnection.mockReturnValue(null);

    expect(() => refreshProjectBoard('project-1')).not.toThrow();
    expect(mocks.refreshBoard).not.toHaveBeenCalled();
  });
});
