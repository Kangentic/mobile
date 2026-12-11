import { create } from 'zustand';
import { UPLOAD_FAILED, type AttachmentOrigin, type AttachmentPickSource, type AttachmentStatus } from '@/attachments/attachmentRules';
import type { AttachmentDelivery } from '@/attachments/attachmentTargets';

/**
 * Files picked on the phone and their way to the desktop (task #172, protocol
 * 0.32.0's `upload-attachment`), held in memory per draft: a session's id for
 * the session footer, `create:<projectId>` for New task, `edit:<taskId>` for
 * Edit task (see `src/attachments/attachmentTargets.ts`).
 *
 * In memory only, like every channel-fed store: nothing a person picked is
 * written anywhere by the app, and a relaunch starts with no drafts. The
 * uploader (`src/connection/attachmentUpload.ts`) is the only writer of an
 * item's progress; screens add picks, retry and remove.
 */

export interface AttachmentItem {
  localId: string;
  draftKey: string;
  /** Every `begin` names the project: the session's task's or terminal's, or the task sheet's. */
  projectId: string;
  /** `paste` (Terminal lens): pasted into the agent as soon as it arrives. `hold`: waits for Send, Create or Save. */
  delivery: AttachmentDelivery;
  origin: AttachmentOrigin;
  /** The source sheet row that picked it, counted by usage analytics once it is delivered. */
  source: AttachmentPickSource;
  /** The name it is sent under and shown by: a re-encoded picture's ends `.jpg`. */
  name: string;
  mediaType: string;
  /** Null until known: a picker may not say, and a re-encode changes it. */
  sizeBytes: number | null;
  /** What the picker handed over. Kept until the item is sent or removed, so an expired upload can go again. */
  sourceUri: string;
  /** The file that is read in pieces, once prepared (the re-encoded copy, or the picked file itself). */
  localUri: string | null;
  thumbUri: string | null;
  status: AttachmentStatus;
  /** Whole percent arrived, 0 to 100. */
  progress: number;
  uploadId: string | null;
  /** The piece size the desktop asked for at `begin`. */
  pieceBytes: number | null;
  /** Every byte arrived and `finish` answered: the desktop holds the file. */
  finished: boolean;
  failure: string | null;
}

/** What a source sheet row hands over for each picked file. */
export interface PickedAttachment {
  uri: string;
  name: string;
  mediaType: string;
  sizeBytes: number | null;
  origin: AttachmentOrigin;
  source: AttachmentPickSource;
  thumbUri: string | null;
}

export type AttachmentItemPatch = Partial<
  Pick<
    AttachmentItem,
    'name' | 'mediaType' | 'sizeBytes' | 'localUri' | 'thumbUri' | 'status' | 'progress' | 'uploadId' | 'pieceBytes' | 'finished' | 'failure'
  >
>;

/**
 * What an item forgets when its upload starts over from `begin` (the desktop
 * forgot it: `unknown-upload`). The one spelling of it, so a field added to the
 * upload's state cannot be left behind at one of the places that restart.
 */
export const RESTARTED_UPLOAD: AttachmentItemPatch = { uploadId: null, pieceBytes: null, finished: false, progress: 0 };

interface AttachmentStoreState {
  itemsById: Record<string, AttachmentItem>;
  /** Every item in pick order, across all drafts: the uploader sends them first in, first out. */
  order: string[];
  addPicked: (draftKey: string, projectId: string, delivery: AttachmentDelivery, picked: readonly PickedAttachment[]) => string[];
  update: (localId: string, patch: AttachmentItemPatch) => void;
  /** Back to sending, for the uploader to pick up: Retry on a chip, the paperclip on a failed paste. */
  retry: (localId: string) => void;
  remove: (localId: string) => void;
  removeDraft: (draftKey: string) => void;
  reset: () => void;
}

let nextLocalIdNumber = 1;

function mintLocalId(): string {
  const localId = `attachment-${nextLocalIdNumber}`;
  nextLocalIdNumber += 1;
  return localId;
}

function withoutIds(state: AttachmentStoreState, removedIds: ReadonlySet<string>): Pick<AttachmentStoreState, 'itemsById' | 'order'> {
  const itemsById = { ...state.itemsById };
  for (const localId of removedIds) delete itemsById[localId];
  return { itemsById, order: state.order.filter((localId) => !removedIds.has(localId)) };
}

