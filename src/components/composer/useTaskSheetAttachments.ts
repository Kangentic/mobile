import { useCallback, useEffect, useRef } from 'react';
import {
  clearSentAttachments,
  discardDraftAttachments,
  isExpiredUploadRefusal,
  refreshExpiredAttachments,
} from '@/connection/attachmentActions';
import { selectDraftBlocksSubmit, selectDraftItems, selectReadyUploadIds, useAttachmentStore } from '@/state/attachmentStore';

export interface TaskSheetAttachments {
  /** The draft has a chip row showing, whose height joins the sheet's budget. */
  hasAttachments: boolean;
  /** Files the desktop holds, ready to go with Create or Save. */
  readyCount: number;
  /** A file still on its way, or one that did not arrive: Create or Save waits on it (design 4). */
  blocksSubmit: boolean;
  /**
   * The ready files' upload ids, for a Create or Save about to go out. While it
   * is in flight they are spared the discard a closing sheet makes, because
   * the desktop may be storing them on the task at that moment.
   */
  beginSubmit: () => string[];
  /** The Create or Save landed: the files it carried leave the draft, stored on the task. */
  submitSucceeded: (uploadIds: readonly string[]) => void;
  /**
   * The Create or Save failed, or got no answer. Returns true for an
   * expired-upload refusal: an expected condition, never reported, whose files
   * are already going up again for the person to tap once more. If the sheet
   * closed while the request was out, its files are discarded now instead.
   *
   * A request with no answer may have landed. Its files stay in the draft
   * while the sheet is open; the sheet settles them from the board
   * (`submitSucceeded` once the task shows), and closing discards them, which
   * finds nothing on the desktop when the request did land.
   */
  submitFailed: (error: unknown) => boolean;
  /**
   * Whether the sheet is still open. A Create or Save that lands after the
   * sheet was swiped down must not `router.back()`: the sheet is gone, and it
   * would pop the screen beneath it instead.
   */
  isMounted: () => boolean;
}

/**
 * The files New task and Edit task pick (task #172, design 6), and their life
 * across the sheet: picked into a draft, sent with Create or Save, and
 * discarded if the sheet closes without one landing, so nothing picked there
 * stays on the desktop against the device's upload cap. The one copy of that
 * lifecycle, so the two sheets cannot drift apart.
 */
export function useTaskSheetAttachments(draftKey: string | null): TaskSheetAttachments {
  const hasAttachments = useAttachmentStore((state) => selectDraftItems(state, draftKey).length > 0);
  const readyCount = useAttachmentStore((state) => selectReadyUploadIds(state, draftKey).length);
  const blocksSubmit = useAttachmentStore((state) => selectDraftBlocksSubmit(state, draftKey));
  const mountedRef = useRef(false);
  const inFlightUploadIdsRef = useRef<readonly string[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Closed: every file a landed request did not carry is discarded. One
      // riding a request still in flight is left to its outcome.
      if (draftKey !== null) discardDraftAttachments(draftKey, inFlightUploadIdsRef.current);
    };
  }, [draftKey]);

  const beginSubmit = useCallback((): string[] => {
    const uploadIds = selectReadyUploadIds(useAttachmentStore.getState(), draftKey);
    inFlightUploadIdsRef.current = uploadIds;
    return uploadIds;
  }, [draftKey]);

  const submitSucceeded = useCallback(
    (uploadIds: readonly string[]) => {
      inFlightUploadIdsRef.current = [];
      // Only the files the request named: one picked while it was in flight
      // did not ride it, and the closing sheet discards it.
      if (draftKey !== null) clearSentAttachments(draftKey, uploadIds);
    },
    [draftKey],
  );

  const submitFailed = useCallback(
    (error: unknown): boolean => {
      inFlightUploadIdsRef.current = [];
      const expired = isExpiredUploadRefusal(error);
      if (draftKey === null) return expired;
      if (!mountedRef.current) {
        // The sheet closed while the request was out, and the desktop stored
        // nothing (or, with no answer, may have consumed them, and then the
        // discard finds nothing): the files it spared go the way of the rest.
        discardDraftAttachments(draftKey);
        return expired;
      }
      // The desktop no longer holds a picked file (it restarted, or the file
      // sat unused past its day): send those again and let the person tap
      // once they are back.
      if (expired) void refreshExpiredAttachments(draftKey);
      return expired;
    },
    [draftKey],
  );

  const isMounted = useCallback(() => mountedRef.current, []);

  return { hasAttachments, readyCount, blocksSubmit, beginSubmit, submitSucceeded, submitFailed, isMounted };
}
