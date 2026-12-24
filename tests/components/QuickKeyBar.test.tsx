import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ArrowBigUp, ArrowBigUpDash, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Move, Paperclip, type LucideIcon } from 'lucide-react-native';
import { ThemeProvider, darkTerminalTheme } from '@/components';
import { QuickKeyBar } from '@/components/terminal/QuickKeyBar';
import { useActivityStore } from '@/state/activityStore';
import { useAttachmentStore } from '@/state/attachmentStore';
import { useBoardStore } from '@/state/boardStore';
import { selectQuestionRound, useQuestionRoundStore } from '@/state/questionRoundStore';
import { selectShiftState, useTerminalUiStore } from '@/state/terminalUiStore';
import { getLucideGlyph } from '../helpers/lucideGlyphs';

jest.mock('@/connection/actions', () => ({
  writeTerminal: jest.fn().mockResolvedValue(undefined),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
}));

const mockRetryFailedPastes = jest.fn();
jest.mock('@/connection/attachmentActions', () => ({
  retryFailedPastes: (sessionId: string) => mockRetryFailedPastes(sessionId),
}));

/**
 * The whole bar. Seven keys in each of two layers, chosen so every common
 * terminal interaction completes WITHOUT raising the keyboard: navigate a
 * numbered prompt or recall history with the arrows, commit with Enter, back
 * out with Esc, interrupt a running agent with Ctrl+C, and cycle Claude Code's
 * mode with Shift then Tab.
 *
 * Enter is here despite the soft keyboard having a Return key, because the
 * arrow flows are navigate-then-commit and arrows without Enter would strand
 * the user at a choice they cannot take.
 *
 * Task #169 added left and right (decision E2) as a LAYER: the arrows key
 * swaps the first four keys for the four arrows in place, so both layers are
 * seven keys and the arrows key, Enter and Ctrl+C never move. It added Shift
 * (decision F2) as a phone keyboard's Shift: a tap lights it for the next Tab
 * or arrow, a double tap locks it, a tap on a locked Shift or a slow second
 * tap turns it off, and Esc, Enter and Ctrl+C send plain bytes and release a
 * one-shot Shift. The paperclip leads the default layer (task #172): live
 * where the desktop takes files, dimmed and inert where it does not.
 *
 * Shift's double tap is decided by time, so those tests pin `Date.now`.
 */
const DEFAULT_LAYER_IDS = [
  'quick-key-attach',
  'quick-key-esc',
  'quick-key-tab',
  'quick-key-shift',
  'quick-key-arrows',
  'quick-key-enter',
  'quick-key-ctrl-c',
];
const ARROWS_LAYER_IDS = [
  'quick-key-left',
  'quick-key-up',
  'quick-key-down',
  'quick-key-right',
  'quick-key-arrows',
  'quick-key-enter',
  'quick-key-ctrl-c',
];

const DEFAULT_LAYER_SEQUENCES: { testID: string; sequence: string }[] = [
  { testID: 'quick-key-esc', sequence: '\x1b' },
  { testID: 'quick-key-tab', sequence: '\t' },
  { testID: 'quick-key-enter', sequence: '\r' },
  { testID: 'quick-key-ctrl-c', sequence: '\x03' },
];

// In application-cursor mode (DECCKM) the arrows switch from CSI to SS3.
const ARROW_SEQUENCES: { testID: string; csi: string; ss3: string; shifted: string; glyph: LucideIcon }[] = [
  { testID: 'quick-key-left', csi: '\x1b[D', ss3: '\x1bOD', shifted: '\x1b[1;2D', glyph: ArrowLeft },
  { testID: 'quick-key-up', csi: '\x1b[A', ss3: '\x1bOA', shifted: '\x1b[1;2A', glyph: ArrowUp },
  { testID: 'quick-key-down', csi: '\x1b[B', ss3: '\x1bOB', shifted: '\x1b[1;2B', glyph: ArrowDown },
  { testID: 'quick-key-right', csi: '\x1b[C', ss3: '\x1bOC', shifted: '\x1b[1;2C', glyph: ArrowRight },
];

