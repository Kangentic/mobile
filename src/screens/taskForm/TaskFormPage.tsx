import React, { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, View, type KeyboardEvent, type LayoutChangeEvent } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ConnectionBanner, IconButton, Row, Screen, Text, TextField, useTheme } from '@/components';

export interface TaskFormFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  /** False on a phone that may not write (protocol 0.33.0, design B1): the text is there to read. */
  editable?: boolean;
  autoFocus?: boolean;
}

export interface TaskFormPageProps {
  /** `create-task` or `edit-task`: the page's testIDs start with it. */
  idPrefix: string;
  heading: string;
  title: TaskFormFieldProps;
  description: TaskFormFieldProps;
  /** Everything between the description and the divider: the field rows, the files, an error line. */
  children: React.ReactNode;
  /** The paperclip and the confirm button, under the divider. */
  confirmRow: React.ReactNode;
}

/**
 * New task and Edit task as a full screen (task #180, item 24): the title, a
 * description that takes all the room that is left, the field rows and the
 * confirm row.
 *
 * THE KEYBOARD LIES OVER THE BOTTOM ROWS, so there is deliberately no
 * KeyboardAvoidingView: one would lift those rows and take their height out of
 * the description, the box being typed into. The rows stay where they are, and
 * only the part of the description the keyboard would cover is given up, so
 * the line being typed stays in view. A tap outside the text hides it.
 */
export function TaskFormPage({ idPrefix, heading, title, description, children, confirmRow }: TaskFormPageProps): React.JSX.Element {
  const theme = useTheme();
  const keyboardTop = useKeyboardTop();
  const [pageHeight, setPageHeight] = useState(0);
  const [bottomHeight, setBottomHeight] = useState(0);
  return (
    <Screen testID={`${idPrefix}-sheet`} onLayout={(event: LayoutChangeEvent) => setPageHeight(event.nativeEvent.layout.height)}>
      {/* Not accessible: it would fold everything inside it into one element. */}
      <Pressable accessible={false} onPress={Keyboard.dismiss} style={styles.flex} testID={`${idPrefix}-page`}>
        <TaskFormHeader idPrefix={idPrefix} heading={heading} />
        <View
          style={[styles.flex, { gap: theme.spacing.sm, paddingTop: theme.spacing.md, paddingHorizontal: theme.spacing.lg }]}
        >
          <TextField {...title} testID={`${idPrefix}-title`} />
          <View
            style={[styles.flex, { marginBottom: coveredDescriptionHeight({ pageHeight, bottomHeight, keyboardTop }) }]}
            testID={`${idPrefix}-description-slot`}
          >
            {/* Plain TextField, not DictationTextField: a custom in-field mic
                left a column of dead space beside a tall box and duplicated
                the keyboard's own voice-typing button. */}
            <TextField {...description} multiline testID={`${idPrefix}-description`} style={styles.flex} />
          </View>
        </View>
        <View onLayout={(event) => setBottomHeight(event.nativeEvent.layout.height)} testID={`${idPrefix}-bottom`}>
          <View style={{ gap: theme.spacing.sm, paddingTop: theme.spacing.sm, paddingHorizontal: theme.spacing.lg }}>{children}</View>
          <View
            style={[
              styles.footer,
              {
                marginTop: theme.spacing.md,
                paddingVertical: theme.spacing.sm,
                paddingHorizontal: theme.spacing.lg,
                borderTopColor: theme.colors.border,
              },
            ]}
          >
            {confirmRow}
          </View>
        </View>
      </Pressable>
    </Screen>
  );
}

/** The page's own header: an X, which closes it, and what it is. */
export function TaskFormHeader({ idPrefix, heading }: { idPrefix: string; heading: string }): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  return (
    <>
      <Row
        gap="sm"
        style={[
          styles.header,
          {
            paddingTop: insets.top,
            paddingHorizontal: theme.spacing.xs,
            backgroundColor: theme.colors.surface,
            borderBottomColor: theme.colors.border,
          },
        ]}
      >
        <IconButton iconName="close" onPress={() => router.back()} testID={`${idPrefix}-close`} accessibilityLabel="Close" />
        <Text variant="bodyStrong" numberOfLines={1} style={styles.flex}>
          {heading}
        </Text>
      </Row>
      <ConnectionBanner />
    </>
  );
}

/**
 * How much of the description the keyboard covers, which is what it gives up:
 * the keyboard's reach above the page's bottom, less the block under the
 * description, which it covers first. The page starts at the top of the window
 * and the keyboard's top edge is measured from there too, on both platforms.
 */
export function coveredDescriptionHeight({
  pageHeight,
  bottomHeight,
  keyboardTop,
}: {
  pageHeight: number;
  bottomHeight: number;
  keyboardTop: number | null;
}): number {
  if (keyboardTop === null) return 0;
  return Math.max(0, pageHeight - keyboardTop - bottomHeight);
}

/**
 * The keyboard's top edge in the window while it is up, else null. iOS says so
 * as it starts to move and Android only once it is there, so both pairs of
 * events are heard (the other pair never fires on a platform, or agrees).
 */
function useKeyboardTop(): number | null {
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  useEffect(() => {
    const onShown = (event: KeyboardEvent): void => {
      // iOS reports 0 for a keyboard that cross-fades in (Reduce Motion).
      const { screenY } = event.endCoordinates;
      setKeyboardTop(screenY > 0 ? screenY : null);
    };
    const onHidden = (): void => setKeyboardTop(null);
    const subscriptions = [
      Keyboard.addListener('keyboardWillShow', onShown),
      Keyboard.addListener('keyboardDidShow', onShown),
      Keyboard.addListener('keyboardWillHide', onHidden),
      Keyboard.addListener('keyboardDidHide', onHidden),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);
  return keyboardTop;
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  header: {
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
