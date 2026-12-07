import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectiveNotificationsMode, useSettingsStore } from '@/state/settingsStore';

// The real generator, except while a test says the CSPRNG is broken.
const uuidGenerator = vi.hoisted(() => ({ throws: false }));
vi.mock('@/lib/randomUuid', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/randomUuid')>();
  return {
    ...actual,
    randomUuid: (): string => {
      if (uuidGenerator.throws) throw new Error('csprng unavailable');
      return actual.randomUuid();
    },
  };
});

// In-memory secure store so the vitest (node) run has no native module.
// `onlyKeys` narrows the simulated failure to specific keys; null means every
// read fails (a whole-Keystore outage).
// `writeOptions` records the options of each key's last write, so a test can
// pin a key's Keychain accessibility; `writeFailure` makes writes to its keys
// reject.
const { storedValues, readFailure, writeOptions, writeFailure } = vi.hoisted(() => ({
  storedValues: new Map<string, string>(),
  readFailure: { active: false, onlyKeys: null as Set<string> | null },
  writeOptions: new Map<string, unknown>(),
  writeFailure: { keys: new Set<string>() },
}));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'test-when-unlocked-this-device-only',
  getItemAsync: (key: string) =>
    readFailure.active && (readFailure.onlyKeys === null || readFailure.onlyKeys.has(key))
      ? Promise.reject(new Error('keystore unavailable'))
      : Promise.resolve(storedValues.get(key) ?? null),
  setItemAsync: (key: string, value: string, options?: unknown) => {
    if (writeFailure.keys.has(key)) return Promise.reject(new Error('keystore write refused'));
    storedValues.set(key, value);
    writeOptions.set(key, options);
    return Promise.resolve();
  },
}));

describe('settingsStore - preferred session lens per task', () => {
  beforeEach(() => {
    storedValues.clear();
    useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
  });

  it('remembers the last chosen lens per task and persists it', async () => {
    await useSettingsStore.getState().setPreferredSessionLens('task-1', 'chat');
    await useSettingsStore.getState().setPreferredSessionLens('task-2', 'terminal');

    expect(useSettingsStore.getState().preferredSessionLensByTaskId).toEqual({
      'task-1': 'chat',
      'task-2': 'terminal',
    });
    expect(JSON.parse(storedValues.get('settings.preferredSessionLensByTaskId') ?? '{}')).toEqual({
      'task-1': 'chat',
      'task-2': 'terminal',
    });
  });

  it('hydrate restores the map and drops malformed entries', async () => {
    storedValues.set(
      'settings.preferredSessionLensByTaskId',
      JSON.stringify({ 'task-1': 'chat', 'task-2': 'sideways', 'task-3': 'terminal' }),
    );
    await useSettingsStore.getState().hydrate();
    expect(useSettingsStore.getState().preferredSessionLensByTaskId).toEqual({
      'task-1': 'chat',
      'task-3': 'terminal',
    });
  });

  it('caps the map at 50 tasks, evicting the least recently chosen', async () => {
    for (let taskIndex = 0; taskIndex < 50; taskIndex++) {
      await useSettingsStore.getState().setPreferredSessionLens(`task-${taskIndex}`, 'chat');
    }
    // Re-choosing task-0 refreshes its recency before the map overflows.
    await useSettingsStore.getState().setPreferredSessionLens('task-0', 'terminal');
    await useSettingsStore.getState().setPreferredSessionLens('task-overflow', 'chat');

    const lensMap = useSettingsStore.getState().preferredSessionLensByTaskId;
    expect(Object.keys(lensMap)).toHaveLength(50);
    expect(lensMap['task-0']).toBe('terminal');
    expect(lensMap['task-overflow']).toBe('chat');
    // task-1 was the least recently chosen once task-0 was refreshed.
    expect(lensMap['task-1']).toBeUndefined();
  });
});

