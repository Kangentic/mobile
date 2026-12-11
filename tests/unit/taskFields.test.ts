import { describe, expect, it } from 'vitest';
import { isBacklogDestination, labelChoices, sameLabels, typedLabels, withLabels, withLabelToggled } from '../../src/lib/taskFields';

describe('isBacklogDestination', () => {
  it('follows the desktop: the name alone decides, in any case', () => {
    expect(isBacklogDestination('Backlog')).toBe(true);
    expect(isBacklogDestination(' backlog ')).toBe(true);
    expect(isBacklogDestination('To Do')).toBe(false);
  });
});

describe('labelChoices', () => {
  it('lists every label once, sorted as the desktop sorts them', () => {
    expect(labelChoices(['ui', 'api'], [], ['bug', 'api'])).toEqual(['api', 'bug', 'ui']);
  });

  // The desktop matches labels exactly, so "API" beside "api" is two labels.
  it('keeps labels that differ only in case apart', () => {
    expect(labelChoices(['api', 'API'])).toEqual(['API', 'api']);
  });
});

describe('typedLabels', () => {
  it('splits on commas, trims, and drops what is empty', () => {
    expect(typedLabels(' needs design , api,, ')).toEqual(['needs design', 'api']);
    expect(typedLabels('   ')).toEqual([]);
  });
});

describe('withLabels', () => {
  it('appends, each once', () => {
    expect(withLabels(['ui', 'api'], ['bug', 'ui', 'bug'])).toEqual(['ui', 'api', 'bug']);
  });
});

describe('withLabelToggled', () => {
  it('adds a label that is not held, at the end, and takes off one that is', () => {
    expect(withLabelToggled(['ui'], 'api')).toEqual(['ui', 'api']);
    expect(withLabelToggled(['ui', 'api'], 'ui')).toEqual(['api']);
  });
});

describe('sameLabels', () => {
  it('ignores order and repeats', () => {
    expect(sameLabels(['ui', 'api'], ['api', 'ui', 'ui'])).toBe(true);
    expect(sameLabels([], [])).toBe(true);
  });

  it('sees a label on either side that the other lacks', () => {
    expect(sameLabels(['ui'], ['ui', 'api'])).toBe(false);
    expect(sameLabels(['ui', 'api'], ['ui'])).toBe(false);
    expect(sameLabels(['ui'], ['api'])).toBe(false);
  });
});
