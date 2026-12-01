import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { attachmentCaption, hasPictureThumbnail } from '@/attachments/attachmentRules';
import type { AttachmentItem } from '@/state/attachmentStore';
import { Icon } from '../Icon';
import { IconButton } from '../IconButton';
import { StatusSpinner } from '../StatusSpinner';
import { Text } from '../Text';
import { useTheme } from '../theme/ThemeProvider';

/** The chip's height: a 42 dp thumbnail inside 4 dp of padding and a hairline (design 2). */
export const ATTACHMENT_CHIP_HEIGHT = 52;
const THUMBNAIL_SIZE = 42;
const SPINNER_SIZE = 14;
/** A failed file's thumbnail fades back so the danger line leads (design 4). */
const FAILED_THUMBNAIL_OPACITY = 0.45;

export interface AttachmentChipProps {
  item: Pick<AttachmentItem, 'localId' | 'name' | 'mediaType' | 'thumbUri' | 'status' | 'progress' | 'sizeBytes' | 'failure'>;
  onRemove: (localId: string) => void;
  onRetry: (localId: string) => void;
  /** The chip's width when it shares the row; omitted, it takes the whole row. */
  width?: number;
}

/**
 * One picked file waiting in a draft (task #172, design 2, 4 and 6): its
 * thumbnail (a file glyph for anything that is not a picture), its name, and a
 * line that reads the percent while it is on its way, its size once the
 * desktop holds it, or "Not sent" with the reason when a retry cannot help.
 * X takes it back; a failed file also offers Retry.
 *
 * The chip itself is the bounded surface its two buttons sit in, so they are
 * the plain IconButton (ui-conventions: a containing group already frames
 * them), as the design draws them.
 */
export function AttachmentChip({ item, onRemove, onRetry, width }: AttachmentChipProps): React.JSX.Element {
  const theme = useTheme();
  const testID = `attachment-chip-${item.localId}`;
  const failed = item.status === 'failed';
  const sending = item.status === 'sending';
  const showsPicture = item.thumbUri !== null && hasPictureThumbnail(item.mediaType);
  return (
    <View
      testID={testID}
      style={[
        styles.chip,
        {
          height: ATTACHMENT_CHIP_HEIGHT,
          gap: theme.spacing.sm,
          paddingLeft: theme.spacing.xs,
          borderRadius: theme.radii.md,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surfaceRaised,
        },
        width === undefined ? styles.fullWidth : { width },
      ]}
    >
      <View
        style={[
          styles.thumbnail,
          { width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, borderRadius: theme.radii.sm, backgroundColor: theme.colors.background },
        ]}
      >
        {showsPicture ? (
          <Image
            source={{ uri: item.thumbUri ?? undefined }}
            style={[styles.thumbnailImage, failed ? { opacity: FAILED_THUMBNAIL_OPACITY } : null]}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
            testID={`${testID}-thumbnail`}
          />
        ) : (
          <Icon name="file" color="secondary" size={20} />
        )}
      </View>
      <View style={styles.textColumn}>
        <Text variant="body" numberOfLines={1} ellipsizeMode="middle" testID={`${testID}-name`}>
          {item.name}
        </Text>
        <View style={[styles.captionRow, { gap: theme.spacing.xs }]}>
          {sending ? <StatusSpinner size={SPINNER_SIZE} color={theme.colors.textSecondary} testID={`${testID}-spinner`} /> : null}
          <Text variant="caption" color={failed ? 'danger' : 'secondary'} numberOfLines={1} testID={`${testID}-caption`}>
            {attachmentCaption(item)}
          </Text>
        </View>
      </View>
      {failed ? (
        <IconButton
          iconName="retry"
          variant="plain"
          testID={`${testID}-retry`}
          accessibilityLabel={`Retry sending ${item.name}`}
          onPress={() => onRetry(item.localId)}
        />
      ) : null}
      <IconButton
        iconName="close"
        variant="plain"
        iconColor="secondary"
        testID={`${testID}-remove`}
        accessibilityLabel={sending ? `Cancel sending ${item.name}` : `Remove ${item.name}`}
        onPress={() => onRemove(item.localId)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  fullWidth: {
    alignSelf: 'stretch',
  },
  thumbnail: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbnailImage: {
    width: '100%',
    height: '100%',
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
  },
  captionRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
});