describe('settingsStore - per-category push preferences', () => {
  /** What a fresh install must end up with: everything but slow starts. */
  const DEFAULTS = {
    'input-required': true,
    'turn-complete': true,
    'session-failed': true,
    'plan-complete': true,
    'spawn-stalled': false,
    'workflow-complete': true,
  } as const;

  const CATEGORY_KEY = 'settings.pushCategoriesEnabled.v2';
  const LEGACY_CATEGORY_KEY = 'settings.pushCategoriesEnabled';

  beforeEach(() => {
    storedValues.clear();
    useSettingsStore.setState({ pushCategoriesEnabled: { ...DEFAULTS } });
  });

  it('defaults every category to enabled except spawn-stalled', () => {
    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual(DEFAULTS);
  });

  it('toggles one category without disturbing the others, and persists to the v2 key', async () => {
    await useSettingsStore.getState().setPushCategoryEnabled('turn-complete', false);

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual({ ...DEFAULTS, 'turn-complete': false });
    expect(JSON.parse(storedValues.get(CATEGORY_KEY) ?? '{}')).toMatchObject({ 'turn-complete': false });
    // The legacy key is read-only now; a write must never land there.
    expect(storedValues.has(LEGACY_CATEGORY_KEY)).toBe(false);
  });

  it('hydrate restores stored values and defaults a missing key (forward-compat)', async () => {
    storedValues.set(CATEGORY_KEY, JSON.stringify({ 'input-required': false, 'turn-complete': false }));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual({
      ...DEFAULTS,
      'input-required': false,
      'turn-complete': false,
    });
  });

  /**
   * Every install that ever touched a toggle holds a full v2 map written
   * before workflow-complete existed (protocol 0.21.0). The key is simply
   * absent there, so it takes its default and the upgrade switches it on,
   * while every stored choice survives untouched.
   */
  it('switches workflow-complete on for a v2 map stored before the category existed', async () => {
    storedValues.set(
      CATEGORY_KEY,
      JSON.stringify({
        'input-required': true,
        'turn-complete': false,
        'session-failed': true,
        'plan-complete': false,
        'spawn-stalled': true,
      }),
    );
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual({
      'input-required': true,
      'turn-complete': false,
      'session-failed': true,
      'plan-complete': false,
      'spawn-stalled': true,
      'workflow-complete': true,
    });
  });

  it('hydrate ignores a malformed stored value and falls back to the defaults', async () => {
    storedValues.set(CATEGORY_KEY, 'not json');
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual(DEFAULTS);
  });

  // 'not json' above throws inside JSON.parse and is caught by the outer
  // catch, never reaching parsePushCategoriesEnabled's non-object guard
  // (typeof stored !== 'object' || stored === null || Array.isArray(stored)).
  // These three are all VALID JSON that parses to a non-plain-object value,
  // so they exercise that guard directly instead.
  it.each([
    ['an array', '[1,2,3]'],
    ['null', 'null'],
    ['a bare number', '5'],
  ])('hydrate falls back to the defaults when the stored JSON parses to %s, not a plain object', async (_description, raw) => {
    storedValues.set(CATEGORY_KEY, raw);
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual(DEFAULTS);
  });

  /**
   * THE MIGRATION, and why a bare default change was not enough.
   *
   * setPushCategoryEnabled persists the WHOLE map, so every install that had
   * ever touched a toggle carried an explicit `"spawn-stalled": true` that
   * would override any new default - exactly the population reporting the
   * noise. Reading v1 forces that one category off.
   */
  it('forces spawn-stalled off when migrating a v1 map that has it explicitly on', async () => {
    storedValues.set(
      LEGACY_CATEGORY_KEY,
      JSON.stringify({
        'input-required': true,
        'turn-complete': true,
        'session-failed': true,
        'plan-complete': true,
        'spawn-stalled': true,
      }),
    );
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled['spawn-stalled']).toBe(false);
  });

  /**
   * The other half of the invariant: the migration touches spawn-stalled and
   * NOTHING ELSE. A v1 user who had deliberately switched a category off must
   * not have it switched back on by the upgrade.
   */
  it('copies every other v1 category through the migration unchanged', async () => {
    storedValues.set(LEGACY_CATEGORY_KEY, JSON.stringify({ 'plan-complete': false, 'spawn-stalled': true }));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual({
      ...DEFAULTS,
      'plan-complete': false,
      'spawn-stalled': false,
    });
  });

  /**
   * The migration must not be sticky: once the user says they DO want slow
   * starts, that choice lives in v2 and outranks a stale v1 map entirely.
   */
  it('honours a deliberate re-enable in v2 over the legacy map', async () => {
    storedValues.set(LEGACY_CATEGORY_KEY, JSON.stringify({ 'spawn-stalled': true, 'turn-complete': false }));
    storedValues.set(CATEGORY_KEY, JSON.stringify({ ...DEFAULTS, 'spawn-stalled': true }));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual({ ...DEFAULTS, 'spawn-stalled': true });
  });

  it('lands on the defaults for a fresh install with neither key stored', async () => {
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().pushCategoriesEnabled).toEqual(DEFAULTS);
  });
});

