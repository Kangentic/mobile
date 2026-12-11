/**
 * The pure rules of attachments from the phone (task #172): caps, the chip's
 * caption and failure copy, upload names, which pictures are re-encoded, the
 * piece plan and the draft keys.
 */
import { describe, expect, it } from 'vitest';
import { base64UrlDecode, UPLOAD_ATTACHMENT_MAX_BYTES, UPLOAD_IDS_PER_REQUEST_MAX } from '@kangentic/protocol';
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PER_DRAFT_MAX,
  UPLOAD_FAILED,
  UPLOAD_TOO_LARGE,
  uploadRefusalCopy,
  attachmentCaption,
  attachmentOriginFor,
  baseAttachmentName,
  failureCopyForCode,
  formatAttachmentSize,
  photoAttachmentName,
  reencodedName,
  resolveMediaType,
  shouldReencode,
} from '@/attachments/attachmentRules';
import { encodePiece, nextPiece, progressPercent } from '@/attachments/piecePlan';
import {
  ATTACH_TO_TASK_TITLE,
  SEND_TO_AGENT_TITLE,
  attachSourceTitle,
  createTaskDraftKey,
  editTaskDraftKey,
  isTaskSheetDraft,
  sessionDraftKey,
} from '@/attachments/attachmentTargets';

describe('the caps', () => {
  it('come from the protocol', () => {
    expect(ATTACHMENT_MAX_BYTES).toBe(UPLOAD_ATTACHMENT_MAX_BYTES);
    expect(ATTACHMENTS_PER_DRAFT_MAX).toBe(UPLOAD_IDS_PER_REQUEST_MAX);
  });
});

describe('attachmentOriginFor (the one source-to-origin mapping)', () => {
  it.each([
    ['photos', 'photo'],
    ['camera', 'photo'],
    ['files', 'file'],
  ] as const)('maps the %s row to the %s origin, which decides the re-encode', (source, origin) => {
    expect(attachmentOriginFor(source)).toBe(origin);
  });
});

describe('formatAttachmentSize (the desktop renderer formatBytes, ported)', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [421_888, '412 KB'],
    [1024 * 1024, '1.0 MB'],
    [5_452_595, '5.2 MB'],
    [10 * 1024 * 1024, '10 MB'],
    [1024 * 1024 * 1024, '1.00 GB'],
  ])('writes %d bytes as %s', (bytes, expected) => {
    expect(formatAttachmentSize(bytes)).toBe(expected);
  });
});

/** The words the owner signed off (design item 12), so each is written out rather than read from its constant. */
describe('failure copy', () => {
  it.each([
    ['upload-needs-live-session', 'Agent not running'],
    ['unknown-session', 'Agent not running'],
    ['upload-not-on-host', 'Host not reachable'],
    ['upload-limit', 'Too many files'],
    ['attachment-too-large', 'Over 10 MB'],
    ['unsupported-verb', 'Update the desktop'],
    ['upload-incomplete', 'Upload failed'],
    ['unknown-upload', 'Upload failed'],
    ['unknown-project', 'Upload failed'],
    // Narrowed (protocol 0.33.0): the file did not go, and nothing says why.
    ['not-granted', 'Upload failed'],
    [undefined, 'Upload failed'],
  ] as const)('reads %s as "%s"', (code, copy) => {
    expect(failureCopyForCode(code)).toBe(copy);
  });

  it('takes over a request refused for its files, and leaves any other refusal its own sentence', () => {
    expect(uploadRefusalCopy('upload-limit')).toBe('Too many files');
    expect(uploadRefusalCopy('unknown-upload')).toBe('Upload failed');
    expect(uploadRefusalCopy('unknown-session')).toBeNull();
    expect(uploadRefusalCopy('unknown-project')).toBeNull();
    expect(uploadRefusalCopy('not-granted')).toBeNull();
    expect(uploadRefusalCopy(undefined)).toBeNull();
  });
});

describe('attachmentCaption', () => {
  it('reads the percent while sending, the size once ready, the failure when failed', () => {
    expect(attachmentCaption({ status: 'sending', progress: 40, sizeBytes: 421_888, failure: null })).toBe('40%');
    expect(attachmentCaption({ status: 'ready', progress: 100, sizeBytes: 421_888, failure: null })).toBe('412 KB');
    expect(attachmentCaption({ status: 'failed', progress: 60, sizeBytes: 421_888, failure: UPLOAD_TOO_LARGE })).toBe(UPLOAD_TOO_LARGE);
    expect(attachmentCaption({ status: 'failed', progress: 0, sizeBytes: null, failure: null })).toBe(UPLOAD_FAILED);
  });
});

