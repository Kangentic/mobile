import {
  MOBILE_CONTROL_VERBS,
  MOBILE_VIEW_VERBS,
  levelForCapabilities,
  type CapabilityVerb,
  type MobileAccessLevel,
} from '@kangentic/protocol';

/**
 * What each permission is called in the desktop's Settings > Mobile Devices,
 * copied literally from its `mobile-permission-labels.ts` (kangentic #1312),
 * so the phone names a permission the way the dialog that set it does. A
 * Record over every verb, so a verb the protocol adds fails typecheck here
 * until it has a name.
 */
export const MOBILE_PERMISSION_NAMES: Record<CapabilityVerb, string> = {
  'read-stream': 'Agent output',
  'read-board': 'Boards',
  'read-diff': 'Changes',
  'board-tool-read': 'Task details',
  'register-push': 'Notifications',
  'send-user-message': 'Messages',
  'answer-permission-prompt': 'Permission prompts',
  'interactive-terminal': 'Terminal input',
  'move-task': 'Moving tasks',
  'start-session': 'Starting agents',
  'pause-session': 'Pausing agents',
  'board-tool-write': 'Task edits',
  'command-terminal': 'Command Terminals',
  'upload-attachment': 'File uploads',
};

/** The desktop's names for the three levels (its `MOBILE_ACCESS_LEVEL_OPTIONS`). */
export const MOBILE_ACCESS_LEVEL_LABELS: Record<MobileAccessLevel, string> = {
  view: 'View only',
  full: 'Full control',
  custom: 'Custom',
};

/** What the Devices screen's Permissions row says (design D1). */
export interface PermissionsSummary {
  level: MobileAccessLevel;
  levelLabel: string;
  /** The granted permissions' names in the desktop dialog's order (View, then Control); empty for Full control. */
  grantedNames: readonly string[];
}

/**
 * The level the desktop's dialog would show for this grant, and under it what
 * is on. Full control lists nothing, since it is everything, including what a
 * later update adds.
 */
export function permissionsSummary(granted: readonly CapabilityVerb[]): PermissionsSummary {
  const level = levelForCapabilities(granted);
  const grantedSet = new Set<CapabilityVerb>(granted);
  const grantedNames =
    level === 'full'
      ? []
      : [...MOBILE_VIEW_VERBS, ...MOBILE_CONTROL_VERBS].filter((verb) => grantedSet.has(verb)).map((verb) => MOBILE_PERMISSION_NAMES[verb]);
  return { level, levelLabel: MOBILE_ACCESS_LEVEL_LABELS[level], grantedNames };
}
