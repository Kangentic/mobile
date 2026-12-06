/**
 * grantReconcile (protocol 0.33.0): what the connection does when the phone's
 * grant changes. Only two verbs act: `read-stream` (re-declare the streams) and
 * `register-push` (register again, or say the registration is gone). Every
 * other verb only dims a control, which the screens read for themselves, so a
 * change in one must call nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapabilityVerb } from '@kangentic/protocol';
import { grantChanges, watchGrant, type GrantReconcileEffects } from '@/connection/grantReconcile';
import { boardSnapshotFixture } from '@/devsupport/desktopFixtures';
import { useBoardStore, type GrantState } from '@/state/boardStore';

function grantState(grantedCapabilities: readonly CapabilityVerb[] | undefined, refused: CapabilityVerb[] = []): GrantState {
  return { grantedCapabilities, refusedCapabilities: new Set(refused) };
}

function applyGrant(grantedCapabilities: CapabilityVerb[] | undefined): void {
  useBoardStore.getState().applyBoardSnapshot(boardSnapshotFixture({ projectId: 'project-1', grantedCapabilities }));
}

/** Lets the microtask the effects run in settle. */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('grantChanges', () => {
  it('reports nothing when the two states answer alike for the reconciled verbs', () => {
    expect(grantChanges(grantState(undefined), grantState(undefined))).toEqual([]);
    expect(grantChanges(grantState(['read-stream']), grantState(['read-stream', 'move-task']))).toEqual([]);
  });

  it('reports a loss and a gain of read-stream', () => {
    expect(grantChanges(grantState(['read-stream']), grantState([]))).toEqual([{ verb: 'read-stream', granted: false }]);
    expect(grantChanges(grantState([]), grantState(['read-stream']))).toEqual([{ verb: 'read-stream', granted: true }]);
  });

  it('reads an unknown grant as everything granted, so narrowing from unknown is a loss', () => {
    expect(grantChanges(grantState(undefined), grantState(['read-board']))).toEqual([
      { verb: 'read-stream', granted: false },
      { verb: 'register-push', granted: false },
    ]);
  });

  it('reads a refusal as a loss and the next snapshot clearing it as a gain', () => {
    expect(grantChanges(grantState(undefined), grantState(undefined, ['register-push']))).toEqual([
      { verb: 'register-push', granted: false },
    ]);
    expect(grantChanges(grantState(undefined, ['register-push']), grantState(undefined))).toEqual([
      { verb: 'register-push', granted: true },
    ]);
  });

  it('ignores a verb the connection does not act on', () => {
    expect(grantChanges(grantState(['move-task']), grantState([]))).toEqual([]);
  });
});

describe('watchGrant', () => {
  let effects: { reconcileStreams: ReturnType<typeof vi.fn>; registerPush: ReturnType<typeof vi.fn>; pushLost: ReturnType<typeof vi.fn> };
  let dispose: (() => void) | null;

  const watch = (): void => {
    dispose = watchGrant(effects as GrantReconcileEffects);
  };

  beforeEach(() => {
    useBoardStore.getState().reset();
    effects = { reconcileStreams: vi.fn(), registerPush: vi.fn(), pushLost: vi.fn() };
    dispose = null;
  });

  afterEach(() => {
    dispose?.();
  });

  it('re-declares the streams when read-stream is lost, and again when it is gained', async () => {
    applyGrant(['read-stream', 'read-board']);
    watch();

    applyGrant(['read-board']);
    await flushMicrotasks();
    expect(effects.reconcileStreams).toHaveBeenCalledTimes(1);

    applyGrant(['read-board', 'read-stream']);
    await flushMicrotasks();
    expect(effects.reconcileStreams).toHaveBeenCalledTimes(2);
    expect(effects.registerPush).not.toHaveBeenCalled();
    expect(effects.pushLost).not.toHaveBeenCalled();
  });

  it('registers for push again when register-push is gained', async () => {
    applyGrant(['read-board']);
    watch();

    applyGrant(['read-board', 'register-push']);
    await flushMicrotasks();

    expect(effects.registerPush).toHaveBeenCalledTimes(1);
    expect(effects.pushLost).not.toHaveBeenCalled();
  });

  it('says the registration is gone when register-push is lost, and registers nothing', async () => {
    applyGrant(['read-board', 'register-push']);
    watch();

    applyGrant(['read-board']);
    await flushMicrotasks();

    expect(effects.pushLost).toHaveBeenCalledTimes(1);
    expect(effects.registerPush).not.toHaveBeenCalled();
  });

  // Mutation seen failing: comparing only grantedCapabilities in watchGrant's
  // early return, so a refusal-only change is skipped (pushLost called 0 times).
  it('acts on a not-granted refusal as it does on a snapshot', async () => {
    watch();

    useBoardStore.getState().markNotGranted('register-push');
    await flushMicrotasks();

    expect(effects.pushLost).toHaveBeenCalledTimes(1);
  });

  it('calls nothing for a change in a verb the connection does not reconcile', async () => {
    applyGrant(['read-board', 'read-stream', 'register-push', 'move-task']);
    watch();

    applyGrant(['read-board', 'read-stream', 'register-push']);
    useBoardStore.getState().markNotGranted('command-terminal');
    await flushMicrotasks();

    expect(effects.reconcileStreams).not.toHaveBeenCalled();
    expect(effects.registerPush).not.toHaveBeenCalled();
    expect(effects.pushLost).not.toHaveBeenCalled();
  });

  it('calls nothing for a snapshot that repeats the same grant', async () => {
    applyGrant(['read-board']);
    watch();

    applyGrant(['read-board']);
    await flushMicrotasks();

    expect(effects.reconcileStreams).not.toHaveBeenCalled();
  });

  it('runs the effects in a microtask, not inside the store write', async () => {
    applyGrant(['read-stream']);
    watch();

    applyGrant([]);
    expect(effects.reconcileStreams).not.toHaveBeenCalled();

    await flushMicrotasks();
    expect(effects.reconcileStreams).toHaveBeenCalledTimes(1);
  });

  it('runs nothing for a change that lands before dispose but whose microtask runs after it', async () => {
    applyGrant(['read-stream']);
    watch();

    applyGrant([]);
    dispose?.();
    await flushMicrotasks();

    expect(effects.reconcileStreams).not.toHaveBeenCalled();
  });

  it('hears nothing after dispose', async () => {
    applyGrant(['read-stream']);
    watch();
    dispose?.();

    applyGrant([]);
    await flushMicrotasks();

    expect(effects.reconcileStreams).not.toHaveBeenCalled();
  });
});
