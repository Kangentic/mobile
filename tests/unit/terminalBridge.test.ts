import { describe, expect, it } from 'vitest';
import {
  decodeHostMessage,
  decodeTerminalMessage,
  encodeHostMessage,
  encodeTerminalMessage,
  TERMINAL_FIT_TRIGGERS,
  type HostToTerminalMessage,
  type TerminalToHostMessage,
} from '@/terminal/terminalBridge';

describe('host -> terminal round-trip', () => {
  /** An init with only the fields a host has always sent, so each case below decodes one optional field. */
  const MINIMAL_INIT = {
    type: 'init',
    seq: 9,
    scrollback: '',
    cols: 80,
    rows: 24,
    fitHeightPx: null,
    theme: {},
    cleanFeed: false,
    holdFrame: false,
    preservePinch: false,
  };

  function decodeMinimalInit(overrides: Record<string, unknown>): Extract<HostToTerminalMessage, { type: 'init' }> | undefined {
    const decoded = decodeHostMessage(JSON.stringify({ ...MINIMAL_INIT, ...overrides }));
    return decoded?.type === 'init' ? decoded : undefined;
  }

  it('round-trips an init message with known dims and with unknown dims (legacy)', () => {
    const knownDims: HostToTerminalMessage = {
      type: 'init',
      seq: 1,
      scrollback: 'previous output\x1b[32m colored\x1b[0m\n',
      cols: 96,
      rows: 30,
      fitHeightPx: 635,
      theme: { background: '#101014', foreground: '#e6e6e6', cursor: '#e6e6e6', black: '#000000' },
      cleanFeed: false,
      holdFrame: false,
      preservePinch: false,
      fitStrategy: 'computed',
      longPressMenuGuard: true,
      terminalLinks: true,
      linkOverlay: 'slots',
      linkStatsWindowMs: 10_000,
    };
    expect(decodeHostMessage(encodeHostMessage(knownDims))).toEqual(knownDims);

    const legacy: HostToTerminalMessage = {
      type: 'init',
      seq: 2,
      scrollback: 'plain',
      cols: 80,
      rows: null,
      // The host has not measured the Terminal lens yet: the page falls back.
      fitHeightPx: null,
      theme: {},
      cleanFeed: true,
      holdFrame: true,
      preservePinch: true,
      fitStrategy: 'measured',
      longPressMenuGuard: false,
      terminalLinks: false,
      linkOverlay: 'rebuild',
      linkStatsWindowMs: 0,
    };
    expect(decodeHostMessage(encodeHostMessage(legacy))).toEqual(legacy);
  });

  /**
   * The link-stats report runs only on a positive interval, which the host
   * sends only in a connection-trace build (task #147). A host that predates
   * the field, or sends anything else, gets no report.
   *
   * Mutation that reddens this: decode the field without the `> 0` check.
   */
  it('reports link stats only on a positive init interval', () => {
    const decodeWindow = (overrides: Record<string, unknown>): number | undefined =>
      decodeMinimalInit(overrides)?.linkStatsWindowMs;
    expect(decodeWindow({})).toBe(0);
    expect(decodeWindow({ linkStatsWindowMs: 10_000 })).toBe(10_000);
    expect(decodeWindow({ linkStatsWindowMs: -5 })).toBe(0);
    expect(decodeWindow({ linkStatsWindowMs: '10000' })).toBe(0);
  });

  /**
   * The underline slots are the default, read exactly as the page reads it
   * (`initMessage.linkOverlay === 'rebuild'` in lifecycle.js): only an explicit
   * 'rebuild', the retention probe's control arm, brings the old overlay back.
   *
   * Mutation that reddens this: decode the field as `!== 'slots'`.
   */
  it('keeps the underline slots unless the init names the rebuild', () => {
    const decodeOverlay = (overrides: Record<string, unknown>): string | undefined =>
      decodeMinimalInit(overrides)?.linkOverlay;
    expect(decodeOverlay({})).toBe('slots');
    expect(decodeOverlay({ linkOverlay: 'rebuild' })).toBe('rebuild');
    expect(decodeOverlay({ linkOverlay: 'Rebuild' })).toBe('slots');
    expect(decodeOverlay({ linkOverlay: true })).toBe('slots');
  });

  /**
   * Tappable links are on unless the host explicitly turns them off (the
   * retention probe's control arm), read exactly as the page reads it
   * (`initMessage.terminalLinks !== false` in lifecycle.js), so a host that
   * predates the field still gets links.
   *
   * Mutation that reddens this: decode the field as `=== true`.
   */
  it('keeps terminal links on unless the init says false', () => {
    const decodeLinks = (overrides: Record<string, unknown>): boolean | undefined =>
      decodeMinimalInit(overrides)?.terminalLinks;
    expect(decodeLinks({})).toBe(true);
    expect(decodeLinks({ terminalLinks: false })).toBe(false);
    expect(decodeLinks({ terminalLinks: 0 })).toBe(true);
    expect(decodeLinks({ terminalLinks: 'false' })).toBe(true);
  });

  /**
   * The long-press guard is on unless the host explicitly turns it off (the
   * retention probe's control arm), read exactly as the page reads it, so a
   * host that predates the field still gets the guarded page.
   */
  it('keeps the long-press menu guard on unless the init says false', () => {
    const decodeGuard = (overrides: Record<string, unknown>): boolean | undefined =>
      decodeMinimalInit(overrides)?.longPressMenuGuard;
    expect(decodeGuard({})).toBe(true);
    expect(decodeGuard({ longPressMenuGuard: false })).toBe(false);
    expect(decodeGuard({ longPressMenuGuard: 0 })).toBe(true);
    expect(decodeGuard({ longPressMenuGuard: 'false' })).toBe(true);
  });

  /**
   * The fit strategy picks the computed fit unless the host explicitly asks for
   * the measured chain (the retention probe's control arm). A host that sends
   * nothing, or anything else, gets the computed fit, exactly as the page reads
   * it, so the page and this decoder can never disagree about the default.
   */
  it('defaults the init fit strategy to computed unless measured is named', () => {
    const decodeStrategy = (overrides: Record<string, unknown>): string | undefined =>
      decodeMinimalInit(overrides)?.fitStrategy;
    expect(decodeStrategy({})).toBe('computed');
    expect(decodeStrategy({ fitStrategy: 'measured' })).toBe('measured');
    expect(decodeStrategy({ fitStrategy: 'Measured' })).toBe('computed');
    expect(decodeStrategy({ fitStrategy: 7 })).toBe('computed');
  });

  /**
   * holdFrame keeps the frame on screen across a swap, and preservePinch keeps
   * a user's zoom across a lens switch back; an init that lost either (an
   * older host against a newer page, or the reverse) must not decode into a
   * choice the sender never made.
   */
  it('rejects an init missing or with a non-boolean holdFrame or preservePinch field', () => {
    const complete = {
      type: 'init',
      seq: 3,
      scrollback: '',
      cols: 80,
      rows: 24,
      fitHeightPx: null,
      theme: {},
      cleanFeed: false,
      holdFrame: true,
      preservePinch: false,
    };
    expect(decodeHostMessage(JSON.stringify(complete))).not.toBeNull();
    const { holdFrame: _holdFrame, ...withoutHoldFrame } = complete;
    expect(decodeHostMessage(JSON.stringify(withoutHoldFrame))).toBeNull();
    expect(decodeHostMessage(JSON.stringify({ ...complete, holdFrame: 'yes' }))).toBeNull();
    const { preservePinch: _preservePinch, ...withoutPreservePinch } = complete;
    expect(decodeHostMessage(JSON.stringify(withoutPreservePinch))).toBeNull();
    expect(decodeHostMessage(JSON.stringify({ ...complete, fitHeightPx: '635' }))).toBeNull();
  });

  /**
   * The fit button's message carries the ring's grid, so a page that inited
   * before the desktop reported one fits the real grid. Unknown dims decode as
   * nulls rather than rejecting the press.
   */
  it('round-trips the refit message with and without the ring grid', () => {
    const withGrid: HostToTerminalMessage = { type: 'refit', cols: 210, rows: 48 };
    expect(decodeHostMessage(encodeHostMessage(withGrid))).toEqual(withGrid);
    const unknownGrid: HostToTerminalMessage = { type: 'refit', cols: null, rows: null };
    expect(decodeHostMessage(encodeHostMessage(unknownGrid))).toEqual(unknownGrid);
    expect(decodeHostMessage('{"type":"refit"}')).toEqual(unknownGrid);
  });

  it('round-trips the fit-height and repaint messages', () => {
    const fitHeight: HostToTerminalMessage = { type: 'fit-height', fitHeightPx: 635 };
    expect(decodeHostMessage(encodeHostMessage(fitHeight))).toEqual(fitHeight);
    expect(decodeHostMessage('{"type":"fit-height","fitHeightPx":"635"}')).toBeNull();
    expect(decodeHostMessage(encodeHostMessage({ type: 'repaint' }))).toEqual({ type: 'repaint' });
  });

  it('round-trips a write message including control bytes', () => {
    const message: HostToTerminalMessage = { type: 'write', data: 'chunk\r\n\x1b[1mBold\x1b[0m' };
    expect(decodeHostMessage(encodeHostMessage(message))).toEqual(message);
    const cleanOnly: HostToTerminalMessage = { type: 'clean-write', data: 'chunk\r\n\x1b[1mBold\x1b[0m' };
    expect(decodeHostMessage(encodeHostMessage(cleanOnly))).toEqual(cleanOnly);
  });

  it('round-trips a set-font-size message', () => {
    const message: HostToTerminalMessage = { type: 'set-font-size', fontSizePx: 15 };
    expect(decodeHostMessage(encodeHostMessage(message))).toEqual(message);
  });

  it('round-trips a resize message (the desktop grid the phone adopts, read-only)', () => {
    const resize: HostToTerminalMessage = { type: 'resize', cols: 48, rows: 26 };
    expect(decodeHostMessage(encodeHostMessage(resize))).toEqual(resize);
  });

  it('round-trips a pinch message, active true and active false', () => {
    const pinchStart: HostToTerminalMessage = { type: 'pinch', active: true };
    expect(decodeHostMessage(encodeHostMessage(pinchStart))).toEqual(pinchStart);
    const pinchEnd: HostToTerminalMessage = { type: 'pinch', active: false };
    expect(decodeHostMessage(encodeHostMessage(pinchEnd))).toEqual(pinchEnd);
  });

  it('rejects a pinch message missing or with a non-boolean active field', () => {
    expect(decodeHostMessage('{"type":"pinch"}')).toBeNull();
    expect(decodeHostMessage('{"type":"pinch","active":"yes"}')).toBeNull();
  });
});

