/**
 * The Earlier list and its resume follow the 'command-terminal' grant, not just
 * the board's offer flag (protocol 0.33.0). Every case seeds a board whose
 * desktop OFFERS Earlier (`earlierConversationsOffered: true`), so the grant is
 * the only thing that differs between a send and no send.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapabilityVerb } from '@kangentic/protocol';
import type { VerbClient } from '@/channel';
import { fetchEarlierConversations, resumeCommandTerminal } from '@/connection/actions';
import { refreshHeldEarlierConversations } from '@/connection/commandTerminalEarlier';
import { useActivityStore } from '@/state/activityStore';
import { useBoardStore } from '@/state/boardStore';
import { useCommandTerminalStore } from '@/state/commandTerminalStore';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';
import { flushMicrotasks } from '../helpers/async';

const mocks = vi.hoisted(() => {
  class NotConnectedError extends Error {}
  return {
    NotConnectedError,
    resumeCommandTerminal: vi.fn(),
    listEarlierCommandTerminalConversations: vi.fn(),
    requireVerbClient: vi.fn(),
    getActiveConnection: vi.fn(),
    reportHandledError: vi.fn(),
  };
});

vi.mock('@/observability/crashReporting', () => ({ reportHandledError: mocks.reportHandledError }));
vi.mock('@/connection/connectionManager', () => ({
  NotConnectedError: mocks.NotConnectedError,
  getActiveConnection: mocks.getActiveConnection,
  reconnectNow: vi.fn(),
  requireSubscriptions: vi.fn(),
  requireVerbClient: mocks.requireVerbClient,
}));
vi.mock('@/connection/bootstrap', () => ({ runBootstrap: vi.fn() }));
vi.mock('@/connection/storeFeed', () => ({ reconcileSessionsFromBoards: vi.fn() }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
}));

const PROJECT_ID = 'project-earlier-grant';
const conversation = { agentSessionId: 'conversation-a', name: 'Audit image sizes', endedAt: '2026-11-22T08:00:00.000Z' };

const verbClient = {
  resumeCommandTerminal: mocks.resumeCommandTerminal,
  listEarlierCommandTerminalConversations: mocks.listEarlierCommandTerminalConversations,
};
const verbs = verbClient as unknown as VerbClient;

const WITHOUT_COMMAND_TERMINAL: CapabilityVerb[] = ['read-board', 'read-stream'];
const WITH_COMMAND_TERMINAL: CapabilityVerb[] = ['read-board', 'read-stream', 'command-terminal'];

/** A board whose desktop offers Earlier, for a phone granted exactly `grantedCapabilities`. */
function seedBoard(grantedCapabilities: CapabilityVerb[]): void {
  useBoardStore.getState().applyBoardSnapshot(
    boardSnapshotFixture({
      projectId: PROJECT_ID,
      tasks: [],
      commandTerminalsOffered: true,
      earlierConversationsOffered: true,
      grantedCapabilities,
    }),
  );
}

beforeEach(() => {
  mocks.resumeCommandTerminal.mockReset();
  mocks.resumeCommandTerminal.mockReturnValue(new Promise(() => undefined));
  mocks.listEarlierCommandTerminalConversations.mockReset();
  mocks.listEarlierCommandTerminalConversations.mockResolvedValue({ ok: true, projectId: PROJECT_ID, conversations: [conversation] });
  mocks.requireVerbClient.mockReset();
  mocks.requireVerbClient.mockReturnValue(verbClient);
  mocks.getActiveConnection.mockReset();
  mocks.getActiveConnection.mockReturnValue({ subscriptions: { refreshBoard: vi.fn() }, verbs: verbClient });
  mocks.reportHandledError.mockReset();
  useBoardStore.getState().reset();
  useActivityStore.getState().reset();
  useCommandTerminalStore.getState().reset();
});

describe('fetchEarlierConversations and the command-terminal grant', () => {
  it('reads the list when command-terminal is granted', async () => {
    seedBoard(WITH_COMMAND_TERMINAL);

    await fetchEarlierConversations(PROJECT_ID);

    expect(mocks.listEarlierCommandTerminalConversations).toHaveBeenCalledWith(PROJECT_ID);
  });

  it('sends no read when the desktop offers Earlier but command-terminal is not granted', async () => {
    seedBoard(WITHOUT_COMMAND_TERMINAL);

    await fetchEarlierConversations(PROJECT_ID);

    expect(mocks.listEarlierCommandTerminalConversations).not.toHaveBeenCalled();
    expect(useCommandTerminalStore.getState().earlierByProjectId).toEqual({});
  });
});

describe('refreshHeldEarlierConversations and the command-terminal grant', () => {
  beforeEach(() => {
    useCommandTerminalStore.getState().setEarlier(PROJECT_ID, [conversation]);
  });

  it('re-reads a held list when command-terminal is granted', async () => {
    seedBoard(WITH_COMMAND_TERMINAL);

    await refreshHeldEarlierConversations(verbs, PROJECT_ID);

    expect(mocks.listEarlierCommandTerminalConversations).toHaveBeenCalledWith(PROJECT_ID);
  });

  it('re-reads nothing, though a list is held, when command-terminal is not granted', async () => {
    seedBoard(WITHOUT_COMMAND_TERMINAL);

    await refreshHeldEarlierConversations(verbs, PROJECT_ID);

    expect(mocks.listEarlierCommandTerminalConversations).not.toHaveBeenCalled();
  });
});

describe('resumeCommandTerminal and the command-terminal grant', () => {
  beforeEach(() => {
    useCommandTerminalStore.getState().setEarlier(PROJECT_ID, [conversation]);
  });

  it('starts the resume when command-terminal is granted', async () => {
    seedBoard(WITH_COMMAND_TERMINAL);

    const launchId = resumeCommandTerminal(PROJECT_ID, conversation);
    await flushMicrotasks();

    expect(launchId).not.toBeNull();
    expect(mocks.resumeCommandTerminal).toHaveBeenCalledWith(PROJECT_ID, 'conversation-a');
  });

  it('returns no launch and sends nothing when command-terminal is not granted', async () => {
    seedBoard(WITHOUT_COMMAND_TERMINAL);

    expect(resumeCommandTerminal(PROJECT_ID, conversation)).toBeNull();
    await flushMicrotasks();

    expect(mocks.resumeCommandTerminal).not.toHaveBeenCalled();
    expect(useCommandTerminalStore.getState().launchesById).toEqual({});
  });
});