describe('settingsStore - collapsed triage sections', () => {
  const COLLAPSED_KEY = 'settings.collapsedTriageSections';
  const LEGACY_COLLAPSED_KEY = 'settings.collapsedTriageSection';

  beforeEach(() => {
    storedValues.clear();
    useSettingsStore.setState({ collapsedTriageSections: [] });
  });

  it('collapses a section by title and persists the list', async () => {
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Idle');

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Idle']);
    expect(storedValues.get(COLLAPSED_KEY)).toBe(JSON.stringify(['Idle']));
  });

  it('toggles the same title back to expanded', async () => {
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Idle');
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Idle');

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual([]);
    expect(storedValues.get(COLLAPSED_KEY)).toBe(JSON.stringify([]));
  });

  /**
   * The reported bug: with four sections, collapsing Active while Idle was
   * collapsed re-expanded Idle above it, pushing Active down the screen, so
   * the tap read as doing nothing. Each section now keeps its own state.
   */
  it('collapsing a second section keeps the first one collapsed', async () => {
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Idle');
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Active');

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Idle', 'Active']);
    expect(storedValues.get(COLLAPSED_KEY)).toBe(JSON.stringify(['Idle', 'Active']));
  });

  it('expanding one section leaves the others collapsed', async () => {
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Idle');
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Active');
    await useSettingsStore.getState().toggleTriageSectionCollapsed('Idle');

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Active']);
  });

  it('hydrate restores a stored list', async () => {
    storedValues.set(COLLAPSED_KEY, JSON.stringify(['Idle', 'Paused']));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Idle', 'Paused']);
  });

  it.each([
    ['malformed JSON', 'not json'],
    ['a bare string', JSON.stringify('Idle')],
    ['null', 'null'],
  ])('hydrate reads %s under the list key as nothing collapsed', async (_description, raw) => {
    storedValues.set(COLLAPSED_KEY, raw);
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual([]);
  });

  it('hydrate keeps only the string entries of a mixed list', async () => {
    storedValues.set(COLLAPSED_KEY, JSON.stringify(['Idle', 5, null, 'Queued']));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Idle', 'Queued']);
  });

  // An install from before the per-section rule holds at most one title under
  // the old key. It must come back collapsed rather than silently re-open.
  it('hydrate carries the legacy single title over as a one-entry list', async () => {
    storedValues.set(LEGACY_COLLAPSED_KEY, JSON.stringify('Idle'));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Idle']);
  });

  it('hydrate prefers the list key over the legacy key once the list has been written', async () => {
    storedValues.set(LEGACY_COLLAPSED_KEY, JSON.stringify('Idle'));
    storedValues.set(COLLAPSED_KEY, JSON.stringify([]));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual([]);
  });

  // The list key being PRESENT is what says "written under the per-section
  // rule", whatever it holds. A value that does not parse to a list must read as
  // nothing collapsed, and must not hand the decision back to the legacy key: an
  // install that reached the list key has already left the one-title world, so a
  // stale title there (distinct from anything in the list value, so the output
  // names which key won) would re-collapse a section the user never collapsed.
  it.each([
    ['malformed JSON', 'not json'],
    ['a bare string', JSON.stringify('Idle')],
    ['null', 'null'],
  ])('hydrate ignores a valid legacy title when the list key is present but holds %s', async (_description, raw) => {
    storedValues.set(COLLAPSED_KEY, raw);
    storedValues.set(LEGACY_COLLAPSED_KEY, JSON.stringify('Paused'));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual([]);
  });

  it.each([
    ['malformed JSON', 'not json'],
    ['a bare number', '5'],
    ['null', 'null'],
    ['an array', '[1,2]'],
  ])('hydrate reads %s under the legacy key as nothing collapsed', async (_description, raw) => {
    storedValues.set(LEGACY_COLLAPSED_KEY, raw);
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual([]);
  });

  /**
   * The running sessions' section was titled "Thinking" until it became
   * "Active". The collapse is stored by TITLE, so an install that had it
   * collapsed would otherwise read back a title no section carries and silently
   * show the section expanded. Applies to both keys.
   */
  it('hydrate migrates the legacy "Thinking" title to "Active" under the legacy key', async () => {
    storedValues.set(LEGACY_COLLAPSED_KEY, JSON.stringify('Thinking'));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Active']);
  });

  it('hydrate migrates "Thinking" inside the list and drops the duplicate it makes', async () => {
    storedValues.set(COLLAPSED_KEY, JSON.stringify(['Thinking', 'Active', 'Idle']));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().collapsedTriageSections).toEqual(['Active', 'Idle']);
  });

  // The migration is an exact-title lookup, not a rewrite of anything that looks
  // similar: every current title, a near miss on the legacy one, and a title no
  // section has ever carried all read back as stored.
  it.each(['Idle', 'Active', 'Queued', 'Paused', 'thinking', 'Thinking section'])(
    'hydrate passes the stored title "%s" through unchanged',
    async (title) => {
      storedValues.set(COLLAPSED_KEY, JSON.stringify([title]));
      await useSettingsStore.getState().hydrate();

      expect(useSettingsStore.getState().collapsedTriageSections).toEqual([title]);
    },
  );
});

