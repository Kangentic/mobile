import * as DocumentPicker from 'expo-document-picker';
import { ImageManipulator } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import {
  deleteCachedCopy,
  pickFiles,
  pickPhotos,
  prepareAttachment,
  readAttachmentPiece,
  takePhoto,
} from '@/attachments/attachmentPicker';

/**
 * The native half of attachments (task #172). Every naming and re-encode RULE is
 * tested in tests/unit/attachmentRules.test.ts; this file pins that the glue
 * applies them, and the one privacy edge only the glue holds: which files it
 * will delete. The four Expo modules are mocked, so nothing here touches a disk.
 *
 * Jest picks up `.test.tsx` only (jest.config.js testMatch), hence the extension
 * on a file with no JSX.
 */

const CACHE_URI = 'file:///data/user/0/app/cache/';

jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: jest.fn() },
  SaveFormat: { JPEG: 'jpeg' },
}));

const mockFileSizes: Record<string, number> = {};
const mockExistingUris = new Set<string>();
const mockDeletedUris: string[] = [];
const mockDeleteBehaviour: { throws: boolean } = { throws: false };
const mockHandle = {
  offset: -1,
  readBytes: jest.fn(),
  close: jest.fn(),
};
jest.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///data/user/0/app/cache/' } },
  FileMode: { ReadOnly: 'r' },
  File: class MockFile {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get size(): number {
      return mockFileSizes[this.uri] ?? 0;
    }
    get exists(): boolean {
      return mockExistingUris.has(this.uri);
    }
    delete(): void {
      if (mockDeleteBehaviour.throws) throw new Error('not allowed');
      mockDeletedUris.push(this.uri);
    }
    open(): typeof mockHandle {
      return mockHandle;
    }
  },
}));

const launchLibrary = ImagePicker.launchImageLibraryAsync as jest.Mock;
const launchCamera = ImagePicker.launchCameraAsync as jest.Mock;
const requestCameraPermission = ImagePicker.requestCameraPermissionsAsync as jest.Mock;
const getDocument = DocumentPicker.getDocumentAsync as jest.Mock;
const manipulate = ImageManipulator.manipulate as jest.Mock;

const PHOTO_NAME_PATTERN = /^photo-\d{8}-\d{6}\.jpg$/;

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockFileSizes)) delete mockFileSizes[key];
  mockExistingUris.clear();
  mockDeletedUris.length = 0;
  mockDeleteBehaviour.throws = false;
  mockHandle.offset = -1;
});

function imageAsset(overrides: Partial<ImagePicker.ImagePickerAsset> = {}): ImagePicker.ImagePickerAsset {
  return { uri: 'file:///cache/a.jpg', width: 10, height: 10, fileName: 'IMG_0001.HEIC', mimeType: 'image/heic', fileSize: 500, ...overrides };
}

describe('pickPhotos', () => {
  it('names an OS-made name by time, keeps a real name, and marks each as a photo with its own thumbnail', async () => {
    launchLibrary.mockResolvedValue({
      canceled: false,
      assets: [
        imageAsset({ uri: 'file:///cache/one.jpg', fileName: '18.jpg', mimeType: 'image/jpeg' }),
        imageAsset({ uri: 'file:///cache/two.heic', fileName: 'IMG_0001.HEIC' }),
      ],
    });

    const outcome = await pickPhotos(5);

    expect(outcome.kind).toBe('picked');
    if (outcome.kind !== 'picked') return;
    expect(outcome.picked[0].name).toMatch(PHOTO_NAME_PATTERN);
    expect(outcome.picked[1].name).toBe('IMG_0001.HEIC');
    expect(outcome.picked.map((item) => item.origin)).toEqual(['photo', 'photo']);
    expect(outcome.picked.map((item) => item.source)).toEqual(['photos', 'photos']);
    expect(outcome.picked.map((item) => item.thumbUri)).toEqual(['file:///cache/one.jpg', 'file:///cache/two.heic']);
    expect(outcome.picked[1].sizeBytes).toBe(500);
  });

  it('keeps no more than the selection limit', async () => {
    launchLibrary.mockResolvedValue({
      canceled: false,
      assets: [imageAsset({ uri: 'file:///1' }), imageAsset({ uri: 'file:///2' }), imageAsset({ uri: 'file:///3' })],
    });

    const outcome = await pickPhotos(2);

    expect(outcome.kind === 'picked' && outcome.picked.map((item) => item.uri)).toEqual(['file:///1', 'file:///2']);
    expect(launchLibrary).toHaveBeenCalledWith(expect.objectContaining({ selectionLimit: 2, allowsMultipleSelection: true, exif: false }));
  });

  it('reports a cancel', async () => {
    launchLibrary.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickPhotos(5)).toEqual({ kind: 'canceled' });
  });
});

