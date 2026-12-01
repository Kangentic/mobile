/**
 * Where picked files wait before they are used (task #172). A draft is keyed by
 * what will use it:
 *
 * - a session's id, for the session footer (both lenses, and a Command
 *   Terminal's): the Terminal lens pastes each file as it arrives, Chat holds it
 *   as a chip until Send;
 * - `create:<projectId>`, for New task;
 * - `edit:<taskId>`, for Edit task.
 */

const CREATE_PREFIX = 'create:';
const EDIT_PREFIX = 'edit:';

/** How a picked file is used once the desktop holds it. */
export type AttachmentDelivery = 'paste' | 'hold';

export function createTaskDraftKey(projectId: string): string {
  return `${CREATE_PREFIX}${projectId}`;
}

export function editTaskDraftKey(taskId: string): string {
  return `${EDIT_PREFIX}${taskId}`;
}

export function sessionDraftKey(sessionId: string): string {
  return sessionId;
}

/** Whether a draft belongs to New task or Edit task (the files go onto the task, not into an agent). */
export function isTaskSheetDraft(draftKey: string): boolean {
  return draftKey.startsWith(CREATE_PREFIX) || draftKey.startsWith(EDIT_PREFIX);
}

export const SEND_TO_AGENT_TITLE = 'Send to the agent';
export const ATTACH_TO_TASK_TITLE = 'Attach to the task';

/** The source sheet's title says where the file goes (design 3). */
export function attachSourceTitle(draftKey: string): string {
  return isTaskSheetDraft(draftKey) ? ATTACH_TO_TASK_TITLE : SEND_TO_AGENT_TITLE;
}