describe('settingsStore - hidden triage sections', () => {
  const HIDDEN_KEY = 'settings.hiddenTriageSections';

  beforeEach(() => {
    storedValues.clear();
    readFailure.active = false;
    readFailure.onlyKeys = null;
    useSettingsStore.setState({ hiddenTriageSections: [] });
  });

  it('hydrate restores a stored array of titles', async () => {
    storedValues.set(HIDDEN_KEY, JSON.stringify(['Idle', 'Paused']));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual(['Idle', 'Paused']);
  });

  it('hydrate reads nothing hidden when no value was ever stored', async () => {
    // Seeded non-empty so that an untouched field cannot pass for a correct read.
    useSettingsStore.setState({ hiddenTriageSections: ['Queued'] });
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual([]);
  });

  // Seeded non-empty in each case below for the same reason: a corrupt value must
  // RESET the field to nothing hidden, and an empty starting point would let a
  // hydrate that never wrote the field pass.
  it('hydrate reads nothing hidden from malformed JSON', async () => {
    useSettingsStore.setState({ hiddenTriageSections: ['Queued'] });
    storedValues.set(HIDDEN_KEY, 'not json');
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual([]);
  });

  it.each([
    ['a bare string', JSON.stringify('Idle')],
    ['an object', '{}'],
    ['null', 'null'],
    ['a bare number', '5'],
  ])('hydrate reads nothing hidden when the stored JSON parses to %s, not an array', async (_description, raw) => {
    useSettingsStore.setState({ hiddenTriageSections: ['Queued'] });
    storedValues.set(HIDDEN_KEY, raw);
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual([]);
  });

  it('hydrate keeps the string members of a mixed array and drops the rest', async () => {
    storedValues.set(HIDDEN_KEY, JSON.stringify(['Idle', 5, null, { title: 'Active' }, ['Queued'], 'Paused']));
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual(['Idle', 'Paused']);
  });

  it('toggle hides a title, accumulates a second, and persists the whole list each time', async () => {
    await useSettingsStore.getState().toggleTriageSectionHidden('Idle');

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual(['Idle']);
    expect(storedValues.get(HIDDEN_KEY)).toBe(JSON.stringify(['Idle']));

    // Unlike the collapse, hiding a second section does not replace the first.
    await useSettingsStore.getState().toggleTriageSectionHidden('Paused');

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual(['Idle', 'Paused']);
    expect(storedValues.get(HIDDEN_KEY)).toBe(JSON.stringify(['Idle', 'Paused']));
  });

  it('toggling a hidden title shows it again without disturbing the others, and persists', async () => {
    await useSettingsStore.getState().toggleTriageSectionHidden('Idle');
    await useSettingsStore.getState().toggleTriageSectionHidden('Paused');
    await useSettingsStore.getState().toggleTriageSectionHidden('Idle');

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual(['Paused']);
    expect(storedValues.get(HIDDEN_KEY)).toBe(JSON.stringify(['Paused']));

    await useSettingsStore.getState().toggleTriageSectionHidden('Paused');

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual([]);
    expect(storedValues.get(HIDDEN_KEY)).toBe(JSON.stringify([]));
  });

  it('showAllTriageSections clears every hidden title and persists an empty list', async () => {
    await useSettingsStore.getState().toggleTriageSectionHidden('Idle');
    await useSettingsStore.getState().toggleTriageSectionHidden('Queued');
    expect(storedValues.get(HIDDEN_KEY)).toBe(JSON.stringify(['Idle', 'Queued']));

    await useSettingsStore.getState().showAllTriageSections();

    expect(useSettingsStore.getState().hiddenTriageSections).toEqual([]);
    expect(storedValues.get(HIDDEN_KEY)).toBe('[]');
  });
});

