import {
  ATTACHMENT_TOO_LARGE_ERROR_CODE,
  UNKNOWN_SESSION_ERROR_CODE,
  UNKNOWN_UPLOAD_ERROR_CODE,
  UNSUPPORTED_VERB_ERROR_CODE,
  UPLOAD_ATTACHMENT_MAX_BYTES,
  UPLOAD_IDS_PER_REQUEST_MAX,
  UPLOAD_INCOMPLETE_ERROR_CODE,
  UPLOAD_LIMIT_ERROR_CODE,
  UPLOAD_NEEDS_LIVE_SESSION_ERROR_CODE,
  UPLOAD_NOT_ON_HOST_ERROR_CODE,
  UPLOAD_OUT_OF_ORDER_ERROR_CODE,
  type CapabilityErrorCode,
} from '@kangentic/protocol';

/**
 * The pure rules of attachments from the phone (task #172, design #169):
 * the caps, the chip's caption, the failure copy, the names a picked file is
 * sent under and which pictures are re-encoded. No React Native import, so the
 * vitest tier tests all of it.
 */

/** The most one upload may hold: the desktop's own limit for a task attachment (10 MiB). */
export const ATTACHMENT_MAX_BYTES = UPLOAD_ATTACHMENT_MAX_BYTES;

/** The most files one draft holds: the most upload ids one request may name. */
export const ATTACHMENTS_PER_DRAFT_MAX = UPLOAD_IDS_PER_REQUEST_MAX;

/** Photos picks at most five at once (design 3), each its own chip or paste. */
export const PHOTO_PICK_LIMIT = 5;

/** A re-encoded picture's long edge is at most this many pixels. */
export const PHOTO_LONG_EDGE_MAX_PIXELS = 2048;

/** JPEG quality for a re-encoded picture. */
export const PHOTO_JPEG_QUALITY = 0.8;

/**
 * How long one upload request may take before it counts as a dropped answer.
 * A piece is up to 256 KiB, about 342 KiB as base64url: the channel's default
 * 10 s would trip on an uplink slower than about 35 KB/s, so pieces get 30 s.
 * A timeout is not a failure: the uploader asks `status` and carries on.
 */
export const UPLOAD_REQUEST_TIMEOUT_MS = 30_000;

/**
 * A byte count the way the desktop writes one (`src/renderer/lib/format-bytes.ts`),
 * ported literally: "412 KB", "5.2 MB".
 */
