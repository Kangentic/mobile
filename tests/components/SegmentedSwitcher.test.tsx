import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { SegmentedSwitcher, ThemeProvider, type SegmentOption } from '@/components';

type DemoMode = 'one' | 'two';

// The switcher draws `Icon` with lucide-style props; a stand-in keeps this test off the icon set.
const StandInIcon = (() => null) as unknown as SegmentOption<DemoMode>['Icon'];

function options(secondDisabled: boolean): SegmentOption<DemoMode>[] {
  return [
    { mode: 'one', label: 'One', accessibilityLabel: 'Show one', Icon: StandInIcon },
    { mode: 'two', label: 'Two', accessibilityLabel: 'Show two', Icon: StandInIcon, disabled: secondDisabled },
  ];
}

async function renderSwitcher(secondDisabled: boolean, onModeChange: (mode: DemoMode) => void): Promise<void> {
  await render(
    <ThemeProvider>
      <SegmentedSwitcher options={options(secondDisabled)} mode="one" onModeChange={onModeChange} testIDPrefix="demo" />
    </ThemeProvider>,
  );
}

describe('SegmentedSwitcher disabled option', () => {
  it('dims a disabled option, marks it disabled and ignores a press', async () => {
    const onModeChange = jest.fn();
    await renderSwitcher(true, onModeChange);

    const segment = screen.getByTestId('demo-two');
    expect(segment.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect((StyleSheet.flatten(segment.props.style as StyleProp<ViewStyle>) as ViewStyle).opacity).toBe(0.4);
    await fireEvent.press(segment);
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it('leaves an enabled option live', async () => {
    const onModeChange = jest.fn();
    await renderSwitcher(false, onModeChange);

    const segment = screen.getByTestId('demo-two');
    expect(segment.props.accessibilityState).toEqual(expect.objectContaining({ disabled: false }));
    await fireEvent.press(segment);
    expect(onModeChange).toHaveBeenCalledWith('two');
  });
});