describe('takePhoto', () => {
  it('names the shot, marks it a photo, and keeps only the first asset', async () => {
    requestCameraPermission.mockResolvedValue({ granted: true });
    launchCamera.mockResolvedValue({
      canceled: false,
      assets: [
        imageAsset({ uri: 'file:///cam/1.jpg', fileName: '123e4567-e89b-12d3-a456-426614174000.jpg', mimeType: 'image/jpeg' }),
        imageAsset({ uri: 'file:///cam/2.jpg' }),
      ],
    });

    const outcome = await takePhoto();

    expect(outcome.kind).toBe('picked');
    if (outcome.kind !== 'picked') return;
    expect(outcome.picked).toHaveLength(1);
    expect(outcome.picked[0].name).toMatch(PHOTO_NAME_PATTERN);
    expect(outcome.picked[0]).toEqual(expect.objectContaining({ origin: 'photo', source: 'camera', thumbUri: 'file:///cam/1.jpg' }));
  });

  it('reports a cancel', async () => {
    requestCameraPermission.mockResolvedValue({ granted: true });
    launchCamera.mockResolvedValue({ canceled: true, assets: null });
    expect(await takePhoto()).toEqual({ kind: 'canceled' });
  });

  it('reports a refused camera permission without launching the camera', async () => {
    requestCameraPermission.mockResolvedValue({ granted: false });

    expect(await takePhoto()).toEqual({ kind: 'camera-denied' });
    expect(launchCamera).not.toHaveBeenCalled();
  });
});

describe('pickFiles', () => {
  it('keeps the file name, marks the origin file, and gives only a picture a thumbnail', async () => {
    getDocument.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///cache/notes.pdf', name: 'notes.pdf', mimeType: 'application/pdf', size: 1200 },
        { uri: 'file:///cache/shot.png', name: 'shot.png', mimeType: 'image/png', size: 300 },
        { uri: 'file:///cache/blob', name: '', size: undefined },
      ],
    });

    const outcome = await pickFiles(5);

    expect(outcome.kind).toBe('picked');
    if (outcome.kind !== 'picked') return;
    expect(outcome.picked.map((item) => item.origin)).toEqual(['file', 'file', 'file']);
    expect(outcome.picked.map((item) => item.source)).toEqual(['files', 'files', 'files']);
    expect(outcome.picked.map((item) => item.name)).toEqual(['notes.pdf', 'shot.png', expect.stringMatching(/^file-\d{8}-\d{6}$/)]);
    expect(outcome.picked.map((item) => item.thumbUri)).toEqual([null, 'file:///cache/shot.png', null]);
    expect(outcome.picked[2].sizeBytes).toBeNull();
  });

  it('keeps no more than the selection limit and reports a cancel', async () => {
    getDocument.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///1', name: 'a.txt', size: 1 },
        { uri: 'file:///2', name: 'b.txt', size: 1 },
      ],
    });
    const outcome = await pickFiles(1);
    expect(outcome.kind === 'picked' && outcome.picked).toHaveLength(1);

    getDocument.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickFiles(1)).toEqual({ kind: 'canceled' });
  });
});