export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const megabytes = bytes / 1024 / 1024;
  if (megabytes < 1) return `${(bytes / 1024).toFixed(0)} KB`;
  if (megabytes < 1024) return `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
  return `${(megabytes / 1024).toFixed(2)} GB`;
}

/**
 * Why a file did not go, the reason alone (design item 12, 2026-12-10). One set
 * of words for every surface a file can be sent from: the chip in Chat and the
 * task sheets, and the Terminal lens's notice line.
 */
export const UPLOAD_FAILED = 'Upload failed';
export const UPLOAD_AGENT_NOT_RUNNING = 'Agent not running';
export const UPLOAD_HOST_NOT_REACHABLE = 'Host not reachable';
export const UPLOAD_TOO_MANY_FILES = 'Too many files';
export const UPLOAD_TOO_LARGE = `Over ${formatAttachmentSize(ATTACHMENT_MAX_BYTES)}`;
/**
 * Defensive only: the paperclip is dimmed on a desktop whose snapshot does not
 * offer attachments, so an `unsupported-verb` refusal means the flag and the
 * desktop disagree.
 */
export const UPLOAD_UPDATE_DESKTOP = 'Update the desktop';

/**
 * The reason for a refusal's code, or for a failure that carried none. A
 * `not-granted` refusal reads as any other failed upload: it says the file did
 * not go and never why (protocol 0.33.0).
 */
export function failureCopyForCode(code: CapabilityErrorCode | undefined): string {
  switch (code) {
    case UPLOAD_NEEDS_LIVE_SESSION_ERROR_CODE:
    case UNKNOWN_SESSION_ERROR_CODE:
      return UPLOAD_AGENT_NOT_RUNNING;
    case UPLOAD_NOT_ON_HOST_ERROR_CODE:
      return UPLOAD_HOST_NOT_REACHABLE;
    case UPLOAD_LIMIT_ERROR_CODE:
      return UPLOAD_TOO_MANY_FILES;
    case ATTACHMENT_TOO_LARGE_ERROR_CODE:
      return UPLOAD_TOO_LARGE;
    case UNSUPPORTED_VERB_ERROR_CODE:
      return UPLOAD_UPDATE_DESKTOP;
    default:
      return UPLOAD_FAILED;
  }
}

/** The codes that are about a file, whichever request carried it. */
const UPLOAD_ERROR_CODES: ReadonlySet<CapabilityErrorCode> = new Set([
  ATTACHMENT_TOO_LARGE_ERROR_CODE,
  UNKNOWN_UPLOAD_ERROR_CODE,
  UPLOAD_INCOMPLETE_ERROR_CODE,
  UPLOAD_LIMIT_ERROR_CODE,
  UPLOAD_NEEDS_LIVE_SESSION_ERROR_CODE,
  UPLOAD_NOT_ON_HOST_ERROR_CODE,
  UPLOAD_OUT_OF_ORDER_ERROR_CODE,
]);

/**
 * The same reason for a message, a Create or a Save that was refused over the
 * files it carried, or null when the refusal is about something else, where the
 * desktop's own sentence says more.
 */
export function uploadRefusalCopy(code: CapabilityErrorCode | undefined): string | null {
  return code !== undefined && UPLOAD_ERROR_CODES.has(code) ? failureCopyForCode(code) : null;
}

export type AttachmentStatus = 'sending' | 'ready' | 'failed';

/** What the chip's second line says: the percent while sending, the size once ready, the failure otherwise. */
export function attachmentCaption(item: {
  status: AttachmentStatus;
  progress: number;
  sizeBytes: number | null;
  failure: string | null;
}): string {
  if (item.status === 'sending') return `${item.progress}%`;
  if (item.status === 'failed') return item.failure ?? UPLOAD_FAILED;
  return item.sizeBytes === null ? '' : formatAttachmentSize(item.sizeBytes);
}

/** Where a picked file came from: Photos and Camera are `photo`, Files is `file`. */
export type AttachmentOrigin = 'photo' | 'file';

/**
 * Which row of the source sheet picked a file. Finer than the origin, which
 * decides the re-encode and cannot tell Photos from Camera: this one is what
 * usage analytics counts a delivered file under (`attachment_sent`).
 */
export type AttachmentPickSource = 'photos' | 'camera' | 'files';

/**
 * The origin a source implies, the one place the mapping lives: Photos and
 * Camera are `photo`, Files is `file`. The pickers set both fields from this,
 * so a picked file can never carry an origin its source contradicts.
 */
export function attachmentOriginFor(source: AttachmentPickSource): AttachmentOrigin {
  return source === 'files' ? 'file' : 'photo';
}

const EXTENSION_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
};

const MEDIA_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
  txt: 'text/plain',
};

const GENERIC_MEDIA_TYPE = 'application/octet-stream';

function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? name : name.slice(0, dot);
}

/**
 * The media type a picked file is sent with. The desktop decides the stored
 * type from the NAME's extension and treats this only as a hint, so a picker's
 * own type wins when it gave one and the extension answers otherwise.
 */
export function resolveMediaType(pickedMediaType: string | null, name: string | null): string {
  if (pickedMediaType !== null && pickedMediaType.trim() !== '') return pickedMediaType.toLowerCase();
  const extension = name === null ? null : extensionOf(name);
  if (extension !== null) return MEDIA_TYPE_BY_EXTENSION[extension] ?? GENERIC_MEDIA_TYPE;
  return GENERIC_MEDIA_TYPE;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/** `20261201-093012`, local time, for a name the picker did not give. */
function timestampForName(now: Date): string {
  return (
    `${now.getFullYear()}${twoDigits(now.getMonth() + 1)}${twoDigits(now.getDate())}` +
    `-${twoDigits(now.getHours())}${twoDigits(now.getMinutes())}${twoDigits(now.getSeconds())}`
  );
}

/**
 * The name a picked file goes under, before any re-encode. A picker can give no
 * name (a camera shot on Android, a limited-access photo on iOS): then it is
 * built from the media type and the time, so the desktop still sees an
 * extension it can type the file by.
 */
export function baseAttachmentName(pickedName: string | null, mediaType: string, now: Date): string {
  const trimmed = pickedName === null ? '' : pickedName.trim();
  if (trimmed !== '') return trimmed;
  const prefix = mediaType.startsWith('image/') ? 'photo' : 'file';
  const extension = EXTENSION_BY_MEDIA_TYPE[mediaType];
  return extension === undefined ? `${prefix}-${timestampForName(now)}` : `${prefix}-${timestampForName(now)}.${extension}`;
}

/** A media-store id (`18`) or a UUID: a stem the OS made up, not a name. */
const OS_MADE_STEM = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * The name a picture from Photos or Camera goes under, before any re-encode.
 * Seen on Android (2026-12-01): the system photo picker names a pick by its
 * media id (`18.jpg`) and the camera by a UUID, so a name whose stem is only
 * one of those counts as no name and the photo gets the built one.
 */
export function photoAttachmentName(pickedName: string | null, mediaType: string, now: Date): string {
  const trimmed = pickedName === null ? '' : pickedName.trim();
  const madeUp = trimmed !== '' && OS_MADE_STEM.test(stemOf(trimmed));
  return baseAttachmentName(madeUp ? null : trimmed, mediaType, now);
}

/**
 * A re-encoded picture is JPEG whatever it was, so its name ends `.jpg`
 * (`IMG_0001.HEIC` goes as `IMG_0001.jpg`): the desktop types a stored file by
 * its extension, and a JPEG named `.heic` would be stored as HEIC. A name that
 * is only an extension (`.heic`) has no stem to keep, so it goes as `photo.jpg`
 * rather than `.heic.jpg`.
 */
export function reencodedName(name: string): string {
  const dot = name.lastIndexOf('.');
  const stem = dot < 0 ? name : name.slice(0, dot);
  return `${stem === '' ? 'photo' : stem}.jpg`;
}

const KEPT_PICTURE_TYPES: ReadonlySet<string> = new Set(['image/gif', 'image/webp']);
const CONVERTED_FILE_TYPES: ReadonlySet<string> = new Set(['image/heic', 'image/heif']);

/**
 * Whether a picked file is re-encoded as JPEG before it is sent (design C2).
 *
 * - A photo from Photos or Camera always is, which shrinks it to a 2048 px long
 *   edge and drops its EXIF and location, unless it is a GIF or WebP that fits
 *   under the cap (re-encoding would stop an animation). Both pickers are
 *   asked for pictures only, so a photo whose type the picker did not report
 *   (it reads `application/octet-stream`) is still a picture, and is
 *   re-encoded rather than sent with its EXIF.
 * - A file from Files goes as it is, except HEIC and HEIF, which agents cannot
 *   attach: those are converted the same way.
 */
export function shouldReencode(origin: AttachmentOrigin, mediaType: string, sizeBytes: number | null): boolean {
  if (origin === 'file') return CONVERTED_FILE_TYPES.has(mediaType);
  if (KEPT_PICTURE_TYPES.has(mediaType)) return sizeBytes === null || sizeBytes > ATTACHMENT_MAX_BYTES;
  return true;
}

/** Whether a file shows a picture thumbnail on its chip (else a file glyph). */
export function hasPictureThumbnail(mediaType: string): boolean {
  return mediaType.startsWith('image/');
}
