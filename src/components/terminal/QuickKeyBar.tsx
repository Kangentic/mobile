import React, { useRef } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { Icon, MonoText, Row, Text, useTheme } from '@/components';
import type { IconName } from '@/components/Icon';
import { StatusSpinner } from '@/components/StatusSpinner';
import { quickKeySequence, quickKeyTakesShift, type QuickKeyInput } from '@/terminal/keySequences';
import { selectTerminalAttachState, useAttachmentStore, type TerminalAttachState } from '@/state/attachmentStore';
import { useGranted } from '@/state/boardStore';
import { selectArrowsShown, selectShiftState, useTerminalUiStore, type ShiftState } from '@/state/terminalUiStore';
import { writeTerminal } from '@/connection/actions';
import { retryFailedPastes } from '@/connection/attachmentActions';
import { noteTypedInTerminal } from '@/connection/questionActions';
import { NO_SESSION_ATTACH, sessionDraftKey, type SessionAttach } from '@/attachments/attachmentTargets';

export interface QuickKeyBarProps {
  sessionId: string;
  /** Unavailable (or omitted), the paperclip stays, dimmed and inert, so the row keeps seven slots. */
  attach?: SessionAttach;
}

/** What the paperclip key does on a press. */
type AttachKeyAction = 'none' | 'open-sheet' | 'retry';

/** Everything the paperclip key shows in one of its states, so the key is one element whatever it shows. */
interface AttachKeyFace {
  label: string;
  disabled: boolean;
  busy: boolean;
  dimmed: boolean;
  spinner: boolean;
  action: AttachKeyAction;
}

/**
 * The paperclip key's face for a state: dimmed and inert on a desktop that
 * takes no files, a spinner while a file travels, "Send the file again" after
 * one did not reach the agent, and the source sheet otherwise.
 */
function attachKeyFace(live: boolean, attachState: TerminalAttachState): AttachKeyFace {
  if (!live) {
    return { label: 'Attach a file, unavailable', disabled: true, busy: false, dimmed: true, spinner: false, action: 'none' };
  }
  if (attachState === 'sending') {
    return { label: 'Sending a file to the agent', disabled: true, busy: true, dimmed: false, spinner: true, action: 'none' };
  }
  if (attachState === 'failed') {
    return { label: 'Send the file again', disabled: false, busy: false, dimmed: false, spinner: false, action: 'retry' };
  }
  return { label: 'Attach a file', disabled: false, busy: false, dimmed: false, spinner: false, action: 'open-sheet' };
}

/** A key that changes the bar itself and sends nothing. */
type ControlKeyId = 'attach' | 'shift' | 'arrows';
/** A key that writes bytes to the PTY; its testID is `quick-key-<id>`. */
type SendKeyId = 'esc' | 'tab' | 'left' | 'up' | 'down' | 'right' | 'enter' | 'ctrl-c';
type QuickKeyId = ControlKeyId | SendKeyId;

interface SendKey {
  input: QuickKeyInput;
  /**
   * What the key shows: a text label, or a glyph. The arrows are glyphs: as
   * text, ← and → sat about 2 dp lower than ↑ and ↓ in the mono font
   * (measured on a release build, task #171), so the four did not read as a
   * set, and the design's fallback was lucide arrows for all four.
   */
  face: { kind: 'label'; text: string } | { kind: 'icon'; name: IconName };
  accessibilityLabel: string;
  /** Danger treatment (the interrupt). */
  danger?: boolean;
}

const SEND_KEYS: Record<SendKeyId, SendKey> = {
  esc: { input: 'escape', face: { kind: 'label', text: 'Esc' }, accessibilityLabel: 'Escape' },
  tab: { input: 'tab', face: { kind: 'label', text: 'Tab' }, accessibilityLabel: 'Tab' },
  left: { input: 'left', face: { kind: 'icon', name: 'arrow-left' }, accessibilityLabel: 'Arrow left' },
  up: { input: 'up', face: { kind: 'icon', name: 'arrow-up' }, accessibilityLabel: 'Arrow up' },
  down: { input: 'down', face: { kind: 'icon', name: 'arrow-down' }, accessibilityLabel: 'Arrow down' },
  right: { input: 'right', face: { kind: 'icon', name: 'arrow-right' }, accessibilityLabel: 'Arrow right' },
  enter: { input: 'enter', face: { kind: 'label', text: 'Enter' }, accessibilityLabel: 'Enter' },
  'ctrl-c': {
    input: 'ctrl-c',
    face: { kind: 'label', text: 'Ctrl+C' },
    accessibilityLabel: 'Interrupt the running agent (Ctrl+C)',
    danger: true,
  },
};

