import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import type { BackgroundPushTaskStatus, PushRegistrationStatus } from '@/notifications';
import { SettingsScreen } from '@/screens/SettingsScreen';
import { useChannelStore } from '@/state/channelStore';
import { useSettingsStore } from '@/state/settingsStore';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: jest.fn() }),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}));

// The registration status is a mutable value with a CAPTURED listener set, so a
// test can move the status and then announce the change by hand, the way the
// real registration does when the desktop takes or gives back Notifications.
let mockPushRegistrationStatus: PushRegistrationStatus = 'registered';
const mockPushStatusListeners = new Set<() => void>();
jest.mock('@/notifications', () => ({
  getPushRegistrationStatus: () => mockPushRegistrationStatus,
  subscribePushRegistrationStatus: (listener: () => void) => {
    mockPushStatusListeners.add(listener);
    return () => {
      mockPushStatusListeners.delete(listener);
    };
  },
  getBackgroundPushTaskStatus: (): BackgroundPushTaskStatus => 'registered',
  notificationPermissionStatus: () => 'granted',
  openSystemNotificationSettings: jest.fn().mockResolvedValue(undefined),
  refreshNotificationPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('@/connection/connectionManager', () => ({
  resyncPushRegistrationCategories: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/devsupport/nseProbe', () => ({
  nseProbeEnabled: () => false,
  seedNseProbe: jest.fn().mockResolvedValue({ permissionGranted: true }),
  readNseProbeResult: jest.fn().mockResolvedValue(''),
}));

jest.mock('expo-linking', () => ({
  openURL: jest.fn().mockResolvedValue(true),
}));

async function renderSettings(): Promise<void> {
  await render(
    <ThemeProvider>
      <SettingsScreen />
    </ThemeProvider>,
  );
}

describe('SettingsScreen push registration status line follows the registration', () => {
  beforeEach(() => {
    mockPushRegistrationStatus = 'registered';
    mockPushStatusListeners.clear();
    useSettingsStore.setState({ hasRequestedNotificationPermission: true, hydrated: true });
    useChannelStore.setState({ pairedState: 'paired', transportState: 'connected', established: true, relayUrl: 'ws://127.0.0.1:8080' });
  });

  it('changes the line when the registration announces a new status, and not before', async () => {
    await renderSettings();
    expect(screen.getByTestId('settings-push-status')).toHaveTextContent('Remote push: registered');
    // The screen subscribed (this is what a stubbed subscribe hid).
    expect(mockPushStatusListeners.size).toBeGreaterThan(0);

    // Control arm: the value moved but nothing announced it, so no re-render.
    mockPushRegistrationStatus = 'capability-denied';
    expect(screen.getByTestId('settings-push-status')).toHaveTextContent('Remote push: registered');

    // Behaviour arm: the announcement moves the line with no other re-render.
    await act(() => {
      for (const listener of mockPushStatusListeners) listener();
    });
    expect(screen.getByTestId('settings-push-status')).toHaveTextContent('Remote push: not granted by your desktop');

    // And back, when the desktop gives Notifications back.
    mockPushRegistrationStatus = 'registered';
    await act(() => {
      for (const listener of mockPushStatusListeners) listener();
    });
    expect(screen.getByTestId('settings-push-status')).toHaveTextContent('Remote push: registered');
  });
});