describe('settingsStore - clearDesktopScopedPreferences', () => {
  beforeEach(() => {
    storedValues.clear();
    useSettingsStore.setState({ preferredSessionLensByTaskId: {} });
  });

  it('resets preferredSessionLensByTaskId and persists the empty map', async () => {
    await useSettingsStore.getState().setPreferredSessionLens('task-1', 'chat');
    await useSettingsStore.getState().clearDesktopScopedPreferences();

    expect(useSettingsStore.getState().preferredSessionLensByTaskId).toEqual({});
    expect(storedValues.get('settings.preferredSessionLensByTaskId')).toBe('{}');
  });

  // The analytics ID identifies the install, not the pairing, and the switch is
  // the person's choice: an unpair must leave both alone (task #173).
  it('leaves the analytics ID and the usage analytics switch alone', async () => {
    storedValues.set('settings.analyticsId', '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c');
    storedValues.set('settings.usageAnalyticsEnabled', 'false');
    useSettingsStore.setState({ analyticsId: '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c', usageAnalyticsEnabled: false });

    await useSettingsStore.getState().clearDesktopScopedPreferences();

    expect(useSettingsStore.getState().analyticsId).toBe('3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c');
    expect(useSettingsStore.getState().usageAnalyticsEnabled).toBe(false);
    expect(storedValues.get('settings.analyticsId')).toBe('3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c');
    expect(storedValues.get('settings.usageAnalyticsEnabled')).toBe('false');
  });
});

const ANALYTICS_ID_KEY = 'settings.analyticsId';
const STORED_ID = '3f2b8c4e-9a1d-4e7f-b2c5-6d8e0f1a2b3c';

/** An empty fake Keychain with no failures, and the analytics fields back at their defaults. */
function resetAnalyticsSettings(): void {
  storedValues.clear();
  writeOptions.clear();
  writeFailure.keys.clear();
  readFailure.active = false;
  readFailure.onlyKeys = null;
  useSettingsStore.setState({ hydrated: false, usageAnalyticsEnabled: true, analyticsId: null, isFirstLaunch: false });
}

/**
 * Usage analytics (task #173): the switch defaults on and persists, and the
 * analytics ID is made once, stored device-bound, and never replaced because a
 * read failed.
 */
