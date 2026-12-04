import * as DocumentPicker from 'expo-document-picker';
import { File, FileMode, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import type { PickedAttachment } from '@/state/attachmentStore';
import {
  PHOTO_JPEG_QUALITY,
  PHOTO_LONG_EDGE_MAX_PIXELS,
  attachmentOriginFor,
  baseAttachmentName,
  photoAttachmentName,
  reencodedName,
  resolveMediaType,
  shouldReencode,
  type AttachmentOrigin,
  type AttachmentPickSource,
} from './attachmentRules';

/**
 * The native half of attachments (task #172): the three system pickers the
 * source sheet's rows open, the re-encode a photo gets before it is sent, and
 * the piece reads the uploader makes. Every rule it applies lives in
 * `attachmentRules.ts`, which the vitest tier tests; this file is the glue the
 * component tests mock.
 *
 * Nothing here asks for photo-library access. iOS's picker (PHPicker) and
 * Android's system photo picker hand over only what the person picks. Camera is
 * the one permission, the same one pairing already holds.
 */

export type PickOutcome =
  | { kind: 'picked'; picked: PickedAttachment[] }
  | { kind: 'canceled' }
  /** The camera permission was refused; the row says so instead of opening anything. */
  | { kind: 'camera-denied' };

function fromImagePickerAssets(
  assets: readonly ImagePicker.ImagePickerAsset[],
  now: Date,
  source: Extract<AttachmentPickSource, 'photos' | 'camera'>,
): PickedAttachment[] {
  return assets.map((asset) => {
    const mediaType = resolveMediaType(asset.mimeType ?? null, asset.fileName ?? null);
    return {
      uri: asset.uri,
      name: photoAttachmentName(asset.fileName ?? null, mediaType, now),
      mediaType,
      sizeBytes: asset.fileSize ?? null,
      origin: attachmentOriginFor(source),
      source,
      thumbUri: asset.uri,
    };
  });
}

/** Photos: the system photo picker, up to `selectionLimit` at once, pictures only. */
export async function pickPhotos(selectionLimit: number): Promise<PickOutcome> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: selectionLimit > 1,
    selectionLimit,
    orderedSelection: true,
    exif: false,
    quality: 1,
  });
  if (result.canceled || result.assets.length === 0) return { kind: 'canceled' };
  return { kind: 'picked', picked: fromImagePickerAssets(result.assets.slice(0, selectionLimit), new Date(), 'photos') };
}

/** Camera: the system camera, after the camera permission pairing already uses. */
export async function takePhoto(): Promise<PickOutcome> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return { kind: 'camera-denied' };
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], exif: false, quality: 1 });
  if (result.canceled || result.assets.length === 0) return { kind: 'canceled' };
  return { kind: 'picked', picked: fromImagePickerAssets(result.assets.slice(0, 1), new Date(), 'camera') };
}

/** Files: the system file picker, any type, copied into the app's cache so it can be read in pieces. */
export async function pickFiles(selectionLimit: number): Promise<PickOutcome> {
  const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: selectionLimit > 1 });
  if (result.canceled || result.assets.length === 0) return { kind: 'canceled' };
  const now = new Date();
  const picked = result.assets.slice(0, selectionLimit).map((asset): PickedAttachment => {
    const mediaType = resolveMediaType(asset.mimeType ?? null, asset.name);
    return {
      uri: asset.uri,
      name: baseAttachmentName(asset.name, mediaType, now),
      mediaType,
      sizeBytes: asset.size ?? null,
      origin: attachmentOriginFor('files'),
      source: 'files',
      thumbUri: mediaType.startsWith('image/') ? asset.uri : null,
    };
  });
  return { kind: 'picked', picked };
}

export interface PreparedAttachment {
  localUri: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
}

/**
 * Re-encode a picture as JPEG with its long edge at most 2048 px, when the rules
 * say so (`shouldReencode`). The image is DECODED at that bound
 * (`maxWidth`/`maxHeight`), so a 48 MP photo is never held at full size. A
 * re-encode writes a fresh file with no EXIF block, which is what drops a
 * photo's location, and turns HEIC into JPEG. Anything else is sent as picked.
 */
export async function prepareAttachment(source: {
  sourceUri: string;
  name: string;
  mediaType: string;
  sizeBytes: number | null;
  origin: AttachmentOrigin;
}): Promise<PreparedAttachment> {
  if (!shouldReencode(source.origin, source.mediaType, source.sizeBytes)) {
    const sizeBytes = source.sizeBytes ?? new File(source.sourceUri).size;
    return { localUri: source.sourceUri, name: source.name, mediaType: source.mediaType, sizeBytes };
  }
  const decoded = await ImageManipulator.manipulate(source.sourceUri, {
    maxWidth: PHOTO_LONG_EDGE_MAX_PIXELS,
    maxHeight: PHOTO_LONG_EDGE_MAX_PIXELS,
  }).renderAsync();
  let image = decoded;
  if (Math.max(decoded.width, decoded.height) > PHOTO_LONG_EDGE_MAX_PIXELS) {
    const longEdge = decoded.width >= decoded.height ? { width: PHOTO_LONG_EDGE_MAX_PIXELS } : { height: PHOTO_LONG_EDGE_MAX_PIXELS };
    image = await ImageManipulator.manipulate(decoded).resize(longEdge).renderAsync();
  }
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: PHOTO_JPEG_QUALITY });
  return {
    localUri: saved.uri,
    name: reencodedName(source.name),
    mediaType: 'image/jpeg',
    sizeBytes: new File(saved.uri).size,
  };
}

/**
 * Deletes a working copy once nothing reads it: the copy a picker made in the
 * app's cache, or the JPEG a re-encode wrote there. Only a file inside the
 * app's own cache directory is ever touched, so a URI that points anywhere
 * else (a person's photo library, a provider's content URI) is left alone, and
 * a failure is ignored: the system clears the cache in any case.
 */
export function deleteCachedCopy(uri: string): void {
  try {
    if (!uri.startsWith(Paths.cache.uri) || uri.includes('/../')) return;
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Already gone, or not a file this app may delete.
  }
}

/** One piece of a prepared file, read at its offset with no more of the file in memory. */
export async function readAttachmentPiece(uri: string, offset: number, length: number): Promise<Uint8Array> {
  const handle = new File(uri).open(FileMode.ReadOnly);
  try {
    handle.offset = offset;
    return await handle.readBytes(length);
  } finally {
    handle.close();
  }
}
