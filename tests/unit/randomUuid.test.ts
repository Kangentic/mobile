import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isRandomUuid, randomUuid } from '@/lib/randomUuid';

// The CSPRNG is replaced only while a test hands it fixed bytes; otherwise the
// real one runs, so the format checks below exercise the true generator.
const fixedBytes = vi.hoisted(() => ({ next: null as number | null }));
vi.mock('@kangentic/protocol', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kangentic/protocol')>();
  return {
    ...actual,
    randomBytes: (length: number): Uint8Array => {
      if (fixedBytes.next === null) return actual.randomBytes(length);
      return new Uint8Array(length).fill(fixedBytes.next);
    },
  };
});

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('randomUuid', () => {
  beforeEach(() => {
    fixedBytes.next = null;
  });

  it('makes a lowercase version 4 UUID every time', () => {
    for (let sample = 0; sample < 200; sample += 1) {
      expect(randomUuid()).toMatch(UUID_V4);
    }
  });

  it('does not repeat across calls', () => {
    const seen = new Set<string>();
    for (let sample = 0; sample < 200; sample += 1) seen.add(randomUuid());
    expect(seen.size).toBe(200);
  });

  it('forces the version nibble to 4 even when the random bits say otherwise', () => {
    fixedBytes.next = 0xff;
    // 0xff in byte 6 would read as version f, and 0xff in byte 8 as variant 11.
    expect(randomUuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  it('forces the variant bits to 10 when the random bits are all zero', () => {
    fixedBytes.next = 0x00;
    expect(randomUuid()).toBe('00000000-0000-4000-8000-000000000000');
  });
});

describe('isRandomUuid', () => {
  it('accepts exactly what randomUuid makes', () => {
    expect(isRandomUuid(randomUuid())).toBe(true);
    expect(isRandomUuid('3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c')).toBe(true);
  });

  it('rejects uppercase hex', () => {
    expect(isRandomUuid('3F2B8C4E-9A1D-4E7F-B2C5-6D8E0F1A2B3C')).toBe(false);
  });

  it('rejects a version other than 4', () => {
    expect(isRandomUuid('3f2b8c4e-9a1d-1e7f-b2c5-6d8e0f1a2b3c')).toBe(false);
    expect(isRandomUuid('3f2b8c4e-9a1d-5e7f-b2c5-6d8e0f1a2b3c')).toBe(false);
  });

  it('rejects a variant other than 10xx', () => {
    expect(isRandomUuid('3f2b8c4e-9a1d-4e7f-c2c5-6d8e0f1a2b3c')).toBe(false);
    expect(isRandomUuid('3f2b8c4e-9a1d-4e7f-72c5-6d8e0f1a2b3c')).toBe(false);
  });

  it('rejects a wrong length, a missing dash, and surrounding whitespace', () => {
    expect(isRandomUuid('3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3')).toBe(false);
    expect(isRandomUuid('3f2b8c4e9a1d4e7fb2c56d8e0f1a2b3c')).toBe(false);
    expect(isRandomUuid(' 3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c')).toBe(false);
    expect(isRandomUuid('3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c\n')).toBe(false);
  });

  it('rejects anything that is not a string', () => {
    expect(isRandomUuid(undefined)).toBe(false);
    expect(isRandomUuid(null)).toBe(false);
    expect(isRandomUuid(42)).toBe(false);
    expect(isRandomUuid({})).toBe(false);
  });
});
