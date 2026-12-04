import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { AttachSourceScreen, CAMERA_DENIED_CAPTION } from '@/screens/AttachSourceScreen';
import { useAttachmentStore, type PickedAttachment } from '@/state/attachmentStore';

/**
 * The paperclip's source sheet (task #172, design 3): Photos, Camera or Files,
 * titled for where the file goes, handing the pick to the draft and closing.
 */

jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require, evaluated inside the mock factory
  require('react-native-safe-area-context/jest/mock').default,
);

const mockBack = jest.fn();
let mockParams: { draftKey?: string; projectId?: string; delivery?: string } = {
  draftKey: 'session-1',
  projectId: 'project-1',
  delivery: 'hold',
};
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack, replace: jest.fn(), push: jest.fn() }),
}));

const mockPickPhotos = jest.fn();
const mockTakePhoto = jest.fn();
const mockPickFiles = jest.fn();
jest.mock('@/attachments/attachmentPicker', () => ({
  pickPhotos: (selectionLimit: number) => mockPickPhotos(selectionLimit),
  takePhoto: () => mockTakePhoto(),
  pickFiles: (selectionLimit: number) => mockPickFiles(selectionLimit),
}));

const mockAddAttachments = jest.fn();
jest.mock('@/connection/attachmentActions', () => ({
  addAttachments: (...args: unknown[]) => mockAddAttachments(...args),
}));

const mockReportHandledError = jest.fn();
jest.mock('@/observability/crashReporting', () => ({
  reportHandledError: (site: string, error: unknown) => mockReportHandledError(site, error),
}));

const PICKED_PHOTO: PickedAttachment = {
  uri: 'file:///cache/IMG_0001.HEIC',
  name: 'IMG_0001.HEIC',
  mediaType: 'image/heic',
  sizeBytes: 3_000_000,
  origin: 'photo',
  source: 'photos',
  thumbUri: 'file:///cache/IMG_0001.HEIC',
};

async function renderSheet(): Promise<void> {
  await render(
    <ThemeProvider>
      <AttachSourceScreen />
    </ThemeProvider>,
  );
}

describe('AttachSourceScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAttachmentStore.getState().reset();
    mockParams = { draftKey: 'session-1', projectId: 'project-1', delivery: 'hold' };
  });

  it('is titled "Send to the agent" from a session and offers Photos, Camera and Files', async () => {
    await renderSheet();

    expect(screen.getByText('Send to the agent')).toBeTruthy();
    expect(screen.getByText('Photos')).toBeTruthy();
    expect(screen.getByText('Camera')).toBeTruthy();
    expect(screen.getByText('Files')).toBeTruthy();
  });

  it.each(['create:project-1', 'edit:task-1'])('is titled "Attach to the task" from the %s sheet', async (draftKey) => {
    mockParams = { draftKey, projectId: 'project-1', delivery: 'hold' };
    await renderSheet();

    expect(screen.getByText('Attach to the task')).toBeTruthy();
  });

  it('hands the picked photos to the draft with their delivery and closes', async () => {
    mockParams = { draftKey: 'session-1', projectId: 'project-1', delivery: 'paste' };
    mockPickPhotos.mockResolvedValue({ kind: 'picked', picked: [PICKED_PHOTO] });
    await renderSheet();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('attach-source-photos'));
    });

    expect(mockPickPhotos).toHaveBeenCalledWith(5);
    expect(mockAddAttachments).toHaveBeenCalledWith('session-1', 'project-1', 'paste', [PICKED_PHOTO]);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('stays open for another source when the picker is cancelled', async () => {
    mockPickFiles.mockResolvedValue({ kind: 'canceled' });
    await renderSheet();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('attach-source-files'));
    });

    expect(mockAddAttachments).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('says how to allow the camera when the permission was refused, and opens nothing', async () => {
    mockTakePhoto.mockResolvedValue({ kind: 'camera-denied' });
    await renderSheet();
    expect(screen.queryByText(CAMERA_DENIED_CAPTION)).toBeNull();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('attach-source-camera'));
    });

    expect(screen.getByText(CAMERA_DENIED_CAPTION)).toBeTruthy();
    expect(mockAddAttachments).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('reports a picker that throws through the attachment-upload door and stays open', async () => {
    const failure = new Error('no camera app');
    mockTakePhoto.mockRejectedValue(failure);
    await renderSheet();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('attach-source-camera'));
    });

    expect(mockReportHandledError).toHaveBeenCalledWith('attachment-upload', failure);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('does not report a pick that went through', async () => {
    mockPickPhotos.mockResolvedValue({ kind: 'picked', picked: [PICKED_PHOTO] });
    await renderSheet();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('attach-source-photos'));
    });

    expect(mockReportHandledError).not.toHaveBeenCalled();
  });

  it('limits a pick to the room left in the draft, and disables every row once it is full', async () => {
    useAttachmentStore
      .getState()
      .addPicked('session-1', 'project-1', 'hold', Array.from({ length: 8 }, (_unused, index) => ({ ...PICKED_PHOTO, name: `photo-${index}.jpg` })));
    mockPickPhotos.mockResolvedValue({ kind: 'canceled' });
    await renderSheet();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('attach-source-photos'));
    });
    expect(mockPickPhotos).toHaveBeenCalledWith(2);

    await act(() => {
      useAttachmentStore.getState().addPicked('session-1', 'project-1', 'hold', [PICKED_PHOTO, PICKED_PHOTO]);
    });
    for (const testID of ['attach-source-photos', 'attach-source-camera', 'attach-source-files']) {
      expect(screen.getByTestId(testID).props.accessibilityState.disabled).toBe(true);
    }
  });
});
