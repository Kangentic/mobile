import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { useTheme } from './theme/ThemeProvider';

/** The box's side, which a row that draws another mark in the same place matches. */
export const CHECKBOX_SIZE = 22;
const CHECKBOX_RADIUS = 6;

export interface CheckboxProps {
  checked: boolean;
  testID?: string;
}

/** Material's checkbox: an outlined square, filled in the accent with a check when ticked. Presentational; the row owns the role and the tap. */
export function Checkbox({ checked, testID }: CheckboxProps): React.JSX.Element {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={[
        styles.checkbox,
        {
          borderColor: checked ? theme.colors.accent : theme.colors.textMuted,
          backgroundColor: checked ? theme.colors.accent : 'transparent',
        },
      ]}
    >
      {checked ? <Check size={15} color={theme.colors.onAccent} strokeWidth={3.2} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  checkbox: {
    width: CHECKBOX_SIZE,
    height: CHECKBOX_SIZE,
    borderRadius: CHECKBOX_RADIUS,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
