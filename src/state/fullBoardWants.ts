/**
 * The projects whose FULL board somebody opened: the Board tab for the project
 * it shows, a workflow for every project its tasks sit on. Every other board
 * stays on the feed projection, which carries only the tasks an agent is on.
 *
 * Every SubscriptionManager reads this at subscribe time (isFullBoardWanted,
 * injected). It lives in module state because it has to outlive a connection:
 * it used to be a Map on the manager, which is rebuilt per connection, so a
 * Board that stayed mounted across a reconnect was re-subscribed at the feed
 * projection, that snapshot replaced its full board, and the tab sat on its
 * skeleton until the person left it and came back (task #194).
 *
 * Never released, only wiped with the rest of the desktop's content. A full
 * board is at most a few tens of kB, and going back to the feed projection
 * would let a snapshot drop a task that an optimistic move, edit or removal is
 * still pending on, leaving the rollback with nothing to restore.
 */
const wantedProjectIds = new Set<string>();

export function wantFullBoard(projectId: string): void {
  wantedProjectIds.add(projectId);
}

export function isFullBoardWanted(projectId: string): boolean {
  return wantedProjectIds.has(projectId);
}

export function resetFullBoardWants(): void {
  wantedProjectIds.clear();
}
