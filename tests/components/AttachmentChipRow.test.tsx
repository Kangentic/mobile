import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@/components';
import { AttachmentChipRow } from '@/components/composer/AttachmentChipRow';
import { useAttachmentStore, type PickedAttachment } from '@/state/attachmentStore';

// Every argument is forwarded, so an assertion sees the id a press carries.
const mockRemoveAttachment = jest.fn();
const mockRetryAttachment = jest.fn();
jest.mock('@/connection/attachmentActions', () => ({
  removeAttachment: (...args: unknown[]) => mockRemoveAttachment(...args),
  retryAttachment: (...args: unknown[]) => mockRetryAttachment(...args),
}));

const DRAFT_KEY = 'sess-1';

function picked(name: string): PickedAttachment {
  return { uri: `file:///cache/${name}`, name, mediaType: 'image/jpeg', sizeBytes: 1000, origin: 'photo', source: 'photos', thumbUri: null };
}

function pick(name: string): string {
  const [localId] = useAttachmentStore.getState().addPicked(DRAFT_KEY, 'project-1', 'hold', [picked(name)]);
  return localId;
}

async function renderRow(): Promise<void> {
  await render(
    <ThemeProvider>
      <AttachmentChipRow draftKey={DRAFT_KEY} delivery="hold" testID="chip-row" />
    </ThemeProvider>,
  );
}

describe('AttachmentChipRow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAttachmentStore.getState().reset();
  });

  afterEach(async () => {
    await act(() => {
      useAttachmentStore.getState().reset();
    });
  });

  it('renders nothing while the draft is empty', async () => {
    await renderRow();
    expect(screen.queryByTestId('chip-row')).toBeNull();
  });

  it('takes the whole row for one chip, without the horizontal scroller', async () => {
    pick('a.jpg');
    await renderRow();

    const row = screen.getByTestId('chip-row');
    expect(row.props.horizontal).toBeUndefined();
  });

  it('puts several chips in the horizontal scroller', async () => {
    const first = pick('a.jpg');
    const second = pick('b.jpg');
    await renderRow();

    const row = screen.getByTestId('chip-row');
    expect(row.props.horizontal).toBe(true);
    expect(screen.getByTestId(`attachment-chip-${first}`)).toBeTruthy();
    expect(screen.getByTestId(`attachment-chip-${second}`)).toBeTruthy();
  });

  it('removes the chip whose X was pressed, by its local id', async () => {
    const first = pick('a.jpg');
    const second = pick('b.jpg');
    await renderRow();

    await fireEvent.press(screen.getByTestId(`attachment-chip-${second}-remove`));
    expect(mockRemoveAttachment).toHaveBeenCalledTimes(1);
    expect(mockRemoveAttachment).toHaveBeenCalledWith(second);
    expect(mockRemoveAttachment).not.toHaveBeenCalledWith(first);
  });

  it('retries a failed chip by its local id, and offers Retry on no other', async () => {
    const failedId = pick('a.jpg');
    const readyId = pick('b.jpg');
    useAttachmentStore.getState().update(failedId, { status: 'failed', failure: 'Not sent: over 10 MB' });
    useAttachmentStore.getState().update(readyId, { status: 'ready', uploadId: 'upload-1', finished: true });
    await renderRow();

    expect(screen.queryByTestId(`attachment-chip-${readyId}-retry`)).toBeNull();
    await fireEvent.press(screen.getByTestId(`attachment-chip-${failedId}-retry`));
    expect(mockRetryAttachment).toHaveBeenCalledTimes(1);
    expect(mockRetryAttachment).toHaveBeenCalledWith(failedId);
    expect(mockRemoveAttachment).not.toHaveBeenCalled();
  });

  it('labels the X as a cancel while sending and as a remove once the file is ready', async () => {
    const sendingId = pick('a.jpg');
    const readyId = pick('b.jpg');
    useAttachmentStore.getState().update(readyId, { status: 'ready', uploadId: 'upload-1', finished: true });
    await renderRow();

    expect(screen.getByTestId(`attachment-chip-${sendingId}-remove`).props.accessibilityLabel).toBe('Cancel sending a.jpg');
    expect(screen.getByTestId(`attachment-chip-${readyId}-remove`).props.accessibilityLabel).toBe('Remove b.jpg');
  });
});
