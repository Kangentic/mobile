import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Icon, SheetActionRow, Stack, Text, useTheme } from '@/components';
import { pickFiles, pickPhotos, takePhoto, type PickOutcome } from '@/attachments/attachmentPicker';
import { ATTACHMENTS_PER_DRAFT_MAX, PHOTO_PICK_LIMIT } from '@/attachments/attachmentRules';
import { attachSourceTitle, type AttachmentDelivery } from '@/attachments/attachmentTargets';
import { addAttachments } from '@/connection/attachmentActions';
import { reportHandledError } from '@/observability/crashReporting';
import { selectDraftItems, useAttachmentStore } from '@/state/attachmentStore';

/** The Camera row's line once the camera permission was refused: the system settings are the only way back. */
export const CAMERA_DENIED_CAPTION = 'Allow camera access in Settings';

type SourceRow = 'photos' | 'camera' | 'files';

function readParam(value: string | undefined): string | null {
  return value !== undefined && value.length > 0 ? value : null;
}

/**
 * The paperclip's source sheet (task #172, design 3): Photos, Camera or Files.
 * The title says where the file goes: "Send to the agent" from the session
 * footer, "Attach to the task" from New task and Edit task.
 *
 * A row opens its system picker from here, so nothing races the sheet's own
 * dismissal, then puts the picks in the draft (`addAttachments`, which starts
 * sending at once) and closes the sheet. The pick lands in the store rather
 * than going back through a callback, as ProjectPicker's does: a route has no
 * parent to call. A cancelled picker leaves the sheet open for another source.
 */
export function AttachSourceScreen(): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ draftKey?: string; projectId?: string; delivery?: string }>();
  const draftKey = readParam(params.draftKey);
  const projectId = readParam(params.projectId);
  const delivery: AttachmentDelivery = params.delivery === 'paste' ? 'paste' : 'hold';
  const draftCount = useAttachmentStore((state) => selectDraftItems(state, draftKey).length);
  const [busyRow, setBusyRow] = useState<SourceRow | null>(null);
  const [cameraDenied, setCameraDenied] = useState(false);

  const remainingSlots = Math.max(0, ATTACHMENTS_PER_DRAFT_MAX - draftCount);
  const unavailable = draftKey === null || projectId === null || remainingSlots === 0;

  const onPick = useCallback(
    async (row: SourceRow, open: () => Promise<PickOutcome>) => {
      if (draftKey === null || projectId === null || busyRow !== null) return;
      setBusyRow(row);
      try {
        const outcome = await open();
        if (outcome.kind === 'camera-denied') {
          setCameraDenied(true);
          return;
        }
        if (outcome.kind === 'canceled') return;
        addAttachments(draftKey, projectId, delivery, outcome.picked);
        router.back();
      } catch (error) {
        // A picker that throws (no camera app, a file the system would not
        // copy) leaves the sheet open for another source.
        reportHandledError('attachment-upload', error);
      } finally {
        setBusyRow(null);
      }
    },
    [busyRow, delivery, draftKey, projectId, router],
  );

  const selectionLimit = Math.min(PHOTO_PICK_LIMIT, remainingSlots);

  return (
    <View
      style={[styles.container, { backgroundColor: theme.colors.surfaceOverlay, padding: theme.spacing.lg, paddingBottom: theme.spacing.xl + insets.bottom }]}
      testID="attach-source-sheet"
    >
      <Stack gap="md">
        <Text variant="title" numberOfLines={1}>
          {attachSourceTitle(draftKey ?? '')}
        </Text>
        <Stack gap="sm">
          <SheetActionRow
            label="Photos"
            glyph={<Icon name="photo" color="secondary" size={20} />}
            onPress={() => void onPick('photos', () => pickPhotos(selectionLimit))}
            disabled={unavailable || busyRow !== null}
            testID="attach-source-photos"
          />
          <SheetActionRow
            label="Camera"
            glyph={<Icon name="camera" color="secondary" size={20} />}
            onPress={() => void onPick('camera', takePhoto)}
            disabled={unavailable || busyRow !== null}
            caption={cameraDenied ? CAMERA_DENIED_CAPTION : null}
            testID="attach-source-camera"
          />
          <SheetActionRow
            label="Files"
            glyph={<Icon name="file" color="secondary" size={20} />}
            onPress={() => void onPick('files', () => pickFiles(remainingSlots))}
            disabled={unavailable || busyRow !== null}
            testID="attach-source-files"
          />
        </Stack>
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    // Deliberately not flex: 1 - 'fitToContents' needs measurable content.
    width: '100%',
  },
});
