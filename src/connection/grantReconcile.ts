import type { CapabilityVerb, Unsubscribe } from '@kangentic/protocol';
import { selectIsGranted, useBoardStore, type GrantState } from '@/state/boardStore';

/**
 * What the connection does when this phone's grant changes (protocol 0.33.0).
 * Passed in by connectionManager, which owns the verb client and the
 * keepalive, so this module holds no connection of its own.
 */
export interface GrantReconcileEffects {
  /** Agent output came back or went: re-declare the streams from the boards (none while it is off). */
  reconcileStreams: () => void;
  /** Notifications came back: register for push again, unless the person turned notifications off. */
  registerPush: () => void;
  /** Notifications went: the desktop already dropped the registration, so the status says so and the background keepalive stops. */
  pushLost: () => void;
}

/** The verbs whose change the connection acts on. Every other verb only dims a control, which the screens read for themselves. */
const RECONCILED_VERBS: readonly CapabilityVerb[] = ['read-stream', 'register-push'];

export interface GrantChange {
  verb: CapabilityVerb;
  granted: boolean;
}

/** The reconciled verbs whose answer differs between two grant states, in a fixed order. */
export function grantChanges(previous: GrantState, next: GrantState): GrantChange[] {
  const changes: GrantChange[] = [];
  for (const verb of RECONCILED_VERBS) {
    const wasGranted = selectIsGranted(previous, verb);
    const isGranted = selectIsGranted(next, verb);
    if (wasGranted !== isGranted) changes.push({ verb, granted: isGranted });
  }
  return changes;
}

function applyChange(change: GrantChange, effects: GrantReconcileEffects): void {
  if (change.verb === 'read-stream') {
    effects.reconcileStreams();
    return;
  }
  if (change.verb === 'register-push') {
    if (change.granted) effects.registerPush();
    else effects.pushLost();
  }
}

/**
 * Watches the grant for as long as one connection lives. A grant changes by a
 * snapshot (the `grant-changed` re-read) or by a `not-granted` refusal, both
 * store writes, so a store subscription sees both. Run a microtask later: the
 * write can land inside a snapshot sink, and the effects make requests of
 * their own.
 */
export function watchGrant(effects: GrantReconcileEffects): Unsubscribe {
  let disposed = false;
  const unsubscribe = useBoardStore.subscribe((state, previousState) => {
    if (
      state.grantedCapabilities === previousState.grantedCapabilities &&
      state.refusedCapabilities === previousState.refusedCapabilities
    ) {
      return;
    }
    const changes = grantChanges(previousState, state);
    if (changes.length === 0) return;
    queueMicrotask(() => {
      if (disposed) return;
      for (const change of changes) applyChange(change, effects);
    });
  });
  return () => {
    disposed = true;
    unsubscribe();
  };
}