export const useAttachmentStore = create<AttachmentStoreState>((set) => ({
  itemsById: {},
  order: [],
  addPicked: (draftKey, projectId, delivery, picked) => {
    const localIds = picked.map(() => mintLocalId());
    set((state) => {
      const itemsById = { ...state.itemsById };
      picked.forEach((file, index) => {
        const localId = localIds[index];
        itemsById[localId] = {
          localId,
          draftKey,
          projectId,
          delivery,
          origin: file.origin,
          source: file.source,
          name: file.name,
          mediaType: file.mediaType,
          sizeBytes: file.sizeBytes,
          sourceUri: file.uri,
          localUri: null,
          thumbUri: file.thumbUri,
          status: 'sending',
          progress: 0,
          uploadId: null,
          pieceBytes: null,
          finished: false,
          failure: null,
        };
      });
      return { itemsById, order: [...state.order, ...localIds] };
    });
    return localIds;
  },
  update: (localId, patch) =>
    set((state) => {
      const item = state.itemsById[localId];
      if (item === undefined) return state;
      return { itemsById: { ...state.itemsById, [localId]: { ...item, ...patch } } };
    }),
  retry: (localId) =>
    set((state) => {
      const item = state.itemsById[localId];
      if (item === undefined || item.status !== 'failed') return state;
      return { itemsById: { ...state.itemsById, [localId]: { ...item, status: 'sending', failure: null } } };
    }),
  remove: (localId) =>
    set((state) => (state.itemsById[localId] === undefined ? state : withoutIds(state, new Set([localId])))),
  removeDraft: (draftKey) =>
    set((state) => {
      const removedIds = new Set(state.order.filter((localId) => state.itemsById[localId]?.draftKey === draftKey));
      return removedIds.size === 0 ? state : withoutIds(state, removedIds);
    }),
  reset: () => set({ itemsById: {}, order: [] }),
}));

type AttachmentStoreSnapshot = Pick<AttachmentStoreState, 'itemsById' | 'order'>;

/** A draft's items in pick order, optionally only those of one delivery. Wrap in `useShallow`: it builds an array. */
export function selectDraftItems(
  state: AttachmentStoreSnapshot,
  draftKey: string | null,
  delivery?: AttachmentDelivery,
): AttachmentItem[] {
  if (draftKey === null) return [];
  const items: AttachmentItem[] = [];
  for (const localId of state.order) {
    const item = state.itemsById[localId];
    if (item === undefined || item.draftKey !== draftKey) continue;
    if (delivery !== undefined && item.delivery !== delivery) continue;
    items.push(item);
  }
  return items;
}

/**
 * Whether a draft stops Send, Create or Save: a file still on its way, or one
 * that did not arrive and waits for Retry or X (design 4: "Send waits on it").
 */
export function selectDraftBlocksSubmit(state: AttachmentStoreSnapshot, draftKey: string | null, delivery?: AttachmentDelivery): boolean {
  return selectDraftItems(state, draftKey, delivery).some((item) => item.status !== 'ready');
}

/** The upload ids a draft's ready files go out with, in pick order. */
export function selectReadyUploadIds(state: AttachmentStoreSnapshot, draftKey: string | null, delivery?: AttachmentDelivery): string[] {
  const uploadIds: string[] = [];
  for (const item of selectDraftItems(state, draftKey, delivery)) {
    if (item.status === 'ready' && item.uploadId !== null) uploadIds.push(item.uploadId);
  }
  return uploadIds;
}

/**
 * What the Terminal lens's paperclip shows for a session (design 1 and 4):
 * `sending` while a pasted file is on its way (a spinner), `failed` when one did
 * not reach the agent (the footer says why, `selectTerminalAttachFailure`, and
 * the paperclip tries again), `idle` otherwise. A string, so it is a stable
 * selector result.
 */
export type TerminalAttachState = 'idle' | 'sending' | 'failed';

export function selectTerminalAttachState(state: AttachmentStoreSnapshot, sessionId: string | null): TerminalAttachState {
  const items = selectDraftItems(state, sessionId, 'paste');
  if (items.some((item) => item.status === 'sending')) return 'sending';
  if (items.some((item) => item.status === 'failed')) return 'failed';
  return 'idle';
}

/** Why the Terminal lens's first failed file did not reach the agent, or null while that state is not `failed`. */
export function selectTerminalAttachFailure(state: AttachmentStoreSnapshot, sessionId: string | null): string | null {
  if (selectTerminalAttachState(state, sessionId) !== 'failed') return null;
  const failedItem = selectDraftItems(state, sessionId, 'paste').find((item) => item.status === 'failed');
  return failedItem?.failure ?? UPLOAD_FAILED;
}