const SESSION_ID = 'sess-1';
const colors = darkTerminalTheme.colors;

function writeTerminalMock(): jest.Mock {
  return jest.requireMock<{ writeTerminal: jest.Mock }>('@/connection/actions').writeTerminal;
}

async function renderBar(): Promise<void> {
  await render(
    <ThemeProvider>
      <QuickKeyBar sessionId={SESSION_ID} />
    </ThemeProvider>,
  );
}

function renderedKeyIds(): string[] {
  return screen.getAllByTestId(/^quick-key-/).map((node) => String(node.props.testID));
}

function keyStyle(testID: string): ViewStyle {
  return StyleSheet.flatten(screen.getByTestId(testID).props.style as StyleProp<ViewStyle>) as ViewStyle;
}

function shiftState(): string {
  return selectShiftState(useTerminalUiStore.getState(), SESSION_ID);
}

/** Taps Shift at a pinned clock time, so a double tap is decided by the numbers the test names. */
async function tapShiftAt(nowMs: number): Promise<void> {
  jest.spyOn(Date, 'now').mockReturnValue(nowMs);
  await fireEvent.press(screen.getByTestId('quick-key-shift'));
}

// Top level, not inside a describe: the Date.now spies must never outlive a test.
afterEach(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  jest.clearAllMocks();
  // Every map: the store is module-level, and an arrows layer or a Shift left
  // on by one test would hide or change keys in the next.
  useTerminalUiStore.setState({
    applicationCursorModeBySessionId: {},
    stickyModesBySessionId: {},
    requestedModeBySessionId: {},
    focusKeyboardRequestBySessionId: {},
    paintedSessionIds: {},
    shiftBySessionId: {},
    arrowsShownSessionIds: {},
  });
});

/** Task #194: a key sent into a waiting question takes it over from Chat, which can no longer know what the dialog holds. */
describe('QuickKeyBar with a question waiting', () => {
  const PROMPT_ID = `${SESSION_ID}:tool-1`;

  function handedToTerminal(): boolean {
    return selectQuestionRound(useQuestionRoundStore.getState(), PROMPT_ID).handedToTerminal;
  }

  beforeEach(() => {
    useQuestionRoundStore.getState().reset();
    useActivityStore.getState().registerSession(SESSION_ID, 'task-1', 'project-1');
    useActivityStore.getState().applyActivityEvent({
      kind: 'activity',
      sessionId: SESSION_ID,
      taskId: 'task-1',
      payload: { type: 'permission', promptId: PROMPT_ID, pending: true },
    });
  });

  afterEach(() => {
    useActivityStore.getState().reset();
  });

  it('takes it over on a key that is sent, and not on one that only changes the bar', async () => {
    await renderBar();
    await fireEvent.press(screen.getByTestId('quick-key-shift'));
    await fireEvent.press(screen.getByTestId('quick-key-arrows'));
    expect(handedToTerminal()).toBe(false);
    await fireEvent.press(screen.getByTestId('quick-key-down'));
    expect(handedToTerminal()).toBe(true);
  });
});