describe('settingsStore - usage analytics', () => {
  const SWITCH_KEY = 'settings.usageAnalyticsEnabled';
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  beforeEach(resetAnalyticsSettings);

  it('defaults the switch on for a fresh install', async () => {
    await useSettingsStore.getState().hydrate();
    expect(useSettingsStore.getState().usageAnalyticsEnabled).toBe(true);
  });

  it('persists the switch turned off, and hydrate reads it back', async () => {
    await useSettingsStore.getState().setUsageAnalyticsEnabled(false);
    expect(storedValues.get(SWITCH_KEY)).toBe('false');

    useSettingsStore.setState({ usageAnalyticsEnabled: true });
    await useSettingsStore.getState().hydrate();
    expect(useSettingsStore.getState().usageAnalyticsEnabled).toBe(false);
  });

  it('makes a version 4 UUID on first hydrate and stores it device-bound', async () => {
    await useSettingsStore.getState().hydrate();

    const analyticsId = useSettingsStore.getState().analyticsId;
    expect(analyticsId).toMatch(UUID_V4);
    expect(storedValues.get(ANALYTICS_ID_KEY)).toBe(analyticsId);
    // The one settings key written THIS_DEVICE_ONLY, so a restored backup can
    // never carry the ID to another phone (secure-storage.md).
    expect(writeOptions.get(ANALYTICS_ID_KEY)).toEqual({ keychainAccessible: 'test-when-unlocked-this-device-only' });
  });

  it('keeps the stored ID on every later hydrate and writes nothing', async () => {
    storedValues.set(ANALYTICS_ID_KEY, STORED_ID);

    await useSettingsStore.getState().hydrate();
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().analyticsId).toBe(STORED_ID);
    expect(writeOptions.has(ANALYTICS_ID_KEY)).toBe(false);
  });

  it('replaces a stored value that is not a version 4 UUID', async () => {
    storedValues.set(ANALYTICS_ID_KEY, 'install-of-someone');

    await useSettingsStore.getState().hydrate();

    const analyticsId = useSettingsStore.getState().analyticsId;
    expect(analyticsId).toMatch(UUID_V4);
    expect(storedValues.get(ANALYTICS_ID_KEY)).toBe(analyticsId);
  });

  it('never makes a new ID when the read throws: null, nothing written, still hydrated', async () => {
    storedValues.set(ANALYTICS_ID_KEY, STORED_ID);
    readFailure.active = true;
    readFailure.onlyKeys = new Set([ANALYTICS_ID_KEY]);

    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().hydrated).toBe(true);
    expect(useSettingsStore.getState().analyticsId).toBeNull();
    expect(storedValues.get(ANALYTICS_ID_KEY)).toBe(STORED_ID);
    expect(writeOptions.has(ANALYTICS_ID_KEY)).toBe(false);
    // Nothing else is saved, so only the read failing keeps this from reading as a first launch.
    expect(useSettingsStore.getState().isFirstLaunch).toBe(false);
  });

  it('keeps no ID in memory when the new one cannot be stored, so a launch never counts a made-up visitor', async () => {
    writeFailure.keys.add(ANALYTICS_ID_KEY);

    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().hydrated).toBe(true);
    expect(useSettingsStore.getState().analyticsId).toBeNull();
    // A fresh install whose ID was not kept is not counted now: the launch that stores one is its first,
    // unless a setting was saved in between.
    expect(useSettingsStore.getState().isFirstLaunch).toBe(false);
  });

  it('a generator that throws fails only the ID: hydrate still resolves, hydrated, every other setting read', async () => {
    storedValues.set('settings.dictationMode', 'manual-send');
    storedValues.set('settings.hapticsEnabled', 'false');
    storedValues.set('settings.backgroundNotificationsMode', 'push-only');
    uuidGenerator.throws = true;
    try {
      await expect(useSettingsStore.getState().hydrate()).resolves.toBeUndefined();
    } finally {
      uuidGenerator.throws = false;
    }

    const state = useSettingsStore.getState();
    expect(state.hydrated).toBe(true);
    expect(state.analyticsId).toBeNull();
    expect(state.dictationMode).toBe('manual-send');
    expect(state.hapticsEnabled).toBe(false);
    expect(state.backgroundNotificationsMode).toBe('push-only');
    expect(writeOptions.has(ANALYTICS_ID_KEY)).toBe(false);
  });
});

