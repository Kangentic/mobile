/**
 * A model id as the desktop writes it in a conversation's turn header
 * (`humanizeModelId`, its `src/shared/agent/model-id.ts`): `claude-opus-5-5`
 * reads "Opus 5.5", a dated pin's date is dropped, and a `[1m]` suffix becomes
 * "(1M)". Null when nothing readable is left, so a caller falls back to the id.
 */
export function humanizeModelId(modelId: string): string | null {
  const trimmed = modelId.trim();
  if (trimmed.length === 0) return null;

  const bracketMatch = /\[([^\]]+)\]/.exec(trimmed);
  const segments = trimmed
    .replace(/\[[^\]]*\]/, '')
    .replace(/^claude-/i, '')
    .split('-')
    .filter((segment) => segment.length > 0);

  const nameParts: string[] = [];
  const versionParts: string[] = [];
  for (const segment of segments) {
    if (/^\d+$/.test(segment)) {
      // Six digits or more is a date stamp, not a version.
      if (segment.length < 6) versionParts.push(segment);
    } else {
      nameParts.push(segment.charAt(0).toUpperCase() + segment.slice(1));
    }
  }

  const label = [nameParts.join(' '), versionParts.join('.')].filter((part) => part.length > 0).join(' ');
  if (label.length === 0) return null;
  return bracketMatch !== null ? `${label} (${bracketMatch[1].toUpperCase()})` : label;
}
