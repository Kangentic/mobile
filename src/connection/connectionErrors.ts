/**
 * The connection layer's own error classes, in a module that imports nothing,
 * so code the vitest tier drives with no React Native runtime (the attachment
 * uploader) can test them with `instanceof` rather than by their `name`
 * strings. `connectionManager.ts` and `actions.ts` re-export them, so every
 * other import site is unchanged.
 */

/** Thrown by `requireVerbClient` and friends while no channel is connected. */
export class NotConnectedError extends Error {
  constructor() {
    super('Not connected to the desktop');
    this.name = 'NotConnectedError';
  }
}

/**
 * Thrown by the three input actions for a Command Terminal whose agent the
 * desktop has not classified yet. A typed error rather than a silent drop, so a
 * caller that shows its failures (the composer, a prompt card) says something
 * rather than nothing; the terminal pane counts it like any failed write.
 */
export class CommandTerminalInputHeldError extends Error {
  constructor() {
    super('The terminal is still starting');
    this.name = 'CommandTerminalInputHeldError';
  }
}
