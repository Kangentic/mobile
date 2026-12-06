/**
 * permissionsSummary (protocol 0.33.0): the level the desktop's Mobile Devices
 * dialog would show for a grant, and the names of what is on under it, in the
 * dialog's own order (View verbs, then Control verbs). Full control lists
 * nothing, since it is everything, including what a later update adds.
 */
import { describe, expect, it } from 'vitest';
import { CAPABILITY_VERBS, MOBILE_CONTROL_VERBS, MOBILE_VIEW_VERBS, type CapabilityVerb } from '@kangentic/protocol';
import { MOBILE_ACCESS_LEVEL_LABELS, MOBILE_PERMISSION_NAMES, permissionsSummary } from '@/lib/mobilePermissions';

describe('permissionsSummary', () => {
  it('names Full control and lists no permission for the whole verb set, whatever its order', () => {
    const summary = permissionsSummary([...CAPABILITY_VERBS].reverse());

    expect(summary).toEqual({ level: 'full', levelLabel: 'Full control', grantedNames: [] });
  });

  it('names View only for exactly the view verbs, and lists them', () => {
    const summary = permissionsSummary(MOBILE_VIEW_VERBS);

    expect(summary.level).toBe('view');
    expect(summary.levelLabel).toBe('View only');
    expect(summary.grantedNames).toEqual(['Agent output', 'Boards', 'Changes', 'Task details', 'Notifications']);
  });

  it('names Custom for a grant of nothing, with nothing listed', () => {
    expect(permissionsSummary([])).toEqual({ level: 'custom', levelLabel: 'Custom', grantedNames: [] });
  });

  it('lists a custom grant in View-then-Control order, not the order it arrived in', () => {
    const arrivedInReverse: CapabilityVerb[] = ['move-task', 'send-user-message', 'read-board', 'read-stream'];

    const summary = permissionsSummary(arrivedInReverse);

    expect(summary.level).toBe('custom');
    expect(summary.grantedNames).toEqual(['Agent output', 'Boards', 'Messages', 'Moving tasks']);
  });

  it('reads the view verbs plus one control verb as Custom, not View only', () => {
    const summary = permissionsSummary([...MOBILE_VIEW_VERBS, 'pause-session']);

    expect(summary.level).toBe('custom');
    expect(summary.grantedNames).toHaveLength(MOBILE_VIEW_VERBS.length + 1);
    expect(summary.grantedNames.at(-1)).toBe('Pausing agents');
  });

  it('reads the full set minus one verb as Custom and lists every other permission', () => {
    const allButUpload = CAPABILITY_VERBS.filter((verb) => verb !== 'upload-attachment');

    const summary = permissionsSummary(allButUpload);

    expect(summary.level).toBe('custom');
    expect(summary.grantedNames).toHaveLength(CAPABILITY_VERBS.length - 1);
    expect(summary.grantedNames).not.toContain('File uploads');
  });
});

describe('the permission names', () => {
  it('name every verb the protocol has, each once, so no row reads blank or doubled', () => {
    expect(Object.keys(MOBILE_PERMISSION_NAMES).sort()).toEqual([...CAPABILITY_VERBS].sort());
    const names = Object.values(MOBILE_PERMISSION_NAMES);
    expect(new Set(names).size).toBe(names.length);
  });

  it('cover every verb through the View and Control groups', () => {
    expect([...MOBILE_VIEW_VERBS, ...MOBILE_CONTROL_VERBS].sort()).toEqual([...CAPABILITY_VERBS].sort());
  });

  it('label the three levels as the desktop does', () => {
    expect(MOBILE_ACCESS_LEVEL_LABELS).toEqual({ view: 'View only', full: 'Full control', custom: 'Custom' });
  });
});