/**
 * The two layers, seven keys each. The arrows key swaps the first four keys
 * for the four arrows IN PLACE (task #169, decision E2): the arrows key itself,
 * Enter and Ctrl+C hold the same slots in both, so nothing a thumb is aimed at
 * moves, and pick-then-confirm stays one row.
 */
const DEFAULT_LAYER: readonly QuickKeyId[] = ['attach', 'esc', 'tab', 'shift', 'arrows', 'enter', 'ctrl-c'];
const ARROWS_LAYER: readonly QuickKeyId[] = ['left', 'up', 'down', 'right', 'arrows', 'enter', 'ctrl-c'];

/**
 * Two taps on Shift this close together lock it. Android's own double-tap
 * timeout (ViewConfiguration.getDoubleTapTimeout, 300 ms); read, not tuned.
 */
const SHIFT_DOUBLE_TAP_MS = 300;

const KEY_LABEL_FONT_SIZE = 13;
const KEY_ICON_SIZE = 20;

/**
 * The terminal quick-key row: the control keys a phone keyboard cannot type,
 * each writing its raw byte sequence to the desktop PTY. All keys share one
 * flex-distributed row so everything usable is always visible, with no
 * scrolling. The selection rule is what the FLOW needs, not which keys the
 * keyboard happens to lack: this bar exists so the common terminal
 * interactions complete without ever raising the keyboard, since terminal
 * mode does not raise it until you tap the terminal.
 *
 * That is why Enter is here even though the soft keyboard has a Return key.
 * The arrow flows are navigate-then-commit - move the selection in one of the
 * agent's numbered prompts and confirm, or recall a previous command and run
 * it - so arrows without Enter would leave the user at a choice they cannot
 * take, having to raise the keyboard anyway.
 *
 * Left and right were once left out (they edit inside an input line, and
 * eight keys would have left 40 dp each on a 360 dp phone, under the 44 pt
 * minimum). Task #169 reversed that (decision E2, 2026-11-30): agents draw
 * menus that move sideways, so the arrows key swaps the first four keys for
 * all four arrows in place, and both layers keep seven keys at about 45.7 dp
 * each on a 360 dp phone. The swap is instant, with no animation: it is a
 * frequent action (motion-conventions.md).
 *
 * Shift (decision F2, the same day) is a sticky modifier for the NEXT key, as
 * TeamViewer's and Termux's are: Shift then Tab is back-tab, which Claude
 * Code's own prompt names as its mode switch. A tap lights it for one key
 * (`once`); a double tap holds it on (`locked`), as a phone keyboard's Shift
 * does, so each further mode is one Tab; a tap on a held Shift, or a slow
 * second tap, turns it off. It changes Tab and the arrows only; Esc, Enter and
 * Ctrl+C send their plain bytes and release a one-shot Shift unused. It
 * survives the layer swap, so Shift, the arrows key, then an arrow sends a
 * shifted arrow.
 *
 * Ctrl+C is still a HARDCODED combo rather than a sticky Ctrl modifier, and
 * Shift does not change that. Shift works as a sticky key because everything
 * it modifies is on this bar; a sticky Ctrl would need the keyboard raised to
 * press the letter, the wrong cost for the interrupt of a running agent, which
 * has to be one tap. TeamViewer makes the same exception for Ctrl+Alt+Del. It
 * is labelled literally rather than "Stop", because "Stop" hid what it sends
 * (the interrupt character, SIGINT), and it is marked by a danger TINT rather
 * than extra width - colour makes it findable without stealing size from its
 * neighbours.
 *
 * The paperclip leads the default layer (task #172, design 1 and 4). It opens
 * the source sheet, and the desktop pastes each picked file's path into the
 * agent's input as a desktop drop does, with no Enter. No preview: while a
 * file travels the key shows a spinner and nothing else in the footer moves.
 * After a file did not reach the agent the footer's notice line says so and
 * the paperclip tries again. On a desktop that takes no files it stays,
 * dimmed and inert, so the row keeps its seven slots.
 *
 * Arrows respect the session's DECCKM state (reported by the xterm pane), so
 * full-screen programs in application cursor mode get SS3 instead of CSI; a
 * shifted arrow takes xterm's modifier form in either mode. Failures are
 * dropped silently (the connection banner is the surface for that state).
 */
