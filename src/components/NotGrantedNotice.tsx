import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Text } from './Text';
import { useTheme } from './theme/ThemeProvider';

/** The Agents feed's and the Board's line when this phone may not read boards (design G1). */
export const BOARDS_OFF_MESSAGE = 'Boards are off for this phone';

/** A session's line when Terminal, Chat and Changes are all off for this phone. */
export const SESSION_OUTPUT_OFF_MESSAGE = 'Agent output is off for this phone';

export interface NotGrantedNoticeProps {
  /** The one line, naming what is off ("Boards are off for this phone"). */
  message: string;
  testID: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * What a screen shows in place of content this phone was not granted (design
 * G1, protocol 0.33.0): one muted line, centred, and nothing else. No Overseer
 * and no button, because there is nothing to wait for and nothing to do from
 * here; the desktop's Mobile Devices settings decide it.
 */
export function NotGrantedNotice({ message, testID, style }: NotGrantedNoticeProps): React.JSX.Element {
  const theme = useTheme();
  return (
    <View testID={testID} style={[styles.fill, { padding: theme.spacing.lg }, style]}>
      <Text variant="body" color="muted" style={styles.centered}>
        {message}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: {
    textAlign: 'center',
  },
  fill: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center',
  },
});