/**
 * The install's first launch (task #178), which usage analytics reports once
 * as `first_launch`. Marked only when hydrate made and stored a new analytics
 * ID AND found no other saved setting: v1.8.0 was the first build to make an
 * ID, so an install that updated past it without opening it makes its first ID
 * later, and its saved settings are what say it is not new.
 */
describe('settingsStore - first launch', () => {
  beforeEach(resetAnalyticsSettings);

  it('marks a fresh install, with nothing saved, when it makes and stores the ID', async () => {
    await useSettingsStore.getState().hydrate();

    const state = useSettingsStore.getState();
    expect(state.analyticsId).not.toBeNull();
    expect(storedValues.get(ANALYTICS_ID_KEY)).toBe(state.analyticsId);
    expect(state.isFirstLaunch).toBe(true);
  });

  it('never marks a launch that reads its ID back', async () => {
    storedValues.set(ANALYTICS_ID_KEY, STORED_ID);

    await useSettingsStore.getState().hydrate();
    expect(useSettingsStore.getState().isFirstLaunch).toBe(false);
    await useSettingsStore.getState().hydrate();
    expect(useSettingsStore.getState().isFirstLaunch).toBe(false);
  });

  it('never marks an install that paired before it had an ID, though it makes the ID now', async () => {
    // Every install that ever paired has this flag: the prompt fires on the first established session.
    storedValues.set('settings.hasRequestedNotificationPermission', 'true');

    await useSettingsStore.getState().hydrate();

    const state = useSettingsStore.getState();
    expect(state.analyticsId).not.toBeNull();
    expect(storedValues.get(ANALYTICS_ID_KEY)).toBe(state.analyticsId);
    expect(state.isFirstLaunch).toBe(false);
  });

  it('never marks a launch whose setting read threw, since that setting may be saved', async () => {
    // An install that ran before, whose saved flag will not read this launch,
    // beside an ID it never made: one failed read must not count it as new.
    storedValues.set('settings.hasRequestedNotificationPermission', 'true');
    readFailure.active = true;
    readFailure.onlyKeys = new Set(['settings.hasRequestedNotificationPermission']);

    await useSettingsStore.getState().hydrate();

    const state = useSettingsStore.getState();
    expect(state.analyticsId).not.toBeNull();
    expect(storedValues.get(ANALYTICS_ID_KEY)).toBe(state.analyticsId);
    expect(state.isFirstLaunch).toBe(false);
  });

  // Every key hydrate reads, the legacy ones included, says the install ran
  // before. Hand-kept: a key added to hydrate gets its row here too.
  it.each([
    'settings.dictationMode',
    'settings.hapticsEnabled',
    'settings.backgroundNotificationsMode',
    'settings.preferredSessionLensByTaskId',
    'settings.pushCategoriesEnabled.v2',
    'settings.pushCategoriesEnabled',
    'settings.collapsedTriageSections',
    'settings.collapsedTriageSection',
    'settings.hiddenTriageSections',
    'settings.hasRequestedNotificationPermission',
    'settings.usageAnalyticsEnabled',
  ])('reads a saved %s as an install that ran before', async (storageKey) => {
    storedValues.set(storageKey, 'false');

    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().analyticsId).not.toBeNull();
    expect(useSettingsStore.getState().isFirstLaunch).toBe(false);
  });

  it('keeps the mark through a later hydrate in the same process, which reads the ID back', async () => {
    await useSettingsStore.getState().hydrate();
    expect(useSettingsStore.getState().isFirstLaunch).toBe(true);

    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().isFirstLaunch).toBe(true);
  });
});

describe('effectiveNotificationsMode', () => {
  it.each([
    ['android', 'foreground-service', 'foreground-service'],
    ['android', 'push-only', 'push-only'],
    ['android', 'off', 'off'],
    ['ios', 'foreground-service', 'push-only'],
    ['ios', 'push-only', 'push-only'],
    ['ios', 'off', 'off'],
  ] as const)('on %s, %s applies as %s', (platformOs, mode, expected) => {
    expect(effectiveNotificationsMode(mode, platformOs)).toBe(expected);
  });
});