export function QuickKeyBar({ sessionId, attach = NO_SESSION_ATTACH }: QuickKeyBarProps): React.JSX.Element {
  const theme = useTheme();
  const router = useRouter();
  const attachState = useAttachmentStore((state) => selectTerminalAttachState(state, sessionDraftKey(sessionId)));
  const applicationCursorMode = useTerminalUiStore(
    (state) => state.applicationCursorModeBySessionId[sessionId] ?? false,
  );
  const shift = useTerminalUiStore((state) => selectShiftState(state, sessionId));
  const arrowsShown = useTerminalUiStore((state) => selectArrowsShown(state, sessionId));
  // A phone the desktop narrowed (protocol 0.33.0) keeps the keys in place,
  // dimmed and inert, so it still shows what the terminal can do. The
  // paperclip keeps its own rule: a file is pasted by `upload-attachment`.
  const keysLive = useGranted('interactive-terminal');
  const lastShiftPressAtRef = useRef<number | null>(null);

  const sendKey = (input: QuickKeyInput): void => {
    // Read and spend Shift from the store at press time, never from this
    // render: two taps can land before a re-render.
    const store = useTerminalUiStore.getState();
    let shifted = false;
    if (quickKeyTakesShift(input)) {
      shifted = store.takeShift(sessionId);
    } else {
      store.releaseShiftOnce(sessionId);
    }
    const sequence = quickKeySequence(input, shifted, applicationCursorMode);
    noteTypedInTerminal(sessionId);
    void writeTerminal(sessionId, sequence).catch(() => undefined);
  };

  const pressShift = (): void => {
    const now = Date.now();
    const previousPressAt = lastShiftPressAtRef.current;
    const doubleTap = previousPressAt !== null && now - previousPressAt <= SHIFT_DOUBLE_TAP_MS;
    // Every press restarts the window. Only a `once` Shift reads `doubleTap`,
    // and a Shift is `once` only straight after the tap that lit it, so the
    // window always measures from that tap: a quick pair from off locks,
    // however soon it follows an earlier tap.
    lastShiftPressAtRef.current = now;
    useTerminalUiStore.getState().pressShift(sessionId, { doubleTap });
  };

  const keyStyle = ({ lit = false, danger = false, dimmed = false }: { lit?: boolean; danger?: boolean; dimmed?: boolean }) =>
    ({ pressed }: { pressed: boolean }) => [
      styles.key,
      {
        flex: 1,
        minHeight: theme.minTouchSize,
        borderRadius: theme.radii.sm,
        // The interrupt is tinted, not just red-lettered: it is the one
        // destructive key here and has to be findable without reading. A lit
        // modifier takes the accent wash, as a selected segment does.
        backgroundColor: danger ? theme.colors.dangerMuted : lit ? theme.colors.accentSubtle : theme.colors.surfaceRaised,
        opacity: dimmed ? theme.dimmedOpacity : pressed ? 0.7 : 1,
      },
    ];

  const renderAttachKey = (): React.JSX.Element => {
    const projectId = attach.projectId;
    const face = attachKeyFace(attach.available && projectId !== null, attachState);
    // ONE element for every state, its accessibility state always spelled
    // out: the states are one native view, and on Android a state that passed
    // none kept the sending state's busy in the spoken description (seen
    // 2026-12-01).
    return (
      <Pressable
        key="attach"
        testID="quick-key-attach"
        accessibilityRole="button"
        accessibilityLabel={face.label}
        accessibilityState={{ disabled: face.disabled, busy: face.busy }}
        disabled={face.disabled}
        onPress={() => {
          if (face.action === 'retry') {
            retryFailedPastes(sessionId);
            return;
          }
          if (face.action === 'open-sheet' && projectId !== null) {
            router.push({ pathname: '/attach-source', params: { draftKey: sessionDraftKey(sessionId), projectId, delivery: 'paste' } });
          }
        }}
        style={keyStyle({ dimmed: face.dimmed })}
      >
        {face.spinner ? (
          <StatusSpinner size={KEY_ICON_SIZE} color={theme.colors.textSecondary} testID="attach-key-spinner" />
        ) : (
          <Icon name="attach" size={KEY_ICON_SIZE} />
        )}
      </Pressable>
    );
  };

  const renderControlKey = (id: ControlKeyId): React.JSX.Element => {
    switch (id) {
      case 'attach':
        return renderAttachKey();
      case 'shift':
        return (
          <Pressable
            key="shift"
            testID="quick-key-shift"
            accessibilityRole="button"
            accessibilityLabel="Shift for the next key"
            accessibilityState={{ selected: shift !== 'off', disabled: !keysLive }}
            accessibilityValue={shift === 'locked' ? { text: 'Locked on' } : undefined}
            disabled={!keysLive}
            onPress={pressShift}
            style={keyStyle({ lit: shift !== 'off', dimmed: !keysLive })}
          >
            <ShiftGlyph shift={shift} accentColor={theme.colors.accent} />
          </Pressable>
        );
      case 'arrows':
        return (
          <Pressable
            key="arrows"
            testID="quick-key-arrows"
            accessibilityRole="button"
            accessibilityLabel={arrowsShown ? 'Show all keys' : 'Show arrow keys'}
            accessibilityState={{ selected: arrowsShown, disabled: !keysLive }}
            disabled={!keysLive}
            onPress={() => useTerminalUiStore.getState().toggleArrows(sessionId)}
            style={keyStyle({ lit: arrowsShown, dimmed: !keysLive })}
          >
            <Icon name="arrows" size={KEY_ICON_SIZE} colorOverride={arrowsShown ? theme.colors.accent : undefined} />
          </Pressable>
        );
    }
  };

  const renderSendKey = (id: SendKeyId, quickKey: SendKey): React.JSX.Element => (
    <Pressable
      key={id}
      testID={`quick-key-${id}`}
      accessibilityRole="button"
      accessibilityLabel={quickKey.accessibilityLabel}
      accessibilityState={{ disabled: !keysLive }}
      disabled={!keysLive}
      onPress={() => sendKey(quickKey.input)}
      style={keyStyle({ danger: quickKey.danger === true, dimmed: !keysLive })}
    >
      {quickKey.face.kind === 'icon' ? (
        <Icon name={quickKey.face.name} size={KEY_ICON_SIZE} />
      ) : quickKey.danger ? (
        <Text variant="caption" color="danger" style={styles.dangerLabel} numberOfLines={1}>
          {quickKey.face.text}
        </Text>
      ) : (
        <MonoText color="primary" numberOfLines={1} style={styles.keyLabel}>
          {quickKey.face.text}
        </MonoText>
      )}
    </Pressable>
  );

  const layer = arrowsShown ? ARROWS_LAYER : DEFAULT_LAYER;
  return (
    <Row gap="xs" style={styles.bar}>
      {layer.map((id) =>
        id === 'attach' || id === 'shift' || id === 'arrows' ? renderControlKey(id) : renderSendKey(id, SEND_KEYS[id]),
      )}
    </Row>
  );
}

/** Shift's glyph: an outline arrow when off or on for one key, the filled caps-lock form when locked. */
function ShiftGlyph({ shift, accentColor }: { shift: ShiftState; accentColor: string }): React.JSX.Element {
  return (
    <Icon
      name={shift === 'locked' ? 'shift-locked' : 'shift'}
      size={KEY_ICON_SIZE}
      colorOverride={shift === 'off' ? undefined : accentColor}
      fill={shift === 'locked' ? accentColor : undefined}
    />
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: 'center',
  },
  key: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyLabel: {
    fontSize: KEY_LABEL_FONT_SIZE,
    lineHeight: KEY_LABEL_FONT_SIZE + 2,
    fontWeight: '600',
  },
  dangerLabel: {
    fontWeight: '600',
  },
});