describe('QuickKeyBar layers', () => {
  it('shows the seven default keys, in order, on a fresh session', async () => {
    await renderBar();

    expect(renderedKeyIds()).toEqual(DEFAULT_LAYER_IDS);
  });

  it('swaps the first four keys for the arrows in place, and back, with the arrows key, Enter and Ctrl+C unmoved', async () => {
    await renderBar();

    await fireEvent.press(screen.getByTestId('quick-key-arrows'));
    expect(renderedKeyIds()).toEqual(ARROWS_LAYER_IDS);
    // Seven keys in both, and the last three share their slots.
    expect(ARROWS_LAYER_IDS).toHaveLength(DEFAULT_LAYER_IDS.length);
    expect(ARROWS_LAYER_IDS.slice(4)).toEqual(DEFAULT_LAYER_IDS.slice(4));

    await fireEvent.press(screen.getByTestId('quick-key-arrows'));
    expect(renderedKeyIds()).toEqual(DEFAULT_LAYER_IDS);
  });

  it.each(ARROW_SEQUENCES)('draws $testID as its lucide arrow, so all four arrows are one matched set', async ({ testID, glyph }) => {
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    await renderBar();

    const arrowGlyph = getLucideGlyph(screen.getByTestId(testID), glyph);
    expect(arrowGlyph.props.stroke).toBe(colors.textPrimary);
  });

  it('keeps the arrows layer per session', async () => {
    useTerminalUiStore.getState().toggleArrows('other-session');
    await renderBar();

    expect(renderedKeyIds()).toEqual(DEFAULT_LAYER_IDS);
  });

  it('labels the arrows key for what a tap does, and marks it selected and lit while the arrows show', async () => {
    await renderBar();

    const arrowsKey = screen.getByTestId('quick-key-arrows');
    expect(arrowsKey.props.accessibilityLabel).toBe('Show arrow keys');
    expect(arrowsKey.props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));
    expect(keyStyle('quick-key-arrows').backgroundColor).toBe(colors.surfaceRaised);
    expect(getLucideGlyph(arrowsKey, Move).props.stroke).toBe(colors.textPrimary);

    await fireEvent.press(arrowsKey);

    const litArrowsKey = screen.getByTestId('quick-key-arrows');
    expect(litArrowsKey.props.accessibilityLabel).toBe('Show all keys');
    expect(litArrowsKey.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(keyStyle('quick-key-arrows').backgroundColor).toBe(colors.accentSubtle);
    expect(getLucideGlyph(litArrowsKey, Move).props.stroke).toBe(colors.accent);
  });

  it('neither the arrows key nor Shift writes anything to the terminal', async () => {
    await renderBar();

    await fireEvent.press(screen.getByTestId('quick-key-shift'));
    await fireEvent.press(screen.getByTestId('quick-key-arrows'));

    expect(writeTerminalMock()).not.toHaveBeenCalled();
  });
});

describe('QuickKeyBar bytes', () => {
  it.each(DEFAULT_LAYER_SEQUENCES)('writes $testID as its plain byte sequence', async ({ testID, sequence }) => {
    await renderBar();

    await fireEvent.press(screen.getByTestId(testID));
    expect(writeTerminalMock()).toHaveBeenCalledTimes(1);
    expect(writeTerminalMock()).toHaveBeenCalledWith(SESSION_ID, sequence);
  });

  it.each(ARROW_SEQUENCES)('writes $testID as CSI in normal cursor mode', async ({ testID, csi }) => {
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    await renderBar();

    await fireEvent.press(screen.getByTestId(testID));
    expect(writeTerminalMock()).toHaveBeenCalledTimes(1);
    expect(writeTerminalMock()).toHaveBeenCalledWith(SESSION_ID, csi);
  });

  it.each(ARROW_SEQUENCES)('writes $testID as SS3 when the session is in application cursor mode', async ({ testID, ss3 }) => {
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    useTerminalUiStore.getState().setApplicationCursorMode(SESSION_ID, true);
    await renderBar();

    await fireEvent.press(screen.getByTestId(testID));
    expect(writeTerminalMock()).toHaveBeenCalledWith(SESSION_ID, ss3);
  });

  it('keys DECCKM by session id: a different session stays in CSI mode', async () => {
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    useTerminalUiStore.getState().setApplicationCursorMode('other-session', true);
    await renderBar();

    await fireEvent.press(screen.getByTestId('quick-key-up'));
    expect(writeTerminalMock()).toHaveBeenCalledWith(SESSION_ID, '\x1b[A');
  });
});