/**
 * The terminal mirror no longer remembers a cell size: the page renders every
 * grid in one reference cell it computes itself (scripts/xterm-page/state.js).
 * A size an older build stored is dead data - read by nothing, so it can never
 * steer a fit again.
 */
describe('settingsStore - no remembered terminal size', () => {
  beforeEach(() => {
    storedValues.clear();
  });

  it('hydrates without reading or exposing a stored terminal size', async () => {
    storedValues.set('settings.terminalFitFontPx', '6');
    await useSettingsStore.getState().hydrate();

    expect(Object.keys(useSettingsStore.getState())).not.toContain('terminalFitFontPx');
  });
});

/**
 * `hydrated` gates the background keepalive and the one-shot
 * POST_NOTIFICATIONS prompt (both in connectionManager.ts), and both read a
 * false flag as "do not act yet". So a read failure that left the flag false
 * forever would silently disable the notification permission request for the
 * whole life of that install - the exact bug those gates exist to fix.
 */
describe('settingsStore - hydrate never gets stuck unhydrated', () => {
  beforeEach(() => {
    storedValues.clear();
    readFailure.active = false;
    readFailure.onlyKeys = null;
    useSettingsStore.setState({ hydrated: false, hapticsEnabled: true, hasRequestedNotificationPermission: false });
  });

  it('still ends hydrated, on defaults, when the secure store read rejects', async () => {
    readFailure.active = true;

    await expect(useSettingsStore.getState().hydrate()).resolves.toBeUndefined();

    expect(useSettingsStore.getState().hydrated).toBe(true);
    expect(useSettingsStore.getState().backgroundNotificationsMode).toBe('foreground-service');
    expect(useSettingsStore.getState().hasRequestedNotificationPermission).toBe(false);
  });

  it('a later successful hydrate still reads the persisted values', async () => {
    readFailure.active = true;
    await useSettingsStore.getState().hydrate();

    readFailure.active = false;
    storedValues.set('settings.backgroundNotificationsMode', 'push-only');
    storedValues.set('settings.hasRequestedNotificationPermission', 'true');
    await useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().backgroundNotificationsMode).toBe('push-only');
    expect(useSettingsStore.getState().hasRequestedNotificationPermission).toBe(true);
  });

  /**
   * One unreadable key must not default the other seven, which is what a single
   * try/catch around the whole Promise.all did.
   *
   * The two casualties here are the ones with teeth. A defaulted
   * backgroundNotificationsMode reads 'foreground-service', starting the very
   * service a 'push-only' user turned off - the exact bug the `hydrated` gate
   * exists to prevent, arriving through a different door. A defaulted
   * pushCategoriesEnabled reads back the defaults, and the next established
   * bootstrap registers that map with the desktop, re-enabling categories the
   * user switched off; the first subsequent toggle then persists it over the
   * real one, because the setter writes the whole map it holds in memory.
   *
   * The category map is seeded under the CURRENT (v2) key on purpose: seeding
   * the legacy key instead sends hydrate down the v1 migration branch, so the
   * test would silently stop exercising the clean read it claims to.
   */
  it('defaults only the key that failed, not the seven that read fine', async () => {
    storedValues.set('settings.backgroundNotificationsMode', 'push-only');
    storedValues.set(
      'settings.pushCategoriesEnabled.v2',
      JSON.stringify({
        'input-required': false,
        'turn-complete': false,
        'session-failed': false,
        'plan-complete': false,
        'spawn-stalled': false,
        'workflow-complete': false,
      }),
    );
    storedValues.set('settings.hapticsEnabled', 'false');
    readFailure.active = true;
    readFailure.onlyKeys = new Set(['settings.dictationMode']);

    await useSettingsStore.getState().hydrate();

    const settings = useSettingsStore.getState();
    expect(settings.hydrated).toBe(true);
    // The one key that actually failed falls back to its default.
    expect(settings.dictationMode).toBe('auto-send');
    // Everything else survives.
    expect(settings.backgroundNotificationsMode).toBe('push-only');
    expect(settings.hapticsEnabled).toBe(false);
    expect(settings.pushCategoriesEnabled['turn-complete']).toBe(false);
    expect(settings.pushCategoriesEnabled['input-required']).toBe(false);
  });
});
