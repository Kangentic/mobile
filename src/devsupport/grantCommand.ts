import { capabilitiesForLevel, isCapabilityVerb, type CapabilityVerb } from '@kangentic/protocol';

/**
 * The dev rigs' `/grant` command (task #177, protocol 0.33.0): what the
 * desktop's Edit phone dialog sets, typed into a session's composer so a rig
 * can narrow the phone without a desktop.
 *
 * - `/grant view` and `/grant full` are the dialog's two levels.
 * - `/grant custom:<verb>,<verb>` names the set outright; `/grant custom:`
 *   grants nothing.
 *
 * The mock desktop honours it only in a dev build, never in the shipped demo.
 * `scripts/stubDesktopPeer.mjs` carries its own copy of this parser (a Node
 * script cannot import TypeScript), so change the two together.
 */
export function parseGrantCommand(text: string): CapabilityVerb[] | null {
  const match = /^\/grant\s+(view|full|custom:([a-z,-]*))$/.exec(text.trim());
  if (match === null) return null;
  if (match[1] === 'view' || match[1] === 'full') return capabilitiesForLevel(match[1]);
  const named = (match[2] ?? '').split(',').filter((verb) => verb.length > 0);
  const verbs: CapabilityVerb[] = [];
  for (const verb of named) {
    if (!isCapabilityVerb(verb)) return null;
    if (!verbs.includes(verb)) verbs.push(verb);
  }
  return verbs;
}
