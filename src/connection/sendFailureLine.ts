import { isDesktopRefusal } from '@/channel';
import { CommandTerminalInputHeldError, NotConnectedError } from './connectionErrors';

/**
 * What a message, a diff comment or a prompt answer that failed says under its
 * input: the desktop's own sentence when it refused, or the phone's when it
 * never sent (no connection, or a terminal still starting), all written for a
 * person, else the surface's fixed `fallback`. Any other error (a channel that
 * dropped mid-send, a reply the phone could not read) carries text written for
 * a log. The task screens' rule is `taskActionFailureLine`.
 */
export function sendFailureLine(error: unknown, fallback: string): string {
  const writtenForAPerson =
    isDesktopRefusal(error) || error instanceof NotConnectedError || error instanceof CommandTerminalInputHeldError;
  return writtenForAPerson && error.message.trim().length > 0 ? error.message : fallback;
}
