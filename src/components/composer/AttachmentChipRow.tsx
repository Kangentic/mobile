import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import type { AttachmentDelivery } from '@/attachments/attachmentTargets';
import { removeAttachment, retryAttachment } from '@/connection/attachmentActions';
import { selectDraftItems, useAttachmentStore } from '@/state/attachmentStore';
import { SheetScrollerSlot } from '../SheetScrollerSlot';
import { useTheme } from '../theme/ThemeProvider';
import { AttachmentChip } from './AttachmentChip';

/**
 * A shared chip's width once several share the row: wide enough for a name
 * and its caption, narrow enough that the next chip shows at the edge and
 * says the row scrolls (design 2: "several share the row and scroll sideways").
 */
const SHARED_CHIP_WIDTH = 220;

export interface AttachmentChipRowProps {
  draftKey: string;
  /** Only this delivery's files: Chat shows the held ones, never the Terminal lens's pastes. */
  delivery?: AttachmentDelivery;
  /** In a form sheet, the scroll view sits in a SheetScrollerSlot (see that component). */
  inSheet?: boolean;
  testID: string;
}

/**
 * A draft's picked files above the composer or a task sheet's confirm row
 * (task #172). One file takes the whole row; several share it and scroll
 * sideways. Renders nothing while the draft is empty, so the row costs no
 * height until something is picked.
 *
 * A horizontal ScrollView over a `.map()` rather than a FlashList: a draft
 * holds at most ATTACHMENTS_PER_DRAFT_MAX (10) files, the most ids one request
 * may name, so the list cannot grow past that (ui-conventions: the FlashList
 * rule is for lists that can grow).
 */
export function AttachmentChipRow({ draftKey, delivery, inSheet = false, testID }: AttachmentChipRowProps): React.JSX.Element | null {
  const theme = useTheme();
  const items = useAttachmentStore(useShallow((state) => selectDraftItems(state, draftKey, delivery)));
  if (items.length === 0) return null;
  if (items.length === 1) {
    return (
      <View testID={testID}>
        <AttachmentChip item={items[0]} onRemove={removeAttachment} onRetry={retryAttachment} />
      </View>
    );
  }
  const scroller = (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // Not inherited from any outer scroll view: without it the first tap on
      // an X is spent dismissing the keyboard (ui-conventions).
      keyboardShouldPersistTaps="handled"
      testID={testID}
    >
      <View style={[styles.chips, { gap: theme.spacing.sm }]}>
        {items.map((item) => (
          <AttachmentChip key={item.localId} item={item} onRemove={removeAttachment} onRetry={retryAttachment} width={SHARED_CHIP_WIDTH} />
        ))}
      </View>
    </ScrollView>
  );
  return inSheet ? <SheetScrollerSlot>{scroller}</SheetScrollerSlot> : scroller;
}

const styles = StyleSheet.create({
  chips: {
    flexDirection: 'row',
  },
});