describe('QuickKeyBar Shift', () => {
  it('a tap applies Shift to the next Tab only: back-tab, then a plain Tab', async () => {
    await renderBar();

    await tapShiftAt(1_000);
    expect(shiftState()).toBe('once');
    await fireEvent.press(screen.getByTestId('quick-key-tab'));
    await fireEvent.press(screen.getByTestId('quick-key-tab'));

    expect(writeTerminalMock().mock.calls).toEqual([
      [SESSION_ID, '\x1b[Z'],
      [SESSION_ID, '\t'],
    ]);
    expect(shiftState()).toBe('off');
  });

  it.each([
    ['quick-key-esc', '\x1b'],
    ['quick-key-enter', '\r'],
    ['quick-key-ctrl-c', '\x03'],
  ])('%s sends its plain bytes under a one-shot Shift and releases it unused', async (testID, sequence) => {
    await renderBar();

    await tapShiftAt(1_000);
    await fireEvent.press(screen.getByTestId(testID));
    await fireEvent.press(screen.getByTestId('quick-key-tab'));

    expect(writeTerminalMock().mock.calls).toEqual([
      [SESSION_ID, sequence],
      [SESSION_ID, '\t'],
    ]);
  });

  it('a double tap locks Shift: every Tab is back-tab until Shift is tapped off', async () => {
    await renderBar();

    await tapShiftAt(1_000);
    await tapShiftAt(1_200);
    expect(shiftState()).toBe('locked');
    await fireEvent.press(screen.getByTestId('quick-key-tab'));
    await fireEvent.press(screen.getByTestId('quick-key-tab'));
    // Esc, Enter and Ctrl+C leave a locked Shift on.
    await fireEvent.press(screen.getByTestId('quick-key-esc'));
    expect(shiftState()).toBe('locked');

    await tapShiftAt(5_000);
    await fireEvent.press(screen.getByTestId('quick-key-tab'));

    expect(writeTerminalMock().mock.calls).toEqual([
      [SESSION_ID, '\x1b[Z'],
      [SESSION_ID, '\x1b[Z'],
      [SESSION_ID, '\x1b'],
      [SESSION_ID, '\t'],
    ]);
    expect(shiftState()).toBe('off');
  });

  it('a quick pair from off locks Shift even right after a lock-then-unlock sequence of quick taps', async () => {
    await renderBar();

    await tapShiftAt(1_000);
    await tapShiftAt(1_200);
    expect(shiftState()).toBe('locked');
    await tapShiftAt(1_400);
    expect(shiftState()).toBe('off');
    // The 1_500 tap lands inside 1_400's window, which an off Shift ignores.
    // It must still open its own window, so 1_600 is the second tap of a pair.
    await tapShiftAt(1_500);
    expect(shiftState()).toBe('once');
    await tapShiftAt(1_600);
    expect(shiftState()).toBe('locked');

    await fireEvent.press(screen.getByTestId('quick-key-tab'));
    expect(writeTerminalMock().mock.calls).toEqual([[SESSION_ID, '\x1b[Z']]);
    expect(shiftState()).toBe('locked');
  });

  it.each([
    ['quick-key-esc', '\x1b'],
    ['quick-key-enter', '\r'],
    ['quick-key-ctrl-c', '\x03'],
  ])('%s sends its plain bytes under a locked Shift and leaves it locked', async (testID, sequence) => {
    await renderBar();

    await tapShiftAt(1_000);
    await tapShiftAt(1_200);
    await fireEvent.press(screen.getByTestId(testID));
    expect(shiftState()).toBe('locked');
    await fireEvent.press(screen.getByTestId('quick-key-tab'));

    expect(writeTerminalMock().mock.calls).toEqual([
      [SESSION_ID, sequence],
      [SESSION_ID, '\x1b[Z'],
    ]);
    expect(shiftState()).toBe('locked');
  });

  it('keeps Shift and the arrows layer across an unmount and remount, as a lens switch does', async () => {
    const { unmount } = await render(
      <ThemeProvider>
        <QuickKeyBar sessionId={SESSION_ID} />
      </ThemeProvider>,
    );
    await tapShiftAt(1_000);
    await fireEvent.press(screen.getByTestId('quick-key-arrows'));
    await unmount();

    await renderBar();

    expect(screen.getByTestId('quick-key-left')).toBeTruthy();
    expect(screen.getByTestId('quick-key-arrows').props.accessibilityLabel).toBe('Show all keys');
    expect(shiftState()).toBe('once');
    await fireEvent.press(screen.getByTestId('quick-key-left'));
    expect(writeTerminalMock().mock.calls).toEqual([[SESSION_ID, '\x1b[1;2D']]);
  });

  it('a slow second tap turns a one-shot Shift off rather than locking it', async () => {
    await renderBar();

    await tapShiftAt(1_000);
    await tapShiftAt(2_000);

    expect(shiftState()).toBe('off');
  });

  it('survives the layer swap: Shift, the arrows key, then an arrow sends the shifted arrow, whatever DECCKM says', async () => {
    useTerminalUiStore.getState().setApplicationCursorMode(SESSION_ID, true);
    await renderBar();

    await tapShiftAt(1_000);
    await fireEvent.press(screen.getByTestId('quick-key-arrows'));
    expect(shiftState()).toBe('once');
    await fireEvent.press(screen.getByTestId('quick-key-left'));
    await fireEvent.press(screen.getByTestId('quick-key-left'));

    expect(writeTerminalMock().mock.calls).toEqual([
      [SESSION_ID, '\x1b[1;2D'],
      [SESSION_ID, '\x1bOD'],
    ]);
  });

  it.each(ARROW_SEQUENCES)('a locked Shift sends $testID in the modifier form, and stays locked', async ({ testID, shifted }) => {
    // Locked on the default layer and carried into the arrows layer, where the
    // Shift key itself is not drawn.
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: false });
    useTerminalUiStore.getState().pressShift(SESSION_ID, { doubleTap: true });
    useTerminalUiStore.getState().toggleArrows(SESSION_ID);
    await renderBar();

    await fireEvent.press(screen.getByTestId(testID));
    await fireEvent.press(screen.getByTestId(testID));

    expect(writeTerminalMock().mock.calls).toEqual([
      [SESSION_ID, shifted],
      [SESSION_ID, shifted],
    ]);
    expect(shiftState()).toBe('locked');
  });

  it('spends a one-shot Shift on one Tab even when a second Tab lands before the bar re-renders', async () => {
    await renderBar();
    await tapShiftAt(1_000);
    // fireEvent.press lets React re-render between two presses. The host View's
    // onClick (Pressable's accessibility activation) calls onPress synchronously,
    // so both taps run the handler from the render that still showed Shift on.
    const tapTab = screen.getByTestId('quick-key-tab').props.onClick as (event: { nativeEvent: object }) => void;
    await act(async () => {
      tapTab({ nativeEvent: {} });
      tapTab({ nativeEvent: {} });
    });

    expect(writeTerminalMock().mock.calls).toEqual([
      [SESSION_ID, '\x1b[Z'],
      [SESSION_ID, '\t'],
    ]);
    expect(shiftState()).toBe('off');
  });

  // Android's double-tap timeout, 300 ms, inclusive.
  it.each([
    [300, 'locked'],
    [301, 'off'],
  ])('a second Shift tap %i ms after the first leaves Shift %s', async (gapMs, expected) => {
    await renderBar();

    await tapShiftAt(1_000);
    await tapShiftAt(1_000 + gapMs);

    expect(shiftState()).toBe(expected);
  });

  it('draws off as an outline arrow on the plain key, unselected', async () => {
    await renderBar();

    const shiftKey = screen.getByTestId('quick-key-shift');
    expect(shiftKey.props.accessibilityLabel).toBe('Shift for the next key');
    expect(shiftKey.props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));
    expect(keyStyle('quick-key-shift').backgroundColor).toBe(colors.surfaceRaised);
    const glyph = getLucideGlyph(shiftKey, ArrowBigUp);
    expect(glyph.props.stroke).toBe(colors.textPrimary);
    // Outline: lucide's own `fill="none"` survives, so Icon never clears it.
    expect(glyph.props.fill).toBe('none');
  });

  it('draws once lit: the accent wash and an accent outline arrow, selected', async () => {
    await renderBar();

    await tapShiftAt(1_000);

    const shiftKey = screen.getByTestId('quick-key-shift');
    expect(shiftKey.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(keyStyle('quick-key-shift').backgroundColor).toBe(colors.accentSubtle);
    const glyph = getLucideGlyph(shiftKey, ArrowBigUp);
    expect(glyph.props.stroke).toBe(colors.accent);
    expect(glyph.props.fill).toBe('none');
  });

  it('draws locked as the filled caps-lock arrow, selected and announced as locked', async () => {
    await renderBar();

    await tapShiftAt(1_000);
    await tapShiftAt(1_200);

    const shiftKey = screen.getByTestId('quick-key-shift');
    expect(shiftKey.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(shiftKey.props.accessibilityValue).toEqual({ text: 'Locked on' });
    expect(keyStyle('quick-key-shift').backgroundColor).toBe(colors.accentSubtle);
    const glyph = getLucideGlyph(shiftKey, ArrowBigUpDash);
    expect(glyph.props.stroke).toBe(colors.accent);
    expect(glyph.props.fill).toBe(colors.accent);
  });
});

