/**
 * The rules behind New task's and Edit task's Column and Labels rows (task
 * #180, item 24). Pure, so the unit tier can run them; the Priority row's rules
 * are in priority.ts.
 */

/** The desktop's name for a destination that makes a backlog item rather than a card. */
export const BACKLOG_COLUMN_NAME = 'Backlog';

/** The desktop's own rule: a create whose column is "Backlog", in any case, makes a backlog item, never a card. */
export function isBacklogDestination(columnName: string): boolean {
  return columnName.trim().toLowerCase() === BACKLOG_COLUMN_NAME.toLowerCase();
}

/** Every label in `lists`, once each, in the desktop field's order (useAllExistingLabels.ts sorts them). */
export function labelChoices(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())].sort();
}

/** The labels in typed text. A comma ends one, as it does in the desktop's field (LabelInput.tsx). */
export function typedLabels(text: string): string[] {
  return text
    .split(',')
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
}

/** `labels` with every one of `added` in it, each once, in the order they were added. */
export function withLabels(labels: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...labels, ...added])];
}

/** `labels` with one put in or taken out. */
export function withLabelToggled(labels: readonly string[], label: string): string[] {
  return labels.includes(label) ? labels.filter((held) => held !== label) : [...labels, label];
}

/** The same labels, in any order: one taken off and put back is no change. */
export function sameLabels(first: readonly string[], second: readonly string[]): boolean {
  const firstSet = new Set(first);
  const secondSet = new Set(second);
  return firstSet.size === secondSet.size && [...firstSet].every((label) => secondSet.has(label));
}