describe('prepareAttachment', () => {
  function stubManipulator(decodedWidth: number, decodedHeight: number): { resize: jest.Mock; savedImage: { saveAsync: jest.Mock } } {
    const savedImage = { saveAsync: jest.fn().mockResolvedValue({ uri: `${CACHE_URI}out.jpg` }) };
    const resizedImage = { width: 2048, height: 1000, saveAsync: savedImage.saveAsync };
    const resize = jest.fn();
    const secondContext = { resize: resize.mockReturnValue({ renderAsync: jest.fn().mockResolvedValue(resizedImage) }) };
    const decodedImage = { width: decodedWidth, height: decodedHeight, saveAsync: savedImage.saveAsync };
    manipulate.mockImplementation((source: unknown) =>
      typeof source === 'string' ? { renderAsync: jest.fn().mockResolvedValue(decodedImage) } : secondContext,
    );
    mockFileSizes[`${CACHE_URI}out.jpg`] = 4321;
    return { resize, savedImage };
  }

  it('sends a file that needs no re-encode as it was picked, with the size the picker gave', async () => {
    const prepared = await prepareAttachment({
      sourceUri: 'file:///cache/a.pdf',
      name: 'a.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 77,
      origin: 'file',
    });

    expect(prepared).toEqual({ localUri: 'file:///cache/a.pdf', name: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 77 });
    expect(manipulate).not.toHaveBeenCalled();
  });

  it('reads the size from the file when the picker gave none', async () => {
    mockFileSizes['file:///cache/a.pdf'] = 9001;

    const prepared = await prepareAttachment({
      sourceUri: 'file:///cache/a.pdf',
      name: 'a.pdf',
      mediaType: 'application/pdf',
      sizeBytes: null,
      origin: 'file',
    });

    expect(prepared.sizeBytes).toBe(9001);
  });

  it('re-encodes a photo as JPEG decoded at 2048, renamed .jpg, sized from the saved file, with no second resize when it already fits', async () => {
    const { resize, savedImage } = stubManipulator(2000, 1500);

    const prepared = await prepareAttachment({
      sourceUri: 'file:///cache/IMG_0001.heic',
      name: 'IMG_0001.HEIC',
      mediaType: 'image/heic',
      sizeBytes: 500,
      origin: 'photo',
    });

    expect(manipulate).toHaveBeenCalledWith('file:///cache/IMG_0001.heic', { maxWidth: 2048, maxHeight: 2048 });
    expect(resize).not.toHaveBeenCalled();
    expect(savedImage.saveAsync).toHaveBeenCalledWith({ format: 'jpeg', compress: 0.8 });
    expect(prepared).toEqual({ localUri: `${CACHE_URI}out.jpg`, name: 'IMG_0001.jpg', mediaType: 'image/jpeg', sizeBytes: 4321 });
  });

  it.each<[string, number, number, { width: number } | { height: number }]>([
    ['a landscape picture', 3000, 2000, { width: 2048 }],
    ['a portrait picture', 2000, 3000, { height: 2048 }],
  ])('resizes a second time only when the decoded long edge is still over 2048 (%s)', async (_label, width, height, expectedResize) => {
    const { resize } = stubManipulator(width, height);

    await prepareAttachment({ sourceUri: 'file:///cache/p.jpg', name: 'p.jpg', mediaType: 'image/jpeg', sizeBytes: 500, origin: 'photo' });

    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledWith(expectedResize);
  });

  /**
   * Privacy: both pickers are asked for pictures only, so a photo whose type the
   * picker did not report is still a picture. Sent as picked it would keep its
   * EXIF block (and the location in it).
   */
  it('re-encodes a photo whose type the picker did not report', async () => {
    stubManipulator(100, 100);

    const prepared = await prepareAttachment({
      sourceUri: 'file:///cache/x',
      name: 'x.jpg',
      mediaType: 'application/octet-stream',
      sizeBytes: 500,
      origin: 'photo',
    });

    expect(manipulate).toHaveBeenCalled();
    expect(prepared.mediaType).toBe('image/jpeg');
    expect(prepared.localUri).toBe(`${CACHE_URI}out.jpg`);
  });
});

describe('readAttachmentPiece', () => {
  it('sets the handle offset, reads the length and closes the handle', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    mockHandle.readBytes.mockResolvedValue(bytes);

    const piece = await readAttachmentPiece('file:///cache/a.bin', 262144, 3);

    expect(piece).toBe(bytes);
    expect(mockHandle.offset).toBe(262144);
    expect(mockHandle.readBytes).toHaveBeenCalledWith(3);
    expect(mockHandle.close).toHaveBeenCalledTimes(1);
  });

  it('closes the handle even when the read throws', async () => {
    mockHandle.readBytes.mockRejectedValue(new Error('disk gone'));

    await expect(readAttachmentPiece('file:///cache/a.bin', 0, 3)).rejects.toThrow('disk gone');
    expect(mockHandle.close).toHaveBeenCalledTimes(1);
  });
});

/**
 * Privacy: this is the only delete the attachments code makes, and a picker can
 * hand back a URI that is NOT a copy this app made (a provider's content URI, a
 * file in the documents directory). Only the app's own cache is ever touched.
 */
describe('deleteCachedCopy', () => {
  it('deletes an existing file inside the cache directory', () => {
    const uri = `${CACHE_URI}ImagePicker/a.jpg`;
    mockExistingUris.add(uri);

    deleteCachedCopy(uri);

    expect(mockDeletedUris).toEqual([uri]);
  });

  it.each([
    ['a content URI', 'content://com.android.providers.media/external/images/18'],
    ['a file in the documents directory', 'file:///data/user/0/app/files/notes.txt'],
    ['a path that climbs out of the cache', `${CACHE_URI}../files/notes.txt`],
  ])('never deletes %s, even when it exists', (_label, uri) => {
    mockExistingUris.add(uri);

    deleteCachedCopy(uri);

    expect(mockDeletedUris).toEqual([]);
  });

  it('skips a file that does not exist', () => {
    deleteCachedCopy(`${CACHE_URI}gone.jpg`);

    expect(mockDeletedUris).toEqual([]);
  });

  it('swallows a delete that throws', () => {
    const uri = `${CACHE_URI}locked.jpg`;
    mockExistingUris.add(uri);
    mockDeleteBehaviour.throws = true;

    expect(() => deleteCachedCopy(uri)).not.toThrow();
  });
});
