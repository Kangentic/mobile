/**
 * sendFailureLine (task #197): what a failed message, diff comment or prompt
 * answer says. Only text written for a person is shown.
 */
import { describe, expect, it } from 'vitest';
import { CapabilityTimeoutError, ChannelDisconnectedError } from '@/channel/capabilityClient';
import { CapabilityError, UnreadableReplyError } from '@/channel/verbClient';
import { CommandTerminalInputHeldError, NotConnectedError } from '@/connection/connectionErrors';
import { sendFailureLine } from '@/connection/sendFailureLine';

const FALLBACK = 'Message failed to send';

describe('sendFailureLine', () => {
  /**
   * Mutations seen failing: dropping the `isDesktopRefusal` clause, the
   * `NotConnectedError` clause, or the `CommandTerminalInputHeldError` clause.
   */
  it.each([
    ["a desktop refusal's sentence", new CapabilityError('send-user-message', 'The agent is compacting.'), 'The agent is compacting.'],
    ['that the phone is not connected', new NotConnectedError(), 'Not connected to the desktop'],
    ['that a terminal is still starting', new CommandTerminalInputHeldError(), 'The terminal is still starting'],
  ])('shows %s', (_label, error, expectedLine) => {
    expect(sendFailureLine(error, FALLBACK)).toBe(expectedLine);
  });

  /**
   * Mutations seen failing: `error instanceof Error` in place of
   * `isDesktopRefusal` (the channel, timeout, reply and plain Error rows),
   * dropping the blank check (the blank rows), and `String(error)` in place of
   * the fallback (the non-Error row).
   */
  it.each([
    ['a dropped channel', new ChannelDisconnectedError('Relay socket closed (1006)')],
    ['a timeout', new CapabilityTimeoutError('send-user-message')],
    ['a reply it could not read', new UnreadableReplyError('send-user-message', 'send-user-message response is missing "ok"')],
    ['a plain Error', new Error('boom')],
    ['something that is not an Error', 'no reason'],
    ['an empty refusal', new CapabilityError('send-user-message', '')],
    ['a whitespace-only refusal', new CapabilityError('send-user-message', '  \n\t ')],
  ])('shows the fallback for %s', (_label, error) => {
    expect(sendFailureLine(error, FALLBACK)).toBe(FALLBACK);
  });
});