describe('terminal -> host round-trip', () => {
  it('round-trips ready and input messages', () => {
    const readyMessage: TerminalToHostMessage = { type: 'ready' };
    const inputMessage: TerminalToHostMessage = { type: 'input', data: '\x1b[A', typed: true };
    expect(decodeTerminalMessage(encodeTerminalMessage(readyMessage))).toEqual(readyMessage);
    expect(decodeTerminalMessage(encodeTerminalMessage(inputMessage))).toEqual(inputMessage);
  });

  it('reads input the page did not mark as the page speaking for itself, not a person', () => {
    expect(decodeTerminalMessage('{"type":"input","data":"\\u001b[5~"}')).toEqual({ type: 'input', data: '\x1b[5~', typed: false });
  });

  it('round-trips modes and font-size messages', () => {
    const modes: TerminalToHostMessage = {
      type: 'modes',
      applicationCursorKeys: true,
      mouseTrackingMode: 'any',
      mouseEncoding: 'SGR',
      alternateBuffer: true,
      initial: false,
    };
    expect(decodeTerminalMessage(encodeTerminalMessage(modes))).toEqual(modes);
    const fitReport: TerminalToHostMessage = {
      type: 'font-size',
      fontSizePx: 11,
      source: 'settled',
      trigger: 'init',
      cols: 120,
      rows: 30,
      lineHeight: 1.194,
      fitHeightPx: 635,
      innerHeightPx: 635,
      innerWidthPx: 411,
      gridHeightPx: 396,
      devicePixelRatio: 2.625,
      maxTextureSize: 4096,
      fitStrategy: 'computed',
      chainMs: 41,
      cellWrites: 1,
      cellWriteMs: 9,
      maxCellWriteMs: 8,
    };
    expect(decodeTerminalMessage(encodeTerminalMessage(fitReport))).toEqual(fitReport);
  });

  /**
   * The chain strategy lands in the release-build trace like the trigger, so
   * it decodes through a closed set: the three values the page sends survive,
   * and anything else becomes null rather than reaching the trace.
   *
   * Mutation that reddens this: let decodeFitChainStrategy pass any string through.
   */
  it('decodes the fit report chain strategy through a closed set', () => {
    const decodeStrategy = (fitStrategy: unknown): string | null | undefined => {
      const decoded = decodeTerminalMessage(JSON.stringify({ type: 'font-size', fontSizePx: 11, fitStrategy }));
      return decoded?.type === 'font-size' ? decoded.fitStrategy : undefined;
    };
    expect(decodeStrategy('computed')).toBe('computed');
    expect(decodeStrategy('measured')).toBe('measured');
    expect(decodeStrategy('computed-miss')).toBe('computed-miss');
    expect(decodeStrategy('user typed this')).toBeNull();
    expect(decodeStrategy('Computed')).toBeNull();
    expect(decodeStrategy(3)).toBeNull();
  });

  /**
   * Only the size is required on a fit report: the rest is diagnostic for the
   * release-build trace, and an older page's bare report must still keep the
   * host's pinch baseline in sync.
   */
  it('defaults every diagnostic fit-report field when an older page sends only the size', () => {
    expect(decodeTerminalMessage(JSON.stringify({ type: 'font-size', fontSizePx: 7 }))).toEqual({
      type: 'font-size',
      fontSizePx: 7,
      source: 'unknown',
      trigger: 'unknown',
      cols: null,
      rows: null,
      lineHeight: null,
      fitHeightPx: null,
      innerHeightPx: null,
      innerWidthPx: null,
      gridHeightPx: null,
      devicePixelRatio: null,
      maxTextureSize: null,
      fitStrategy: null,
      chainMs: null,
      cellWrites: null,
      cellWriteMs: null,
      maxCellWriteMs: null,
    });
  });

  /**
   * The trigger lands in the release-build connection trace, which must never
   * carry free text from the page, so it decodes through a CLOSED set: every
   * member round-trips unchanged and anything else becomes 'unknown', whatever
   * its type.
   *
   * Mutation that reddens this: let decodeFitTrigger pass any string through.
   */
  describe('the fit report trigger is a closed set', () => {
    const decodeTrigger = (trigger: unknown): string | undefined => {
      const decoded = decodeTerminalMessage(JSON.stringify({ type: 'font-size', fontSizePx: 11, trigger }));
      return decoded?.type === 'font-size' ? decoded.trigger : undefined;
    };

    it('round-trips every known trigger unchanged', () => {
      expect(TERMINAL_FIT_TRIGGERS.length).toBeGreaterThan(0);
      for (const trigger of TERMINAL_FIT_TRIGGERS) {
        expect(decodeTrigger(trigger), `trigger ${trigger}`).toBe(trigger);
      }
    });

    it('decodes free text from the page to unknown instead of passing it to the trace', () => {
      expect(decodeTrigger('user typed this')).toBe('unknown');
      expect(decodeTrigger('')).toBe('unknown');
      // Close to a member is still not a member.
      expect(decodeTrigger('Init')).toBe('unknown');
      expect(decodeTrigger('fit-height-x')).toBe('unknown');
    });

    it('decodes a trigger that is not a string to unknown', () => {
      expect(decodeTrigger(42)).toBe('unknown');
      expect(decodeTrigger(null)).toBe('unknown');
      expect(decodeTrigger({ nested: 'init' })).toBe('unknown');
    });
  });

  /**
   * The source is the same kind of seam as the trigger: it lands in the same
   * release-build trace, so it decodes through a closed set too. Both members
   * the page sends round-trip, and anything else is 'unknown'.
   *
   * Mutation that reddens this: let decodeFitSource pass any string through.
   */
  it('decodes the fit report source through a closed set', () => {
    const decodeSource = (fitSource: unknown): string | undefined => {
      const decoded = decodeTerminalMessage(JSON.stringify({ type: 'font-size', fontSizePx: 11, source: fitSource }));
      return decoded?.type === 'font-size' ? decoded.source : undefined;
    };

    expect(decodeSource('settled')).toBe('settled');
    expect(decodeSource('texture-cap')).toBe('texture-cap');
    expect(decodeSource('user typed this')).toBe('unknown');
    expect(decodeSource('Settled')).toBe('unknown');
    expect(decodeSource('')).toBe('unknown');
    expect(decodeSource(7)).toBe('unknown');
    expect(decodeSource(null)).toBe('unknown');
  });

  /**
   * Every numeric diagnostic is primitives only, because the same trace must
   * never carry content from the page: a field that is not a finite number
   * (a string, a boolean, an object; JSON turns Infinity into null) decodes to
   * null rather than reaching the trace as whatever it was.
   *
   * Mutation that reddens this: let finiteNumberOrNull return its argument
   * unchecked.
   */
  it('decodes a diagnostic fit-report field that is not a finite number to null', () => {
    const decoded = decodeTerminalMessage(
      JSON.stringify({
        type: 'font-size',
        fontSizePx: 11,
        cols: '120',
        rows: true,
        lineHeight: { nested: 1.2 },
        fitHeightPx: null,
        innerHeightPx: [640],
        innerWidthPx: 411,
        gridHeightPx: Infinity,
        devicePixelRatio: 'high',
        maxTextureSize: 4096,
        chainMs: '41',
        cellWrites: 2,
        cellWriteMs: { slow: true },
        maxCellWriteMs: false,
      }),
    );

    expect(decoded).toEqual({
      type: 'font-size',
      fontSizePx: 11,
      source: 'unknown',
      trigger: 'unknown',
      cols: null,
      rows: null,
      lineHeight: null,
      fitHeightPx: null,
      innerHeightPx: null,
      innerWidthPx: 411,
      gridHeightPx: null,
      devicePixelRatio: null,
      maxTextureSize: 4096,
      fitStrategy: null,
      chainMs: null,
      cellWrites: 2,
      cellWriteMs: null,
      maxCellWriteMs: null,
    });
  });

  it('round-trips the scroll-latest host message', () => {
    expect(decodeHostMessage(encodeHostMessage({ type: 'scroll-latest' }))).toEqual({ type: 'scroll-latest' });
  });

  /**
   * A page from an older build reports only the DECCKM flag. Dropping the whole
   * message over the three fields it cannot know would lose the arrow-key mode
   * as collateral, so they default instead.
   */
  it('defaults the sticky mode fields when an older page omits them', () => {
    expect(decodeTerminalMessage(JSON.stringify({ type: 'modes', applicationCursorKeys: true }))).toEqual({
      type: 'modes',
      applicationCursorKeys: true,
      mouseTrackingMode: 'none',
      mouseEncoding: 'DEFAULT',
      alternateBuffer: false,
      // Unknown reports count as a baseline: the cost is a missed mode change,
      // versus permanently latching a degraded state the other way.
      initial: true,
    });
  });

  it('round-trips a renderer report (webgl and dom)', () => {
    const webgl: TerminalToHostMessage = { type: 'renderer', renderer: 'webgl' };
    expect(decodeTerminalMessage(encodeTerminalMessage(webgl))).toEqual(webgl);
    const dom: TerminalToHostMessage = { type: 'renderer', renderer: 'dom' };
    expect(decodeTerminalMessage(encodeTerminalMessage(dom))).toEqual(dom);
  });

  it('round-trips clean-lines messages (append and reset)', () => {
    const append: TerminalToHostMessage = { type: 'clean-lines', lines: ['one', 'two'], reset: false };
    expect(decodeTerminalMessage(encodeTerminalMessage(append))).toEqual(append);
    const reset: TerminalToHostMessage = { type: 'clean-lines', lines: [], reset: true };
    expect(decodeTerminalMessage(encodeTerminalMessage(reset))).toEqual(reset);
  });

  it('round-trips the tapped message (keyboard toggle)', () => {
    const tapped: TerminalToHostMessage = { type: 'tapped' };
    expect(decodeTerminalMessage(encodeTerminalMessage(tapped))).toEqual(tapped);
  });

  /**
   * The link a tap opened crosses as the page found it. The decoder only
   * checks it is a string: the scheme is the host's https check to refuse
   * (TerminalPane), so a non-https URL still decodes and is dropped THERE,
   * which the component test pins.
   */
  it('round-trips an open-link message, whatever URL the page found', () => {
    const openLink: TerminalToHostMessage = { type: 'open-link', url: 'https://github.com/kangentic/kangentic-mobile/pull/146' };
    expect(decodeTerminalMessage(encodeTerminalMessage(openLink))).toEqual(openLink);
    expect(decodeTerminalMessage(JSON.stringify({ type: 'open-link', url: 'javascript:alert(1)' }))).toEqual({
      type: 'open-link',
      url: 'javascript:alert(1)',
    });
  });

  /**
   * A link-stats window lands in the release-build connection trace, so the
   * decoder rebuilds it from its seven counts and nothing else: a field the
   * page added (a URL, say) must not ride through into the log.
   *
   * Mutation that reddens this: return `parsedObject` cast to the message type
   * instead of rebuilding it.
   */
  it('round-trips a link-stats window as counts only', () => {
    const statsWindow: TerminalToHostMessage = {
      type: 'link-stats',
      windowMs: 10_002,
      renders: 311,
      scans: 311,
      scanMsTotal: 152.35,
      scanMsMax: 2.4,
      overlayWrites: 0,
      visible: 8,
    };
    expect(decodeTerminalMessage(encodeTerminalMessage(statsWindow))).toEqual(statsWindow);
    expect(
      decodeTerminalMessage(JSON.stringify({ ...statsWindow, url: 'https://github.com/kangentic/kangentic-mobile/pull/146' })),
    ).toEqual(statsWindow);
  });

  it('round-trips a painted report, with and without an init seq to attribute it to', () => {
    const attributed: TerminalToHostMessage = { type: 'painted', seq: 4, blank: false };
    expect(decodeTerminalMessage(encodeTerminalMessage(attributed))).toEqual(attributed);
    const unattributed: TerminalToHostMessage = { type: 'painted', seq: null, blank: true };
    expect(decodeTerminalMessage(encodeTerminalMessage(unattributed))).toEqual(unattributed);
  });

  /** A page from a build that predates the seq echo still reports; the host treats an unknown seq as current. */
  it('defaults the painted seq to null when an older page omits it', () => {
    expect(decodeTerminalMessage(JSON.stringify({ type: 'painted', blank: true }))).toEqual({
      type: 'painted',
      seq: null,
      blank: true,
    });
  });
});

