import { bytesToHex, randomBytes } from '@kangentic/protocol';

/**
 * A random version 4 UUID, lowercase, from the CSPRNG every other random value
 * in the app comes from (`randomBytes`, over the `crypto.getRandomValues`
 * polyfill in cryptoPolyfills.ts). Hermes has no `crypto.randomUUID`.
 *
 * Used for the analytics ID (src/state/settingsStore.ts). It is random and
 * derived from nothing: not the device, not the pairing, not the identity key.
 */
export function randomUuid(): string {
  const bytes = randomBytes(16);
  // RFC 9562: the version nibble is 4, the variant bits are 10.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const RANDOM_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Whether a value is exactly what `randomUuid` makes. */
export function isRandomUuid(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && RANDOM_UUID_PATTERN.test(candidate);
}