describe('names and types', () => {
  const now = new Date(2026, 11, 1, 9, 30, 12);

  it('keeps a picked name and builds one from the type and the time when the picker gave none', () => {
    expect(baseAttachmentName('Screenshot_20261130_093012.png', 'image/png', now)).toBe('Screenshot_20261130_093012.png');
    expect(baseAttachmentName(null, 'image/jpeg', now)).toBe('photo-20261201-093012.jpg');
    expect(baseAttachmentName('  ', 'application/pdf', now)).toBe('file-20261201-093012.pdf');
    expect(baseAttachmentName(null, 'application/x-unknown', now)).toBe('file-20261201-093012');
  });

  // Seen on the emulator (2026-12-01): Android's photo picker hands over its
  // media id as the name (`18.jpg`) and the camera a UUID
  // (`d032449a-2a0b-4ddd-b3ec-36a8f27eac99.jpg`). Neither is a name a person
  // gave, so a photo goes under the built name instead.
  it('treats a Photos or Camera name that is only an id as no name', () => {
    expect(photoAttachmentName('18.jpg', 'image/jpeg', now)).toBe('photo-20261201-093012.jpg');
    expect(photoAttachmentName('1000000033.png', 'image/png', now)).toBe('photo-20261201-093012.png');
    expect(photoAttachmentName('d032449a-2a0b-4ddd-b3ec-36a8f27eac99.jpg', 'image/jpeg', now)).toBe('photo-20261201-093012.jpg');
    expect(photoAttachmentName('D032449A-2A0B-4DDD-B3EC-36A8F27EAC99.JPG', 'image/jpeg', now)).toBe('photo-20261201-093012.jpg');
    expect(photoAttachmentName(null, 'image/jpeg', now)).toBe('photo-20261201-093012.jpg');
  });

  it('keeps a Photos name a person could have given, digits and all', () => {
    expect(photoAttachmentName('IMG_0001.HEIC', 'image/heic', now)).toBe('IMG_0001.HEIC');
    expect(photoAttachmentName('gps-photo.jpg', 'image/jpeg', now)).toBe('gps-photo.jpg');
    expect(photoAttachmentName('2026 trip.jpg', 'image/jpeg', now)).toBe('2026 trip.jpg');
    expect(photoAttachmentName('20261201_093012.jpg', 'image/jpeg', now)).toBe('20261201_093012.jpg');
  });

  it('names a re-encoded picture .jpg, so the desktop types it as JPEG', () => {
    expect(reencodedName('IMG_0001.HEIC')).toBe('IMG_0001.jpg');
    expect(reencodedName('Screenshot.png')).toBe('Screenshot.jpg');
    expect(reencodedName('photo')).toBe('photo.jpg');
  });

  it('names a picture whose name is only an extension photo.jpg, never .heic.jpg', () => {
    expect(reencodedName('.heic')).toBe('photo.jpg');
    expect(reencodedName('.png')).toBe('photo.jpg');
  });

  it('takes the picker type first and the extension otherwise', () => {
    expect(resolveMediaType('IMAGE/HEIC', 'IMG_0001.HEIC')).toBe('image/heic');
    expect(resolveMediaType(null, 'notes.PDF')).toBe('application/pdf');
    expect(resolveMediaType(null, 'archive.zip')).toBe('application/octet-stream');
    expect(resolveMediaType(null, null)).toBe('application/octet-stream');
  });
});

describe('shouldReencode', () => {
  it('re-encodes every photo from Photos or Camera, HEIC and PNG included', () => {
    expect(shouldReencode('photo', 'image/jpeg', 3_000_000)).toBe(true);
    expect(shouldReencode('photo', 'image/heic', 3_000_000)).toBe(true);
    expect(shouldReencode('photo', 'image/png', 3_000_000)).toBe(true);
  });

  it('re-encodes a photo whose type the picker did not report, so its EXIF is not sent', () => {
    // Both photo pickers ask for pictures only, so an unknown type from them
    // is still a picture: sending it as picked would send its location.
    expect(shouldReencode('photo', 'application/octet-stream', 3_000_000)).toBe(true);
    expect(shouldReencode('photo', 'application/octet-stream', null)).toBe(true);
  });

  it('keeps a GIF or WebP under the cap as it is, and re-encodes one over it', () => {
    expect(shouldReencode('photo', 'image/gif', 2_000_000)).toBe(false);
    expect(shouldReencode('photo', 'image/webp', ATTACHMENT_MAX_BYTES)).toBe(false);
    expect(shouldReencode('photo', 'image/gif', ATTACHMENT_MAX_BYTES + 1)).toBe(true);
  });

  it('sends a file from Files as it is, except HEIC and HEIF', () => {
    expect(shouldReencode('file', 'image/jpeg', 3_000_000)).toBe(false);
    expect(shouldReencode('file', 'application/pdf', 3_000_000)).toBe(false);
    expect(shouldReencode('file', 'image/heic', 3_000_000)).toBe(true);
    expect(shouldReencode('file', 'image/heif', 3_000_000)).toBe(true);
  });
});

describe('the piece plan', () => {
  it('starts each piece at the bytes the desktop holds and ends at the size', () => {
    expect(nextPiece(0, 10, 4)).toEqual({ offset: 0, length: 4 });
    expect(nextPiece(8, 10, 4)).toEqual({ offset: 8, length: 2 });
    expect(nextPiece(10, 10, 4)).toBeNull();
    expect(nextPiece(0, 0, 4)).toBeNull();
  });

  it('counts whole percent and treats an empty file as complete', () => {
    expect(progressPercent(0, 1000)).toBe(0);
    expect(progressPercent(399, 1000)).toBe(39);
    expect(progressPercent(1000, 1000)).toBe(100);
    expect(progressPercent(0, 0)).toBe(100);
  });

  it('encodes a piece as unpadded base64url the protocol decodes back', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253]);
    const encoded = encodePiece(bytes);
    expect(encoded).not.toMatch(/[=+/]/);
    expect(base64UrlDecode(encoded)).toEqual(bytes);
  });
});

describe('draft keys and the source sheet title', () => {
  it('tells task sheets from sessions', () => {
    expect(isTaskSheetDraft(createTaskDraftKey('project-1'))).toBe(true);
    expect(isTaskSheetDraft(editTaskDraftKey('task-1'))).toBe(true);
    expect(isTaskSheetDraft(sessionDraftKey('session-1'))).toBe(false);
  });

  it('says where the file goes', () => {
    expect(attachSourceTitle(sessionDraftKey('session-1'))).toBe(SEND_TO_AGENT_TITLE);
    expect(attachSourceTitle(createTaskDraftKey('project-1'))).toBe(ATTACH_TO_TASK_TITLE);
    expect(attachSourceTitle(editTaskDraftKey('task-1'))).toBe(ATTACH_TO_TASK_TITLE);
  });
});
