import { describe, expect, it } from 'vitest';
import { humanizeModelId } from '@/lib/modelName';

describe('humanizeModelId', () => {
  it.each([
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-fable-5', 'Fable 5'],
    // The date of a pinned release is not part of its version.
    ['claude-sonnet-4-5-20250929', 'Sonnet 4.5'],
    ['claude-opus-5-5[1m]', 'Opus 5.5 (1M)'],
    ['gemini-flash', 'Gemini Flash'],
    ['o4-mini', 'O4 Mini'],
  ])('writes %s as the desktop does', (modelId, label) => {
    expect(humanizeModelId(modelId)).toBe(label);
  });

  it.each(['', '  ', 'claude-', '[1m]'])('has no name for "%s"', (modelId) => {
    expect(humanizeModelId(modelId)).toBeNull();
  });
});
