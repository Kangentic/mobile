import { base64UrlEncode } from '@kangentic/protocol';

/**
 * How an upload is cut into `upload-attachment` pieces (protocol 0.32.0).
 *
 * A piece always starts at the bytes the desktop says it holds, so a resume
 * after a reconnect is the same call as the next piece: ask `status`, then
 * `nextPiece` from its `receivedBytes`. Pure, for the vitest tier.
 */

export interface PieceRange {
  offset: number;
  length: number;
}

/**
 * The next piece to send, or null once every byte has arrived. `pieceBytes` is
 * the size `begin` answered (the protocol's parser already caps it at
 * `UPLOAD_PIECE_MAX_BYTES`).
 */
export function nextPiece(receivedBytes: number, sizeBytes: number, pieceBytes: number): PieceRange | null {
  if (receivedBytes >= sizeBytes) return null;
  const length = Math.min(Math.max(1, pieceBytes), sizeBytes - receivedBytes);
  return { offset: receivedBytes, length };
}

/** Whole percent of an upload that has arrived; an empty file is complete at once. */
export function progressPercent(receivedBytes: number, sizeBytes: number): number {
  if (sizeBytes <= 0) return 100;
  const percent = Math.floor((receivedBytes / sizeBytes) * 100);
  return Math.min(100, Math.max(0, percent));
}

/** A piece's `data`: base64url with no padding, the protocol's own encoder. */
export function encodePiece(bytes: Uint8Array): string {
  return base64UrlEncode(bytes);
}