describe('QuickKeyBar attach slot', () => {
  it('is a dimmed, disabled paperclip that writes nothing when tapped, where the desktop takes no files', async () => {
    await renderBar();

    const attachKey = screen.getByTestId('quick-key-attach');
    expect(attachKey.props.accessibilityLabel).toBe('Attach a file, unavailable');
    expect(attachKey.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(keyStyle('quick-key-attach').opacity).toBe(0.4);
    expect(getLucideGlyph(attachKey, Paperclip)).toBeTruthy();

    await fireEvent.press(attachKey);

    expect(writeTerminalMock()).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(renderedKeyIds()).toEqual(DEFAULT_LAYER_IDS);
  });

  /**
   * Task #172 (design 1 and 4): live where the desktop takes files. It opens
   * the source sheet for a paste into this session, spins while a file is on
   * its way (and nothing else in the row moves), and after a file did not
   * reach the agent it tries again.
   */
  describe('where the desktop takes files', () => {
    async function renderLiveBar(): Promise<void> {
      await render(
        <ThemeProvider>
          <QuickKeyBar sessionId={SESSION_ID} attach={{ projectId: 'project-1', available: true }} />
        </ThemeProvider>,
      );
    }

    function pickPaste(): string {
      const [localId] = useAttachmentStore.getState().addPicked(SESSION_ID, 'project-1', 'paste', [
        { uri: 'file:///cache/a.jpg', name: 'a.jpg', mediaType: 'image/jpeg', sizeBytes: 100, origin: 'photo', source: 'photos', thumbUri: null },
      ]);
      return localId;
    }

    beforeEach(() => {
      useAttachmentStore.getState().reset();
    });

    afterEach(async () => {
      await act(() => {
        useAttachmentStore.getState().reset();
      });
    });

    it('opens the source sheet for a paste into this session', async () => {
      await renderLiveBar();

      const attachKey = screen.getByTestId('quick-key-attach');
      expect(keyStyle('quick-key-attach').opacity).toBe(1);
      await fireEvent.press(attachKey);
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/attach-source',
        params: { draftKey: SESSION_ID, projectId: 'project-1', delivery: 'paste' },
      });
      expect(writeTerminalMock()).not.toHaveBeenCalled();
    });

    it('spins in place while a file is on its way, keeping seven keys', async () => {
      pickPaste();
      await renderLiveBar();

      const attachKey = screen.getByTestId('quick-key-attach');
      expect(screen.getByTestId('attach-key-spinner')).toBeTruthy();
      expect(attachKey.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true, busy: true }));
      expect(renderedKeyIds()).toEqual(DEFAULT_LAYER_IDS);
      await fireEvent.press(attachKey);
      expect(mockPush).not.toHaveBeenCalled();
    });

    // Seen on the emulator (2026-12-01): after a paste the idle key still read
    // "Attach a file, busy". Android composes the description from the view's
    // accessibility state, and a branch that passed none left the sending
    // branch's busy on the same native view. So the idle key states both.
    it('clears busy when the file has gone, so the idle key is not announced as busy', async () => {
      const localId = pickPaste();
      await renderLiveBar();
      expect(screen.getByTestId('quick-key-attach').props.accessibilityState).toEqual(expect.objectContaining({ busy: true }));

      await act(() => {
        useAttachmentStore.getState().remove(localId);
      });

      const attachKey = screen.getByTestId('quick-key-attach');
      expect(attachKey.props.accessibilityLabel).toBe('Attach a file');
      expect(attachKey.props.accessibilityState).toEqual({ disabled: false, busy: false });
    });

    it('tries the file again after it did not reach the agent, rather than picking another', async () => {
      const localId = pickPaste();
      useAttachmentStore.getState().update(localId, { status: 'failed', failure: 'Upload failed', uploadId: 'upload-1', finished: true });
      await renderLiveBar();

      const attachKey = screen.getByTestId('quick-key-attach');
      expect(screen.queryByTestId('attach-key-spinner')).toBeNull();
      expect(attachKey.props.accessibilityLabel).toBe('Send the file again');
      await fireEvent.press(attachKey);
      expect(mockRetryFailedPastes).toHaveBeenCalledWith(SESSION_ID);
      expect(mockPush).not.toHaveBeenCalled();
    });
  });
});