describe('decodeTerminalMessage - malformed input', () => {
  it('returns null for non-JSON, non-object, and unknown-type payloads', () => {
    expect(decodeTerminalMessage('not json at all')).toBeNull();
    expect(decodeTerminalMessage('"just a string"')).toBeNull();
    expect(decodeTerminalMessage('42')).toBeNull();
    expect(decodeTerminalMessage('null')).toBeNull();
    expect(decodeTerminalMessage('[]')).toBeNull();
    expect(decodeTerminalMessage('{}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"launch-missiles"}')).toBeNull();
    // fit-dims was removed: the phone never proposes a resize anymore.
    expect(decodeTerminalMessage('{"type":"fit-dims","cols":44,"rows":22}')).toBeNull();
  });

  it('returns null for an input message with a missing or non-string data field', () => {
    expect(decodeTerminalMessage('{"type":"input"}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"input","data":7}')).toBeNull();
  });

  it('returns null for malformed modes, font-size, and renderer messages', () => {
    expect(decodeTerminalMessage('{"type":"modes","applicationCursorKeys":"yes"}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"font-size","fontSizePx":"7"}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"renderer","renderer":"vulkan"}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"renderer"}')).toBeNull();
  });

  it('returns null for malformed clean-lines messages', () => {
    expect(decodeTerminalMessage('{"type":"clean-lines","lines":["a",1],"reset":false}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"clean-lines","lines":"a","reset":false}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"clean-lines","lines":[]}')).toBeNull();
  });

  it('returns null for an open-link message with a missing or non-string url', () => {
    expect(decodeTerminalMessage('{"type":"open-link"}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"open-link","url":7}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"open-link","url":{"href":"https://example.com"}}')).toBeNull();
  });

  it('returns null for a link-stats window missing a count or carrying a non-finite one', () => {
    const counts = { windowMs: 10_000, renders: 1, scans: 1, scanMsTotal: 0.5, scanMsMax: 0.5, overlayWrites: 0, visible: 1 };
    expect(decodeTerminalMessage(JSON.stringify({ type: 'link-stats', ...counts }))).not.toBeNull();
    for (const field of Object.keys(counts)) {
      const missing: Record<string, unknown> = { type: 'link-stats', ...counts };
      delete missing[field];
      expect(decodeTerminalMessage(JSON.stringify(missing))).toBeNull();
      expect(decodeTerminalMessage(JSON.stringify({ type: 'link-stats', ...counts, [field]: '3' }))).toBeNull();
    }
    // JSON has no Infinity, so a page's Infinity arrives as null.
    expect(decodeTerminalMessage(JSON.stringify({ type: 'link-stats', ...counts, scanMsMax: Infinity }))).toBeNull();
  });

  it('returns null for a painted report whose blank flag is missing or not a boolean', () => {
    expect(decodeTerminalMessage('{"type":"painted","seq":1}')).toBeNull();
    expect(decodeTerminalMessage('{"type":"painted","seq":1,"blank":"no"}')).toBeNull();
  });
});