/**
 * Protocol 0.33.0: a phone the desktop narrowed away from `interactive-terminal`
 * keeps every key in place, dimmed and inert (design A). The paperclip keeps its
 * own rule, because a file reaches the agent through `upload-attachment`.
 */
describe('QuickKeyBar without interactive-terminal', () => {
  const NARROWED_KEY_IDS = ['quick-key-esc', 'quick-key-tab', 'quick-key-shift', 'quick-key-arrows', 'quick-key-enter', 'quick-key-ctrl-c'];

  beforeEach(async () => {
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: ['read-board', 'read-stream', 'upload-attachment'] });
    });
  });

  afterEach(async () => {
    await act(async () => {
      useBoardStore.setState({ grantedCapabilities: undefined, refusedCapabilities: new Set() });
    });
  });

  it.each(NARROWED_KEY_IDS)('dims %s, marks it disabled and sends nothing on a press', async (testID) => {
    await renderBar();

    const key = screen.getByTestId(testID);
    expect(key.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(keyStyle(testID).opacity).toBe(0.4);
    await fireEvent.press(key);
    expect(writeTerminalMock()).not.toHaveBeenCalled();
  });

  it('leaves Shift unlit and the arrows layer unopened after a press', async () => {
    await renderBar();

    await fireEvent.press(screen.getByTestId('quick-key-shift'));
    await fireEvent.press(screen.getByTestId('quick-key-arrows'));

    expect(shiftState()).toBe('off');
    expect(renderedKeyIds()).toEqual(DEFAULT_LAYER_IDS);
  });

  it('keeps the paperclip on its own rule: live where the desktop takes files', async () => {
    await render(
      <ThemeProvider>
        <QuickKeyBar sessionId={SESSION_ID} attach={{ projectId: 'project-1', available: true }} />
      </ThemeProvider>,
    );

    expect(keyStyle('quick-key-attach').opacity).toBe(1);
    await fireEvent.press(screen.getByTestId('quick-key-attach'));
    expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/attach-source' }));
  });

  it('keeps the paperclip dimmed on its own rule where the desktop takes no files, with the keys unchanged', async () => {
    await renderBar();

    expect(screen.getByTestId('quick-key-attach').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(keyStyle('quick-key-attach').opacity).toBe(0.4);
  });
});