describe('decodeHostMessage - malformed input', () => {
  it('returns null for non-JSON and unknown-type payloads', () => {
    expect(decodeHostMessage('{nope')).toBeNull();
    expect(decodeHostMessage('{"type":"reboot"}')).toBeNull();
    // set-fit-mode was removed: there are no modes to switch anymore.
    expect(decodeHostMessage('{"type":"set-fit-mode","fitMode":"fit"}')).toBeNull();
  });

  it('returns null for an init message with wrong or missing fields', () => {
    expect(
      decodeHostMessage('{"type":"init","scrollback":"x","cols":"80","rows":null,"fontSizePx":13,"theme":{}}'),
    ).toBeNull();
    expect(
      decodeHostMessage('{"type":"init","scrollback":"x","cols":80,"rows":null,"fontSizePx":13,"theme":{"a":1}}'),
    ).toBeNull();
    expect(
      decodeHostMessage('{"type":"init","scrollback":"x","cols":80,"rows":null,"fontSizePx":13,"theme":[]}'),
    ).toBeNull();
    expect(decodeHostMessage('{"type":"init","scrollback":"x","fontSizePx":13,"theme":{}}')).toBeNull();
    // No seq: the page could not attribute its painted report to this init.
    expect(
      decodeHostMessage(
        '{"type":"init","scrollback":"x","cols":80,"rows":null,"fontSizePx":13,"theme":{},"cleanFeed":false}',
      ),
    ).toBeNull();
  });

  it('returns null for write, set-font-size, and resize messages with wrong field types', () => {
    expect(decodeHostMessage('{"type":"write","data":123}')).toBeNull();
    expect(decodeHostMessage('{"type":"write"}')).toBeNull();
    expect(decodeHostMessage('{"type":"clean-write","data":123}')).toBeNull();
    expect(decodeHostMessage('{"type":"set-font-size","fontSizePx":"12"}')).toBeNull();
    expect(decodeHostMessage('{"type":"resize","cols":48}')).toBeNull();
  });
});
