import {
  base64UrlDecode,
  generateX25519KeyPair,
  isRecord,
  NOT_GRANTED_ERROR_CODE,
  parseCapabilityRequestPayload,
  UNSAVED_WORK_ERROR_CODE,
  UPLOAD_ATTACHMENT_MAX_BYTES,
  UPLOAD_PIECE_MAX_BYTES,
  type BoardColumnWire,
  type BoardTaskWire,
  type BoardTaskWorkflowWire,
  type BridgeEvent,
  type CapabilityErrorCode,
  type CapabilityVerb,
  type CapabilityRequestMessage,
  type CapabilityResponseMessage,
  type DiffFileContentWire,
  type DiffFileListWire,
  type JsonValue,
  type PermissionWaitKindWire,
  type PriorityLevelWire,
  type PullRequestCheckStatusWire,
  type PullRequestChecksWire,
  type ReadBoardView,
  type ReadStreamResponsePayload,
  type ReadStreamSessionStatusWire,
  type SessionUsageWire,
  type TaskReportRouteColumnWire,
  type TaskReportWire,
  type TranscriptWindowResponsePayload,
  type Transport,
  type TranscriptEntryWire,
  type TranscriptTurnUsageWire,
  type UnsavedWorkRefusalPayload,
  type X25519KeyPair,
} from '@kangentic/protocol';
import { resolveMediaType } from '@/attachments/attachmentRules';
import { createLoopbackPair } from '@/devsupport/loopbackTransport';
import { StubSessionInitiator } from '@/devsupport/stubDesktopPeer';
import { boardColumnFixture, boardTaskFixture } from '@/devsupport/desktopFixtures';
import { lastAssistantText } from '@/conversation/pendingPromptSummary';
import { hasCheckablePullRequest, pullRequestProblemCount } from '@/lib/pullRequestChecks';
import { hasSpawnLabel, isDoneRole, isTodoRole } from '@/state/boardStore';
import { CLAUDE_CAPTURE_SHOTS } from '@/devsupport/claudeCapture';
import {
  COMMAND_TERMINAL_RECORDED_ANSWER,
  COMMAND_TERMINAL_RECORDED_NAME,
  COMMAND_TERMINAL_RECORDED_PROMPT,
  COMMAND_TERMINAL_RECORDED_TURN_MS,
  COMMAND_TERMINAL_TURN,
} from '@/devsupport/commandTerminalCapture';
import {
  playRecordedTerminal,
  type RecordedTerminalCapture,
  type RecordedTerminalPlayback,
} from '@/devsupport/recordedTerminal';
import { parseGrantCommand } from '@/devsupport/grantCommand';
import { createQuestionDialog, type QuestionDialog } from '@/devsupport/questionDialog';
import { retentionProbeEnabled } from '@/devsupport/retentionProbe';
import {
  linkStreamSeedFrame,
  linkStreamTickFrame,
  parseLinkStreamCommand,
  TERMINAL_LINK_STREAM_TICK_MS,
  type TerminalLinkStreamMode,
} from '@/devsupport/terminalLinkStream';

/**
 * The in-app fake desktop: the real channel stack (KK handshake,
 * secretstream, capability envelopes, feed router) runs against this peer
 * over an in-process loopback transport, so every screen behaves exactly as
 * it does against a real desktop - streaming transcript, terminal ticks,
 * prompt cards, board writes - with no relay, no pairing ceremony, and no
 * dependence on (or pollution of) a live board. Two routes reach it: the dev
 * rig's mock mode (EXPO_PUBLIC_KANGENTIC_MOCK=1, dev builds only), and - in
 * PRODUCTION, by design - the persisted demo trust anchor (src/demo/, the
 * App Review pairing), which means every fixture below is content an App
 * Store reviewer can reach.
 *
 * The scenario mirrors scripts/stubDesktopPeer.mjs's agent-life simulator
 * and adds an AskUserQuestion round after the permission prompt is
 * answered. Data shapes come from @/devsupport/desktopFixtures so the two
 * stay aligned.
 */

export function isMockDesktopEnabled(): boolean {
  return __DEV__ && process.env.EXPO_PUBLIC_KANGENTIC_MOCK === '1';
}

export interface MockDesktop {
  identity: X25519KeyPair;
  desktopStaticPublicKey: Uint8Array;
  phoneTransport: Transport;
  /** Call after the phone controller's connect(): brings the desktop end up and initiates the KK handshake (the desktop always initiates). */
  start(): Promise<void>;
  dispose(): void;
}

// `color` exercises the project accent theme (the whole app's active accent
// derives from it while browsing that project) - two distinct hues so
// switching projects visibly re-themes rather than coincidentally matching.
/** Fallback page size when an archived read names no limit; matches actions.ts's ARCHIVED_PAGE_SIZE. */
const ARCHIVED_MOCK_PAGE_SIZE = 25;
// Names are product-plausible rather than "Project 1"/"Project 2" because the
// project pill renders on every TaskCard, and these fixtures are the source
// for the store-listing screenshots (scripts/storeScreenshots.mjs).
//
// EVERY FIXTURE IN THIS FILE IS THE FICTIONAL CUSTOMER'S WORK, NOT OURS.
//
// The screenshots these produce are published to the App Store, to Play, and to
// a public repo, captioned as a customer using the product. Writing a card
// about Kangentic's own backlog therefore publishes our engineering status as
// if it were theirs - and the first pass did exactly that, shipping cards about
// the register-push capability migration, the relay self-host guide, the
// terminal font-fit heuristic, and a flaky pairing flow whose body text read
// "the QR-scan step races the relay handshake". Reviewers read screenshots.
//
// So: no card, transcript, branch, label or terminal line may name Kangentic's
// own domain - no relay, pairing, capability grant, PTY, Noise, push token, or
// Maestro flow. Keep it all inside the storefront/checkout fiction below.
const MOCK_PROJECT = { id: 'mock-project', name: 'storefront-web', color: '#58a6ff' };
/** A second project: exercises the board project switcher and cross-project Home rows. */
const MOCK_PROJECT_2 = { id: 'mock-project-relay', name: 'checkout-api', color: '#3fb950' };
const MOCK_SESSION_ID = 'mock-session-1';
const MOCK_TASK_ID = 'mock-task-1';
/**
 * A second streaming-terminal session (agent: codex). Structured transcript
 * AND a live fullscreen TUI mirror: every desktop adapter parses a transcript
 * these days (Claude, Codex, Gemini, OpenCode, Droid, Grok, Kimi, Qwen,
 * Antigravity all implement parseTranscript), so a steady-state Codex session
 * has a real chat lens, not the reading-view fallback it modelled before.
 */
const MOCK_CODEX_SESSION_ID = 'mock-session-codex';
const MOCK_CODEX_TASK_ID = 'mock-task-codex';
/**
 * A Gemini CLI session (agent: gemini): structured transcript plus a live
 * fullscreen TUI, the third agent flavor. EVERY mock session carries a
 * structured transcript by policy: the demo only shows agents whose
 * transcripts the desktop parses, because the chat reading-view fallback is
 * a degraded transient state and App Review should only ever meet the
 * high-quality lens. (The fallback code path itself stays covered by the
 * Maestro stub rig, not this mock.)
 */
const MOCK_GEMINI_SESSION_ID = 'mock-session-gemini';
const MOCK_GEMINI_TASK_ID = 'mock-task-gemini';
/** An IDLE session in the second project: exercises the Home feed's Idle section. */
const MOCK_IDLE_SESSION_ID = 'mock-session-idle';
const MOCK_IDLE_TASK_ID = 'mock-task-idle';
/**
 * A "paused" session sitting in Executing. There is still no paused
 * ActivityStateWire (only 'thinking' | 'idle' | 'permission' - see
 * .claude/rules/protocol-types-from-package.md, no local stand-in types), so
 * the ACTIVITY stays 'idle', the closest real state. The park itself now rides
 * the snapshot's `sessionStatus: 'suspended'` instead of being implied by
 * snippet text alone, which is how a real desktop reports it: SessionManager
 * leaves the registry row in place with `status = 'suspended'`, and
 * read-stream answers a subscribe for it. That makes this session the rig's
 * one exercise of the parked path - notably localNotifier's suppression of a
 * "went idle" alert for an agent the desktop has put down.
 *
 * Its task KEEPS `session_id` pointing at the parked row, which on a 0.16.0
 * desktop is the shape of the idle-timeout suspend and the startup placeholder
 * (a user's Pause clears the pointer instead - `/pause` below models that one).
 * So Resume here exercises the successor hop: `start-session` labels the task
 * "Resuming session...", then this session's feed ends naming a NEW session id
 * (`successorSessionId`), which the board then binds - never this id turned
 * back into running, which is what a real desktop never does.
 */
const MOCK_PAUSED_SESSION_ID = 'mock-session-paused';
const MOCK_PAUSED_TASK_ID = 'mock-task-paused';
/**
 * A session the desktop has QUEUED behind its concurrency limit
 * (`agent.maxConcurrentSessions`, default 8). SessionManager returns a
 * placeholder with `pty: null` and `status: 'queued'` the moment
 * `sessionQueue.shouldQueue()` is true, and the transition engine writes the
 * task's `session_id` to it on the very next statement - so the phone sees an
 * ordinary live session whose ACTIVITY is idle, because a placeholder with no
 * PTY never reports thinking.
 *
 * That is precisely why this state used to be invisible: created-idle and
 * never-thinking is indistinguishable from an agent that FINISHED its work,
 * and `sessionStatus` is the only thing that separates the two. This is the
 * rig's one exercise of that path, the queue counterpart to the paused session
 * above.
 */
const MOCK_QUEUED_SESSION_ID = 'mock-session-queued';
const MOCK_QUEUED_TASK_ID = 'mock-task-queued';
/**
 * A queued RESUME, the queue's other shape since desktop d0aff06d4 (one agent
 * per column): a running agent moved into a full column pauses, and the
 * desktop queues a resume of the same conversation for its turn. Unlike the
 * placeholder above, this one HAS a transcript, so the subscribe pushes its
 * `message-preview` right behind the snapshot, which once read as proof the
 * queue had promoted it (task #141).
 */
const MOCK_QUEUED_RESUME_SESSION_ID = 'mock-session-queued-resume';
const MOCK_QUEUED_RESUME_TASK_ID = 'mock-task-queued-resume';
/**
 * The desktop's default priority scale (kangentic `src/shared/types.ts`), lowest
 * first, as a 0.28.0 board snapshot sends it. The bottom entry draws nothing.
 */
const MOCK_PRIORITY_SCALE: PriorityLevelWire[] = [
  { label: 'None', color: '#6b7280' },
  { label: 'Low', color: '#3b82f6' },
  { label: 'Medium', color: '#eab308' },
  { label: 'High', color: '#f97316' },
  { label: 'Urgent', color: '#ef4444' },
];

/**
 * A paused task whose last start never reached its agent (protocol 0.28.0's
 * `start_blocked_reason`), on checkout-api so no store screenshot holds it.
 * Its conversation waits in `userPausedStaticStates` from the start, the way
 * a person's Pause leaves one, so Resume has something to pick back up.
 */
const MOCK_BLOCKED_START_SESSION_ID = 'mock-session-blocked-start';
const MOCK_BLOCKED_START_TASK_ID = 'mock-task-blocked-start';
const PERMISSION_TOOL_ID = 'mock-tool-2';
const PERMISSION_PROMPT_ID = `${MOCK_SESSION_ID}:${PERMISSION_TOOL_ID}`;
const QUESTION_TOOL_ID_PREFIX = 'mock-question-';

/**
 * Numbers every question the mock asks, across reconnects. Each reconnect
 * builds a new mock desktop that asks its question again, and a real tool call
 * never repeats an id: with a fixed one the phone, which keeps an answered
 * question's state by its id, would show the new one as already sent.
 */
let mockQuestionCount = 0;

function nextQuestionToolId(): string {
  mockQuestionCount += 1;
  return `${QUESTION_TOOL_ID_PREFIX}${mockQuestionCount}`;
}

/**
 * What `/questions` asks: four at once, one of them taking several picks, which is
 * the most one call may hold.
 */
const MOCK_QUESTION_ROUND = [
  {
    question: 'Where should the redirect regression test live?',
    header: 'Test tier',
    multiSelect: false,
    options: [
      { label: 'Unit (vitest)', description: 'Fast, covers the redirect builder only.' },
      { label: 'Component (RTL)', description: 'Covers the login form wiring too.' },
      { label: 'E2E only', description: 'One run through the real login screen.' },
      { label: 'Both tiers', description: 'Unit for the builder, component for the form.' },
    ],
  },
  {
    question: 'Where should sign-in go when no page was saved?',
    header: 'Fallback',
    multiSelect: false,
    options: [
      { label: 'Dashboard', description: 'The page most people open first.' },
      { label: 'Account home', description: 'Shows the plan and recent orders.' },
      { label: 'Last project', description: 'Opens the project used most recently.' },
      { label: 'Ask each time', description: 'A short list of places to go.' },
    ],
  },
  {
    question: 'Which browsers should the login test cover?',
    header: 'Browsers',
    multiSelect: true,
    options: [
      { label: 'Chrome', description: 'Most of the sign-ins.' },
      { label: 'Safari', description: 'Where the redirect first broke.' },
      { label: 'Firefox', description: 'A small share of the sign-ins.' },
      { label: 'Edge', description: 'Shares the Chrome run.' },
    ],
  },
  {
    question: 'How should the fix ship?',
    header: 'Rollout',
    multiSelect: false,
    options: [
      { label: 'With the next release', description: 'Goes out with the other login work.' },
      { label: 'Hotfix today', description: 'Its own release, sign-in only.' },
      { label: 'Behind a flag', description: 'On for staff first.' },
      { label: 'Hold it', description: 'Wait for the session rewrite.' },
    ],
  },
];

/**
 * The wait kind a real desktop reports for each mock prompt (protocol 0.26.0):
 * the AskUserQuestion card is a question, the Bash permission trio an
 * approval. So the rig and the shipped demo draw both the bubble and the shield.
 */
function mockWaitKind(promptId: string | null): PermissionWaitKindWire {
  return promptId?.startsWith(`${MOCK_SESSION_ID}:${QUESTION_TOOL_ID_PREFIX}`) === true ? 'question' : 'approval';
}
const MOCK_CONTEXT_WINDOW_SIZE = 200_000;
// Model variety across the mock's sessions - both the Agents feed and the
// board read the SAME activityStore usage data per session, so varying it
// here is automatically consistent across both screens (one source of
// truth, no separate wiring needed).
const MOCK_MODEL_SONNET = { id: 'claude-sonnet-5', displayName: 'Sonnet 5', effort: 'high' };
const MOCK_MODEL_OPUS = { id: 'claude-opus-4-8', displayName: 'Opus 4.8', effort: 'high' };
const MOCK_MODEL_FABLE = { id: 'claude-fable-5', displayName: 'Fable 5', effort: 'xhigh' };
/** Matches the codex session's `agent: 'codex'` - an OpenAI Codex-family model, not a Claude one. */
const MOCK_MODEL_CODEX = { id: 'gpt-5-codex', displayName: 'GPT-5 Codex', effort: 'medium' };
/** The just-spawned session's model - a Gemini CLI session, agent: 'gemini'. It reports no effort, as an agent with no effort levels does. */
const MOCK_MODEL_GEMINI = { id: 'gemini-3-pro', displayName: 'Gemini 3 Pro' };
/** After this many tick-driven Bash cells, the mock stops growing the transcript further - see tickEntryCount. */
const MOCK_MAX_TICK_ENTRIES = 20;

/**
 * How long `/respawn` leaves the task sessionless before the successor lands,
 * mirroring the real desktop's suspend-to-respawn window (task-move.ts's
 * Phase 1 suspend through Phase 3's spawn, several seconds on the real
 * desktop). Long enough to watch under dev:mock, comfortably inside
 * SESSION_SWAP_GRACE_MS - a rig choice, not a product timing claim. Matches
 * scripts/stubDesktopPeer.mjs's STUB_RESPAWN_GAP_MS by convention (the two
 * rigs share no code), so the two gaps read the same across dev:mock and E2E.
 */
const MOCK_RESPAWN_GAP_MS = 6000;

/**
 * The desktop Resume's label, verbatim (the 'resuming' phase in kangentic's
 * src/main/transition-engine/spawn-progress.ts), and
 * how long the mock holds it on the board before the successor binds - the
 * desktop's git phase. A rig choice, comfortably inside RESUME_WAIT_MS.
 */
const MOCK_RESUME_LABEL = 'Resuming session...';
const MOCK_RESUME_GAP_MS = 2500;
/** How long a resumed successor runs before its agent reports a model, so the card's "Resuming agent..." face is visible. */
const MOCK_RESUME_MODEL_DELAY_MS = 3000;
/**
 * The gap between the live `suspended` status push and the PTY exit's
 * `session-ended`, for `/pause` and a labelled `/respawn` alike: the desktop's
 * `suspend()` announces the status before its graceful shutdown (up to 1.5 s
 * natural exit plus 1.5 s kill).
 */
const MOCK_SUSPEND_EXIT_MS = 1200;

/**
 * Where the streaming session's context bar starts, and how fast it climbs.
 *
 * The rate is deliberately gentle and the ceiling deliberately below the point
 * where the bar turns red. At the original 900 tokens per tick the bar hit 100%
 * after about three minutes, and the capture flow takes longer than that - so
 * the board and feed screenshots, taken last, showed a maxed-out context window
 * in alarm red. That is a real product state and worth keeping reachable, but it
 * is not what a store listing should assert about the app.
 *
 * The bar still visibly advances during a session, which is the demo value.
 */
const MOCK_STREAM_TOKENS_AT_START = 42_000;
const MOCK_STREAM_TOKENS_PER_TICK = 300;
/** 60% of the 200k window: comfortably clear of the warning and danger thresholds. */
const MOCK_STREAM_TOKEN_CEILING = 120_000;

export const MOCK_STREAM_CEILING_FOR_TEST = MOCK_STREAM_TOKEN_CEILING;
export const MOCK_CONTEXT_WINDOW_FOR_TEST = MOCK_CONTEXT_WINDOW_SIZE;

export function streamingUsedTokens(tick: number): number {
  return Math.min(
    MOCK_STREAM_TOKENS_AT_START + tick * MOCK_STREAM_TOKENS_PER_TICK,
    MOCK_STREAM_TOKEN_CEILING,
  );
}

/** A plausible, growing usage snapshot - the mock's stand-in for the desktop's real per-turn token accounting. */
function mockUsage(usedTokens: number, model: SessionUsageWire['model']): SessionUsageWire {
  const clampedUsedTokens = Math.min(usedTokens, MOCK_CONTEXT_WINDOW_SIZE);
  return {
    contextWindow: {
      usedPercentage: (clampedUsedTokens / MOCK_CONTEXT_WINDOW_SIZE) * 100,
      usedTokens: clampedUsedTokens,
      cacheTokens: Math.round(clampedUsedTokens * 0.3),
      totalInputTokens: clampedUsedTokens,
      totalOutputTokens: Math.round(clampedUsedTokens * 0.08),
      contextWindowSize: MOCK_CONTEXT_WINDOW_SIZE,
    },
    cost: {
      totalCostUsd: clampedUsedTokens * 0.000003,
      totalDurationMs: clampedUsedTokens * 8,
    },
    model,
  };
}

/** One tool round in a static session's transcript: an assistant tool_use cell plus its result. */
export interface MockStaticSessionToolCell {
  name: string;
  input: JsonValue;
  result: string;
  /** Renders the danger-tinted result card, so failure visuals stay reachable outside the streaming session. */
  isError?: boolean;
}

/** A static session's Changes lens: its file list plus per-file contents, so every session's diff tells ITS story. */
export interface MockStaticSessionDiff {
  files: DiffFileListWire['files'];
  contents: Record<string, DiffFileContentWire>;
}

/**
 * A later conversation turn appended after the spec's opening turn. Real
 * sessions are multi-turn - the user comes back, redirects, asks a follow-up -
 * and a transcript that is always exactly one exchange deep is the tell that
 * flips "quiet agent" to "canned" the moment a reviewer scrolls.
 */
export interface MockStaticSessionTurn {
  userText: string;
  /** Collapsed-by-default thinking cell opening the turn's assistant entry. */
  thinkingText?: string;
  assistantText?: string;
  toolCells?: MockStaticSessionToolCell[];
  closingText?: string;
}

/**
 * A session that never streams on its own but must still ANSWER: snapshot,
 * transcript window, a typed terminal keystroke, a sent chat message. The
 * idle, paused, and extra-thinking sessions all share this shape, and the one
 * registry built from it is what makes every session's terminal and chat live
 * rather than only the streaming one's - which mattered the moment the demo
 * pairing put these screens in front of App Review.
 */
export interface MockStaticSessionSpec {
  sessionId: string;
  taskId: string;
  /**
   * The name the desktop stamps on every assistant entry it serves: the
   * adapter's displayName ('Claude Code', 'Codex CLI', 'Gemini CLI',
   * 'OpenCode', ...), never a bare model name. Omitted, it is inferred from
   * the model (a Codex-family model reports 'Codex CLI', else 'Claude Code').
   */
  agentName?: string;
  userText: string;
  /** Collapsed-by-default thinking cell opening the first assistant entry. */
  thinkingText?: string;
  assistantText: string;
  /**
   * Tool rounds between the opening exchange and the close. This is what
   * gives a static session's CHAT lens real depth - tool cards, results, an
   * error card where isError is set - instead of the two-bubble stub a
   * reviewer would read as an empty product.
   */
  toolCells?: MockStaticSessionToolCell[];
  /** The settled last word; omitted, the transcript ends on the last tool result. */
  closingText?: string;
  /** Later turns after the opening one - the scroll depth of a real session. */
  followUps?: MockStaticSessionTurn[];
  /** Absent means the Changes lens shows an empty file list for this task, not another task's diff. */
  diff?: MockStaticSessionDiff;
  /**
   * The canned assistant reply to a chat message sent INTO this session.
   * Session-specific so a reviewer poking two sessions does not see the same
   * sentence twice, which is the tell that flips "quiet agent" to "canned".
   */
  replyText: string;
  /**
   * Seed terminal content, drawn at activeGrid() (210x48). Keep authored TEXT
   * inside the narrowest store shelf's visible columns (69, the 6.9-inch
   * iPhone; see the table above activeCapture()): the mirror pins the grid
   * top-left and pans the rest, so a longer line is cut at the pane edge rather
   * than wrapped. Rules and box edges may run to the grid edge.
   */
  scrollback: string;
  model: SessionUsageWire['model'];
  usedTokens: number;
  activityState: 'thinking' | 'idle';
  /**
   * How long this session has ALREADY been waiting when the rig starts, for an
   * idle session. Backdates the emitted `since` so the Agents feed shows a
   * realistic spread of wait times rather than every row counting up from zero
   * in lockstep - which would never exercise the hours branch of the label.
   * Ignored while thinking.
   */
  alreadyWaitingForMs?: number;
  /**
   * The desktop's lifecycle status for this session. Omitted means 'running',
   * which is what staticSessionSnapshot sends - a real desktop sets the field
   * on every read-stream response, so the rig sends it rather than leaning on
   * the phone's pre-0.5.0 fallback.
   */
  sessionStatus?: ReadStreamSessionStatusWire;
  /** The snapshot's `resuming` (protocol 0.16.0): the session was spawned as a resume. Omitted means false. */
  resuming?: boolean;
  /**
   * The snapshot's `resumable` (protocol 0.16.0): the stream's copy of the
   * board row's flag, true only for a paused session the desktop would offer
   * Resume for. Omitted means false.
   */
  resumable?: boolean;
  /**
   * The `message-preview` a subscribe pushes right behind this session's
   * snapshot, as a real desktop does for every session with a transcript
   * (read-stream.ts: "The list's one line, delivered at subscribe"). Only the
   * queued resume sets it: the rest of the rig leaves the feed to its own
   * transcript peek, which shows the same line.
   */
  previewAtSubscribe?: string;
  /**
   * The idle reason's `stopped` (protocol 0.28.0): the board has stopped this
   * session's task and it waits on a person. Only an idle session uses it;
   * omitted means a plain idle.
   */
  stopped?: true;
}

export interface MockExtraThinkingSessionSpec extends MockStaticSessionSpec {
  displayId: number;
  swimlaneId: string;
  title: string;
}

/**
 * Documents that appear in BOTH a chat Write card and that session's Changes
 * lens. One constant each, referenced from both places, for the same reason
 * the streaming session's Write cell reads diffFileContent(): a hand-copied
 * second version drifts, and the two lenses sit one swipe apart.
 */
const SELF_HOST_GUIDE_DOC = [
  '# Self-hosting the storefront',
  '',
  'Run the whole stack on your own hardware: the web app, the checkout',
  'service, and Postgres. Docker Compose is the fast path; bare metal is',
  'documented for teams with their own orchestration.',
  '',
  '## Docker Compose',
  '',
  '```yaml',
  'services:',
  '  web:',
  '    image: storefront/web:2.4',
  '    ports: ["8080:8080"]',
  '    env_file: .env',
  '```',
  '',
  '## Environment variables',
  '',
  '| Name | Purpose |',
  '| --- | --- |',
  '| DATABASE_URL | Postgres connection string |',
  '| CHECKOUT_URL | Internal checkout service address |',
].join('\n');

const LOAD_TEST_SUMMARY_DOC = [
  '# Checkout load-test summary',
  '',
  '50 concurrent carts, 4 regions, 20 minute soak.',
  '',
  '- p50 checkout latency: 0.79ms',
  '- p95 checkout latency: 3.1ms',
  '- errors: 0',
  '',
  'Slowest two cases (cart merge on sign-in, multi-currency totals)',
  'have their own follow-up issues.',
].join('\n');

/**
 * SGR fragments matching the recorded capture's palette (claudeCapture.ts):
 * gray for chrome text, near-black gray for box borders. Built from one ESC
 * constant so the escape appears exactly once in authored source.
 */
const ESC = '\u001b';
const TUI_GRAY = ESC + '[38;2;153;153;153m';
const TUI_DARK = ESC + '[38;2;80;80;80m';
const TUI_RESET = ESC + '[0m';
/**
 * The rest of the live palette, read out of a REAL running session's PTY ring
 * (kangentic devtools terminal forensics, 2026-08-27): the spinner gerund
 * paints coral 215;119;87 with its parenthetical in gray; the input-area
 * rules are gray 136;136;136 with the worktree tag embedded at the right
 * end; the footer chips are amber 255;193;7 (permission mode) and cyan
 * 0;204;204 (background shells).
 */
const TUI_CORAL = ESC + '[38;2;215;119;87m';
const TUI_RULE = ESC + '[38;2;136;136;136m';
const TUI_AMBER = ESC + '[38;2;255;193;7m';
const TUI_CYAN = ESC + '[38;2;0;204;204m';
const TUI_WHITE = ESC + '[38;2;255;255;255m';
/**
 * The bullet prefixes that open the hand-authored content rows below: gray
 * for tool cells, white for assistant text, matching the recorded palette.
 * Named so a palette correction edits these two lines, not every row.
 */
const TUI_TOOL_BULLET = TUI_GRAY + '●' + TUI_RESET + ' ';
const TUI_TEXT_BULLET = TUI_WHITE + '●' + TUI_RESET + ' ';

interface ClaudeTuiFrameOptions {
  /**
   * The task's worktree tag, embedded at the right end of the input rule
   * exactly where the live desktop paints it.
   */
  branchTag: string;
  /**
   * The in-flight status, glyph omitted: 'Measuring… (2m 14s · ↓ 3.1k
   * tokens)'. Rendered coral up to the parenthetical, gray from there, with
   * the Tip rows a live turn keeps beneath it.
   */
  working?: string;
  /** The settled line an idle session rests on: 'Sautéed for 12m 4s · done 4:18 PM'. All gray, like the real one. */
  done?: string;
  /** Footer chip after the permission mode, e.g. '1 shell'. */
  footerExtra?: string;
}

/**
 * Frames authored conversation rows in the chrome a real Claude Code session
 * paints TODAY, transcribed from a live session's PTY ring (devtools
 * terminal forensics, 2026-08-27, a 210x48 desktop-rest grid):
 *
 *   ✢ Fluttering… (10m 49s · ↓ 41.3k tokens · thought for 3s)
 *     ⎿  Tip: Use /btw to ask a quick side question ...
 *   ──────────────────────── mock-desktop-demo-pairing ─
 *   ❯
 *   ─────────────────────────────────────────────────────
 *     ⏵⏵ auto mode on · 1 shell · ← 1 agent
 *
 * - the input area is RULES with the worktree tag at the right end, not the
 *   old bordered box, and the prompt glyph is ❯;
 * - the working line's gerund is coral, its parenthetical gray, and idle
 *   sessions rest on an all-gray 'done' line instead;
 * - the footer chip is amber 'auto mode on' (Kangentic spawns Claude Code
 *   with --permission-mode auto, so this is what a real customer desktop
 *   mirrors), with cyan shell chips when background work exists.
 *
 * The frame is padded so the input area sits at the BOTTOM of the grid.
 * Why all this: the streaming session's terminal is a RECORDED real frame,
 * and next to it a bare scrollback read as obviously fake. (This builder
 * still does not reproduce syntax-highlighted diffs or dialogs; sessions
 * needing that fidelity should be recorded, not authored.)
 */
function claudeTuiFrame(contentRows: string[], options: ClaudeTuiFrameOptions): string {
  const { cols, rows } = activeGrid();
  const bottom: string[] = [];
  if (options.working) {
    const parenIndex = options.working.indexOf('(');
    const gerundPart = parenIndex >= 0 ? options.working.slice(0, parenIndex) : options.working;
    const detailPart = parenIndex >= 0 ? options.working.slice(parenIndex) : '';
    bottom.push(TUI_CORAL + '✻ ' + gerundPart + TUI_GRAY + detailPart + TUI_RESET);
    bottom.push(TUI_GRAY + '  ⎿  Tip: Use /btw to ask a quick side' + TUI_RESET);
    bottom.push(TUI_GRAY + '     question without interrupting' + TUI_RESET);
    bottom.push(TUI_GRAY + "     Claude's current work" + TUI_RESET);
    bottom.push('');
  } else if (options.done) {
    bottom.push(TUI_GRAY + '✻ ' + options.done + TUI_RESET);
    bottom.push('');
  }
  const tagRuleLength = Math.max(1, cols - options.branchTag.length - 4);
  bottom.push(TUI_RULE + '─'.repeat(tagRuleLength) + ' ' + options.branchTag + ' ─' + TUI_RESET);
  bottom.push(TUI_GRAY + '❯ ' + TUI_RESET);
  bottom.push(TUI_RULE + '─'.repeat(cols) + TUI_RESET);
  bottom.push(
    // The real footer glyph is U+23F5 '⏵', which the phone WebView's mono
    // font lacks (it rendered as tofu on device); '▶' is the same arrow in
    // a universally covered block.
    '  ' +
      TUI_AMBER +
      '▶▶ auto mode on' +
      (options.footerExtra ? ' ' + TUI_GRAY + '· ' + TUI_CYAN + options.footerExtra : '') +
      TUI_RESET,
  );
  const frameRows = [...contentRows];
  const fillerCount = Math.max(0, rows - frameRows.length - bottom.length);
  for (let fillerIndex = 0; fillerIndex < fillerCount; fillerIndex += 1) frameRows.push('');
  return [...frameRows, ...bottom].join('\r\n');
}

/**
 * Extra static "thinking" sessions (no ticker, nothing ever streams from
 * them) - purely to give the Agents feed's Active section enough volume
 * to feel real scrolling and justify a collapsible-section UI, for
 * display/testing purposes.
 */
export const MOCK_EXTRA_THINKING_SESSIONS: MockExtraThinkingSessionSpec[] = [
  {
    sessionId: 'mock-session-thinking-2',
    taskId: 'mock-task-thinking-2',
    displayId: 6,
    swimlaneId: 'lane-executing',
    title: "Refactor the catalog importer's CSV parser for large feeds",
    userText: 'The importer chokes on feeds over 2000 rows - can you speed up the parser?',
    thinkingText:
      'The importer reads the whole CSV into one string and splits it, so memory and latency both scale with feed size. A streaming parser that yields fixed-size chunks fixes both, but the call sites expect an array - I need to see how the importer consumes the rows before changing the signature.',
    // Deliberately long - a design-review stress test for how the Agents
    // feed's snippet line truncates once the last message runs well past
    // its two-line cap (bodyNumberOfLines on TaskCard).
    assistantText:
      'Swapped the row-by-row parser for a streaming one that processes feeds in fixed-size chunks instead of loading everything into memory at once; benchmarking against the 10k-row fixture next to confirm the P95 import time actually drops below our 200ms target.',
    replyText: 'Noted - folding that into the streaming parser before the benchmark rerun.',
    scrollback: claudeTuiFrame([
      '> Speed up the feed importer - it',
      '  chokes past 2000 rows.',
      '',
      TUI_TOOL_BULLET + 'Read(src/catalog/parseFeed.ts)',
      '  ⎿ 214 lines',
      '',
      TUI_TEXT_BULLET + 'The parser buffers the whole feed',
      '  before the first row parses.',
      '  Streaming it in fixed-size chunks.',
      '',
      TUI_TOOL_BULLET + 'Update(src/catalog/parseFeed.ts)',
      '  ⎿ 41 insertions, 18 deletions',
      '',
      TUI_TOOL_BULLET + 'Bash(npm run bench -- feeds/10k.csv)',
      '  ⎿ p95 412ms -> 187ms over 5 runs',
      '',
      TUI_TEXT_BULLET + 'Benchmarking the 10k-row fixture to',
      '  confirm p95 lands under 200ms.',
      '',
      '> How does memory look on the 10k',
      '  feed now?',
      '',
      TUI_TOOL_BULLET + 'Bash(npm run bench:mem -- 10k.csv)',
      '  ⎿ peak RSS 84MB -> 19MB',
      '',
      TUI_TEXT_BULLET + 'Peak memory drops from 84MB to',
      '  19MB - the parser never holds more',
      '  than 250 rows at once.',
      '',
      '> Add a memory ceiling assert to the',
      '  bench so a regression fails loudly.',
      '',
    ], { branchTag: 'perf/streaming-feed-parser', working: 'Measuring… (2m 14s · ↓ 3.1k tokens)' }),
    model: MOCK_MODEL_SONNET,
    usedTokens: 55_000,
    activityState: 'thinking',
    toolCells: [
      { name: 'Read', input: { file_path: 'src/catalog/parseFeed.ts' }, result: '214 lines' },
      {
        name: 'Bash',
        input: { command: 'npm run bench -- feeds/10k.csv' },
        result: 'p95 412ms -> 187ms over 5 runs',
      },
    ],
    closingText: 'Streaming parser is in and p95 on the 10k-row fixture is 187ms. Wiring a memory ceiling assert into the bench next.',
    followUps: [
      {
        userText: 'How does memory look on the 10k feed now?',
        toolCells: [
          {
            name: 'Bash',
            input: { command: 'npm run bench:mem -- feeds/10k.csv' },
            result: 'peak RSS 84MB -> 19MB over 5 runs',
          },
        ],
        closingText:
          'Peak memory drops from 84MB to 19MB: the streaming parser never holds more than 250 rows in memory at once, so feed size no longer sets the ceiling.',
      },
      {
        // The in-flight ask the Thinking spinner is answering right now.
        userText: 'Add a memory ceiling assert to the bench so a regression fails loudly.',
      },
    ],
    diff: {
      files: [
        { path: 'src/catalog/parseFeed.ts', status: 'M', insertions: 41, deletions: 18, binary: false },
        { path: 'src/catalog/parseFeed.bench.ts', status: 'A', insertions: 12, deletions: 0, binary: false },
      ],
      contents: {
        'src/catalog/parseFeed.ts': {
          original: [
            'export function parseFeed(csv: string): FeedRow[] {',
            '  const rows: FeedRow[] = [];',
            '  for (const line of csv.split("\\n")) {',
            '    rows.push(parseRow(line));',
            '  }',
            '  return rows;',
            '}',
            '',
          ].join('\n'),
          modified: [
            'const CHUNK_ROWS = 250;',
            '',
            'export async function* parseFeed(feed: ReadableStream<string>): AsyncGenerator<FeedRow[]> {',
            '  let chunk: FeedRow[] = [];',
            '  for await (const line of lines(feed)) {',
            '    chunk.push(parseRow(line));',
            '    if (chunk.length === CHUNK_ROWS) {',
            '      yield chunk;',
            '      chunk = [];',
            '    }',
            '  }',
            '  if (chunk.length > 0) yield chunk;',
            '}',
            '',
          ].join('\n'),
          language: 'typescript',
        },
        'src/catalog/parseFeed.bench.ts': {
          original: '',
          modified: [
            'import { bench } from "vitest";',
            'import { parseFeed } from "./parseFeed";',
            '',
            'bench("10k-row feed", async () => {',
            '  for await (const chunk of parseFeed(openFixture("feeds/10k.csv"))) {',
            '    consume(chunk);',
            '  }',
            '});',
            '',
          ].join('\n'),
          language: 'typescript',
        },
      },
    },
  },
  {
    sessionId: 'mock-session-thinking-3',
    taskId: 'mock-task-thinking-3',
    displayId: 7,
    swimlaneId: 'lane-code-review',
    title: 'Investigate the flaky guest-checkout test on CI',
    userText: 'checkout/guest-checkout.spec.ts fails about 1 in 5 runs on CI - can you dig in?',
    assistantText: 'Reproduced it locally - the payment iframe loads after the assert. Adding a settle wait before the submit.',
    replyText: 'Good call - rerunning the spec twenty more times with that in mind.',
    scrollback: claudeTuiFrame([
      '> Dig into the flaky guest-checkout',
      '  spec - 1 in 5 CI runs fail.',
      '',
      TUI_TOOL_BULLET + 'Bash(npx vitest run checkout x20)',
      '  ⎿ 17 passed, 3 failed',
      '',
      TUI_TEXT_BULLET + 'The payment iframe finishes loading',
      '  after the assert runs. A settle',
      '  wait before the submit fixes it.',
      '',
      TUI_TOOL_BULLET + 'Update(guest-checkout.spec.ts)',
      '  ⎿ 6 insertions, 1 deletion',
      '',
      TUI_TOOL_BULLET + 'Bash(npx vitest run checkout x20)',
      '  ⎿ 20 passed, 0 failed',
      '',
      '> Are other specs racing the same',
      '  iframe?',
      '',
      TUI_TOOL_BULLET + 'Grep(paymentFrame, checkout/)',
      '  ⎿ 3 specs reference the iframe',
      '',
      TUI_TEXT_BULLET + 'Two more specs wait on the same',
      '  iframe and both already use the',
      '  settle helper. Only guest checkout',
      '  raced it.',
      '',
      '> Fold the settle wait into the',
      '  shared checkout helper.',
      '',
    ], { branchTag: 'fix/guest-checkout-flake', working: 'Sifting… (4m 2s · ↓ 6.8k tokens · thought for 21s)' }),
    model: MOCK_MODEL_OPUS,
    usedTokens: 88_000,
    activityState: 'thinking',
    toolCells: [
      {
        name: 'Bash',
        input: { command: 'npx vitest run checkout --repeat 20' },
        result: 'Test Files  3 passed (3)\nTests  17 passed, 3 failed (20)\nDuration  84.2s',
        isError: true,
      },
      {
        name: 'Edit',
        input: { file_path: 'checkout/guest-checkout.spec.ts' },
        result: 'The file checkout/guest-checkout.spec.ts has been updated successfully.',
      },
      {
        name: 'Bash',
        input: { command: 'npx vitest run checkout --repeat 20' },
        result: 'Test Files  3 passed (3)\nTests  20 passed (20)\nDuration  86.9s',
      },
    ],
    closingText: 'Twenty clean runs in a row. The settle wait holds the submit until the payment iframe reports ready, which is the race the 1-in-5 failures were losing.',
    followUps: [
      {
        userText: 'Are other specs racing the same iframe?',
        thinkingText:
          'Any spec that fills the card form and submits crosses the same iframe load. A quick sweep for the frame locator will show which ones, and whether they already wait on the ready marker.',
        toolCells: [
          {
            name: 'Grep',
            input: { pattern: 'paymentFrame', path: 'checkout/', output_mode: 'files_with_matches' },
            result: 'checkout/guest-checkout.spec.ts\ncheckout/saved-card.spec.ts\ncheckout/gift-card.spec.ts',
          },
        ],
        closingText:
          'Two more specs reference the same iframe - saved-card and gift-card - and both already wait on the settle helper before submitting. Guest checkout was the only one racing it.',
      },
      {
        // The in-flight ask the Thinking spinner is answering right now.
        userText: 'Fold the settle wait into the shared checkout helper so new specs get it for free.',
      },
    ],
    diff: {
      files: [{ path: 'checkout/guest-checkout.spec.ts', status: 'M', insertions: 6, deletions: 1, binary: false }],
      contents: {
        'checkout/guest-checkout.spec.ts': {
          original: [
            'await page.fill("#card-number", TEST_CARD);',
            'await page.click("#submit-order");',
            'await expect(page.locator("#confirmation")).toBeVisible();',
            '',
          ].join('\n'),
          modified: [
            'await page.fill("#card-number", TEST_CARD);',
            '// The payment iframe loads async; submitting before it settles',
            '// loses the click 1 run in 5 on CI.',
            'await expect(paymentFrame.locator("[data-ready]")).toBeVisible({',
            '  timeout: 10_000,',
            '});',
            'await page.click("#submit-order");',
            'await expect(page.locator("#confirmation")).toBeVisible();',
            '',
          ].join('\n'),
          language: 'typescript',
        },
      },
    },
  },
  {
    sessionId: 'mock-session-thinking-4',
    taskId: 'mock-task-thinking-4',
    displayId: 8,
    swimlaneId: 'lane-testing',
    title: 'Write the storefront self-host deployment guide',
    userText: 'Draft a guide for someone standing up their own storefront - Docker, env vars, the works.',
    assistantText: 'First draft covers Docker Compose and bare-metal; adding the reverse-proxy/TLS section now.',
    replyText: 'Adding that to the deployment guide now.',
    scrollback: claudeTuiFrame([
      '> Draft the self-host guide - Docker,',
      '  env vars, the works.',
      '',
      TUI_TOOL_BULLET + 'Write(docs/self-host-storefront.md)',
      '  ⎿ 182 lines',
      '',
      TUI_TEXT_BULLET + 'First draft covers Docker Compose',
      '  and bare metal. Adding the reverse',
      '  proxy and TLS section now.',
      '',
      TUI_TOOL_BULLET + 'Bash(npx markdownlint docs)',
      '  ⎿ 0 errors',
      '',
    ], { branchTag: 'docs/self-host-guide', working: 'Drafting… (1m 48s · ↓ 5.2k tokens)' }),
    model: MOCK_MODEL_FABLE,
    usedTokens: 33_000,
    activityState: 'thinking',
    toolCells: [
      {
        name: 'Write',
        input: { file_path: 'docs/self-host-storefront.md', content: SELF_HOST_GUIDE_DOC },
        result: 'The file docs/self-host-storefront.md has been created successfully.',
      },
      { name: 'Bash', input: { command: 'npx markdownlint docs' }, result: '0 errors' },
    ],
    closingText: 'First draft is committed: Docker Compose and bare metal are covered. Writing the reverse proxy and TLS section now.',
    diff: {
      files: [{ path: 'docs/self-host-storefront.md', status: 'A', insertions: 182, deletions: 0, binary: false }],
      contents: {
        'docs/self-host-storefront.md': { original: '', modified: SELF_HOST_GUIDE_DOC, language: 'markdown' },
      },
    },
  },
  {
    sessionId: 'mock-session-thinking-5',
    taskId: 'mock-task-thinking-5',
    displayId: 9,
    swimlaneId: 'lane-executing',
    title: 'Tune the product-grid density heuristic for tablet screens',
    userText: 'On a tablet the product grid ends up cramped - can you adjust the density heuristic?',
    assistantText: 'Adding a width-aware floor so a card never drops below 180px regardless of the column count.',
    replyText: 'Applying that to the density heuristic.',
    scrollback: [
      '› Tune the product-grid density',
      '  heuristic for tablet widths.',
      '',
      '* Editing src/grid/density.ts',
      '* Running the affected tests',
      '  12 passed',
      '* A width-aware floor keeps cards at',
      '  180px or wider at any column count.',
      '',
      '› Run the tablet snapshot suite',
      '  before closing this out.',
      '',
      TUI_GRAY + '* Running the tablet snapshots' + TUI_RESET,
      '',
      TUI_DARK + '╭' + '─'.repeat(activeGrid().cols - 2) + '╮' + TUI_RESET,
      TUI_DARK + '│' + TUI_RESET + ' Running the tablet snapshots'.padEnd(activeGrid().cols - 2, ' ') + TUI_DARK + '│' + TUI_RESET,
      TUI_DARK + '╰' + '─'.repeat(activeGrid().cols - 2) + '╯' + TUI_RESET,
      TUI_GRAY + 'Codex CLI · GPT-5 Codex · ↑6.3k ↓318' + TUI_RESET,
    ].join('\r\n'),
    model: MOCK_MODEL_CODEX,
    usedTokens: 12_000,
    activityState: 'thinking',
    // Codex-native tool shapes, not Claude ones: a Codex rollout's
    // function_calls are `shell` (an argv array) and `apply_patch` (the
    // patch envelope), and the desktop parser passes both through verbatim.
    toolCells: [
      {
        name: 'shell',
        input: { command: ['bash', '-lc', 'sed -n "1,20p" src/grid/density.ts'], workdir: '/work/storefront-web' },
        result: 'export function columnsFor(widthPx: number): number {\n  return Math.max(2, Math.floor(widthPx / 150));\n}',
      },
      {
        name: 'apply_patch',
        input: {
          input:
            '*** Begin Patch\n*** Update File: src/grid/density.ts\n@@\n-export function columnsFor(widthPx: number): number {\n-  return Math.max(2, Math.floor(widthPx / 150));\n-}\n+const MIN_CARD_PX = 180;\n+\n+export function columnsFor(widthPx: number): number {\n+  // Fewer, readable columns beat cramped ones on wide screens:\n+  // the card width floors at MIN_CARD_PX and the count follows.\n+  const byDensity = Math.floor(widthPx / 150);\n+  const byFloor = Math.floor(widthPx / MIN_CARD_PX);\n+  return Math.max(2, Math.min(byDensity, byFloor));\n+}\n*** End Patch',
        },
        result: 'Success. Updated the following files:\nM src/grid/density.ts',
      },
      {
        name: 'shell',
        input: { command: ['bash', '-lc', 'npx vitest run grid'], workdir: '/work/storefront-web' },
        result: ' Test Files  1 passed (1)\n      Tests  12 passed (12)\n   Duration  0.84s',
      },
    ],
    closingText: 'Width-aware floor is in: a card clamps at 180px before the column count drops, so tablets get fewer, readable columns.',
    followUps: [
      {
        // The in-flight ask the Thinking spinner is answering right now.
        userText: 'Run the tablet snapshot suite before closing this out.',
      },
    ],
    diff: {
      files: [{ path: 'src/grid/density.ts', status: 'M', insertions: 9, deletions: 3, binary: false }],
      contents: {
        'src/grid/density.ts': {
          original: [
            'export function columnsFor(widthPx: number): number {',
            '  return Math.max(2, Math.floor(widthPx / 150));',
            '}',
            '',
          ].join('\n'),
          modified: [
            'const MIN_CARD_PX = 180;',
            '',
            'export function columnsFor(widthPx: number): number {',
            '  // Fewer, readable columns beat cramped ones on wide screens:',
            '  // the card width floors at MIN_CARD_PX and the count follows.',
            '  const byDensity = Math.floor(widthPx / 150);',
            '  const byFloor = Math.floor(widthPx / MIN_CARD_PX);',
            '  return Math.max(2, Math.min(byDensity, byFloor));',
            '}',
            '',
          ].join('\n'),
          language: 'typescript',
        },
      },
    },
  },
];

/**
 * The idle and paused sessions' static content, previously inlined in the
 * read-stream handler where the fixture-vocabulary guard could not reach it.
 * Hoisted for the same two reasons as archivedTasksFor: the guard must be able
 * to collect every string these render, and the session registry needs one
 * list of everything that answers.
 */
export const MOCK_IDLE_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_IDLE_SESSION_ID,
  taskId: MOCK_IDLE_TASK_ID,
  userText: 'Summarize the checkout load-test results.',
  assistantText: 'Done. p50 checkout latency held at 0.79ms across 50 concurrent carts; summary written to the task notes.',
  replyText: 'Noted - I will pick that up with the follow-ups.',
  scrollback: claudeTuiFrame([
    '> Summarize the checkout load-test',
    '  results.',
    '',
    TUI_TOOL_BULLET + 'Read(perf/load-test-results.json)',
    '  ⎿ 50 carts, 4 regions',
    '',
    TUI_TEXT_BULLET + 'p50 checkout latency held at 0.79ms',
    '  across 50 concurrent carts. Wrote',
    '  the summary to the task notes.',
    '',
    TUI_TOOL_BULLET + 'Bash(git push origin perf/load-test)',
    '  ⎿ pushed',
    '',
    TUI_TEXT_BULLET + 'Done. Session is idle.',
    '',
  ], { branchTag: 'perf/load-test', done: 'Simmered for 9m 12s · done 4:18 PM', footerExtra: '1 shell' }),
  model: MOCK_MODEL_OPUS,
  usedTokens: 28_000,
  activityState: 'idle',
  // The long-blocked one: exercises the label's hours branch ('4h 7m'), which
  // a rig where every session starts counting from zero never reaches.
  alreadyWaitingForMs: 4 * 60 * 60_000 + 7 * 60_000,
  // And the board has stopped it (protocol 0.28.0): Testing's rows ended the
  // run, so the card wears the stopped pennant, not the envelope. The first
  // message sent into it starts a turn, which clears the mark as the desktop's
  // next turn does.
  stopped: true,
  toolCells: [
    { name: 'Read', input: { file_path: 'perf/load-test-results.json' }, result: '50 carts, 4 regions, 20 minute soak' },
    {
      name: 'Write',
      input: { file_path: 'perf/load-test-summary.md', content: LOAD_TEST_SUMMARY_DOC },
      result: 'The file perf/load-test-summary.md has been created successfully.',
    },
  ],
  closingText: 'Summary written to the task notes, and the two slowest cases have their own follow-up issues. Nothing else outstanding.',
  diff: {
    files: [{ path: 'perf/load-test-summary.md', status: 'A', insertions: 38, deletions: 0, binary: false }],
    contents: {
      'perf/load-test-summary.md': { original: '', modified: LOAD_TEST_SUMMARY_DOC, language: 'markdown' },
    },
  },
};

/**
 * The vault-token module, referenced by BOTH the paused session's Write tool
 * card and its Changes lens - one constant for the same anti-drift reason as
 * SELF_HOST_GUIDE_DOC above.
 */
const VAULT_TOKEN_MODULE = [
  'export interface VaultToken {',
  '  scopedId: string;',
  '  apiVersion: "current" | "legacy";',
  '  legacyCardToken: string;',
  '}',
  '',
  'export async function forCustomer(customerId: string): Promise<VaultToken> {',
  '  return vaultClient.tokenFor(customerId);',
  '}',
  '',
].join('\n');

export const MOCK_PAUSED_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_PAUSED_SESSION_ID,
  taskId: MOCK_PAUSED_TASK_ID,
  userText: 'Migrate card-on-file billing to the vault-scoped payment tokens, keeping the legacy API subscriptions billing through the rollout.',
  thinkingText:
    'The charge path reads the stored card straight from the legacy vault, so the token swap touches every charge call. Safest order: introduce the vault token type, convert chargeStored behind a version check, and only then change the schema - the schema change is the irreversible step.',
  assistantText:
    'Starting with the charge path: converting chargeStored to resolve a vault-scoped token, with a legacy branch so subscriptions on the previous API version keep billing during the rollout.',
  replyText: 'Still paused here. I will fold that in when the migration resumes.',
  scrollback: claudeTuiFrame([
    '> Migrate card-on-file billing to',
    '  vault-scoped payment tokens.',
    '',
    TUI_TOOL_BULLET + 'Read(src/billing/chargeStored.ts)',
    '  ⎿ 41 lines',
    '',
    TUI_TEXT_BULLET + 'Converting the charge path behind',
    '  a version check so legacy',
    '  subscriptions keep billing.',
    '',
    TUI_TOOL_BULLET + 'Write(src/billing/vaultToken.ts)',
    '  ⎿ 28 lines',
    '',
    TUI_TOOL_BULLET + 'Update(src/billing/chargeStored.ts)',
    '  ⎿ 64 insertions, 22 deletions',
    '',
    TUI_TOOL_BULLET + 'Bash(npm run test:unit -- billing)',
    '  ⎿ 38 passed',
    '',
    '> Pause here - I want to review the',
    '  token schema first.',
    '',
    TUI_TEXT_BULLET + 'Paused before the token-schema',
    '  change - resume from the terminal',
    '  when ready.',
    '',
  ], { branchTag: 'feature/vault-token-migration', done: 'Churned for 22m 51s · done 5:03 PM' }),
  model: MOCK_MODEL_FABLE,
  usedTokens: 61_000,
  // The protocol has no paused ActivityStateWire, so the ACTIVITY is 'idle',
  // the closest real state. The park itself rides sessionStatus below, which is
  // where a real desktop reports it.
  activityState: 'idle',
  alreadyWaitingForMs: 26 * 60_000,
  sessionStatus: 'suspended',
  // In Executing, not To Do or Done, so a 0.16.0 desktop offers Resume for it.
  resumable: true,
  toolCells: [
    { name: 'Read', input: { file_path: 'src/billing/chargeStored.ts' }, result: '41 lines' },
    {
      name: 'Write',
      input: { file_path: 'src/billing/vaultToken.ts', content: VAULT_TOKEN_MODULE },
      result: 'The file src/billing/vaultToken.ts has been created successfully.',
    },
    {
      name: 'Edit',
      input: { file_path: 'src/billing/chargeStored.ts' },
      result: 'The file src/billing/chargeStored.ts has been updated successfully.',
    },
    { name: 'Bash', input: { command: 'npm run test:unit -- billing' }, result: 'Tests  38 passed (38)' },
  ],
  closingText: 'The charge path and its unit tests are green on the new token shape. The next edit is the token schema itself.',
  followUps: [
    {
      userText: 'Pause here - I want to review the token schema before you continue.',
      assistantText:
        'Paused midway through the migration, right before the token-schema change. The converted charge path is committed and tested; resume from the terminal when you have reviewed the schema.',
    },
  ],
  diff: {
    files: [
      { path: 'src/billing/chargeStored.ts', status: 'M', insertions: 64, deletions: 22, binary: false },
      { path: 'src/billing/vaultToken.ts', status: 'A', insertions: 28, deletions: 0, binary: false },
    ],
    contents: {
      'src/billing/chargeStored.ts': {
        original: [
          'export async function chargeStored(customerId: string, amount: Money): Promise<ChargeResult> {',
          '  const card = await legacyVault.cardFor(customerId);',
          '  return gateway.charge(card.token, amount);',
          '}',
          '',
        ].join('\n'),
        modified: [
          'export async function chargeStored(customerId: string, amount: Money): Promise<ChargeResult> {',
          '  // Vault-scoped tokens replace raw card tokens: one token per',
          '  // (customer, vault) pair, revocable without reissuing the card.',
          '  const token = await vaultToken.forCustomer(customerId);',
          '  if (token.apiVersion === "legacy") {',
          '    // Subscriptions still billing on the previous API version keep',
          '    // working until the rollout completes across both regions.',
          '    return gateway.charge(token.legacyCardToken, amount);',
          '  }',
          '  return gateway.chargeScoped(token.scopedId, amount);',
          '}',
          '',
        ].join('\n'),
        language: 'typescript',
      },
      'src/billing/vaultToken.ts': {
        original: '',
        // The same constant the chat lens's Write card renders, so the two
        // lenses cannot drift.
        modified: VAULT_TOKEN_MODULE,
        language: 'typescript',
      },
    },
  },
};

/**
 * The storefront project's archived session (checkout-api has its own,
 * MOCK_CHECKOUT_ARCHIVED_SESSION below - distinct stories per Done column on
 * purpose). The Done column's completed-task screen anchors its transcript
 * on the ARCHIVED summary's sessionId, and until these existed that read
 * failed "No such session" - a broken screen one tap into the Done column,
 * which a reviewer told to poke every task will take. Settled and idle by
 * definition; the completed screen renders no composer, so replyText is a
 * formality the registry requires.
 */
function archivedStaticSession(projectId: string): MockStaticSessionSpec {
  return {
    sessionId: `${projectId}-archived-session-1`,
    taskId: `${projectId}-archived-1`,
    userText: 'Cache the product-grid query on the home page - it is our hottest read.',
    assistantText: 'Profiling first: the grid query runs on every home hit and never changes between catalog writes, so a write-purged cache should carry almost all of it.',
    replyText: 'This task is finished - open a new one if the cache needs tuning.',
    scrollback: claudeTuiFrame([
      '> Cache the product-grid query on the',
      '  home page.',
      '',
      TUI_TOOL_BULLET + 'Read(src/home/productGrid.ts)',
      '  ⎿ 96 lines',
      '',
      TUI_TOOL_BULLET + 'Update(src/home/productGrid.ts)',
      '  ⎿ 23 insertions, 4 deletions',
      '',
      TUI_TOOL_BULLET + 'Bash(npm run bench -- home-grid)',
      '  ⎿ cold 240ms -> cached 11ms',
      '',
      TUI_TEXT_BULLET + 'Cache is in with a 60s TTL and a',
      '  purge on catalog writes. Shipped.',
      '',
      '> What invalidates it when the',
      '  catalog changes?',
      '',
      TUI_TOOL_BULLET + 'Grep(purgeHomeGrid)',
      '  ⎿ 2 call sites',
      '',
      TUI_TEXT_BULLET + 'Product edits and price changes',
      '  both purge after commit. The TTL',
      '  is only the backstop.',
      '',
    ], { branchTag: 'perf/home-grid-cache', done: 'Percolated for 1h 2m · done 6:02 PM' }),
    model: MOCK_MODEL_SONNET,
    usedTokens: 42_000,
    activityState: 'idle',
    alreadyWaitingForMs: 3 * 60_000,
    toolCells: [
      { name: 'Read', input: { file_path: 'src/home/productGrid.ts' }, result: '96 lines' },
      {
        name: 'Edit',
        input: { file_path: 'src/home/productGrid.ts' },
        result: 'The file src/home/productGrid.ts has been updated successfully.',
      },
      { name: 'Bash', input: { command: 'npm run bench -- home-grid' }, result: 'cold 240ms -> cached 11ms' },
    ],
    closingText: 'Cache is in with a 60s TTL and a purge on catalog writes. Cold render 240ms, cached 11ms. Shipped.',
    followUps: [
      {
        userText: 'What invalidates the cache when the catalog changes?',
        toolCells: [
          {
            name: 'Grep',
            input: { pattern: 'purgeHomeGrid', output_mode: 'content' },
            result: 'src/catalog/writeProduct.ts:88:  await purgeHomeGrid();\nsrc/catalog/writePrice.ts:41:  await purgeHomeGrid();',
          },
        ],
        closingText:
          'Every catalog write path calls purgeHomeGrid after commit - product edits and price changes both. The 60s TTL is only the backstop for writes that bypass the app, like a manual database fix.',
      },
    ],
  };
}

/**
 * The checkout-api project's OWN archived session. It used to reuse the
 * storefront cache story verbatim, which put an identical task on both Done
 * columns - and a storefront story on the API board - exactly the kind of
 * copy-paste tell a reviewer poking both projects would notice.
 */
const MOCK_CHECKOUT_ARCHIVED_SESSION: MockStaticSessionSpec = {
  sessionId: `${MOCK_PROJECT_2.id}-archived-session-1`,
  taskId: `${MOCK_PROJECT_2.id}-archived-1`,
  userText: 'Checkout totals call the tax service once per line item - batch it.',
  assistantText:
    'Confirming the fan-out first: a 12-item cart makes 12 sequential tax calls, so the win is one batched request per checkout with the per-item breakdown coming back in the response.',
  replyText: 'This task is finished - open a new one if the tax batching needs tuning.',
  scrollback: claudeTuiFrame([
    '> Batch the tax lookup in checkout',
    '  totals.',
    '',
    TUI_TOOL_BULLET + 'Read(src/totals/tax.ts)',
    '  ⎿ 72 lines',
    '',
    TUI_TOOL_BULLET + 'Update(src/totals/tax.ts)',
    '  ⎿ 58 insertions, 19 deletions',
    '',
    TUI_TOOL_BULLET + 'Bash(npm run bench -- totals)',
    '  ⎿ p95 84ms -> 31ms',
    '',
    TUI_TEXT_BULLET + 'One batched tax call per checkout',
    '  now, with the per-item breakdown',
    '  from the response. Shipped.',
    '',
    '> What happens if the batch call',
    '  fails?',
    '',
    TUI_TEXT_BULLET + 'One retry, then it falls back to',
    '  the per-item path so a checkout',
    '  never blocks on the batch.',
    '',
  ], { branchTag: 'perf/tax-lookup-batching', done: 'Brewed for 34m 10s · done 3:34 PM' }),
  model: MOCK_MODEL_FABLE,
  usedTokens: 36_000,
  activityState: 'idle',
  alreadyWaitingForMs: 71 * 60_000,
  toolCells: [
    { name: 'Read', input: { file_path: 'src/totals/tax.ts' }, result: '72 lines' },
    {
      name: 'Edit',
      input: { file_path: 'src/totals/tax.ts' },
      result: 'The file src/totals/tax.ts has been updated successfully.',
    },
    { name: 'Bash', input: { command: 'npm run bench -- totals' }, result: 'p95 84ms -> 31ms over 5 runs' },
  ],
  closingText:
    'Totals make one batched tax call per checkout now, with the per-item breakdown taken from the batch response. Bench p95 dropped from 84ms to 31ms. Shipped.',
  followUps: [
    {
      userText: 'What happens if the batch call fails?',
      closingText:
        'One retry, then it falls back to the per-item path, so a checkout never blocks on the batch endpoint. The fallback is covered by its own test.',
    },
  ],
};

export const MOCK_ARCHIVED_STATIC_SESSIONS: MockStaticSessionSpec[] = [
  archivedStaticSession(MOCK_PROJECT.id),
  MOCK_CHECKOUT_ARCHIVED_SESSION,
];

/**
 * The codex session's Changes lens, and the anchor its transcript's
 * apply_patch envelopes are BUILT from (codexAddFilePatch below), so the
 * chat's patch cards and the diff lens cannot drift apart.
 */
export const MOCK_CODEX_SESSION_DIFF: MockStaticSessionDiff = {
  files: [
    { path: 'src/http/retryPolicy.ts', status: 'A', insertions: 52, deletions: 0, binary: false },
    { path: 'src/http/client.ts', status: 'M', insertions: 8, deletions: 31, binary: false },
  ],
  contents: {
    'src/http/retryPolicy.ts': {
      original: '',
      modified: [
        'export interface RetryPolicy {',
        '  attempts: number;',
        '  baseDelayMs: number;',
        '  retryOn: (status: number) => boolean;',
        '}',
        '',
        'export const DEFAULT_POLICY: RetryPolicy = {',
        '  attempts: 3,',
        '  baseDelayMs: 200,',
        '  retryOn: (status) => status >= 500 || status === 429,',
        '};',
        '',
        'export async function withRetry<T>(policy: RetryPolicy, run: () => Promise<T>): Promise<T> {',
        '  let lastError: unknown;',
        '  for (let attempt = 0; attempt < policy.attempts; attempt += 1) {',
        '    try {',
        '      return await run();',
        '    } catch (error) {',
        '      lastError = error;',
        '      await delay(policy.baseDelayMs * 2 ** attempt);',
        '    }',
        '  }',
        '  throw lastError;',
        '}',
        '',
      ].join('\n'),
      language: 'typescript',
    },
    'src/http/client.ts': {
      original: [
        'async function request(url: string, init: RequestInit): Promise<Response> {',
        '  for (let attempt = 0; attempt < 3; attempt += 1) {',
        '    const response = await fetch(url, init);',
        '    if (response.ok) return response;',
        '  }',
        '  throw new Error("request failed");',
        '}',
        '',
      ].join('\n'),
      modified: [
        'import { DEFAULT_POLICY, withRetry } from "./retryPolicy";',
        '',
        'async function request(url: string, init: RequestInit): Promise<Response> {',
        '  return withRetry(DEFAULT_POLICY, () => fetchOrThrow(url, init));',
        '}',
        '',
      ].join('\n'),
      language: 'typescript',
    },
  },
};

/** Codex's apply_patch envelope for a NEW file, built from the same contents the Changes lens serves. */
function codexAddFilePatch(path: string, content: string): string {
  const body = content
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => `+${line}`)
    .join('\n');
  return `*** Begin Patch\n*** Add File: ${path}\n${body}\n*** End Patch`;
}

/** Codex's apply_patch envelope rewriting an existing file, from the same before/after the Changes lens serves. */
function codexUpdateFilePatch(path: string, original: string, modified: string): string {
  const removed = original
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => `-${line}`)
    .join('\n');
  const added = modified
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => `+${line}`)
    .join('\n');
  return `*** Begin Patch\n*** Update File: ${path}\n@@\n${removed}\n${added}\n*** End Patch`;
}

/**
 * The codex session's structured transcript. Steady-state Codex parses a
 * transcript like every other adapter, so this session demonstrates the other
 * chat flavor: Codex-native function calls (`shell` argv arrays,
 * `update_plan`, `apply_patch` envelopes) exactly as the desktop's rollout
 * parser passes them through, stamped 'Codex CLI' the way transcript-service
 * stamps every assistant entry with the adapter displayName. No thinking
 * blocks on purpose - real rollouts carry encrypted reasoning with empty
 * summaries, so a parsed Codex transcript almost never shows one.
 *
 * The final turn is a user message ALONE: that is the turn the terminal's
 * working spinner (codexTuiFrame) is streaming right now, so the chat lens
 * ends the way a genuinely in-flight session does - last prompt, then the
 * live tail.
 */
export const MOCK_CODEX_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_CODEX_SESSION_ID,
  taskId: MOCK_CODEX_TASK_ID,
  userText: 'Extract the retry policy out of the HTTP client - three call sites have drifted apart on backoff.',
  assistantText: 'Mapping the drift first: I want all three retry loops side by side before choosing the policy shape.',
  replyText: 'Adding that to the http sweep in this pass.',
  toolCells: [
    {
      name: 'update_plan',
      input: {
        plan: [
          { step: 'Map the three retry loops in src/http', status: 'in_progress' },
          { step: 'Add retryPolicy.ts with one shared backoff', status: 'pending' },
          { step: 'Point request() at withRetry', status: 'pending' },
          { step: 'Run the http suite', status: 'pending' },
        ],
      },
      result: 'Plan updated',
    },
    {
      name: 'shell',
      input: { command: ['bash', '-lc', 'rg -n "attempt" src/http'], workdir: '/work/storefront-web' },
      result:
        'src/http/client.ts:14:  for (let attempt = 0; attempt < 3; attempt += 1) {\nsrc/http/uploads.ts:52:  let attempt = 0; // linear 500ms backoff\nsrc/http/webhooks.ts:31:  let tries = 0; // caps at 5, no backoff',
    },
    {
      name: 'shell',
      input: { command: ['bash', '-lc', 'sed -n "1,20p" src/http/client.ts'], workdir: '/work/storefront-web' },
      result: MOCK_CODEX_SESSION_DIFF.contents['src/http/client.ts'].original,
    },
    {
      name: 'apply_patch',
      input: {
        input: codexAddFilePatch('src/http/retryPolicy.ts', MOCK_CODEX_SESSION_DIFF.contents['src/http/retryPolicy.ts'].modified),
      },
      result: 'Success. Updated the following files:\nA src/http/retryPolicy.ts',
    },
    {
      name: 'apply_patch',
      input: {
        input: codexUpdateFilePatch(
          'src/http/client.ts',
          MOCK_CODEX_SESSION_DIFF.contents['src/http/client.ts'].original,
          MOCK_CODEX_SESSION_DIFF.contents['src/http/client.ts'].modified,
        ),
      },
      result: 'Success. Updated the following files:\nM src/http/client.ts',
    },
    {
      name: 'shell',
      input: { command: ['bash', '-lc', 'npx vitest run http'], workdir: '/work/storefront-web' },
      result: ' Test Files  3 passed (3)\n      Tests  12 passed (12)\n   Duration  1.94s',
    },
  ],
  closingText:
    'The policy object is extracted: DEFAULT_POLICY retries three times with 200ms exponential backoff on 5xx and 429, and request() now delegates to withRetry. All 12 http tests pass.',
  followUps: [
    {
      userText: 'Do the upload and webhook paths use the shared policy now too?',
      toolCells: [
        {
          name: 'shell',
          input: { command: ['bash', '-lc', 'rg -n "withRetry" src/http'], workdir: '/work/storefront-web' },
          result:
            'src/http/client.ts:4:  return withRetry(DEFAULT_POLICY, () => fetchOrThrow(url, init));\nsrc/http/uploads.ts:57:  return withRetry(UPLOAD_POLICY, () => putChunk(chunk));\nsrc/http/webhooks.ts:33:  return withRetry(DEFAULT_POLICY, () => deliver(event));',
        },
      ],
      closingText:
        'Yes - uploads keep their own UPLOAD_POLICY (five attempts, linear 500ms, sized for large bodies) and webhooks share DEFAULT_POLICY. The hand-rolled loops are gone.',
    },
    {
      // The in-flight turn: a prompt with no reply yet, because the reply is
      // what the terminal's spinner is producing as the reviewer watches.
      userText: 'Sweep the rest of src/http for leftover hand-rolled backoff and tidy what you find.',
    },
  ],
  // The terminal never serves this string (the read-stream handler serves the
  // live codexTuiFrame), but if that special case were ever removed the lens
  // would still show the same TUI rather than going blank.
  scrollback: codexTuiFrame(0),
  model: MOCK_MODEL_CODEX,
  usedTokens: 15_000,
  activityState: 'thinking',
  diff: MOCK_CODEX_SESSION_DIFF,
};

/**
 * The idempotency middleware, referenced by BOTH the opencode session's write
 * tool card and its Changes lens - one constant, same anti-drift reasoning as
 * SELF_HOST_GUIDE_DOC.
 */
const IDEMPOTENCY_MODULE = [
  'import type { RequestHandler } from "express";',
  '',
  'import { findByKey, reserveKey } from "../db/idempotency";',
  '',
  '// A retried charge replays the stored result instead of charging again.',
  'export function idempotent(): RequestHandler {',
  '  return async (request, response, next) => {',
  '    const key = request.header("Idempotency-Key");',
  '    if (!key) return next();',
  '    const existing = await findByKey(key);',
  '    if (existing) return response.status(existing.status).json(existing.body);',
  '    await reserveKey(key);',
  '    next();',
  '  };',
  '}',
  '',
].join('\n');

/**
 * A deep OpenCode session on the second project. Agent variety is now
 * legitimate to demonstrate (every adapter parses a transcript), and OpenCode
 * is the flavor whose tool names are lowercase (`read`, `edit`, `write`,
 * `bash`) - a different ToolCallCard rendering path than Claude's capitalized
 * names or Codex's function envelopes.
 */
export const MOCK_OPENCODE_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: 'mock-session-opencode',
  taskId: 'mock-task-opencode',
  agentName: 'OpenCode',
  userText: 'Make the charge endpoint idempotent - clients that retry on timeout are double charging.',
  replyText: 'Noted - I will fold that into the idempotency pass before it ships.',
  thinkingText:
    'A retried POST /charges is the same request twice, so the fix is a reservation keyed on the Idempotency-Key header: first request reserves the key and charges, the retry finds the reservation and replays the stored result. The insert has to be race-safe, which means a unique index, not a read-then-write.',
  assistantText:
    'Reproducing first: firing the same charge twice with one Idempotency-Key should return one charge, and today it inserts two rows.',
  toolCells: [
    { name: 'read', input: { filePath: 'src/routes/charges.ts' }, result: '88 lines' },
    {
      name: 'bash',
      input: { command: 'rg -n "INSERT INTO charges" src', description: 'Find the charge insert' },
      result: 'src/db/charges.ts:41:    INSERT INTO charges (id, cart_id, amount_cents)',
    },
    {
      name: 'write',
      input: { filePath: 'src/middleware/idempotency.ts', content: IDEMPOTENCY_MODULE },
      result: 'Created src/middleware/idempotency.ts',
    },
    {
      name: 'edit',
      input: {
        filePath: 'src/routes/charges.ts',
        oldString: 'router.post("/charges", createCharge);',
        newString: 'router.post("/charges", idempotent(), createCharge);',
      },
      result: 'Edited src/routes/charges.ts',
    },
    {
      name: 'bash',
      input: { command: 'npm test -- charges', description: 'Run the charge suite' },
      result: '14 passed, 0 failed',
    },
  ],
  closingText:
    'Charges are idempotent: a repeated Idempotency-Key replays the stored result instead of inserting a second charge. The suite covers the replay and the fresh-key path.',
  followUps: [
    {
      userText: 'What happens when two requests race on the same key?',
      toolCells: [
        {
          name: 'bash',
          input: { command: 'npm test -- idempotency.race', description: 'Race two charges on one key' },
          result: '2 passed, 0 failed',
        },
      ],
      closingText:
        'The reservation insert is guarded by the unique index on the key, so the loser of the race gets a conflict and replays the winner once it lands. The race test pins both orderings.',
    },
    {
      // The in-flight ask the working spinner is answering right now.
      userText: 'Write the race behavior into the payments runbook.',
    },
  ],
  scrollback: [
    'opencode 1.4 · checkout-api',
    '',
    '> Make the charge endpoint idempotent',
    '  - retrying clients double charge.',
    '',
    TUI_TOOL_BULLET + 'read src/routes/charges.ts',
    '  88 lines',
    '',
    TUI_TOOL_BULLET + 'bash rg -n "INSERT INTO charges"',
    '  src/db/charges.ts:41',
    '',
    TUI_TEXT_BULLET + 'Reproduced: two identical charges',
    '  insert two rows. Reserving the',
    '  idempotency key before the insert.',
    '',
    TUI_TOOL_BULLET + 'write src/middleware/idempotency.ts',
    '  17 lines',
    '',
    TUI_TOOL_BULLET + 'edit src/routes/charges.ts',
    '  +2 -1',
    '',
    TUI_TOOL_BULLET + 'bash npm test -- charges',
    '  14 passed, 0 failed',
    '',
    '> What happens when two requests race',
    '  on the same key?',
    '',
    TUI_TOOL_BULLET + 'bash npm test -- idempotency.race',
    '  2 passed, 0 failed',
    '',
    TUI_TEXT_BULLET + 'The unique index on key settles',
    '  the race: the loser replays the',
    '  winner once it lands.',
    '',
    '> Write the race behavior into the',
    '  payments runbook.',
    '',
    TUI_GRAY + '∴ working' + TUI_RESET,
    '',
    TUI_DARK + '╭' + '─'.repeat(activeGrid().cols - 2) + '╮' + TUI_RESET,
    TUI_DARK + '│' + TUI_RESET + ' >'.padEnd(activeGrid().cols - 2, ' ') + TUI_DARK + '│' + TUI_RESET,
    TUI_DARK + '╰' + '─'.repeat(activeGrid().cols - 2) + '╯' + TUI_RESET,
    TUI_GRAY + '  opencode 1.4 · sonnet-5 · 47k tokens' + TUI_RESET,
  ].join('\r\n'),
  model: MOCK_MODEL_SONNET,
  usedTokens: 47_000,
  activityState: 'thinking',
  diff: {
    files: [
      { path: 'src/middleware/idempotency.ts', status: 'A', insertions: 17, deletions: 0, binary: false },
      { path: 'src/routes/charges.ts', status: 'M', insertions: 2, deletions: 1, binary: false },
    ],
    contents: {
      'src/middleware/idempotency.ts': { original: '', modified: IDEMPOTENCY_MODULE, language: 'typescript' },
      'src/routes/charges.ts': {
        original: [
          'import { createCharge } from "../billing/createCharge";',
          '',
          'router.post("/charges", createCharge);',
          '',
        ].join('\n'),
        modified: [
          'import { createCharge } from "../billing/createCharge";',
          'import { idempotent } from "../middleware/idempotency";',
          '',
          'router.post("/charges", idempotent(), createCharge);',
          '',
        ].join('\n'),
        language: 'typescript',
      },
    },
  },
};

/**
 * The gemini session's structured transcript: reminder-email dedupe on the
 * storefront. Tool shapes are Gemini-native, exactly as the desktop's parser
 * passes them through from the CLI's message log: snake_case function names
 * (`read_file`, `search_file_content`, `replace`, `run_shell_command`) with
 * their real argument keys, and a thinking block in the parser's
 * `subject: description` shape (Gemini thoughts carry both). The final turn
 * is the in-flight regression-test ask the TUI's spinner is working on.
 */
export const MOCK_GEMINI_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_GEMINI_SESSION_ID,
  taskId: MOCK_GEMINI_TASK_ID,
  agentName: 'Gemini CLI',
  userText: 'Dedupe the abandoned-cart reminder emails - some customers get three copies in one evening.',
  thinkingText:
    'Reminder fan-out: each open cart enqueues its own reminder job, so a customer with three carts gets three emails. The enqueue side is behaving as designed, which means the fix belongs at send time - one send per customer per evening, listing every open cart.',
  assistantText:
    'Mapping where reminder jobs are enqueued before touching the scheduler. If every cart enqueues its own job, the dedupe belongs at send time, not enqueue time.',
  replyText: 'Folding that into the reminder dedupe before it ships.',
  toolCells: [
    {
      name: 'read_file',
      input: { absolute_path: '/work/storefront-web/src/email/reminders.ts' },
      result: '164 lines. sendReminders() drains the queue and sends one email per job with no grouping.',
    },
    {
      name: 'search_file_content',
      input: { pattern: 'enqueueReminder', path: 'src' },
      result: 'src/cart/abandon.ts:71:  enqueueReminder(cart.id);\nsrc/checkout/timeout.ts:39:  enqueueReminder(cart.id);',
    },
    {
      name: 'replace',
      input: {
        file_path: 'src/email/reminders.ts',
        // The same hunk the Changes lens shows for this file, so the chat's
        // tool card and the diff describe one edit.
        old_string: '  for (const job of jobs) {\n    await sendCartReminder(job.cartId);\n  }',
        new_string:
          '  // One email per customer per evening, however many carts are open:\n  // each open cart enqueues its own job, so group before sending.\n  const byCustomer = new Map<string, ReminderJob[]>();\n  for (const job of jobs) {\n    const group = byCustomer.get(job.customerId) ?? [];\n    group.push(job);\n    byCustomer.set(job.customerId, group);\n  }\n  for (const [customerId, group] of byCustomer) {\n    await sendCartReminder(customerId, group.map((job) => job.cartId));\n  }',
      },
      result: 'Successfully modified file: /work/storefront-web/src/email/reminders.ts (1 replacements).',
    },
    {
      name: 'run_shell_command',
      input: { command: 'npx vitest run email', description: 'Run the email suite' },
      result: ' Test Files  2 passed (2)\n      Tests  11 passed (11)\n   Duration  1.12s',
    },
  ],
  closingText:
    'Sends are grouped per customer per evening now: the drain collects every job for a customer and sends one email listing all of their open carts. The email suite passes.',
  followUps: [
    {
      userText: 'How many customers were actually getting duplicates?',
      toolCells: [
        {
          name: 'run_shell_command',
          input: { command: 'node scripts/reminderStats.mjs --since 7d', description: 'Count duplicate reminder sends' },
          result: 'last 7 days: 18,204 reminders · 412 customers received 2+ in one evening (2.3%)',
        },
      ],
      closingText:
        'About 2.3% of reminded customers - 412 in the last week - got two or more in one evening, every one of them with multiple open carts. The grouping removes all of those.',
    },
    {
      // The in-flight turn the TUI's spinner is answering.
      userText: 'Add a regression test that a customer with two carts gets exactly one email.',
    },
  ],
  // The terminal serves the live geminiTuiFrame; this keeps the lens whole if
  // that special case were ever removed, same reasoning as the codex spec.
  scrollback: geminiTuiFrame(0),
  model: MOCK_MODEL_GEMINI,
  usedTokens: 21_000,
  activityState: 'thinking',
  diff: {
    files: [{ path: 'src/email/reminders.ts', status: 'M', insertions: 11, deletions: 3, binary: false }],
    contents: {
      'src/email/reminders.ts': {
        original: [
          'export async function sendReminders(): Promise<void> {',
          '  const jobs = await reminderQueue.drain();',
          '  for (const job of jobs) {',
          '    await sendCartReminder(job.cartId);',
          '  }',
          '}',
          '',
        ].join('\n'),
        modified: [
          'export async function sendReminders(): Promise<void> {',
          '  const jobs = await reminderQueue.drain();',
          '  // One email per customer per evening, however many carts are open:',
          '  // each open cart enqueues its own job, so group before sending.',
          '  const byCustomer = new Map<string, ReminderJob[]>();',
          '  for (const job of jobs) {',
          '    const group = byCustomer.get(job.customerId) ?? [];',
          '    group.push(job);',
          '    byCustomer.set(job.customerId, group);',
          '  }',
          '  for (const [customerId, group] of byCustomer) {',
          '    await sendCartReminder(customerId, group.map((job) => job.cartId));',
          '  }',
          '}',
          '',
        ].join('\n'),
        language: 'typescript',
      },
    },
  },
};

/**
 * A queued session has RUN nothing, so every content field here is empty and
 * that emptiness is the fixture. No scrollback: the placeholder holds no PTY,
 * so the desktop serializes an empty frame. No assistant turn: the seed
 * transcript builder skips the assistant cell when both its texts are empty,
 * leaving the user's prompt alone on the chat lens, which is exactly what a
 * real desktop can serve before the agent starts. No tokens spent either.
 */
export const MOCK_QUEUED_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_QUEUED_SESSION_ID,
  taskId: MOCK_QUEUED_TASK_ID,
  userText: 'Add a low-stock badge to the product grid, driven by the warehouse feed.',
  assistantText: '',
  replyText: 'Still waiting on a free slot - I will pick this up the moment one opens.',
  scrollback: '',
  model: MOCK_MODEL_SONNET,
  usedTokens: 0,
  // Idle, because that is what the placeholder genuinely reports. The queue is
  // carried by sessionStatus below and by nothing else - if this fixture ever
  // starts implying the state through snippet text instead, it has stopped
  // testing the thing it exists for.
  activityState: 'idle',
  alreadyWaitingForMs: 3 * 60_000,
  sessionStatus: 'queued',
};

const MOCK_QUEUED_RESUME_LAST_WORD =
  'PR #214 is green on the commit I pushed. Moving it to Merge for the squash once the slot frees up.';

/**
 * A queued resume (see MOCK_QUEUED_RESUME_SESSION_ID): its agent ran in
 * Testing, was moved into Merge while Merge's one slot was taken, and waits to
 * resume the same conversation. The transcript is that earlier run. The
 * scrollback is empty and no usage is served, because the placeholder holds no
 * PTY and no agent has reported a model under this id yet.
 */
export const MOCK_QUEUED_RESUME_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_QUEUED_RESUME_SESSION_ID,
  taskId: MOCK_QUEUED_RESUME_TASK_ID,
  userText: 'Get the refund-webhook retries PR green, then hand it to Merge.',
  assistantText: MOCK_QUEUED_RESUME_LAST_WORD,
  replyText: 'Waiting for Merge to free up - I will pick the squash up from here.',
  scrollback: '',
  model: MOCK_MODEL_SONNET,
  usedTokens: 0,
  // What the placeholder reports: idle, with the queue carried by
  // sessionStatus alone, exactly as on the never-run queued session above.
  activityState: 'idle',
  alreadyWaitingForMs: 6 * 60_000,
  sessionStatus: 'queued',
  resuming: true,
  previewAtSubscribe: MOCK_QUEUED_RESUME_LAST_WORD,
};

/**
 * The blocked start's conversation (see MOCK_BLOCKED_START_TASK_ID). Not in
 * MOCK_STATIC_SESSIONS: like any conversation a person paused, nothing
 * answers under its id until a Resume binds a successor to it.
 */
export const MOCK_BLOCKED_START_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_BLOCKED_START_SESSION_ID,
  taskId: MOCK_BLOCKED_START_TASK_ID,
  userText: 'Backfill the missing refund reason codes from their support tickets.',
  assistantText: 'Mapped the first 40 refunds to their tickets. The ticket tags line up with the reason codes for all but three.',
  replyText: 'Picking the backfill up from the three refunds that need a closer look.',
  scrollback: '',
  model: MOCK_MODEL_SONNET,
  usedTokens: 9_000,
  activityState: 'idle',
};

/** Every session that answers from static content: the extras, codex, opencode, gemini, idle, paused, both queued, and the archived pair. */
export const MOCK_STATIC_SESSIONS: MockStaticSessionSpec[] = [
  ...MOCK_EXTRA_THINKING_SESSIONS,
  MOCK_CODEX_STATIC_SESSION,
  MOCK_OPENCODE_STATIC_SESSION,
  MOCK_GEMINI_STATIC_SESSION,
  MOCK_IDLE_STATIC_SESSION,
  MOCK_PAUSED_STATIC_SESSION,
  MOCK_QUEUED_STATIC_SESSION,
  MOCK_QUEUED_RESUME_STATIC_SESSION,
  ...MOCK_ARCHIVED_STATIC_SESSIONS,
];

/**
 * The desktop stamps every assistant entry with the adapter's displayName
 * (transcript-service attaches `agentName: adapter.displayName` at serve
 * time), so these are the real strings: 'Codex CLI', never a bare 'Codex'.
 */
function staticSessionAgentName(spec: MockStaticSessionSpec): string {
  if (spec.agentName) return spec.agentName;
  return spec.model === MOCK_MODEL_CODEX ? 'Codex CLI' : 'Claude Code';
}

/**
 * When each session first needed the user, mirroring the desktop's `since`.
 *
 * THE POINT OF THIS MAP is that the value must SURVIVE a permission <-> idle
 * crossing and a re-subscribe. On a real desktop `since` spans both without
 * resetting, while the phone's fallback (`enteredSectionAt`) resets on each -
 * so a mock that emitted a fresh `Date.now()` every time would agree with the
 * fallback exactly, and a broken primary path would be indistinguishable from
 * a working one in the rig and in the shipped demo. That is the bug this map
 * exists to keep visible. Module-level so the subscribe snapshot and the live
 * events cannot disagree. Cleared the moment a session goes back to work.
 */
const waitingSinceBySessionId = new Map<string, number>();

/**
 * Anchored at MODULE LOAD, deliberately, not at `createMockDesktop`.
 *
 * `createMockDesktop` runs inside `openConnection` (connectionManager.ts), and
 * the connection is disposed on background and reopened on foreground - so a
 * per-construction anchor would restart every wait clock on each app switch,
 * dropping a demo row from '4h 12m' back to '4h 7m'. That is precisely the
 * resetting behaviour `reason.since` exists to avoid (it is what the phone's
 * `enteredSectionAt` fallback does), reintroduced in the one build App Review
 * sees. A process-lifetime anchor makes a static session's wait survive a
 * reconnect exactly as a real desktop's would.
 */
const MOCK_WAIT_EPOCH_MS = Date.now();

/**
 * A static session's wait start: fixed for the life of the process.
 *
 * `alreadyWaitingForMs` is a DURATION, unlike the epoch instants this returns
 * and that `selectWaitingSince` / `TaskCard`'s `waitingSinceMs` deal in. It
 * seeds the session as having ALREADY been waiting when the app launched, so
 * the feed shows a plausible spread (minutes through hours) instead of every
 * row counting up from zero together - which would never exercise the hours
 * formatting at all, and would sit under `WaitLabel`'s `MINIMUM_VISIBLE_MS`
 * floor for the first minute of every run.
 */
function staticWaitingSince(spec: MockStaticSessionSpec): number | undefined {
  if (spec.activityState !== 'idle') return undefined;
  return MOCK_WAIT_EPOCH_MS - (spec.alreadyWaitingForMs ?? 0);
}

/**
 * The STREAMING session's wait start, which unlike a static session's is
 * genuinely dynamic: it begins when the scenario raises its prompt and must
 * survive the permission <-> idle crossing without resetting (the whole point
 * of the field), then clear when the agent goes back to work.
 */
function waitingSinceFor(sessionId: string, waiting: boolean): number | undefined {
  if (!waiting) {
    waitingSinceBySessionId.delete(sessionId);
    return undefined;
  }
  const existing = waitingSinceBySessionId.get(sessionId);
  if (existing !== undefined) return existing;
  const since = Date.now();
  waitingSinceBySessionId.set(sessionId, since);
  return since;
}

/**
 * A static session's subscribe snapshot. `usageReported` false sends no usage,
 * which is what a desktop serves for a session whose agent has not reported a
 * model yet - the card's "Starting agent..." (or, for a resume, "Resuming
 * agent...") face. Every seeded session has reported long ago.
 */
export function staticSessionSnapshot(spec: MockStaticSessionSpec, wantsTerminal: boolean, usageReported = true): ReadStreamResponsePayload {
  const since = staticWaitingSince(spec);
  return {
    scrollback: wantsTerminal ? spec.scrollback : '',
    activity:
      spec.activityState === 'idle'
        ? { state: 'idle', reason: spec.stopped === true ? { kind: 'idle', since, stopped: true } : { kind: 'idle', since } }
        : { state: 'thinking', reason: { kind: 'turn-active' } },
    usage: usageReported ? mockUsage(spec.usedTokens, spec.model) : null,
    awaitedPromptId: null,
    ptyDimensions: activeGrid(),
    sessionStatus: spec.sessionStatus ?? 'running',
    // A 0.16.0 desktop sends both on every snapshot.
    resuming: spec.resuming ?? false,
    resumable: spec.resumable ?? false,
  };
}

interface MockStaticSessionState {
  spec: MockStaticSessionSpec;
  transcript: TranscriptEntryWire[];
  revision: number;
  /** False only for a just-resumed successor whose agent has not reported its model yet (see staticSessionSnapshot). */
  usageReported: boolean;
}

/** The seed a static session's MUTABLE transcript starts from; sent messages append after it. */
function staticSessionSeedTranscript(spec: MockStaticSessionSpec): TranscriptEntryWire[] {
  const agentName = staticSessionAgentName(spec);
  const model = spec.model.displayName;
  // The spec's top-level fields ARE the first turn; followUps continue it.
  const turns: MockStaticSessionTurn[] = [
    {
      userText: spec.userText,
      thinkingText: spec.thinkingText,
      assistantText: spec.assistantText,
      toolCells: spec.toolCells,
      closingText: spec.closingText,
    },
    ...(spec.followUps ?? []),
  ];
  const stepsFor = (turn: MockStaticSessionTurn): number =>
    1 +
    (turn.assistantText || turn.thinkingText ? 1 : 0) +
    (turn.toolCells?.length ?? 0) * 2 +
    (turn.closingText ? 1 : 0);
  // Oldest first, ~30s apart, ending in the recent past - the cadence of a
  // session that worked and settled, not a burst stamped at load time.
  const cells: TranscriptEntryWire[] = [];
  const stepMs = 30_000;
  const totalSteps = turns.reduce((sum, turn) => sum + stepsFor(turn), 0);
  let step = 0;
  const nextTs = (): number => Date.now() - (totalSteps - step++) * stepMs - 120_000;
  turns.forEach((turn, turnIndex) => {
    const turnNumber = turnIndex + 1;
    cells.push({ kind: 'user', uuid: `${spec.sessionId}-user-${turnNumber}`, ts: nextTs(), text: turn.userText });
    if (turn.assistantText || turn.thinkingText) {
      cells.push({
        kind: 'assistant',
        uuid: `${spec.sessionId}-assistant-${turnNumber}`,
        ts: nextTs(),
        agentName,
        model,
        blocks: [
          ...(turn.thinkingText ? [{ type: 'thinking' as const, text: turn.thinkingText }] : []),
          ...(turn.assistantText ? [{ type: 'text' as const, text: turn.assistantText }] : []),
        ],
      });
    }
    (turn.toolCells ?? []).forEach((toolCell, index) => {
      const toolUseId = `${spec.sessionId}-tooluse-${turnNumber}-${index + 1}`;
      cells.push({
        kind: 'assistant',
        uuid: `${spec.sessionId}-tool-${turnNumber}-${index + 1}`,
        ts: nextTs(),
        agentName,
        model,
        blocks: [{ type: 'tool_use', id: toolUseId, name: toolCell.name, input: toolCell.input }],
      });
      cells.push({
        kind: 'tool_result',
        uuid: `${spec.sessionId}-result-${turnNumber}-${index + 1}`,
        ts: nextTs(),
        toolUseId,
        ...(toolCell.isError ? { isError: true } : {}),
        content: toolCell.result,
      });
    });
    if (turn.closingText) {
      cells.push({
        kind: 'assistant',
        uuid: `${spec.sessionId}-closing-${turnNumber}`,
        ts: nextTs(),
        agentName,
        model,
        blocks: [{ type: 'text', text: turn.closingText }],
      });
    }
  });
  return cells;
}

/** The seed builder, for tests that need a session's pre-mutation length or shape. */
export function staticSessionSeedTranscriptForTest(spec: MockStaticSessionSpec): TranscriptEntryWire[] {
  return staticSessionSeedTranscript(spec);
}

/**
 * The grid every mock session reports (210x48), and why the capture behind it
 * was recorded at 66x48.
 *
 * The mirror draws every grid of 48 rows or fewer in ONE reference cell: the
 * cell at which the desktop's resting grid, 210x48, fills the terminal pane's
 * HEIGHT (scripts/xterm-page/state.js, fontGeometry.js). So the font, and with
 * it how many columns are visible, is a property of the SCREEN, not of the
 * grid, and a grid fills the pane only with 48 rows and at least the screen's
 * visible columns. Anything less leaves terminal background below and to the
 * right: the 44x38 capture this replaced filled 49-64% of the width (44 of 69
 * to 90 visible columns) and 79% of the height of every store shelf once the
 * reference cell landed, while the guard test still modelled the old per-grid
 * fit and stayed green (task #100).
 *
 * Visible columns at the reference cell, MEASURED off the store captures
 * (xterm floors the cell to whole device pixels, which is why the iPhone shows
 * 69 rather than the 66 a font-times-0.6 estimate gives):
 *
 *   shelf            | font | cell         | visible columns
 *   iPhone 6.9-inch  | 11px | 19px at 3x   | 69
 *   Android phone    |  7px | 12px at 3x   | 90
 *   Android 7-inch   | 14px | 14px at 1.75x| 77
 *   Android 10-inch  | 15px | 18px at 2x   | 80 (a 4096 texture limit caps the font)
 *
 * So the capture is RECORDED at 66 columns, inside the narrowest shelf with
 * three to spare: that is where Claude Code wraps its prose and sizes its diff
 * box, so no word can reach a pane edge. It is ANNOUNCED at 210x48, the grid a
 * real session rests at while a phone streams it (the desktop's
 * RESTING_GRID_COLS/ROWS), and scripts/buildTerminalFixture.mjs widens the
 * seed to it: rules and diff bands run out to the new edge, every recorded cell
 * stays where it was. The store shot is then exactly what a phone shows for a
 * session at rest, edge to edge on every shelf.
 * tests/unit/storeScreenshots.test.ts holds this table and fails if the grid
 * stops filling a shelf or any text crosses the narrowest one.
 *
 * What it costs: the Android phone shelf has the shortest pane, so it renders
 * at 7px. One cell for every open is a product rule, not a fixture choice; if
 * 7px reads too small in the listing, that is a question for the mirror.
 *
 * ONE recording, replayed by every mode.
 *
 * An earlier revision carried two - a 120x30 capture for `dev:mock` and a
 * narrow one for `dev:shots` - on the argument that the debugging rig should
 * behave like a real wide desktop, pan and all. On a device that read as a
 * frame clipped down its right edge, because Claude Code had laid its prose out
 * across all 120 columns, and it doubled the ways the reported grid could
 * disagree with the bytes. The widened capture is not that: its text stays
 * inside 66 columns and only rules, bands and borders run past them, so it
 * renders whole on every phone while reporting the same grid a real resting
 * session does.
 */
export function activeCapture(): RecordedTerminalCapture {
  return CLAUDE_CAPTURE_SHOTS;
}

/**
 * The grid EVERY mock session reports.
 *
 * Derived from the capture rather than written down twice, and shared by the
 * static sessions too: they carry plain-text scrollback with no grid of their
 * own, and letting them announce a different one would mean a single mock
 * desktop claiming two pane sizes.
 *
 * The authored frames draw at it as well (claudeTuiFrame, the Codex, Gemini
 * and opencode boxes), so their rules run to the grid edge and whatever they
 * right-align - claudeTuiFrame's branch tag, a box's right border - sits past
 * every phone screen until panned to. That is deliberate: it is where a real
 * 210-column session puts them.
 */
export function activeGrid(): { cols: number; rows: number } {
  const capture = activeCapture();
  return { cols: capture.cols, rows: capture.rows };
}

/**
 * The scrollback a subscriber receives.
 *
 * A single self-contained frame, not a transcript of lines: Claude Code runs
 * full-screen in the alt buffer and repaints incrementally, so there is no
 * "first N lines" to seed. This is the same artifact a real desktop sends (its
 * headless parser serializes the live grid), which is why the lens looks like a
 * session already in progress the instant it mounts rather than filling from
 * empty - a capture taken during the fill showed three lines adrift in black.
 */
function mockTerminalScrollback(): string {
  return activeCapture().seedFrame;
}

/** The real Claude Code permission-dialog trio, as the desktop's PTY probe would publish it. */
const MOCK_PERMISSION_OPTIONS = [
  'Yes',
  "Yes, and don't ask again for this command",
  'No, and tell Claude what to do differently',
];

/**
 * A mock desktop's task row. One with a branch has the worktree it is checked
 * out in, as a real task's does; `base_branch` is null, the usual task that
 * takes its project's default.
 */
function mockTaskRow(overrides: Partial<BoardTaskWire>): BoardTaskWire {
  const branchName = overrides.branch_name ?? null;
  return boardTaskFixture({
    worktree_path: branchName === null ? null : `/worktrees/${branchName}`,
    base_branch: null,
    ...overrides,
  });
}

export function initialTasks(): BoardTaskWire[] {
  const nowIso = new Date().toISOString();
  return [
    mockTaskRow({
      id: MOCK_TASK_ID,
      display_id: 1,
      // The streaming session: this is the task every session-lens screenshot
      // is taken against, so its title, diff, terminal and prompt card all
      // describe the SAME piece of work.
      title: 'Fix the sign-in redirect dropping the return path',
      // Deliberately long - a design-review stress test for how the body
      // text truncates against the ticket number, project pill, and PR pill
      // sharing its rows.
      description:
        'Signing in always lands on the dashboard instead of the page that was requested, because the redirect helper throws the original path away. Restore it as a next parameter and add a regression test that covers the query-string round trip.',
      swimlane_id: 'lane-executing',
      // Executing scales light -> heavy: Codex refactor (lightest, position
      // 0) first, this one (medium) second, the "full card" (position 2)
      // last.
      position: 1,
      session_id: MOCK_SESSION_ID,
      branch_name: 'fix/sign-in-return-path',
      labels: ['auth', 'wave-4'],
      pr_number: 42,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/42',
      pr_state: 'open',
      // The headline verdict: a merge would land right now, so the chip
      // relabels itself and keeps the open green.
      pr_merge_readiness: 'ready',
      // Two links (protocol 0.28.0): the long-press hub's one Artifacts row,
      // opening the Artifacts sheet.
      artifacts: [
        { url: 'https://claude.ai/artifact/mock-redirect-design-review', name: 'Redirect design review' },
        // A real-shaped file key: the desktop's Figma rule (src/lib/artifactPlatforms.ts) names
        // only a link to a file, so a key-less path would draw the plain link icon.
        { url: 'https://www.figma.com/design/Mk7SignInFlow/Sign-in-flow', name: 'Sign-in flow' },
      ],
      // Two issues (protocol 0.35.0, task #185), the ones the card-links
      // review drew in its Issues sheet. With the two links and the PR, this
      // card has all three pills, so the PR takes its own row.
      issue_links: [
        {
          url: 'https://github.com/Kangentic/kangentic-mobile/issues/212',
          tracker: 'github',
          display_id: '#212',
          title: 'Sign-in drops the return path',
        },
        {
          url: 'https://linear.app/mock-workspace/issue/ENG-48/keep-the-return-path-through-sso',
          tracker: 'linear',
          display_id: 'ENG-48',
          title: 'Keep the return path through SSO',
        },
      ],
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: 'mock-task-2',
      display_id: 2,
      // Dev affordance: this is the card to long-press when trying the move
      // sheet by hand. Kept as a comment rather than as the card's body text,
      // which ships in the store screenshots.
      title: 'Rate-limit the password reset endpoint',
      description: 'Attempts are unbounded today. Cap them per address and per account before the next security review.',
      swimlane_id: 'lane-todo',
      labels: ['chore'],
      // Carries a PR so the long-press demo card also exercises the sheet's
      // "View pull request" row. `unknown` is the host having no verdict yet,
      // which must render as plain open - the same bare glyph as no verdict at
      // all, so this card is also the check that an unrecognised value adds no
      // chrome.
      pr_number: 8,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/8',
      pr_state: 'open',
      pr_merge_readiness: 'unknown',
      attachment_count: 2,
      // The scale's lowest drawn level (protocol 0.28.0): a blue Low pill.
      priority: 1,
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: MOCK_CODEX_TASK_ID,
      display_id: 3,
      // Agent 'codex' with a structured transcript AND a live fullscreen TUI:
      // the second agent flavor a reviewer meets, one card over from the
      // streaming Claude session.
      title: 'Extract the retry policy out of the HTTP client',
      description: 'Backoff and retry are tangled into the request path. Pull them into a policy object that can be tested on its own.',
      swimlane_id: 'lane-executing',
      position: 0,
      agent: 'codex',
      session_id: MOCK_CODEX_SESSION_ID,
      branch_name: 'feature/codex-refactor',
      // No labels on this one - exercises the PR pill with nothing else in
      // the meta row (design-review demo: does the pill still read fine
      // alone, not just alongside label tags).
      pr_number: 17,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/17',
      pr_state: 'open',
      // Conflicts, in rust rather than red: the card next to it is `ready` in
      // green, so this pair is the at-a-glance test that the two verdicts are
      // never mistaken for one another - or for a closed PR.
      pr_merge_readiness: 'conflicting',
      // A merge request in another repository, which the desktop links as an
      // issue (kangentic #1369) and names in GitLab's own form, `!12`.
      issue_links: [
        {
          url: 'https://gitlab.com/mock-workspace/http-client/-/merge_requests/12',
          tracker: 'gitlab',
          display_id: '!12',
          title: 'Retry policy hooks for the HTTP client',
        },
      ],
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: MOCK_PAUSED_TASK_ID,
      display_id: 5,
      // The "full card": every element the card supports, at once - long
      // title AND long description (both truncate), a PR (in a state we
      // haven't shown elsewhere - 'merged', not 'open'), more labels than
      // the 3-visible cap (exercises the "+N" overflow pill), attachments,
      // the top priority (protocol 0.28.0: the Urgent pill leads the labels
      // row, which is why the old `p0` label went: the two would contradict
      // each other) and one link. The single comprehensive stress-test card.
      title: 'Migrate the legacy card-on-file payment pipeline to the new vault-scoped token flow',
      description:
        'Replaces the old stored-card charge path with the new vault-scoped payment token, keeping backward compatibility for subscriptions still billing on the previous API version while the rollout completes across both regions.',
      swimlane_id: 'lane-executing',
      position: 2,
      // A session, not a bodiless board card: Executing implies an agent is
      // always either running or paused there. Fable 5 - a 4th distinct
      // model, rounding out Sonnet/Opus/Codex already in use.
      agent: 'claude',
      session_id: MOCK_PAUSED_SESSION_ID,
      // The authoritative Resume gate (protocol 0.16.0): paused, in a column
      // the desktop offers Resume in, and the paused fact itself (0.17.0),
      // which every resumable row carries too, as it does the paused session's
      // id (0.27.0). See MOCK_PAUSED_SESSION_ID for why the session id stays on
      // the row as well.
      resumable: true,
      paused: true,
      paused_session_id: MOCK_PAUSED_SESSION_ID,
      // The idle timeout paused it (protocol 0.29.0), which is the park this
      // row's shape models, and what lets an open resume it (start-session's
      // `trigger: 'open'` below). So its card reads "Paused while idle".
      paused_by: 'idle',
      branch_name: 'feature/vault-token-migration',
      labels: ['backend', 'payments', 'migration', 'breaking-change'],
      pr_number: 103,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/103',
      pr_state: 'merged',
      // Deliberately a STALE verdict on a merged PR. The desktop stops
      // refreshing readiness once a PR lands, so this is what the wire really
      // looks like afterwards, and the card must show the plain merged glyph
      // with no `ready` label. If this one ever grows a label, readiness has
      // escaped the open-only branch.
      pr_merge_readiness: 'ready',
      attachment_count: 3,
      priority: 4,
      // One link: the long-press hub's row is the link itself.
      artifacts: [{ url: 'https://www.notion.so/mock-vault-token-migration-spec', name: 'Vault token migration spec' }],
      // One issue whose title the desktop has not looked up (protocol 0.35.0):
      // the pill shows its id, and the hub's row is "Open issue PAY-311".
      issue_links: [{ url: 'https://mock-workspace.atlassian.net/browse/PAY-311', tracker: 'jira', display_id: 'PAY-311', title: null }],
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: MOCK_GEMINI_TASK_ID,
      display_id: 10,
      // The Gemini CLI session - the third agent flavor with a structured
      // transcript, see MOCK_GEMINI_STATIC_SESSION.
      title: 'Dedupe the abandoned-cart reminder emails',
      description: 'A customer with two open carts gets a reminder for each. Collapse the sends to one per customer per evening.',
      swimlane_id: 'lane-executing',
      position: 3,
      agent: 'gemini',
      session_id: MOCK_GEMINI_SESSION_ID,
      branch_name: 'fix/reminder-dedupe',
      pr_number: 88,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/88',
      pr_state: 'open',
      // A blocking check still in flight - neither a pass nor a fail hue.
      pr_merge_readiness: 'queued',
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: 'mock-task-planning-1',
      display_id: 11,
      // A quiet Planning card: the board reads staged, not empty, without
      // implying an agent is running there.
      title: 'Plan the multi-currency pricing rollout',
      description: 'Sketch how prices, carts and invoices carry currency, and where conversion happens.',
      swimlane_id: 'lane-planning',
      labels: ['pricing'],
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: 'mock-task-merge-1',
      display_id: 12,
      // A session-less card waiting in Merge, PR open: fills the one column
      // that otherwise sat empty on the board a reviewer scrolls.
      title: 'Keep the newer item set when carts merge on sign-in',
      description: 'Signing in with a saved cart currently discards whichever cart is older, even when it was edited seconds ago.',
      swimlane_id: 'lane-merge',
      branch_name: 'fix/cart-merge-priority',
      pr_number: 63,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/63',
      pr_state: 'open',
      // Waiting on a review or a branch rule: the amber-shaped caution, which
      // on this palette is the true yellow `warning` rather than the brand
      // amber (see the two-hue rule in theme/tokens.ts).
      pr_merge_readiness: 'blocked',
      // The held card (protocol 0.22.0): its column automations are paused,
      // so `dev:mock` shows the "Automations paused" strip and the menu's
      // Resume automations. In Merge because the store screenshots photograph
      // only Executing, and the Agents feed draws no sessionless task.
      automations_disabled: true,
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: 'mock-task-merge-2',
      display_id: 13,
      // The second in-flight readiness value, so the board shows the pair
      // (`queued` on the Gemini card, `running` here) reading identically to
      // each other and distinctly from pass and fail.
      title: 'Retry the webhook delivery before marking it failed',
      description: 'A single timeout permanently fails the delivery today, so a brief provider blip loses the event.',
      swimlane_id: 'lane-merge',
      position: 1,
      branch_name: 'fix/webhook-retry',
      pr_number: 71,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/71',
      pr_state: 'open',
      pr_merge_readiness: 'running',
      created_at: nowIso,
      updated_at: nowIso,
    }),
    // Volume for the Active section - see MOCK_EXTRA_THINKING_SESSIONS.
    ...MOCK_EXTRA_THINKING_SESSIONS.map((spec) =>
      mockTaskRow({
        id: spec.taskId,
        display_id: spec.displayId,
        title: spec.title,
        description: spec.assistantText,
        swimlane_id: spec.swimlaneId,
        agent: spec.model === MOCK_MODEL_CODEX ? 'codex' : 'claude',
        session_id: spec.sessionId,
        created_at: nowIso,
        updated_at: nowIso,
      }),
    ),
  ];
}

/**
 * A codex-style fullscreen TUI frame: cursor-home + full rewrite each
 * paint. Chrome mirrors the REAL Codex CLI: a working spinner line and
 * the `Codex CLI · model · effort · token` context bar (format recorded
 * from a live session; the bar is the frame's last readable line, so it
 * is what the Agents feed's terminal-line snippet surfaces).
 */
function codexTuiFrame(paintTick: number): string {
  const spinnerGlyphs = ['|', '/', '-', '\\'];
  const spinner = spinnerGlyphs[paintTick % spinnerGlyphs.length];
  // Names the work the transcript's in-flight turn asked for (the backoff
  // sweep), so the spinner and the chat lens describe the same moment. The
  // bar is the frame's last readable line, so it becomes the card snippet.
  const statusLine = paintTick % 2 === 0 ? 'Scanning src/http for backoff loops' : 'Tidying src/http/uploads.ts';
  const upTokens = (8.2 + paintTick * 0.1).toFixed(1);
  // Every row is padded to the SAME width as the reported grid. The previous
  // frame hardcoded a 38-glyph border while its two status strings were 35 and
  // 26 columns, so the box was ragged on one paint and over-wide on both - and
  // nothing caught it, because the column checks only ever looked at the
  // streaming session's fixture.
  const width = activeGrid().cols;
  const inner = width - 2;
  // Chrome carries the same dark-border/gray-text palette the recorded
  // Claude frame uses; text is sliced to width BEFORE coloring so the
  // escape bytes never count against the column budget.
  const boxed = (text: string): string =>
    TUI_DARK + '│' + TUI_RESET + text.slice(0, inner).padEnd(inner, ' ') + TUI_DARK + '│' + TUI_RESET;
  // The session's work so far, above the working spinner the way the real
  // Codex CLI keeps its transcript. Static across paints (only the spinner,
  // status and token lines move). Tells the same story as this session's
  // structured transcript (MOCK_CODEX_STATIC_SESSION) and its Changes lens
  // (MOCK_CODEX_SESSION_DIFF), one swipe away in either direction - the TUI
  // just shows less of the history than the chat, exactly like a real
  // fullscreen terminal window.
  const historyRows = [
    '› Extract the retry policy out of the',
    '  HTTP client - three call sites have',
    '  drifted apart.',
    '',
    '• Read src/http/client.ts',
    '  3 retry loops, no shared backoff',
    '',
    '• Added src/http/retryPolicy.ts',
    '  DEFAULT_POLICY: 3 attempts, 200ms',
    '  exponential backoff, retry on 5xx',
    '  and 429',
    '',
    '• Edited src/http/client.ts',
    '  request() now delegates to',
    '  withRetry(DEFAULT_POLICY, ...)',
    '',
    '$ npx vitest run http',
    '  12 passed (12)',
    '',
    '› Sweep the rest of src/http for',
    '  leftover hand-rolled backoff.',
    '',
  ]
    .map((row) => row.slice(0, width))
    .join('\r\n');
  return (
    '\x1b[H\x1b[2J' +
    historyRows +
    '\r\n' +
    TUI_GRAY + `${spinner} Working (${paintTick}s · esc to interrupt)`.slice(0, width) + TUI_RESET +
    '\r\n' +
    TUI_DARK + `╭${'─'.repeat(inner)}╮` + TUI_RESET + '\r\n' +
    `${boxed(` ${statusLine}`)}\r\n` +
    TUI_DARK + `╰${'─'.repeat(inner)}╯` + TUI_RESET + '\r\n' +
    TUI_GRAY + `Codex CLI · GPT-5 Codex · ↑${upTokens}k ↓${420 + paintTick}`.slice(0, width) + TUI_RESET +
    '\r\n'
  );
}

/** The frame above, for the fixture-coverage tests. */
export function codexTuiFrameForTest(paintTick: number): string {
  return codexTuiFrame(paintTick);
}

/**
 * The gemini session's fullscreen TUI frame: the session's work so far above
 * a working spinner, the way the real Gemini CLI keeps its transcript on
 * screen (✦ response bullets, ✔ completed tool cards by their display names,
 * the model/context status bar). Static across paints except the spinner,
 * the alternating status line, and the elapsed seconds. Tells the same story
 * as MOCK_GEMINI_STATIC_SESSION's transcript, whose final turn is the
 * regression-test ask this spinner is working on.
 */
function geminiTuiFrame(paintTick: number): string {
  const spinnerGlyphs = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'];
  const spinner = spinnerGlyphs[paintTick % spinnerGlyphs.length];
  const seconds = 14 + paintTick * 2;
  const statusLine = paintTick % 2 === 0 ? 'Writing the two-cart regression test' : 'Running the email suite';
  const width = activeGrid().cols;
  const rows = [
    'Gemini CLI',
    '',
    '> Dedupe the abandoned-cart reminder',
    '  emails - some customers get three',
    '  copies in one evening.',
    '',
    '✦ Mapping where reminder jobs are',
    '  enqueued before touching the',
    '  scheduler.',
    '',
    '✔ ReadFile src/email/reminders.ts',
    '✔ SearchText enqueueReminder in src',
    '✔ Edit src/email/reminders.ts',
    '✔ Shell npx vitest run email',
    '  11 passed',
    '',
    '✦ Sends are grouped per customer per',
    '  evening now - one email lists every',
    '  open cart.',
    '',
    '> Add a regression test that a',
    '  customer with two carts gets',
    '  exactly one email.',
    '',
    TUI_GRAY + `${spinner} ${statusLine}`.slice(0, width) + TUI_RESET,
    TUI_GRAY + `  (esc to cancel, ${seconds}s)` + TUI_RESET,
    '',
    TUI_GRAY + 'gemini-3-pro · 96% context left' + TUI_RESET,
  ]
    // Colored rows are already width-sliced above; slicing an escape-bearing
    // row here would count SGR bytes against the column budget.
    .map((row) => (row.includes(ESC) ? row : row.slice(0, width)))
    .join('\r\n');
  return '\x1b[H\x1b[2J' + rows + '\r\n';
}

/** The frame above, for the fixture-coverage tests. */
export function geminiTuiFrameForTest(paintTick: number): string {
  return geminiTuiFrame(paintTick);
}

// Mirrors the real Kangentic default board so mock mode exercises the
// chip bar and sectioned scroll at true column scale.
function mockColumns() {
  return [
    // 'To Do' and 'Done' leave `icon` null to exercise the role-default
    // fallback (layers / circle-check-big); the rest carry explicit
    // desktop-picked icons, mirroring a real project's board.
    boardColumnFixture({ id: 'lane-todo', name: 'To Do', role: 'todo', position: 0, color: '#8b949e' }),
    boardColumnFixture({ id: 'lane-planning', name: 'Planning', role: null, position: 1, color: '#8957e5', icon: 'notebook-pen' }),
    boardColumnFixture({ id: 'lane-executing', name: 'Executing', role: null, position: 2, color: '#58a6ff', icon: 'square-code' }),
    boardColumnFixture({ id: 'lane-code-review', name: 'Code Review', role: null, position: 3, color: '#d29922', icon: 'git-pull-request' }),
    boardColumnFixture({ id: 'lane-testing', name: 'Testing', role: null, position: 4, color: '#39c5cf', icon: 'flask-conical' }),
    boardColumnFixture({ id: 'lane-merge', name: 'Merge', role: null, position: 5, color: '#f0883e', icon: 'git-merge' }),
    boardColumnFixture({ id: 'lane-done', name: 'Done', role: 'done', position: 6, color: '#3fb950' }),
  ];
}

/**
 * The checkout-api board is the desktop's DEFAULT board, the one every new
 * project is seeded with (the desktop's DEFAULT_SWIMLANES: names, colors and
 * icons verbatim), so the mock shows both a customised board (storefront-web)
 * and a fresh one. It used to be a three-column stand-in with an icon-less
 * "In Progress" as its only working column, which put a lone color dot in
 * every checkout-api row's step track - correct for that data, and nothing
 * like a real project. The To Do and Done ids keep their old `lane2-backlog`
 * / `lane2-shipped` spelling because tests address them by id.
 */
function mockColumns2() {
  return [
    boardColumnFixture({ id: 'lane2-backlog', name: 'To Do', role: 'todo', position: 0, color: '#6b7280', icon: 'layers' }),
    boardColumnFixture({ id: 'lane2-planning', name: 'Planning', role: null, position: 1, color: '#8b5cf6', icon: 'map' }),
    boardColumnFixture({ id: 'lane2-executing', name: 'Executing', role: null, position: 2, color: '#3b82f6', icon: 'square-terminal' }),
    boardColumnFixture({ id: 'lane2-code-review', name: 'Code Review', role: null, position: 3, color: '#f59e0b', icon: 'code' }),
    boardColumnFixture({ id: 'lane2-testing', name: 'Testing', role: null, position: 4, color: '#06b6d4', icon: 'flask-conical' }),
    boardColumnFixture({ id: 'lane2-merge', name: 'Merge', role: null, position: 5, color: '#f97316', icon: 'merge' }),
    boardColumnFixture({ id: 'lane2-shipped', name: 'Done', role: 'done', position: 6, color: '#10b981', icon: 'circle-check-big', is_archived: true }),
  ];
}

/** The columns of the mock project `projectId` names. */
function mockColumnsFor(projectId: string): ReturnType<typeof mockColumns> {
  return projectId === MOCK_PROJECT_2.id ? mockColumns2() : mockColumns();
}

/** The role of the column `task` sits in, or null for a column with none. */
function mockColumnRoleOf(task: BoardTaskWire, projectId: string): ReturnType<typeof mockColumns>[number]['role'] | null {
  return mockColumnsFor(projectId).find((column) => column.id === task.swimlane_id)?.role ?? null;
}

export function initialTasks2(): BoardTaskWire[] {
  const nowIso = new Date().toISOString();
  return [
    mockTaskRow({
      id: MOCK_IDLE_TASK_ID,
      display_id: 1,
      // An idle agent session: exercises the Home feed's Idle section.
      title: 'Checkout load-test follow-ups',
      description: 'Latency held under a millisecond across fifty concurrent carts. Write up the headroom numbers and open issues for the two slowest cases.',
      // One task per working column, so the three checkout-api rows show
      // three different places in the step track.
      swimlane_id: 'lane2-testing',
      session_id: MOCK_IDLE_SESSION_ID,
      branch_name: 'perf/load-test',
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: MOCK_OPENCODE_STATIC_SESSION.taskId,
      display_id: 3,
      // The deep OpenCode session - see MOCK_OPENCODE_STATIC_SESSION.
      title: 'Make the charge endpoint idempotent',
      description: 'Clients that retry a timed-out charge double bill. Reserve an idempotency key before the insert and replay the stored result.',
      swimlane_id: 'lane2-executing',
      agent: 'opencode',
      session_id: MOCK_OPENCODE_STATIC_SESSION.sessionId,
      branch_name: 'feature/idempotency-keys',
      labels: ['payments'],
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: MOCK_QUEUED_TASK_ID,
      display_id: 4,
      // A QUEUED agent session - see MOCK_QUEUED_STATIC_SESSION. It sits in an
      // active column with a real session_id, exactly as the desktop leaves it,
      // so the Agents feed and the board card both have to tell it apart from
      // the idle row two cards up using sessionStatus alone.
      title: 'Show a low-stock badge on the product grid',
      description: 'Shoppers add sold-out sizes to the cart and only find out at checkout. Surface the warehouse count on the grid card itself.',
      swimlane_id: 'lane2-planning',
      agent: 'claude',
      session_id: MOCK_QUEUED_SESSION_ID,
      branch_name: 'feature/low-stock-badge',
      labels: ['storefront'],
      // Its place in line (protocol 0.28.0): waiting on the desktop's Max
      // concurrent sessions, one task ahead, so the card reads "1 task
      // ahead..." and the queued panel "Up to 4 agents run at a time".
      queue_place: { kind: 'global', position: 2, total: 2, column_name: null, max_agents: 4 },
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: MOCK_QUEUED_RESUME_TASK_ID,
      display_id: 13,
      // A QUEUED RESUME - see MOCK_QUEUED_RESUME_STATIC_SESSION. In Merge, the
      // column the report came from, on the second project so neither the
      // Agents shot (the top of the feed) nor the Board shot (storefront-web's
      // Executing) photographs it.
      title: 'Retry refund webhooks with backoff',
      description: 'A refund webhook that times out is dropped today. Retry it with exponential backoff and park it for review after the fifth failure.',
      swimlane_id: 'lane2-merge',
      agent: 'claude',
      session_id: MOCK_QUEUED_RESUME_SESSION_ID,
      branch_name: 'fix/refund-webhook-retries',
      labels: ['payments'],
      // Its place in line (protocol 0.28.0): first for Merge's one slot, so
      // "Next in line..." and "Merge runs one agent at a time".
      queue_place: { kind: 'column', position: 1, total: 1, column_name: 'Merge', max_agents: 1 },
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: MOCK_BLOCKED_START_TASK_ID,
      display_id: 14,
      // A start that never reached its agent (protocol 0.28.0): paused, with
      // its worktree folder gone, so the card reads "Worktree missing" in the
      // warning tone and the session view's Resume panel says why under the
      // button. Paused the way a person's own Pause leaves a row (no session
      // on it), so an open is answered `not-eligible` and the panel keeps its
      // Resume button: the open-declined path, on purpose. A Resume picks the
      // conversation back up (MOCK_BLOCKED_START_STATIC_SESSION) and clears
      // the reason, as the desktop's Resume makes the worktree again.
      title: 'Backfill refund reason codes',
      description: 'Refunds issued before the reason-code column have none. Infer each from the support ticket that triggered it.',
      swimlane_id: 'lane2-executing',
      position: 1,
      agent: 'claude',
      session_id: null,
      paused: true,
      resumable: true,
      paused_session_id: MOCK_BLOCKED_START_SESSION_ID,
      // A person's Pause (protocol 0.29.0). The blocked start replaces its
      // words on the card and under Resume all the same.
      paused_by: 'held',
      branch_name: 'chore/refund-reason-backfill',
      labels: ['payments'],
      start_blocked_reason: 'worktree-missing',
      created_at: nowIso,
      updated_at: nowIso,
    }),
    mockTaskRow({
      id: 'mock-task-relay-2',
      display_id: 2,
      // A quiet, session-less second-project card.
      title: 'Document the metrics endpoint',
      description: 'Describe every counter the checkout service exposes, and which ones are safe to scrape from outside the cluster.',
      swimlane_id: 'lane2-backlog',
      // A check or build failed: the PR icon in the conflict color. Here, on a
      // sessionless checkout-api card, because no store shelf photographs it
      // (the Agents feed draws only session-bearing cards, and the board shelf
      // is storefront-web's Executing column), so the verdict joined dev:mock
      // without moving a single listing frame.
      pr_number: 29,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/29',
      pr_state: 'open',
      pr_merge_readiness: 'failing',
      created_at: nowIso,
      updated_at: nowIso,
    }),
    // checkout-api's workflow tasks (protocol 0.21.0; see MOCK_WORKFLOWS).
    // Every one is sessionless, and all but one stay off the Agents feed; the
    // checkout-api board is never photographed. The one is the paused
    // workflow's card that was working when it paused
    // (MOCK_WORKFLOW_PAUSED_TASK_ID): its Resume on offer keeps it in the
    // feed's `sessions` view, as a Paused card.
    ...MOCK_WORKFLOW_TASK_SEEDS.map((seed, seedIndex) =>
      mockTaskRow({
        id: seed.taskId,
        display_id: seed.displayId,
        title: seed.title,
        description: seed.description,
        swimlane_id: seed.columnId,
        position: 10 + seedIndex,
        automations_disabled: false,
        ...(seed.pausedSessionId !== undefined
          ? { agent: 'claude', session_id: null, paused: true, resumable: true, paused_session_id: seed.pausedSessionId, paused_by: 'held' }
          : {}),
        created_at: nowIso,
        updated_at: nowIso,
      }),
    ),
  ];
}

/**
 * checkout-api's workflows (protocol 0.21.0), one per state the phone draws
 * differently: one RUNNING (a card in motion, so locked; a stopped card, which
 * a hand may take to any column but To Do; cards blocked by one and by two
 * tasks; a queued one; and a finished one), one PAUSED, and one not started (a
 * draft, which has no board rows at all, so it is reached only through
 * `list_workflows` and `get_workflow`). No workflow card is held: this is a
 * v0.55.0 desktop, whose migration cleared every hold on a workflow task
 * outside Done and which refuses a new one (see `update_task`).
 */
interface MockWorkflowDefinition {
  id: string;
  title: string;
  colorSlot: number;
  initialState: 'running' | 'paused' | 'draft';
}

const MOCK_WORKFLOW_HARDENING: MockWorkflowDefinition = { id: 'mock-workflow-hardening', title: 'Checkout hardening', colorSlot: 5, initialState: 'running' };
const MOCK_WORKFLOW_PRICING: MockWorkflowDefinition = { id: 'mock-workflow-pricing', title: 'Multi-currency pricing rollout', colorSlot: 2, initialState: 'paused' };
const MOCK_WORKFLOW_GIFT_CARDS: MockWorkflowDefinition = { id: 'mock-workflow-gift-cards', title: 'Gift card balance API', colorSlot: 1, initialState: 'draft' };
export const MOCK_WORKFLOWS: readonly MockWorkflowDefinition[] = [MOCK_WORKFLOW_HARDENING, MOCK_WORKFLOW_PRICING, MOCK_WORKFLOW_GIFT_CARDS];

interface MockWorkflowTaskSeed {
  taskId: string;
  displayId: number;
  title: string;
  description: string;
  columnId: string;
  workflowId: string;
  /** The working columns it visits, in board order. */
  route: string[];
  /** The tasks it waits for, finished ones included, by number. */
  waitsFor: string[];
  /**
   * Its agent has finished and nothing is left that could move it, the
   * desktop's `isWorkflowTaskStopped`: while the workflow runs, a hand may take
   * it to any column but To Do. False is a card in motion, so locked. The mock
   * runs no agent for these sessionless cards, so this stands in for one. Never
   * true in To Do or Done, which `mockWorkflowWire` enforces as the desktop does.
   */
  stopped: boolean;
  /**
   * The conversation its workflow's pause suspended, for the one card that had
   * an agent running when the workflow paused (see MOCK_WORKFLOW_PAUSED_TASK_ID).
   */
  pausedSessionId?: string;
}

/**
 * The paused workflow's card that was working when the workflow paused. The
 * desktop's workflow pause pauses each member's session as a person's Pause
 * does (`pauseTaskSession`, no `suspendedBy`, so `held`), which leaves a
 * Paused card on the Agents feed. It is the feed's one workflow card, so the
 * demo shows a workflow card's two strips there (task #184, decision C3).
 * While the workflow is paused the phone offers no Resume on the card, only
 * View workflow, because the desktop refuses to resume one task of a paused
 * workflow (`useResumeOffer`). The mock's workflow Resume only flips the
 * workflow's state, so unlike the desktop's it leaves this card paused, and
 * its own Resume then picks the conversation back up.
 */
const MOCK_WORKFLOW_PAUSED_TASK_ID = 'mock-task-wf-euro';
const MOCK_WORKFLOW_PAUSED_SESSION_ID = 'mock-session-wf-euro';

/**
 * That card's conversation. Like the blocked start's, it is not in
 * MOCK_STATIC_SESSIONS: nothing answers under a paused conversation's id until
 * a Resume binds a successor to it.
 */
const MOCK_WORKFLOW_PAUSED_STATIC_SESSION: MockStaticSessionSpec = {
  sessionId: MOCK_WORKFLOW_PAUSED_SESSION_ID,
  taskId: MOCK_WORKFLOW_PAUSED_TASK_ID,
  userText: 'Plan the euro pricing for the catalog, starting with the twenty best sellers.',
  assistantText: 'Pulled the twenty best sellers and the competitor list. Twelve already have a euro price on a competitor site to anchor against.',
  replyText: 'Picking the euro plan back up from the eight best sellers with no competitor price.',
  scrollback: '',
  model: MOCK_MODEL_SONNET,
  usedTokens: 7_000,
  activityState: 'idle',
};

export const MOCK_WORKFLOW_TASK_SEEDS: readonly MockWorkflowTaskSeed[] = [
  {
    taskId: 'mock-task-wf-retry',
    displayId: 6,
    title: 'Retry the webhook delivery before marking it failed',
    description: 'A single timeout marks the delivery failed today. Back off and retry three times first.',
    columnId: 'lane2-executing',
    workflowId: MOCK_WORKFLOW_HARDENING.id,
    route: ['lane2-executing', 'lane2-code-review', 'lane2-merge'],
    waitsFor: ['#5'],
    stopped: false,
  },
  {
    taskId: 'mock-task-wf-refunds',
    displayId: 7,
    title: 'Verify refunds against the sandbox gateway',
    description: 'Run the six refund cases by hand against the sandbox and note anything the gateway rejects.',
    columnId: 'lane2-testing',
    workflowId: MOCK_WORKFLOW_HARDENING.id,
    route: ['lane2-executing', 'lane2-testing', 'lane2-merge'],
    waitsFor: ['#5'],
    // The stopped card: its agent finished in Testing, so the row carries no
    // lock and names Merge, the next column on its route.
    stopped: true,
  },
  {
    taskId: 'mock-task-wf-soak',
    displayId: 8,
    title: 'Run the checkout soak test',
    description: 'Hold two hundred carts open for an hour and watch for connection leaks.',
    columnId: 'lane2-backlog',
    workflowId: MOCK_WORKFLOW_HARDENING.id,
    route: ['lane2-executing', 'lane2-code-review', 'lane2-merge'],
    waitsFor: ['#6'],
    stopped: false,
  },
  {
    taskId: 'mock-task-wf-runbook',
    displayId: 9,
    title: 'Write the checkout runbook',
    description: 'What to check first when charges fail, and who to page.',
    columnId: 'lane2-backlog',
    workflowId: MOCK_WORKFLOW_HARDENING.id,
    route: ['lane2-planning', 'lane2-executing'],
    waitsFor: ['#6', '#7'],
    stopped: false,
  },
  {
    taskId: 'mock-task-wf-keys',
    displayId: 10,
    title: 'Rotate the sandbox gateway keys',
    description: 'Sandbox only; production keys rotate on their own schedule.',
    columnId: 'lane2-backlog',
    workflowId: MOCK_WORKFLOW_HARDENING.id,
    route: ['lane2-executing'],
    waitsFor: [],
    stopped: false,
  },
  {
    taskId: 'mock-task-wf-currency',
    displayId: 11,
    title: "Show prices in the shopper's currency",
    description: 'Convert at the daily rate and round the way each currency expects.',
    columnId: 'lane2-backlog',
    workflowId: MOCK_WORKFLOW_PRICING.id,
    route: ['lane2-executing', 'lane2-code-review'],
    waitsFor: [],
    stopped: false,
  },
  {
    taskId: 'mock-task-wf-euro',
    displayId: 12,
    title: 'Price the catalog in euros',
    description: 'Start with the twenty best sellers and compare against the competitor list.',
    columnId: 'lane2-planning',
    workflowId: MOCK_WORKFLOW_PRICING.id,
    route: ['lane2-planning', 'lane2-executing'],
    waitsFor: [],
    stopped: false,
    pausedSessionId: MOCK_WORKFLOW_PAUSED_SESSION_ID,
  },
];

/**
 * Where a checkout-api workflow card goes next, the desktop's `nextOnRoute`
 * (src/shared/workflow-route.ts): the first route column after it on the
 * board, else the Done column; from To Do, the route's first column; from
 * Done, nowhere. Works from any column, on the route or not, so a card a hand
 * moved off its route continues from where it landed.
 */
function mockNextOnRoute(route: readonly string[], currentColumnId: string): string | null {
  const columns = [...mockColumns2()].sort((left, right) => left.position - right.position);
  const doneColumnId = columns.find((column) => isDoneRole(column.role))?.id ?? null;
  const currentColumn = columns.find((column) => column.id === currentColumnId) ?? null;
  const routeColumns = columns.filter((column) => route.includes(column.id));
  if (isTodoRole(currentColumn?.role ?? null)) return routeColumns[0]?.id ?? doneColumnId;
  if (isDoneRole(currentColumn?.role ?? null)) return null;
  const nextRouteColumn = currentColumn ? routeColumns.find((column) => column.position > currentColumn.position) : routeColumns[0];
  return nextRouteColumn?.id ?? doneColumnId;
}

/** Checkout hardening's first task, already finished: it is in no board projection, so only the workflow's own read names it. */
const MOCK_WORKFLOW_DONE_MEMBER = { key: '#5', displayId: 5, title: 'Add an idempotency key to charges', workflowId: MOCK_WORKFLOW_HARDENING.id };

/** Gift card balance API's planned tasks: a draft's tasks have no board rows and no numbers yet. */
const MOCK_WORKFLOW_PLANNED_TITLES = [
  'Design the balance lookup',
  'Add the balance endpoint',
  'Show the balance at checkout',
  'Cap partial payments at the balance',
  'Write the balance webhook',
];

/** Per-turn token counts, shaped like the desktop parser's extractTurnUsage output. */
function mockTurnUsage(inputTokens: number, outputTokens: number): TranscriptTurnUsageWire {
  return {
    inputTokens,
    outputTokens,
    // A real turn reads almost all of its context from cache and writes a
    // little; a turn reporting only fresh input tokens does not look real.
    cacheCreationInputTokens: Math.round(inputTokens * 0.12),
    cacheReadInputTokens: Math.round(inputTokens * 7.4),
  };
}

/** The transcript below, for the fixture-coverage tests. */
export function baseTranscriptForTest(): TranscriptEntryWire[] {
  return baseTranscript();
}

/**
 * SHAPED from a real Claude Code session's transcript (the App Phase 1
 * overnight run) so mock parity matches genuine session shapes: an Edit with
 * multi-line old/new strings, real command outputs, and real assistant prose
 * lengths. Machine paths are sanitized to C:\Users\dev per the
 * no-personal-info rule.
 *
 * The PROSE is authored, not recorded. It was rewritten off the original
 * CLAUDE.md/EAS-profiles turn so that it describes the same sign-in redirect
 * fix as this session's diff, terminal feed, labels and prompt card - the
 * session-lens screenshots all carry the task title in a shared header, so a
 * transcript about different work would contradict its own header inside a
 * single frame. The recorded command outputs (typecheck, vitest) are real and
 * unchanged.
 */
function baseTranscript(): TranscriptEntryWire[] {
  const now = Date.now();
  return [
    {
      // A slash command is a USER entry carrying the command as typed, not a
      // `system`/`command` divider - that subtype only comes from the desktop's
      // degraded index-fallback path (transcript-service), never from parsing a
      // live Claude session (transcript-parser's parseCommandEntry).
      kind: 'user',
      uuid: 'mock-user-command',
      ts: now - 320000,
      text: '/context',
    },
    {
      kind: 'system',
      uuid: 'mock-system-command-output',
      ts: now - 318000,
      subtype: 'command_output',
      text: 'storefront-web  main  1 file changed\nModel: Sonnet 5  Context: 42k/200k (21%)',
    },
    {
      kind: 'user',
      uuid: 'mock-user-1',
      ts: now - 300000,
      text: 'Signing in always lands on the dashboard instead of the page I asked for. Fix the redirect and verify the suites still pass.',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-plan',
      ts: now - 296000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(3120, 410),
      blocks: [
        {
          // Every turn at high effort carries one of these, and the chat lens
          // has a whole collapsed-by-default cell for it that no mock session
          // ever reached.
          type: 'thinking',
          text: 'The redirect helper takes a path argument but never uses it, so the caller-side fix is not enough on its own. Before editing I want the call sites, because if any of them pass nothing the signature has to stay optional. Reading the helper first, then grepping for callers.',
        },
        {
          type: 'tool_use',
          id: 'mock-tool-read',
          name: 'Read',
          input: { file_path: 'C:\\Users\\dev\\Documents\\GitHub\\storefront-web\\src\\auth\\login.ts' },
        },
      ],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-read',
      ts: now - 294000,
      toolUseId: 'mock-tool-read',
      content:
        '     1\timport { redirect } from "../router";\n     2\t\n     3\texport function loginRedirect(path) {\n     4\t  redirect("/login");\n     5\t  return null;\n     6\t}',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-grep',
      ts: now - 292000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(4210, 180),
      blocks: [{ type: 'tool_use', id: 'mock-tool-grep', name: 'Grep', input: { pattern: 'loginRedirect\\(', output_mode: 'content' } }],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-grep',
      ts: now - 291000,
      toolUseId: 'mock-tool-grep',
      // Only checkout.tsx is missing the path, and only checkout.tsx appears in
      // diffFileList. A call site shown here as broken but absent from the
      // Changes lens reads as work the agent claimed and never did.
      content:
        'src/routes/checkout.tsx:8:    return loginRedirect();\nsrc/routes/account.tsx:12:  return loginRedirect(route.path);\nsrc/auth/guard.ts:19:  return loginRedirect(to.path);',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-todo',
      ts: now - 289000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(5100, 260),
      blocks: [
        {
          type: 'tool_use',
          id: 'mock-tool-todo',
          name: 'TodoWrite',
          input: {
            todos: [
              { content: 'Thread the requested path through loginRedirect', status: 'in_progress', activeForm: 'Threading the path through loginRedirect' },
              { content: 'Reject off-site return paths in afterSignIn', status: 'pending', activeForm: 'Rejecting off-site return paths' },
              { content: 'Update the call sites', status: 'pending', activeForm: 'Updating the call sites' },
            ],
          },
        },
      ],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-todo',
      ts: now - 288000,
      toolUseId: 'mock-tool-todo',
      content: 'Todos have been modified successfully.',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-1',
      ts: now - 280000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(6480, 720),
      blocks: [
        {
          type: 'text',
          text: 'Found it: `loginRedirect` takes the requested path and then throws it away, so every sign-in ends up at the default route. Threading it through as a **next** parameter.',
        },
        {
          // old_string/new_string are the SAME edit the Changes lens shows for
          // src/auth/login.ts (diffFileContent below), so the chat and diff
          // screenshots describe one piece of work rather than two.
          type: 'tool_use',
          id: 'mock-tool-1',
          name: 'Edit',
          input: {
            replace_all: false,
            file_path: 'C:\\Users\\dev\\Documents\\GitHub\\storefront-web\\src\\auth\\login.ts',
            // Byte-for-byte the hunk diffFileContent shows for this file, so
            // the chat frame and the diff frame show one edit rather than two
            // "before" states of the same function, one swipe apart.
            old_string: 'export function loginRedirect(path) {\n  redirect("/login");',
            new_string:
              '// Remember where the user was headed so sign-in\n// can send them back there.\nexport function loginRedirect(\n  path = window.location.pathname +\n    window.location.search,\n) {\n  const next = encodeURIComponent(path);\n  redirect(`/login?next=${next}`);',
          },
        },
      ],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-1',
      ts: now - 270000,
      toolUseId: 'mock-tool-1',
      content:
        'The file C:\\Users\\dev\\Documents\\GitHub\\storefront-web\\src\\auth\\login.ts has been updated successfully.',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-2',
      ts: now - 260000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(7020, 140),
      blocks: [{ type: 'tool_use', id: 'mock-tool-tc', name: 'Bash', input: { command: 'npm run typecheck' } }],
    },
    {
      // A FAILING tool result. Routine in a real session, and until now the mock
      // never produced one, so the whole error visual language - the `✗` glyph
      // on the tool card and the danger-tinted result border - was unreachable.
      kind: 'tool_result',
      uuid: 'mock-result-tc',
      ts: now - 250000,
      toolUseId: 'mock-tool-tc',
      isError: true,
      content:
        '> storefront-web@2.4.0 typecheck\n> tsc --noEmit\n\nsrc/auth/session.ts(4,10): error TS2322: Type "string | null | undefined" is not assignable to type "string".',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-guard',
      ts: now - 248000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(7640, 880),
      blocks: [
        {
          type: 'text',
          text: 'The narrowed return type needs a guard rather than a cast, so `afterSignIn` only accepts a same-site absolute path and falls back to the default otherwise.',
        },
        {
          type: 'tool_use',
          id: 'mock-tool-write',
          name: 'Write',
          input: {
            file_path: 'C:\\Users\\dev\\Documents\\GitHub\\storefront-web\\src\\auth\\session.ts',
            // TAKEN from the Changes lens rather than transcribed alongside it.
            // ToolCallCard renders the first 20 lines of a Write verbatim, so
            // this file appears IN FULL in the chat frame, one swipe from the
            // Changes frame showing the same file - and a hand-copied version
            // drifted: it named `DEFAULT_DESTINATION` and called an
            // `isSafeReturnPath` the diff frame never defined. Reading the
            // anchor is the only version that cannot drift again.
            content: diffFileContent('src/auth/session.ts').modified,
          },
        },
      ],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-write',
      ts: now - 246000,
      toolUseId: 'mock-tool-write',
      content: 'The file C:\\Users\\dev\\Documents\\GitHub\\storefront-web\\src\\auth\\session.ts has been updated successfully.',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-3',
      ts: now - 240000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(8310, 210),
      blocks: [{ type: 'tool_use', id: 'mock-tool-vt', name: 'Bash', input: { command: 'npx vitest run tests/unit' } }],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-vt',
      ts: now - 230000,
      toolUseId: 'mock-tool-vt',
      content: ' Test Files  38 passed (38)\n      Tests  305 passed (305)\n   Duration  2.72s',
    },
    {
      // Every long session crosses one of these.
      kind: 'system',
      uuid: 'mock-system-compaction',
      ts: now - 228000,
      subtype: 'compaction',
      text: 'Conversation compacted (auto, 168420 tokens before compaction)',
    },
    {
      // ...and one of these each time the task is paused and picked up again.
      kind: 'system',
      uuid: 'mock-system-session-boundary',
      ts: now - 227000,
      subtype: 'session_boundary',
      text: 'Resumed session',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-subagent',
      ts: now - 226000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(2140, 300),
      blocks: [
        {
          type: 'tool_use',
          id: 'mock-tool-task',
          name: 'Task',
          input: {
            description: 'Audit the remaining call sites',
            subagent_type: 'general-purpose',
            prompt: 'Find every caller of loginRedirect and confirm each one now passes the requested path.',
          },
        },
      ],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-task',
      ts: now - 224000,
      toolUseId: 'mock-tool-task',
      content: 'Three call sites. account.tsx and guard.ts already pass the route path; checkout.tsx calls it bare, so it now gets the current path from the new default.',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-mcp',
      ts: now - 223000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(9120, 190),
      blocks: [
        {
          // MCP-namespaced tools are everywhere in a real session and the chat
          // lens had never rendered one.
          type: 'tool_use',
          id: 'mock-tool-mcp',
          name: 'mcp__github__list_pull_requests',
          input: { owner: 'storefront', repo: 'storefront-web', state: 'open' },
        },
      ],
    },
    {
      kind: 'tool_result',
      uuid: 'mock-result-mcp',
      ts: now - 222000,
      toolUseId: 'mock-tool-mcp',
      content: '#218 Checkout: keep the cart on session expiry\n#221 Bump the design tokens package',
    },
    {
      kind: 'assistant',
      uuid: 'mock-assistant-4',
      ts: now - 220000,
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      usage: mockTurnUsage(9880, 640),
      blocks: [
        {
          type: 'text',
          text: 'Typecheck and the unit suite are green, and the redirect now carries the requested path through sign-in. Running the component tier next needs your approval.',
        },
      ],
    },
  ];
}

/**
 * The change set the RECORDED session actually produced.
 *
 * Not authored: these are the four files, and the exact line counts, that the
 * Claude Code session in src/devsupport/claudeCapture.ts changed while fixing
 * the sign-in redirect, taken from `git diff --numstat` of the storefront
 * fixture repo it ran against. That is what keeps the Terminal, Chat and
 * Changes lenses describing ONE piece of work: a reviewer comparing
 * 03-session-terminal against 05-session-changes is exactly what a store
 * listing invites, and an earlier authored list disagreed with the terminal
 * about which files were touched and by how much.
 *
 * The capture closes on checkout.tsx's edit still awaiting approval, so that
 * file's change is the one the terminal's dialog shows, applied as shown.
 *
 * Regenerate both this and diffFileContent from the patch whenever the capture
 * is re-recorded.
 */
/** How a mock pull request's checks stand, by its own verdict, so its chip and its Changes section agree. */
const MOCK_CHECK_STATUSES: Record<string, readonly PullRequestCheckStatusWire[]> = {
  failing: ['failed', 'passed', 'passed', 'passed', 'passed'],
  conflicting: ['failed', 'failed', 'passed', 'passed', 'pending'],
  queued: ['pending', 'pending', 'pending', 'pending', 'pending'],
  running: ['passed', 'passed', 'passed', 'passed', 'pending'],
};
const MOCK_ALL_PASSED: readonly PullRequestCheckStatusWire[] = ['passed', 'passed', 'passed', 'passed', 'passed'];
const MOCK_CHECKS = [
  { group: 'CI', name: 'Unit tests' },
  { group: 'CI', name: 'Lint' },
  { group: 'CI', name: 'Type check' },
  { group: 'CI', name: 'Build' },
  { group: 'E2E', name: 'Checkout flow' },
] as const;

/** The checks on a mock task's pull request (protocol 0.34.0). Every link is a pull request's own page, as `pr_url` is. */
function mockPullRequestChecks(task: BoardTaskWire): PullRequestChecksWire | null {
  if (!hasCheckablePullRequest(task) || task.pr_url === null) return null;
  const checksPageUrl = `${task.pr_url}/checks`;
  const statuses = MOCK_CHECK_STATUSES[task.pr_merge_readiness ?? ''] ?? MOCK_ALL_PASSED;
  return {
    checks: MOCK_CHECKS.map((check, index) => ({
      id: `mock-check-${index}`,
      name: check.name,
      group: check.group,
      url: checksPageUrl,
      status: statuses[index],
    })),
    checksPageUrl,
  };
}

/** The commits a mock task with changed files is said to hold beside them. */
const MOCK_UNPUSHED_COMMIT_COUNT = 2;

/**
 * What the desktop refuses a move over (protocol 0.34.0's `unsaved-work`): a
 * task whose Changes lens lists files loses them on the way into To Do or Done.
 * One already in Done has only its branch's commits left to lose, and only To
 * Do takes those.
 */
function mockUnsavedWork(task: BoardTaskWire, toRole: string | null): UnsavedWorkRefusalPayload | null {
  if (!isTodoRole(toRole) && !isDoneRole(toRole)) return null;
  const files =
    task.id === MOCK_TASK_ID
      ? diffFileList().files
      : (MOCK_STATIC_SESSIONS.find((candidate) => candidate.taskId === task.id)?.diff?.files ?? []);
  if (files.length === 0) return null;
  if (task.archived_at === null) return { uncommittedFileCount: files.length, unpushedCommitCount: MOCK_UNPUSHED_COMMIT_COUNT };
  return isTodoRole(toRole) ? { uncommittedFileCount: 0, unpushedCommitCount: MOCK_UNPUSHED_COMMIT_COUNT } : null;
}

export function diffFileList(): DiffFileListWire {
  return {
    files: [
      { path: 'src/auth/login.ts', status: 'M', insertions: 8, deletions: 2, binary: false },
      { path: 'src/auth/session.ts', status: 'M', insertions: 21, deletions: 2, binary: false },
      { path: 'src/components/SignInForm.tsx', status: 'M', insertions: 1, deletions: 1, binary: false },
      { path: 'src/routes/checkout.tsx', status: 'M', insertions: 8, deletions: 1, binary: false },
    ],
    totalInsertions: 38,
    totalDeletions: 6,
  };
}

/**
 * The before/after text of each file the recorded session changed, transcribed
 * from the same `git diff` that produced diffFileList. The app derives the
 * unified diff itself (src/diff), so these are file contents, not patches.
 *
 * These are REAL edits. They are short because the storefront repo is
 * formatted at 48 columns and Claude Code follows a repo's prettier width: that
 * is what lets the recorded terminal's diff fit a 66-column grid without
 * wrapping (scripts/captureClaudeFrames.mjs), and it keeps most rows of this
 * diff inside a phone's width too. Nothing here was shortened by hand.
 */
export function diffFileContent(filePath: string): DiffFileContentWire {
  if (filePath === 'src/auth/login.ts') {
    return {
      original: [
        'import { redirect } from "../router";',
        '',
        'export function loginRedirect(path) {',
        '  redirect("/login");',
        '  return null;',
        '}',
        '',
        'export function isProtected(path) {',
        '  return path.startsWith("/account");',
        '}',
        '',
      ].join('\n'),
      modified: [
        'import { redirect } from "../router";',
        '',
        '// Remember where the user was headed so sign-in',
        '// can send them back there.',
        'export function loginRedirect(',
        '  path = window.location.pathname +',
        '    window.location.search,',
        ') {',
        '  const next = encodeURIComponent(path);',
        '  redirect(`/login?next=${next}`);',
        '  return null;',
        '}',
        '',
        'export function isProtected(path) {',
        '  return path.startsWith("/account");',
        '}',
        '',
      ].join('\n'),
      language: 'typescript',
    };
  }
  if (filePath === 'src/auth/session.ts') {
    return {
      original: ['export function afterSignIn() {', '  return "/dashboard";', '}', ''].join('\n'),
      modified: [
        'const home = "/dashboard";',
        '',
        '// `next` comes from the query string, so anyone',
        '// can set it: only follow it within this site.',
        'export function afterSignIn(',
        '  next: string | null,',
        ') {',
        '  if (!next) {',
        '    return home;',
        '  }',
        '  const { origin } = window.location;',
        '  let url: URL;',
        '  try {',
        '    url = new URL(next, origin);',
        '  } catch {',
        '    return home;',
        '  }',
        '  if (url.origin !== origin) {',
        '    return home;',
        '  }',
        '  return url.pathname + url.search + url.hash;',
        '}',
        '',
      ].join('\n'),
      language: 'typescript',
    };
  }
  if (filePath === 'src/components/SignInForm.tsx') {
    const before = [
      'import { signIn } from "../auth/api";',
      'import { afterSignIn } from "../auth/session";',
      'import {',
      '  useNavigate,',
      '  useSearchParams,',
      '} from "../router";',
      '',
      'export function SignInForm() {',
      '  const navigate = useNavigate();',
      '  const params = useSearchParams();',
      '',
      '  const onSubmit = async (form: FormData) => {',
      '    const email = String(form.get("email"));',
      '    const secret = String(form.get("password"));',
      '    await signIn(email, secret);',
      '    navigate(afterSignIn());',
      '  };',
      '',
      '  return (',
      '    <form action={onSubmit}>',
      '      <input name="email" type="email" />',
      '      <input name="password" type="password" />',
      '      <button type="submit">Sign in</button>',
      '    </form>',
      '  );',
      '}',
      '',
    ];
    return {
      original: before.join('\n'),
      modified: before
        .map((line) => (line === '    navigate(afterSignIn());' ? '    navigate(afterSignIn(params.get("next")));' : line))
        .join('\n'),
      language: 'typescript',
    };
  }
  if (filePath === 'src/routes/checkout.tsx') {
    return {
      original: [
        'import { loginRedirect } from "../auth/login";',
        'import { useUser } from "../auth/useUser";',
        'import { CheckoutSummary } from "../ui";',
        '',
        'export function CheckoutRoute() {',
        '  const user = useUser();',
        '  if (!user) {',
        '    return loginRedirect();',
        '  }',
        '',
        '  return <CheckoutSummary user={user} />;',
        '}',
        '',
      ].join('\n'),
      modified: [
        'import { loginRedirect } from "../auth/login";',
        'import { useUser } from "../auth/useUser";',
        'import { CheckoutSummary } from "../ui";',
        '',
        'export function CheckoutRoute() {',
        '  const user = useUser();',
        '  if (!user) {',
        '    // Only the browser has window and the',
        '    // URL hash, so redirect from there.',
        '    if (typeof window === "undefined") {',
        '      return null;',
        '    }',
        '    const { pathname, search, hash } =',
        '      window.location;',
        '    return loginRedirect(pathname + search + hash);',
        '  }',
        '',
        '  return <CheckoutSummary user={user} />;',
        '}',
        '',
      ].join('\n'),
      language: 'typescript',
    };
  }
  // Every path diffFileList advertises is handled above. A request for anything
  // else is a bug somewhere, and answering it with the last file's diff - which
  // a fallthrough default would do - shows the wrong file's changes under the
  // right filename. An empty diff is wrong in a way a reader can see.
  return { original: '', modified: '', language: 'typescript' };
}

export interface CreateMockDesktopOptions {
  /**
   * The phone identity and desktop static key this peer should run under.
   *
   * Omitted (the dev rig's mock mode), both are generated per connection and
   * the synthesized anchor simply reports whatever was generated. The demo
   * pairing supplies both, because its anchor is PERSISTED: the session
   * handshake uses the anchor's desktop key as `remoteStatic`, so a peer that
   * generated a fresh key would never authenticate against the key the
   * ceremony pinned. Passing the real device identity also keeps the Devices
   * screen's "This phone" fingerprint agreeing with the session actually
   * running.
   */
  identity?: X25519KeyPair;
  desktopStatic?: X25519KeyPair;
  /**
   * Answer `get_task_report` as a desktop older than protocol 0.24.0 does:
   * refused as not allowed, with no refusal code. The phone then falls back to
   * `find_task`, which this mock answers either way.
   */
  refuseTaskReport?: boolean;
  /**
   * What the desktop lets this phone do (protocol 0.33.0), as a desktop that
   * sends the grant does: on every snapshot, with the four offered flags set
   * from it, every other verb refused `not-granted`, and the feeds a missing
   * verb would carry left silent. Omitted, the mock sends no grant, as an
   * older desktop and the shipped demo do, and the phone treats every verb as
   * granted. A dev rig's `/grant` command overrides it.
   */
  grantedCapabilities?: readonly CapabilityVerb[];
  /**
   * Give each project's SECOND Command Terminal no transcript, so its Chat
   * falls back to the reading view: a terminal whose agent writes no
   * conversation the desktop can read, and every terminal on a desktop older
   * than kangentic #1559. Set by the dev rig, and on in a retention-probe
   * build, which is how a release build opens the fallback. Omitted, every
   * terminal has a transcript, as in the shipped demo.
   */
  secondTerminalHasNoTranscript?: boolean;
}

/** The slot `secondTerminalHasNoTranscript` means. */
const MOCK_TRANSCRIPTLESS_TERMINAL_SLOT = 2;

/**
 * The grant a dev rig's `/grant` command set (task #177), or undefined for
 * none. Module state, so it outlives a reconnect as a desktop's saved grant
 * does: backgrounding the app and coming back keeps it, so the notification
 * rules can be checked. A reload restores Full control.
 */
let rigGrantOverride: readonly CapabilityVerb[] | undefined;

/** Clears the `/grant` override, so one test's narrowing cannot reach the next. */
export function resetMockGrantOverrideForTest(): void {
  rigGrantOverride = undefined;
}

/**
 * The Done column's rows for a project.
 *
 * At module scope rather than inside the factory so the fixture-vocabulary
 * guard can reach it. That is not a testability nicety: these two titles render
 * on the Done column, which is one navigation from where a reviewer lands since
 * the demo pairing shipped, and they previously read "Shipped: the completed
 * mock task" and "Closed without an agent" precisely because nothing collected
 * them.
 *
 * The first of each pair ran an agent, which its move into Done suspended, so a
 * 0.17.0 desktop sends it `paused: true` (with `resumable: false`: Done offers
 * no Resume), and a 0.27.0 one names that suspended session in `paused_session_id`.
 * The phone still draws no footer on it, because the desktop draws an archived
 * card compact (see `boardRowPaused`). The second never had a session. Neither
 * row's `session_id` names one: the move into Done nulls it on the desktop, and
 * the completed-task screen anchors on the archived summary's own `sessionId`
 * instead.
 */
export function archivedTasksFor(projectId: string): BoardTaskWire[] {
  // Distinct rows per project: identical Done columns (and a storefront
  // story on the API board) read as copy-pasted fixtures to anyone who
  // opens both, which since the demo pairing shipped includes App Review.
  if (projectId === MOCK_PROJECT_2.id) {
    return [
      mockTaskRow({
        id: `${projectId}-archived-1`,
        display_id: 901,
        title: 'Batch the tax lookup in checkout totals',
        swimlane_id: 'lane2-shipped',
        session_id: null,
        paused: true,
        paused_session_id: `${projectId}-archived-session-1`,
        paused_by: 'system',
        archived_at: '2026-07-22T15:45:00.000Z',
      }),
      mockTaskRow({
        id: `${projectId}-archived-2`,
        display_id: 902,
        title: 'Rotate the payment-gateway sandbox keys',
        swimlane_id: 'lane2-shipped',
        position: 1,
        session_id: null,
        archived_at: '2026-07-18T10:05:00.000Z',
      }),
    ];
  }
  return [
    mockTaskRow({
      id: `${projectId}-archived-1`,
      display_id: 901,
      title: 'Cache the product-grid query on the storefront home',
      // A checklist with one item left unticked, so the completed task's
      // Description shows both of the GitHub flavor's checkbox states.
      description: [
        'The storefront home runs the full product-grid query on every request, so the first paint waits about 240 ms on the catalog database.',
        '',
        '### Done when',
        '- [x] The grid query is cached with a short TTL.',
        '- [x] Catalog writes purge the cache.',
        '- [ ] A benchmark shows the cached render under 20 ms.',
      ].join('\n'),
      swimlane_id: 'lane-done',
      session_id: null,
      paused: true,
      paused_session_id: `${projectId}-archived-session-1`,
      // The move into Done suspended it: the desktop's own pause (protocol
      // 0.29.0). An archived card draws no footer, so nothing shows it.
      paused_by: 'system',
      pr_number: 48,
      pr_url: 'https://github.com/Kangentic/kangentic-mobile/pull/48',
      pr_state: 'merged',
      // A link on a finished task (protocol 0.28.0), which no surface draws:
      // Done cards have no link row and their menu has no Artifacts row.
      artifacts: [{ url: 'https://www.notion.so/mock-grid-cache-notes', name: 'Grid cache notes' }],
      archived_at: '2026-07-20T18:30:00.000Z',
    }),
    mockTaskRow({
      id: `${projectId}-archived-2`,
      display_id: 902,
      title: 'Bump the design tokens package to 4.2',
      swimlane_id: 'lane-done',
      position: 1,
      session_id: null,
      archived_at: '2026-07-19T09:15:00.000Z',
    }),
  ];
}

/** One working column's stays, for an archived task's route. */
function routeColumn(
  column: Pick<BoardColumnWire, 'id' | 'name' | 'color' | 'icon' | 'role'>,
  visits: { startedAt: string; durationMs: number }[],
): TaskReportRouteColumnWire {
  return {
    swimlaneId: column.id,
    name: column.name,
    color: column.color,
    icon: column.icon,
    role: column.role,
    totalMs: visits.reduce((total, visit) => total + visit.durationMs, 0),
    visits,
    visitCount: visits.length,
  };
}

const MINUTE = 60_000;

/** The desktop's column for `id` on the project's board; the route copies its name, color and icon as the desktop's report does. */
function archivedRouteColumn(projectId: string, id: string): BoardColumnWire {
  const column = mockColumnsFor(projectId).find((candidate) => candidate.id === id);
  if (column === undefined) throw new Error(`no column ${id} on ${projectId}`);
  return column;
}

/** What `get_task_report` and `find_task` know about one archived row. */
interface ArchivedTaskRecord {
  report: TaskReportWire;
  /** The written summary's date, for `find_task`'s `knowledge.summary`. */
  summaryWrittenAt: string | null;
}

/**
 * The completed task view's record for an archived row: its route, span,
 * commits and per-file changes, as the desktop's task report reads them.
 *
 * Each task's figures agree with its session summary in `archivedPage` (the
 * same line and file counts), and its span with its moves and `archived_at`,
 * so the header strip and the cards never contradict each other. The
 * storefront task has a written summary and a column it visited twice; the
 * checkout-api one has its summary still pending, which is the case the Last
 * message stands in for. The two tasks that ran no agent have a route and no
 * commits. At module scope, beside `archivedTasksFor`, so the fixture
 * vocabulary guard reaches its prose.
 */
export function archivedTaskRecordFor(projectId: string, taskId: string): ArchivedTaskRecord | null {
  const column = (id: string): BoardColumnWire => archivedRouteColumn(projectId, id);
  if (projectId === MOCK_PROJECT_2.id) {
    if (taskId === `${projectId}-archived-1`) {
      return {
        summaryWrittenAt: null,
        report: {
          taskId,
          startedAt: '2026-07-22T14:52:00.000Z',
          endedAt: '2026-07-22T15:45:00.000Z',
          route: [
            routeColumn(column('lane2-planning'), [{ startedAt: '2026-07-22T14:52:00.000Z', durationMs: 8 * MINUTE }]),
            routeColumn(column('lane2-executing'), [{ startedAt: '2026-07-22T15:00:00.000Z', durationMs: 34 * MINUTE }]),
            routeColumn(column('lane2-code-review'), [{ startedAt: '2026-07-22T15:34:00.000Z', durationMs: 8 * MINUTE }]),
            routeColumn(column('lane2-merge'), [{ startedAt: '2026-07-22T15:42:00.000Z', durationMs: 3 * MINUTE }]),
          ],
          commits: [
            {
              sha: 'c5e8a1f4d29b6370e8f1a2b3c4d5e6f708192a3b',
              subject: 'test(totals): cover the per-item fallback when the batch call fails',
              committedAt: '2026-07-22T15:33:00.000Z',
            },
            {
              sha: '8b2f6d04a7e91c3d5f6a7b8c9d0e1f2a3b4c5d6e',
              subject: 'perf(totals): batch the tax lookup into one request per checkout',
              committedAt: '2026-07-22T15:30:00.000Z',
            },
          ],
          commitCount: 2,
          changes: {
            files: [
              { path: 'src/totals/tax.ts', status: 'M', insertions: 58, deletions: 19, binary: false },
              { path: 'tests/unit/taxBatch.test.ts', status: 'A', insertions: 27, deletions: 0, binary: false },
              { path: 'src/totals/checkoutTotals.ts', status: 'M', insertions: 11, deletions: 12, binary: false },
            ],
            fileCount: 3,
            totals: { insertions: 96, deletions: 31, filesChanged: 3 },
            emptyReason: null,
          },
          changesError: null,
          summaryState: { kind: 'pending' },
        },
      };
    }
    if (taskId === `${projectId}-archived-2`) {
      return {
        summaryWrittenAt: null,
        report: {
          taskId,
          startedAt: '2026-07-18T09:50:00.000Z',
          endedAt: '2026-07-18T10:05:00.000Z',
          route: [routeColumn(column('lane2-executing'), [{ startedAt: '2026-07-18T09:50:00.000Z', durationMs: 15 * MINUTE }])],
          commits: [],
          commitCount: 0,
          changes: { files: [], fileCount: 0, totals: null, emptyReason: 'no-commits' },
          changesError: null,
          summaryState: { kind: 'pending' },
        },
      };
    }
    return null;
  }
  if (taskId === `${projectId}-archived-1`) {
    return {
      summaryWrittenAt: '2026-07-20T18:40:00.000Z',
      report: {
        taskId,
        startedAt: '2026-07-20T16:52:00.000Z',
        endedAt: '2026-07-20T18:30:00.000Z',
        route: [
          routeColumn(column('lane-planning'), [{ startedAt: '2026-07-20T16:52:00.000Z', durationMs: 8 * MINUTE }]),
          // Code Review sent it back once, so Executing lists its two stays.
          routeColumn(column('lane-executing'), [
            { startedAt: '2026-07-20T17:00:00.000Z', durationMs: 46 * MINUTE },
            { startedAt: '2026-07-20T17:58:00.000Z', durationMs: 18 * MINUTE },
          ]),
          routeColumn(column('lane-code-review'), [{ startedAt: '2026-07-20T17:46:00.000Z', durationMs: 12 * MINUTE }]),
          routeColumn(column('lane-testing'), [{ startedAt: '2026-07-20T18:16:00.000Z', durationMs: 9 * MINUTE }]),
          routeColumn(column('lane-merge'), [{ startedAt: '2026-07-20T18:25:00.000Z', durationMs: 5 * MINUTE }]),
        ],
        commits: [
          {
            sha: 'a41c9e2f0b7d4c1e9a3f5b6c7d8e9f0a1b2c3d4e',
            subject: 'test(home): cover the grid purge on product and price writes',
            committedAt: '2026-07-20T18:12:00.000Z',
          },
          {
            sha: '7d03b18e5c2a4f6b8d9e0f1a2b3c4d5e6f7a8b9c',
            subject: 'fix(home): purge the grid after the catalog write commits, not before',
            committedAt: '2026-07-20T17:56:00.000Z',
          },
          {
            sha: '3be5f40a9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f',
            subject: 'feat(home): cache the product-grid query for 60 seconds',
            committedAt: '2026-07-20T17:40:00.000Z',
          },
          {
            sha: '91f2c07d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b',
            subject: 'chore(bench): add a home-grid render benchmark',
            committedAt: '2026-07-20T17:10:00.000Z',
          },
        ],
        commitCount: 4,
        changes: {
          files: [
            { path: 'src/home/productGrid.ts', status: 'M', insertions: 64, deletions: 12, binary: false },
            { path: 'src/home/gridCache.ts', status: 'A', insertions: 58, deletions: 0, binary: false },
            { path: 'tests/unit/gridCache.test.ts', status: 'A', insertions: 41, deletions: 0, binary: false },
            { path: 'bench/homeGrid.bench.ts', status: 'A', insertions: 19, deletions: 0, binary: false },
            { path: 'src/catalog/writeProduct.ts', status: 'M', insertions: 14, deletions: 2, binary: false },
            { path: 'src/catalog/writePrice.ts', status: 'M', insertions: 11, deletions: 2, binary: false },
            { path: 'docs/caching.md', status: 'M', insertions: 3, deletions: 2, binary: false },
          ],
          fileCount: 7,
          totals: { insertions: 210, deletions: 18, filesChanged: 7 },
          emptyReason: null,
        },
        changesError: null,
        summaryState: {
          kind: 'written',
          text: "Cached the storefront home's product-grid query for 60 seconds and purged it on every catalog write, product edits and price changes alike. The cold render went from 240 ms to 11 ms cached. Added a render benchmark and tests for the purge.",
        },
      },
    };
  }
  if (taskId === `${projectId}-archived-2`) {
    return {
      summaryWrittenAt: null,
      report: {
        taskId,
        startedAt: '2026-07-19T08:58:00.000Z',
        endedAt: '2026-07-19T09:15:00.000Z',
        route: [routeColumn(column('lane-executing'), [{ startedAt: '2026-07-19T08:58:00.000Z', durationMs: 17 * MINUTE }])],
        commits: [],
        commitCount: 0,
        changes: { files: [], fileCount: 0, totals: null, emptyReason: 'no-commits' },
        changesError: null,
        summaryState: { kind: 'pending' },
      },
    };
  }
  return null;
}

/** `find_task`'s caps on what it says about a finished task (the desktop's TASK_KNOWLEDGE_COMMITS and TASK_KNOWLEDGE_FILES). */
const FIND_TASK_KNOWLEDGE_COMMITS = 3;
const FIND_TASK_KNOWLEDGE_FILES = 8;

/**
 * `find_task`'s answer for an archived row asked by id: the row and, for a
 * finished task, its `knowledge` cut to the desktop's caps (three commits,
 * eight bare paths). What an older desktop answers in place of a task report.
 */
export function archivedFindTaskResultFor(projectId: string, taskId: string): JsonValue {
  const task = archivedTasksFor(projectId).find((candidate) => candidate.id === taskId);
  const record = archivedTaskRecordFor(projectId, taskId);
  if (task === undefined || record === null) return { tasks: [], backlog: [] };
  const { report } = record;
  const commits = report.commits ?? [];
  const files = report.changes?.files ?? [];
  return {
    tasks: [
      {
        id: task.id,
        displayId: task.display_id,
        title: task.title,
        description: task.description,
        column: 'Done',
        branchName: task.branch_name,
        prNumber: task.pr_number,
        prUrl: task.pr_url,
        status: 'completed',
        knowledge: {
          summary:
            report.summaryState.kind === 'written' && record.summaryWrittenAt !== null
              ? { text: report.summaryState.text, writtenAt: record.summaryWrittenAt }
              : null,
          commits: commits.slice(0, FIND_TASK_KNOWLEDGE_COMMITS),
          commitCount: report.commitCount ?? commits.length,
          changedFiles: files.slice(0, FIND_TASK_KNOWLEDGE_FILES).map((file) => file.path),
          changedFileCount: report.changes?.fileCount ?? files.length,
        },
      },
    ],
    backlog: [],
  } as unknown as JsonValue;
}

/** The desktop's per-project cap (MAX_COMMAND_TERMINALS), mirrored for the mock's own refusal. */
const MOCK_COMMAND_TERMINAL_LIMIT = 4;

/** How long a mock terminal's agent takes to "arrive" after a start: long enough to see the starting face. */
const MOCK_COMMAND_TERMINAL_READY_MS = 900;

/**
 * How long after a subscribe's response the mock pushes that session's
 * preview. A real desktop sends it when its transcript seed read finishes,
 * always after the response; this only has to land after the phone has
 * applied the snapshot.
 */
const MOCK_SUBSCRIBE_PREVIEW_DELAY_MS = 150;

/**
 * The most uploads one device may hold unused, the desktop's
 * MAX_UPLOADS_PER_DEVICE (upload-store.ts); a pasted one stops counting.
 */
const MOCK_UPLOADS_HELD_MAX = 8;

/** One file the phone sent the mock desktop (protocol 0.32.0): its counts, never its bytes. */
interface MockUpload {
  projectId: string;
  filename: string;
  sizeBytes: number;
  receivedBytes: number;
  /** The last piece taken, so the same piece again is answered as a no-op. */
  lastPiece: { offset: number; length: number } | null;
  finished: boolean;
  /** Pasted into a session or sent with a message: kept, and no longer counted against the cap. */
  pasted: boolean;
}

/** One live Command Terminal of the mock desktop (protocol 0.20.0). */
interface MockCommandTerminal {
  sessionId: string;
  projectId: string;
  slot: number;
  name: string;
  named: boolean;
  /** The made-up task id a real desktop stamps on a terminal's stream events; it names no board row. */
  transientTaskId: string;
  /** Null until the agent has arrived, which is what holds the phone's input. */
  activityState: 'thinking' | 'idle' | null;
  idleSince: number;
  scrollback: string;
  /** Keys typed since the last Enter, for spotting `/exit` and the first prompt. */
  promptBuffer: string;
  /**
   * The agent's own conversation id (protocol 0.24.0): what an Earlier row and
   * a `resume` name. Minted at a start; a resumed terminal carries its
   * conversation's.
   */
  agentSessionId: string;
  /**
   * The first prompt the conversation was asked, on one line, or null while
   * nothing has reached it. Only a USED terminal leaves an Earlier entry when
   * it ends, as the desktop keeps only used conversations.
   */
  firstPrompt: string | null;
  /** The conversation as the desktop reads it back, or null for a terminal that has none to read. */
  transcript: TranscriptEntryWire[] | null;
  transcriptRevision: number;
}

/**
 * One ended conversation in the mock desktop's Earlier list (protocol 0.24.0).
 * `label` is the terminal's name when it ended, if it had been named; the row
 * reads `label ?? firstPrompt`, as the desktop's `commandTerminalHistoryName`.
 */
interface MockEarlierConversation {
  agentSessionId: string;
  projectId: string;
  label: string | null;
  firstPrompt: string | null;
  endedAt: string;
  /** What was said, which a resume opens on. */
  transcript: TranscriptEntryWire[];
}

/** One page of a transcript: the newest entries, or the ones before `beforeIndex`. */
function mockTranscriptWindow(
  entries: readonly TranscriptEntryWire[],
  revision: number,
  page: { beforeIndex?: number; limit?: number },
): TranscriptWindowResponsePayload {
  const end = Math.min(page.beforeIndex ?? entries.length, entries.length);
  const start = Math.max(0, end - (page.limit ?? 60));
  return { revision, totalEntries: entries.length, startIndex: start, entries: entries.slice(start, end) };
}

/** A terminal's activity as the desktop reports it, the same in its board listing and its stream snapshot. */
function mockCommandTerminalActivity(terminal: MockCommandTerminal): ReadStreamResponsePayload['activity'] {
  if (terminal.activityState === null) return { state: null, reason: null };
  return terminal.activityState === 'idle'
    ? { state: 'idle', reason: { kind: 'idle', since: terminal.idleSince } }
    : { state: 'thinking', reason: { kind: 'turn-active' } };
}

/** What the desktop lists for a terminal (CommandTerminalWire). */
function mockCommandTerminalWire(terminal: MockCommandTerminal): JsonValue {
  return {
    sessionId: terminal.sessionId,
    projectId: terminal.projectId,
    slot: terminal.slot,
    name: terminal.name,
    named: terminal.named,
    activity: mockCommandTerminalActivity(terminal),
  } as unknown as JsonValue;
}

/**
 * A recorded frame REPLACES the screen. Each frame is a self-contained seed
 * that enters the alternate screen and homes the cursor, but entering the
 * alternate screen while already on it clears nothing, so a frame drawn over
 * the last one would leave the last one's rows wherever the new one is blank.
 * Erasing the display first is what Claude Code's own full repaint amounts to.
 * A control sequence, not content: it draws no cell.
 */
const MOCK_FRAME_REPLACE = '\u001b[2J';

/** Erase to the end of the line: the first key of a prompt takes Claude Code's placeholder text with it, as the real input box does. */
const MOCK_ERASE_LINE_TAIL = '\u001b[K';

/**
 * The name the desktop's namer gives a terminal from its first prompt: a short
 * Title Case title, at most 80 characters (command-terminal-namer.ts). For the
 * recorded prompt the mock answers with the name a real desktop gave it
 * (COMMAND_TERMINAL_RECORDED_NAME); for any other it takes the prompt's first
 * six words rather than asking an agent.
 */
function mockCommandTerminalName(prompt: string): string {
  if (prompt === COMMAND_TERMINAL_RECORDED_PROMPT) return COMMAND_TERMINAL_RECORDED_NAME;
  const words = prompt
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .slice(0, 6)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  const title = words.join(' ').slice(0, 80);
  return title.length > 0 ? title : 'Command Terminal Task';
}

export function createMockDesktop(options: CreateMockDesktopOptions = {}): MockDesktop {
  const [phoneTransport, desktopTransport] = createLoopbackPair();
  const identity = options.identity ?? generateX25519KeyPair();
  const desktopStatic = options.desktopStatic ?? generateX25519KeyPair();
  const peer = new StubSessionInitiator(desktopTransport, {
    desktopStatic,
    phoneStaticPublicKey: identity.publicKey,
  });

  // The STREAMING session's wait clock restarts with the scenario it belongs
  // to, like every other line below. Static sessions deliberately do NOT reset
  // here - see MOCK_WAIT_EPOCH_MS for why a foreground reconnect must not walk
  // a four-hour wait back to its seed.
  waitingSinceBySessionId.clear();

  // Mutable scenario state, reset whenever the connection reopens (the
  // module is re-instantiated per openConnection).
  const tasks = initialTasks();
  const tasks2 = initialTasks2();
  let transcript = baseTranscript();
  let transcriptRevision = 1;
  /**
   * Every static session's LIVE state. The transcripts are mutable so a chat
   * message SENT into one of these sessions actually lands and draws a reply,
   * instead of vanishing against a fixed two-entry window - which is exactly
   * what a reviewer poking a second session would hit. Reset per connection
   * with the rest of the scenario.
   */
  const staticSessionStates = new Map<string, MockStaticSessionState>(
    MOCK_STATIC_SESSIONS.map((spec) => [
      spec.sessionId,
      // A queued resume's placeholder has no agent under its id yet, so a real
      // desktop serves it no usage: the face the report showed as "Resuming
      // agent..." once a preview had wrongly promoted it.
      { spec, transcript: staticSessionSeedTranscript(spec), revision: 1, usageReported: !(spec.sessionStatus === 'queued' && spec.resuming === true) },
    ]),
  );
  /**
   * Static sessions a user paused through `pause-session`: the conversation a
   * later Resume picks back up. Keyed by TASK, because a user's pause clears
   * the row's `session_id`, so nothing else still names the session.
   */
  const userPausedStaticStates = new Map<string, MockStaticSessionState>([
    // The blocked start's conversation, waiting from the start (see MOCK_BLOCKED_START_TASK_ID).
    [
      MOCK_BLOCKED_START_TASK_ID,
      {
        spec: MOCK_BLOCKED_START_STATIC_SESSION,
        transcript: staticSessionSeedTranscript(MOCK_BLOCKED_START_STATIC_SESSION),
        revision: 1,
        usageReported: true,
      },
    ],
    // The paused workflow's card (see MOCK_WORKFLOW_PAUSED_TASK_ID), paused when its workflow was.
    [
      MOCK_WORKFLOW_PAUSED_TASK_ID,
      {
        spec: MOCK_WORKFLOW_PAUSED_STATIC_SESSION,
        transcript: staticSessionSeedTranscript(MOCK_WORKFLOW_PAUSED_STATIC_SESSION),
        revision: 1,
        usageReported: true,
      },
    ],
  ]);
  /**
   * Tasks whose pause was accepted while their agent is still shutting down.
   * The desktop records a pause before the shutdown runs, so a second
   * `pause-session` in that window is refused and the row reads unpausable.
   */
  const pausingTaskIds = new Set<string>();
  /**
   * Sessions the mock paused. A message sent to one is HELD for the task's next
   * agent (protocol 0.26.0) and answered delivered, as the desktop holds it, so
   * the rig and the demo exercise a paused task's composer the way a real
   * desktop answers it. The hold itself is shown nowhere, on either side.
   */
  const pausedSessionIds = new Set<string>();
  /**
   * Each project's finished tasks, newest first: the fixed fixtures, plus any
   * task moved into the done-role column during this connection, so an archived
   * card lands in the Done column instead of vanishing entirely. A move out of
   * Done and a delete take a row back out.
   */
  const archivedByProject = new Map<string, BoardTaskWire[]>(
    [MOCK_PROJECT.id, MOCK_PROJECT_2.id].map((projectId) => [projectId, archivedTasksFor(projectId)]),
  );
  /**
   * Whether ANY read-stream subscription is attached. Gates the whole
   * simulated agent: usage growth, transcript entries, the permission prompt.
   *
   * Deliberately NOT the same thing as wanting PTY bytes. The feed subscribes
   * list-only (`terminal: false`), and that is the normal state whenever no
   * session screen is open - so conflating the two left the mock agent inert
   * on the Home feed, which is the screen the mock mostly exists to preview.
   * Whether PTY bytes flow is now carried by terminalPlayback below: it exists
   * only while a subscriber asked for the terminal.
   */
  let streamSubscribed = false;
  let feedTick = 0;
  /**
   * The capture replay, started when a subscriber first asks for PTY bytes and
   * running on the RECORDED timing rather than the 1Hz tick.
   *
   * Two reasons it is not tick-driven. Cadence: Claude Code bursts while a turn
   * streams and goes silent through a tool call, and a fixed rate reads as a
   * script being typed out however real the bytes are. Ordering: the replay must
   * start from its own beginning whenever the lens opens, not from wherever the
   * global ticker happens to be - keyed to the tick, a session opened from the
   * Agents feed began mid-narrative and showed work happening after the step
   * that depended on it.
   */
  let terminalPlayback: RecordedTerminalPlayback | null = null;
  let pendingPromptId: string | null = null;
  let questionRaised = false;
  /** The tool call behind the pending question. */
  let questionToolId: string | null = null;
  /** The dialog a `/questions` round is answered in, key by key. The single question takes its first key and needs none. */
  let questionDialog: QuestionDialog | null = null;
  let entryCounter = 0;
  // Caps the tick-driven Bash cells specifically (below) - separate from
  // entryCounter, which also numbers user-sent messages and created tasks
  // and must keep incrementing for uuid uniqueness regardless of this cap.
  // Without a cap the mock streamed a new cell every 12 ticks forever, so a
  // long-running mock session (e.g. left open through an hours-long design
  // review) grew the transcript - and the Chat lens's rendering work -
  // without bound.
  let tickEntryCount = 0;
  // A tick Bash cell completes with its matching tool_result a few ticks
  // later, mirroring the real bridge (an agent's tool call always ends in a
  // result). Without it every tick cell stayed pending forever, stacking
  // identical "running Bash" cards in the chat lens.
  let pendingTickResult: { toolUseId: string; content: string; dueTick: number } | null = null;
  let feedTimer: ReturnType<typeof setInterval> | null = null;
  // The reported grid must be the grid the REPLAYED CAPTURE was recorded at,
  // never a constant written down separately: the bytes are whatever
  // claudeCapture.ts was recorded at, and announcing anything else has the
  // phone render them into the wrong grid - every box border sliced, on the
  // one build that ships images. Read from the capture so a re-record at a new
  // grid cannot leave this behind.
  let ptyDimensions = activeGrid();
  const oneShotTimers = new Set<ReturnType<typeof setTimeout>>();
  // Session-lifecycle simulation (the /respawn and /end-session magic
  // composer commands): the streaming task's CURRENT session id, mirroring
  // the desktop respawning a task's agent under a fresh id.
  let activeSessionId: string | null = MOCK_SESSION_ID;
  let respawnCounter = 1;
  /**
   * The streaming session as a 0.16.0 desktop reports it: whether it was
   * spawned as a resume (the snapshot's `resuming`), and whether its agent has
   * reported a model yet (a resumed successor's snapshot carries no usage until
   * the next usage push, which is what draws "Resuming agent...").
   */
  let activeSessionResuming = false;
  let activeSessionUsageReported = true;
  /**
   * Armed by the `/stall-resume` command: the next `start-session` is
   * accepted and then nothing follows, which is how a desktop's resume that
   * fails after accepting looks from the phone (it reports the failure on the
   * desktop only). The one way to reach the phone's own "Session could not be
   * resumed." bound (RESUME_WAIT_MS) under dev:mock.
   */
  let stallNextResume = false;
  /**
   * Armed by the `/fail-resume` command: the next resume labels the row
   * "Resuming session..." as usual, then its spawn fails - the label clears
   * and nothing binds, leaving the task paused (no session, still
   * `resumable`). That is the only sign of a failed spawn a 0.16.0 desktop
   * gives the phone, and the path the phone fails its attempt on
   * (`resumeProgress`'s `'spawn-failed'`).
   */
  let failNextResume = false;
  let codexStreamSubscribed = false;
  let geminiStreamSubscribed = false;
  /**
   * The link-scan probe's stream (src/devsupport/terminalLinkStream.ts), set
   * by the `/link-stream` command and honoured only in a retention-probe
   * build. While a scenario is set it REPLACES the codex terminal: the codex
   * snapshot is the scenario's seed, a 16 ms timer writes its ticks while the
   * codex terminal is subscribed, and the 2 s codex repaint stands down.
   * Reset per connection with the rest of the scenario.
   */
  let linkStreamMode: TerminalLinkStreamMode | null = null;
  let linkStreamTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * The Command Terminals this connection's reviewer has started (protocol
   * 0.20.0). None are seeded: the store-capture flow and every fixture test
   * see the feed they always saw, and New on the Board's Terminals button is
   * how one appears. Reset per connection with the rest of the scenario.
   */
  const commandTerminals: MockCommandTerminal[] = [];
  let commandTerminalCounter = 0;
  const secondTerminalHasNoTranscript = options.secondTerminalHasNoTranscript === true || retentionProbeEnabled();
  /**
   * Files the phone sent (protocol 0.32.0's upload-attachment, task #172), by
   * upload id. Byte counts only: nothing is kept but how many arrived, which
   * is all the protocol lets a phone ask about. Reset per connection, as a
   * desktop restart forgets them (its registry is in memory too).
   */
  const mockUploads = new Map<string, MockUpload>();
  let mockUploadCounter = 0;
  /**
   * The ended conversations a `list-earlier` answers with (protocol 0.24.0),
   * newest first. None are seeded either: a terminal joins it when it ends
   * after being used, so the store capture's one-tap start (nothing to resume)
   * and the shipped demo open as they always did. Reset per connection.
   */
  const earlierConversations: MockEarlierConversation[] = [];

  function emit(event: BridgeEvent): void {
    if (!peer.isEstablished) return;
    if (!grantCarriesEvent(event)) return;
    peer.emitEvent(event);
  }

  /** The grant this connection runs under: a rig's `/grant`, else the option, else none. */
  function currentGrant(): readonly CapabilityVerb[] | undefined {
    return rigGrantOverride ?? options.grantedCapabilities;
  }

  function isGranted(verb: CapabilityVerb): boolean {
    const grant = currentGrant();
    return grant === undefined || grant.includes(verb);
  }

  /**
   * Whether the phone still has the feed this event rides. The desktop closes
   * a lost verb's subscriptions (`closeSubscriptionsForLostVerbs`), so a
   * stream event needs read-stream and a board event read-board. The one
   * exception is `grant-changed`, which the desktop sends to a phone with no
   * board feed left, so that one can hear Boards come back.
   */
  function grantCarriesEvent(event: BridgeEvent): boolean {
    switch (event.kind) {
      case 'board':
        return event.payload.change === 'grant-changed' || isGranted('read-board');
      case 'transcript':
      case 'terminal':
      case 'terminal-resize':
      case 'activity':
        return isGranted('read-stream');
      default:
        return true;
    }
  }

  /** The snapshot fields a desktop that sends the grant sets from it (its `read-board.ts`); none without a grant. */
  function grantSnapshotFields(): Record<string, JsonValue> {
    const grant = currentGrant();
    if (grant === undefined) return {};
    return {
      grantedCapabilities: [...grant],
      commandTerminalsOffered: grant.includes('command-terminal'),
      earlierConversationsOffered: grant.includes('command-terminal'),
      resumeOnOpenOffered: grant.includes('start-session'),
      attachmentsOffered: grant.includes('upload-attachment'),
    };
  }

  /** What the desktop sends on a grant change: a `grant-changed` per project, so the phone re-reads the snapshot. */
  function announceGrantChanged(): void {
    for (const projectId of [MOCK_PROJECT.id, MOCK_PROJECT_2.id]) {
      emit({ kind: 'board', projectId, payload: { change: 'grant-changed', ids: [] } });
    }
  }

  /** What the codex terminal shows at subscribe: the link stream's seed while one is set, else its TUI. */
  function codexTerminalSeed(): string {
    return linkStreamMode === null ? codexTuiFrame(0) : linkStreamSeedFrame(linkStreamMode, activeGrid());
  }

  function stopLinkStream(): void {
    if (linkStreamTimer !== null) clearInterval(linkStreamTimer);
    linkStreamTimer = null;
  }

  /** (Re)start the link stream's ticks, if a scenario is set and the codex terminal is subscribed. */
  function startLinkStream(): void {
    stopLinkStream();
    const mode = linkStreamMode;
    if (mode === null || !codexStreamSubscribed) return;
    const grid = activeGrid();
    let tick = 0;
    linkStreamTimer = setInterval(() => {
      if (!peer.isEstablished) return;
      tick += 1;
      emit({
        kind: 'terminal',
        sessionId: MOCK_CODEX_SESSION_ID,
        taskId: MOCK_CODEX_TASK_ID,
        payload: { data: linkStreamTickFrame(mode, tick, grid) },
      });
    }, TERMINAL_LINK_STREAM_TICK_MS);
  }

  /**
   * The codex terminal stops streaming (an unsubscribe, or its session
   * paused): the 2 s repaint and the link stream's ticks both end, so every
   * path that ends it stops the stream's timer too.
   */
  function endCodexTerminalStream(): void {
    codexStreamSubscribed = false;
    stopLinkStream();
  }

  /** The desktop's `command-terminals-changed`: on a start, an end or a rename, never on activity. */
  function announceCommandTerminalsChanged(terminal: MockCommandTerminal): void {
    later(50, () => {
      emit({ kind: 'board', projectId: terminal.projectId, payload: { change: 'command-terminals-changed', ids: [terminal.sessionId] } });
    });
  }

  function emitCommandTerminalActivity(terminal: MockCommandTerminal, state: 'thinking' | 'idle'): void {
    terminal.activityState = state;
    if (state === 'idle') terminal.idleSince = Date.now();
    const reason = state === 'idle' ? { kind: 'idle' as const, since: terminal.idleSince } : { kind: 'turn-active' as const };
    emit({ kind: 'activity', sessionId: terminal.sessionId, taskId: terminal.transientTaskId, payload: { type: 'activity', state, reason } });
  }

  /** appendTranscriptEntry's Command Terminal sibling. Nothing for a terminal that has no transcript. */
  function appendCommandTerminalEntry(terminal: MockCommandTerminal, entry: TranscriptEntryWire): void {
    if (terminal.transcript === null) return;
    terminal.transcript.push(entry);
    terminal.transcriptRevision += 1;
    emit({
      kind: 'transcript',
      sessionId: terminal.sessionId,
      taskId: terminal.transientTaskId,
      payload: {
        mode: 'delta',
        revision: terminal.transcriptRevision,
        totalEntries: terminal.transcript.length,
        upserts: [{ index: terminal.transcript.length - 1, entry }],
      },
    });
  }

  /** The agent's last message, which the desktop pushes for any session whose conversation it can read. */
  function emitCommandTerminalPreview(terminal: MockCommandTerminal): void {
    const text = terminal.transcript === null ? null : lastAssistantText(terminal.transcript);
    if (text === null) return;
    emit({ kind: 'activity', sessionId: terminal.sessionId, taskId: terminal.transientTaskId, payload: { type: 'message-preview', text } });
  }

  function writeCommandTerminal(terminal: MockCommandTerminal, data: string): void {
    terminal.scrollback += data;
    emit({ kind: 'terminal', sessionId: terminal.sessionId, taskId: terminal.transientTaskId, payload: { data } });
  }

  /**
   * Draw one RECORDED frame of the Command Terminal turn (src/devsupport/commandTerminalCapture.ts)
   * over whatever the terminal showed. The frame also becomes the terminal's whole scrollback, as a
   * desktop's serialized grid is: a later subscriber is handed the screen as it now stands, not a
   * history of every frame drawn over it.
   */
  function showCommandTerminalFrame(terminal: MockCommandTerminal, frame: RecordedTerminalCapture): void {
    const data = MOCK_FRAME_REPLACE + frame.seedFrame;
    terminal.scrollback = data;
    emit({ kind: 'terminal', sessionId: terminal.sessionId, taskId: terminal.transientTaskId, payload: { data } });
  }

  /**
   * Keys typed into a terminal's own keyboard. Every recorded frame leaves the cursor in Claude
   * Code's input box, so the keys echo there, the first one erasing the placeholder the way the real
   * input box does, and a Backspace rubs out the last key. Enter submits the line.
   */
  function typeIntoCommandTerminal(terminal: MockCommandTerminal, data: string): void {
    let echo = '';
    for (const character of data) {
      if (character === '\r') {
        if (echo.length > 0) writeCommandTerminal(terminal, echo);
        echo = '';
        const line = terminal.promptBuffer;
        terminal.promptBuffer = '';
        submitCommandTerminalPrompt(terminal, line);
      } else if (character === '\u007f') {
        if (terminal.promptBuffer.length === 0) continue;
        terminal.promptBuffer = terminal.promptBuffer.slice(0, -1);
        echo += '\b \b';
      } else {
        if (terminal.promptBuffer.length === 0) echo += MOCK_ERASE_LINE_TAIL;
        terminal.promptBuffer += character;
        echo += character;
      }
    }
    if (echo.length > 0) writeCommandTerminal(terminal, echo);
  }

  /**
   * A start, the way the desktop's `startCommandTerminal` runs one: refused at
   * four, otherwise the lowest free slot, answered before the agent has drawn
   * anything. The agent "arrives" a beat later, which is when the phone's held
   * input opens (its first activity event).
   *
   * Given an Earlier conversation it is a resume (protocol 0.24.0): the
   * terminal carries that conversation and is named by its label, or reads as
   * its slot's terminal when it had none, as the desktop's
   * `commandTerminalDisplayName` does. A named one stays named, so its next
   * prompt does not rename it.
   */
  function startMockCommandTerminal(projectId: string, resumed: MockEarlierConversation | null = null): MockCommandTerminal | null {
    if (commandTerminals.filter((candidate) => candidate.projectId === projectId).length >= MOCK_COMMAND_TERMINAL_LIMIT) return null;
    const takenSlots = new Set(commandTerminals.filter((candidate) => candidate.projectId === projectId).map((candidate) => candidate.slot));
    let slot = 1;
    while (takenSlots.has(slot)) slot += 1;
    commandTerminalCounter += 1;
    const terminal: MockCommandTerminal = {
      sessionId: `mock-command-terminal-${commandTerminalCounter}`,
      projectId,
      slot,
      name: resumed?.label ?? `Command Terminal ${slot}`,
      named: resumed !== null && resumed.label !== null,
      transientTaskId: `mock-command-terminal-task-${commandTerminalCounter}`,
      activityState: null,
      idleSince: Date.now(),
      scrollback: '',
      promptBuffer: '',
      agentSessionId: resumed?.agentSessionId ?? `mock-agent-conversation-${commandTerminalCounter}`,
      firstPrompt: resumed?.firstPrompt ?? null,
      transcript: secondTerminalHasNoTranscript && slot === MOCK_TRANSCRIPTLESS_TERMINAL_SLOT ? null : [...(resumed?.transcript ?? [])],
      transcriptRevision: 1,
    };
    if (resumed !== null) {
      const resumedIndex = earlierConversations.indexOf(resumed);
      if (resumedIndex >= 0) earlierConversations.splice(resumedIndex, 1);
    }
    commandTerminals.push(terminal);
    announceCommandTerminalsChanged(terminal);
    later(MOCK_COMMAND_TERMINAL_READY_MS, () => {
      if (!commandTerminals.includes(terminal)) return;
      // Claude Code's recorded opening screen. It was recorded in the
      // storefront-web repo, so a checkout-api terminal shows that folder too:
      // one recording, not one per project.
      showCommandTerminalFrame(terminal, COMMAND_TERMINAL_TURN.opening);
      emitCommandTerminalActivity(terminal, 'idle');
    });
    return terminal;
  }

  /**
   * Stop, or the agent exiting: decision C2 ends the terminal with its agent,
   * and the board drops it in the same edge. A used terminal's conversation
   * joins the top of Earlier in that edge too (protocol 0.24.0), before the
   * board event goes out, as the desktop's history records it on the same
   * session removal.
   */
  function endMockCommandTerminal(terminal: MockCommandTerminal): void {
    const index = commandTerminals.indexOf(terminal);
    if (index < 0) return;
    commandTerminals.splice(index, 1);
    if (terminal.firstPrompt !== null) {
      const earlierIndex = earlierConversations.findIndex((conversation) => conversation.agentSessionId === terminal.agentSessionId);
      if (earlierIndex >= 0) earlierConversations.splice(earlierIndex, 1);
      earlierConversations.unshift({
        agentSessionId: terminal.agentSessionId,
        projectId: terminal.projectId,
        label: terminal.named ? terminal.name : null,
        firstPrompt: terminal.firstPrompt,
        endedAt: new Date().toISOString(),
        transcript: terminal.transcript ?? [],
      });
    }
    emit({ kind: 'activity', sessionId: terminal.sessionId, taskId: terminal.transientTaskId, payload: { type: 'session-ended', intentional: true } });
    announceCommandTerminalsChanged(terminal);
  }

  /**
   * One prompt line typed into a terminal (its keyboard or the Chat composer).
   * `/exit` ends it a moment later, as Claude Code's own does; anything else is
   * a turn, and the FIRST one names the terminal, as the desktop's namer does.
   *
   * A turn is the RECORDED one, whatever was asked: the submitted frame at
   * once, the answer when the recorded turn's own 11 seconds are up. Both show
   * the prompt the recording was asked (COMMAND_TERMINAL_RECORDED_PROMPT), so
   * another prompt reads back as that one. That is the price of showing only
   * output a real agent produced: there is no real answer to an arbitrary
   * question, and an authored one is what this replaced.
   *
   * The transcript takes the same turn: the prompt as it was typed (a real one
   * says what was asked, and a send that went unanswered watches for its own
   * words), then the recorded answer.
   */
  function submitCommandTerminalPrompt(terminal: MockCommandTerminal, line: string): void {
    const prompt = line.trim();
    if (prompt.length === 0) return;
    if (prompt === '/exit') {
      later(800, () => endMockCommandTerminal(terminal));
      return;
    }
    if (terminal.firstPrompt === null) terminal.firstPrompt = prompt.replace(/\s+/g, ' ');
    entryCounter += 1;
    const turnId = `${terminal.sessionId}-turn-${entryCounter}`;
    emitCommandTerminalActivity(terminal, 'thinking');
    showCommandTerminalFrame(terminal, COMMAND_TERMINAL_TURN.submitted);
    appendCommandTerminalEntry(terminal, { kind: 'user', uuid: `${turnId}-prompt`, ts: Date.now(), text: prompt });
    if (!terminal.named) {
      later(1500, () => {
        if (!commandTerminals.includes(terminal) || terminal.named) return;
        terminal.name = mockCommandTerminalName(prompt);
        terminal.named = true;
        announceCommandTerminalsChanged(terminal);
      });
    }
    later(COMMAND_TERMINAL_RECORDED_TURN_MS, () => {
      if (!commandTerminals.includes(terminal)) return;
      showCommandTerminalFrame(terminal, COMMAND_TERMINAL_TURN.answered);
      appendCommandTerminalEntry(terminal, {
        kind: 'assistant',
        uuid: `${turnId}-answer`,
        ts: Date.now(),
        agentName: 'Claude Code',
        blocks: [{ type: 'text', text: COMMAND_TERMINAL_RECORDED_ANSWER }],
      });
      emitCommandTerminalPreview(terminal);
      emitCommandTerminalActivity(terminal, 'idle');
    });
  }

  function emitPtyResize(): void {
    if (activeSessionId === null) return;
    emit({ kind: 'terminal-resize', sessionId: activeSessionId, taskId: MOCK_TASK_ID, payload: { ...ptyDimensions } });
  }

  function later(delayMs: number, action: () => void): void {
    const timer = setTimeout(() => {
      oneShotTimers.delete(timer);
      action();
    }, delayMs);
    oneShotTimers.add(timer);
  }

  /** Appends an entry and streams it as a protocol-v2 indexed delta, exactly like the real bridge. */
  function appendTranscriptEntry(entry: TranscriptEntryWire): void {
    if (activeSessionId === null) return;
    transcript.push(entry);
    transcriptRevision += 1;
    emit({
      kind: 'transcript',
      sessionId: activeSessionId,
      taskId: MOCK_TASK_ID,
      payload: {
        mode: 'delta',
        revision: transcriptRevision,
        totalEntries: transcript.length,
        upserts: [{ index: transcript.length - 1, entry }],
      },
    });
  }

  /** appendTranscriptEntry's static-session sibling: same wire shape, that session's ids and revision. */
  function appendStaticSessionEntry(state: MockStaticSessionState, entry: TranscriptEntryWire): void {
    state.transcript.push(entry);
    state.revision += 1;
    emit({
      kind: 'transcript',
      sessionId: state.spec.sessionId,
      taskId: state.spec.taskId,
      payload: {
        mode: 'delta',
        revision: state.revision,
        totalEntries: state.transcript.length,
        upserts: [{ index: state.transcript.length - 1, entry }],
      },
    });
  }

  function emitStaticSessionActivity(spec: MockStaticSessionSpec, state: 'thinking' | 'idle'): void {
    // Same process-lifetime anchor the snapshot uses, so a live event and a
    // re-subscribe can never report two different waits for one session.
    const since = state === 'idle' ? staticWaitingSince(spec) : undefined;
    const reason = state === 'idle' ? { kind: 'idle' as const, since } : { kind: 'turn-active' as const };
    emit({ kind: 'activity', sessionId: spec.sessionId, taskId: spec.taskId, payload: { type: 'activity', state, reason } });
  }

  function emitActivity(state: 'thinking' | 'idle' | 'permission'): void {
    if (activeSessionId === null) return;
    const since = waitingSinceFor(activeSessionId, state !== 'thinking');
    const reason =
      state === 'permission'
        ? { kind: 'permission' as const, since, waitKind: mockWaitKind(pendingPromptId) }
        : state === 'idle'
          ? { kind: 'idle' as const, since }
          : { kind: 'turn-active' as const };
    emit({ kind: 'activity', sessionId: activeSessionId, taskId: MOCK_TASK_ID, payload: { type: 'activity', state, reason } });
  }

  /** Grows with feedTick so the board card's context bar visibly advances during a mock session, like a real one. */
  function emitUsage(): void {
    if (activeSessionId === null) return;
    activeSessionUsageReported = true;
    emit({
      kind: 'activity',
      sessionId: activeSessionId,
      taskId: MOCK_TASK_ID,
      payload: { type: 'usage', usage: mockUsage(streamingUsedTokens(feedTick), MOCK_MODEL_SONNET) },
    });
  }

  function raisePrompt(promptId: string): void {
    if (activeSessionId === null) return;
    pendingPromptId = promptId;
    emit({
      kind: 'activity',
      sessionId: activeSessionId,
      taskId: MOCK_TASK_ID,
      payload: {
        type: 'permission',
        promptId,
        pending: true,
        // The empirical Claude Code permission trio, as the desktop's PTY
        // probe publishes it (protocol 0.6.0): the question prompt keeps
        // its own AskUserQuestion options and gets none here.
        ...(promptId === PERMISSION_PROMPT_ID ? { options: MOCK_PERMISSION_OPTIONS } : {}),
      },
    });
    emitActivity('permission');
  }

  function clearPrompt(promptId: string): void {
    pendingPromptId = null;
    later(50, () => {
      if (activeSessionId === null) return;
      emit({ kind: 'activity', sessionId: activeSessionId, taskId: MOCK_TASK_ID, payload: { type: 'permission', promptId, pending: false } });
      emitActivity('thinking');
    });
  }

  /** Points the streaming task at a session id (or none) and pushes the board change, like the real desktop's lifecycle feed. */
  function setTaskSession(nextSessionId: string | null): void {
    const streamingTask = tasks.find((candidate) => candidate.id === MOCK_TASK_ID);
    if (streamingTask) {
      streamingTask.session_id = nextSessionId;
      streamingTask.updated_at = new Date().toISOString();
    }
    later(50, () => {
      emit({ kind: 'board', projectId: MOCK_PROJECT.id, taskId: MOCK_TASK_ID, payload: { change: 'task-updated', ids: [MOCK_TASK_ID] } });
    });
  }

  /** Stamps a task as changed and pushes the board event a real desktop sends for it. */
  function announceTaskUpdated(task: BoardTaskWire, projectId: string): void {
    task.updated_at = new Date().toISOString();
    later(50, () => {
      emit({ kind: 'board', projectId, taskId: task.id, payload: { change: 'task-updated', ids: [task.id] } });
    });
  }

  /**
   * The /pause magic command: a user's Pause on a 0.16.0 desktop. The live
   * `status: 'suspended'` push goes first (the desktop's `suspend()` announces
   * the status before its graceful shutdown), then the PTY exit's unlabelled
   * `session-ended`, then the board row loses its `session_id` and gains
   * `resumable: true`, `paused: true` and `paused_session_id` in the one update,
   * as the desktop's single registry scan yields them. That last part is the shape the phone has to get right:
   * after a real pause it holds NO stream on the paused session, so the Paused
   * card and every Resume surface run off the board row alone. Resume then
   * flows through `start-session` with no feed to hop (resumePausedTask).
   */
  function pauseActiveSession(): void {
    const pausedSessionId = activeSessionId;
    if (pausedSessionId === null) return;
    pausingTaskIds.add(MOCK_TASK_ID);
    pausedSessionIds.add(pausedSessionId);
    // The pause takes a pending prompt with it, and the desktop's read-stream
    // reports a prompt that clears as `permission` pending:false. Without it
    // the paused agent's prompt card stayed answerable on the phone.
    if (pendingPromptId !== null) {
      emit({ kind: 'activity', sessionId: pausedSessionId, taskId: MOCK_TASK_ID, payload: { type: 'permission', promptId: pendingPromptId, pending: false } });
    }
    pendingPromptId = null;
    pendingTickResult = null;
    emit({
      kind: 'activity',
      sessionId: pausedSessionId,
      taskId: MOCK_TASK_ID,
      payload: { type: 'status', status: 'suspended', resuming: activeSessionResuming, resumable: true },
    });
    later(MOCK_SUSPEND_EXIT_MS, () => {
      pausingTaskIds.delete(MOCK_TASK_ID);
      if (activeSessionId !== pausedSessionId) return;
      emit({ kind: 'activity', sessionId: pausedSessionId, taskId: MOCK_TASK_ID, payload: { type: 'session-ended', intentional: true } });
      activeSessionId = null;
      streamSubscribed = false;
      stopTerminalPlayback();
      const streamingTask = tasks.find((candidate) => candidate.id === MOCK_TASK_ID);
      if (streamingTask) {
        streamingTask.resumable = true;
        streamingTask.paused = true;
        streamingTask.paused_session_id = pausedSessionId;
        // A person's Pause (protocol 0.29.0): "Paused" on the card, "Stays
        // paused until resumed." under Resume.
        streamingTask.paused_by = 'held';
      }
      setTaskSession(null);
    });
  }

  /**
   * `pause-session` on a task running one of the STATIC sessions, the same
   * shape pauseActiveSession gives the streaming task: the `suspended` status
   * push, then after the agent's shutdown the unlabelled `session-ended`, and
   * the row losing its `session_id` and gaining `paused: true`. `resumable`
   * follows the column, as the desktop's does: Done offers no Resume. The
   * conversation is kept by task for a later Resume (resumePausedTask).
   */
  function pauseStaticSession(task: BoardTaskWire, projectId: string): void {
    const pausedSessionId = task.session_id;
    const pausedState = pausedSessionId !== null ? staticSessionStates.get(pausedSessionId) : undefined;
    if (pausedSessionId === null || pausedState === undefined) return;
    pausingTaskIds.add(task.id);
    pausedSessionIds.add(pausedSessionId);
    emit({
      kind: 'activity',
      sessionId: pausedSessionId,
      taskId: task.id,
      payload: { type: 'status', status: 'suspended', resuming: pausedState.spec.resuming ?? false, resumable: true },
    });
    later(MOCK_SUSPEND_EXIT_MS, () => {
      pausingTaskIds.delete(task.id);
      if (task.session_id !== pausedSessionId) return;
      emit({ kind: 'activity', sessionId: pausedSessionId, taskId: task.id, payload: { type: 'session-ended', intentional: true } });
      // The two live TUIs repaint on the tick while subscribed; a paused one
      // must stop, as the desktop's PTY does.
      if (pausedSessionId === MOCK_CODEX_SESSION_ID) endCodexTerminalStream();
      if (pausedSessionId === MOCK_GEMINI_SESSION_ID) geminiStreamSubscribed = false;
      // The desktop dropped the live row: a subscribe for its id now fails.
      staticSessionStates.delete(pausedSessionId);
      userPausedStaticStates.set(task.id, pausedState);
      const inDone = mockColumnRoleOf(task, projectId) === 'done';
      task.session_id = null;
      task.paused = true;
      task.paused_session_id = pausedSessionId;
      task.paused_by = 'held';
      task.resumable = !inDone;
      announceTaskUpdated(task, projectId);
    });
  }

  /**
   * The 0.18.0 row's `pausable`, computed whenever a row is served so it can
   * never drift from the session state it describes. True for a LIVE session
   * (running or queued) on a task that is not in To Do and not paused; Done
   * and archived do not clear it, matching the desktop. False from the moment
   * a pause is accepted, because the desktop records the pause first.
   */
  function isTaskPausable(task: BoardTaskWire, projectId: string): boolean {
    if (task.paused === true || task.session_id === null || pausingTaskIds.has(task.id)) return false;
    if (mockColumnRoleOf(task, projectId) === 'todo') return false;
    if (task.id === MOCK_TASK_ID) return task.session_id === activeSessionId;
    const liveState = staticSessionStates.get(task.session_id);
    if (liveState === undefined) return false;
    const status = liveState.spec.sessionStatus ?? 'running';
    return status === 'running' || status === 'queued';
  }

  /**
   * `start-session` on a resumable task, the way a 0.16.0 desktop's Resume
   * runs it: the board row is labelled "Resuming session..." through the git
   * phase, then the task resumes into a NEW session id - never the paused id
   * turned back into running. A paused row the phone holds a feed on (the
   * static paused session) ends that feed naming the successor
   * (`successorSessionId`, the hop); the streaming task, paused by `/pause`,
   * has no feed left to end. Either way the board then binds the successor and
   * clears the label, and the successor's snapshot says `resuming: true` with
   * no model until its agent reports one.
   */
  function resumePausedTask(task: BoardTaskWire, projectId: string): void {
    task.spawn_progress = MOCK_RESUME_LABEL;
    announceTaskUpdated(task, projectId);
    const spawnFails = failNextResume;
    failNextResume = false;
    later(MOCK_RESUME_GAP_MS, () => {
      if (spawnFails) {
        // The failed spawn (see failNextResume): the label clears, the paused
        // row stays exactly as it was.
        task.spawn_progress = null;
        announceTaskUpdated(task, projectId);
        return;
      }
      respawnCounter += 1;
      const successorSessionId = `mock-session-${respawnCounter}`;
      // A row the desktop parked in place still names its session, and the
      // phone may hold a feed on it; a user's pause cleared the row's
      // session_id and ended that feed already, so its conversation is found
      // by task instead (pauseStaticSession).
      const parkedState = task.session_id !== null ? staticSessionStates.get(task.session_id) : undefined;
      const pausedState = parkedState ?? userPausedStaticStates.get(task.id);
      if (task.id === MOCK_TASK_ID) {
        activeSessionId = successorSessionId;
        activeSessionResuming = true;
        activeSessionUsageReported = false;
        streamSubscribed = false;
      } else if (pausedState !== undefined) {
        if (parkedState !== undefined) {
          emit({
            kind: 'activity',
            sessionId: parkedState.spec.sessionId,
            taskId: task.id,
            payload: { type: 'session-ended', intentional: true, spawnProgressLabel: MOCK_RESUME_LABEL, successorSessionId },
          });
          // The desktop drops the paused row: a subscribe for its id now fails.
          staticSessionStates.delete(parkedState.spec.sessionId);
        }
        userPausedStaticStates.delete(task.id);
        // The same conversation, resumed: the transcript carries over.
        const resumedState: MockStaticSessionState = {
          spec: {
            ...pausedState.spec,
            sessionId: successorSessionId,
            sessionStatus: 'running',
            resuming: true,
            resumable: false,
            alreadyWaitingForMs: 0,
            replyText: task.id === MOCK_PAUSED_TASK_ID ? 'Picking the migration back up at the token schema.' : pausedState.spec.replyText,
          },
          transcript: pausedState.transcript,
          revision: pausedState.revision,
          usageReported: false,
        };
        staticSessionStates.set(successorSessionId, resumedState);
        later(MOCK_RESUME_MODEL_DELAY_MS, () => {
          resumedState.usageReported = true;
          emit({
            kind: 'activity',
            sessionId: successorSessionId,
            taskId: task.id,
            payload: { type: 'usage', usage: mockUsage(resumedState.spec.usedTokens, resumedState.spec.model) },
          });
        });
      }
      task.session_id = successorSessionId;
      task.spawn_progress = null;
      task.resumable = false;
      task.paused = false;
      task.paused_session_id = null;
      // Who paused it follows `paused` exactly (protocol 0.29.0).
      task.paused_by = null;
      // A start that reached its agent clears the blocked reason (protocol
      // 0.28.0): the desktop sends one only while the task is paused or ended.
      task.start_blocked_reason = null;
      announceTaskUpdated(task, projectId);
    });
  }

  /**
   * The /end-session magic command: the desktop stops running a session for
   * the task. Subsequent read-stream subscribes for the dead id fail exactly
   * like the real bridge once the registry entry is gone.
   */
  function endActiveSession(): void {
    pendingPromptId = null;
    pendingTickResult = null;
    const endedSessionId = activeSessionId;
    // The real desktop pushes session-ended immediately before it tears the
    // read-stream subscription down, and since the 0.9.0 board projection that
    // event is the ONLY signal the phone gets: this mock's own boardSnapshot()
    // applies the same `view: 'sessions'` filter, so the ended task leaves the
    // board entirely rather than surviving with a null session_id. Without
    // this the session screen could never reach its ended state under
    // dev:mock, and the input bar stayed live for a task the board had
    // already dropped.
    if (endedSessionId !== null) {
      emit({
        kind: 'activity',
        sessionId: endedSessionId,
        taskId: MOCK_TASK_ID,
        payload: { type: 'session-ended', intentional: true },
      });
    }
    activeSessionId = null;
    streamSubscribed = false;
    // The replay outlives the session unless it is stopped here. Harmless while
    // the capture is a single settled frame, but a streaming re-record would
    // leave a live timer writing the ended session's bytes.
    stopTerminalPlayback();
    setTaskSession(null);
  }

  /**
   * A move into To Do, as the desktop runs it: a hard reset (kangentic
   * task-move.ts kills the task's session, worktree and branch, and removes its
   * session rows). The row comes back with no session and no label, and with
   * `paused` and `resumable` both false, because no suspended row is left to
   * report. That is the whole of the phone's To Do story: it needs no handling
   * of its own, and this keeps dev:mock from drawing a Paused card in To Do
   * that a real desktop never sends. The task's feed ends the way a killed
   * session's does, so the Agents feed drops its row too.
   */
  function resetTaskForTodo(task: BoardTaskWire): void {
    const sessionId = task.session_id;
    if (task.id === MOCK_TASK_ID) {
      if (activeSessionId !== null) endActiveSession();
    } else if (sessionId !== null && staticSessionStates.has(sessionId)) {
      emit({ kind: 'activity', sessionId, taskId: task.id, payload: { type: 'session-ended', intentional: true } });
      // The desktop removed the row: a subscribe for its id now fails.
      staticSessionStates.delete(sessionId);
    }
    // A user-paused conversation goes with the rest of the session rows.
    userPausedStaticStates.delete(task.id);
    task.session_id = null;
    task.spawn_progress = null;
    task.resumable = false;
    task.paused = false;
    task.paused_session_id = null;
    task.paused_by = null;
    task.updated_at = new Date().toISOString();
  }

  /**
   * The /respawn magic command: the desktop restarts the task's agent under
   * a FRESH session id (a model switch). Mirrors the real desktop's
   * suspend-then-respawn shape (see `suspendLiveSessionForRespawn` in the
   * desktop repo's task-move.ts): the outgoing session is torn down with its
   * own `session-ended` push exactly like `endActiveSession`, the task goes
   * sessionless for a real gap, and only then does the successor land. Without
   * the gap this never reproduced the bug the phone actually has - assigning
   * the successor id in the same tick as the ended push meant the board was
   * never sessionless, so SessionScreen always found a live successor and no
   * overlay ever showed.
   *
   * The outgoing session id MUST be captured and pushed before anything else
   * touches `activeSessionId` - reversing that order records the SUCCESSOR in
   * the phone's endedSessionIds set and wedges the screen on the ended state
   * forever, since that id can then never "end" again.
   *
   * The ended push carries the spawn-progress label by default (`/respawn`,
   * the model switch a real desktop labels), or none at all (`/respawn-quiet`,
   * the shape of an older desktop's column-move swap, which suspended and
   * resumed without one; a 0.16.0 desktop labels every respawn before it
   * suspends). The phone goes quiet on BOTH: the
   * label only decides what the session screen's long-gap reveal says, past
   * SESSION_SWAP_QUIET_MS, and this mock's gap sits inside that window. Both
   * commands exist so dev:mock can show each swap kind, and so the unlabelled
   * one (the column move, the swap most moves actually produce) is
   * exercisable on device without a real desktop.
   *
   * A labelled respawn runs in a 0.16.0 desktop's order: the board row takes
   * the label, the live `status: 'suspended'` push goes out at once, and the
   * PTY exit's `session-ended` follows MOCK_SUSPEND_EXIT_MS later. The status
   * reaches the phone before the label does (the board refresh is debounced),
   * which is the window that read "Paused" mid-model-switch until storeFeed
   * held the push (SUSPEND_PUSH_HOLD_MS). `/respawn-quiet` stays an older
   * desktop end to end: no status push, an immediate end.
   */
  function respawnActiveSession(spawnProgressLabel: string | null = 'Switching model...'): void {
    const endedSessionId = activeSessionId;
    pendingPromptId = null;
    pendingTickResult = null;
    if (endedSessionId !== null && spawnProgressLabel !== null) {
      const respawningTask = tasks.find((candidate) => candidate.id === MOCK_TASK_ID);
      if (respawningTask) {
        respawningTask.spawn_progress = spawnProgressLabel;
        announceTaskUpdated(respawningTask, MOCK_PROJECT.id);
      }
      emit({
        kind: 'activity',
        sessionId: endedSessionId,
        taskId: MOCK_TASK_ID,
        payload: { type: 'status', status: 'suspended', resuming: activeSessionResuming, resumable: false },
      });
      later(MOCK_SUSPEND_EXIT_MS, () => {
        if (activeSessionId !== endedSessionId) return;
        endForRespawn(endedSessionId, spawnProgressLabel);
      });
      return;
    }
    endForRespawn(endedSessionId, spawnProgressLabel);
  }

  /** respawnActiveSession's PTY exit: the ended push, the sessionless gap, then the successor. */
  function endForRespawn(endedSessionId: string | null, spawnProgressLabel: string | null): void {
    if (endedSessionId !== null) {
      emit({
        kind: 'activity',
        sessionId: endedSessionId,
        taskId: MOCK_TASK_ID,
        payload:
          spawnProgressLabel === null
            ? { type: 'session-ended', intentional: true }
            : { type: 'session-ended', intentional: true, spawnProgressLabel },
      });
    }
    activeSessionId = null;
    streamSubscribed = false;
    // The replay outlives the session unless it is stopped here - same reason
    // endActiveSession stops it, and doubly so here since a playback left
    // running would otherwise write the dead session's bytes into whatever
    // subscribes next.
    stopTerminalPlayback();
    // A 0.16.0 desktop also carries the label on the board row for the gap
    // (`spawn_progress`), which keeps the sessionless task in the 'sessions'
    // view; `/respawn-quiet` stays unlabelled, an older desktop's shape.
    const respawningTask = tasks.find((candidate) => candidate.id === MOCK_TASK_ID);
    if (respawningTask) respawningTask.spawn_progress = spawnProgressLabel;
    setTaskSession(null);
    later(MOCK_RESPAWN_GAP_MS, () => {
      respawnCounter += 1;
      const successorSessionId = `mock-session-${respawnCounter}`;
      activeSessionId = successorSessionId;
      // A model switch's successor is a fresh start, not a resume.
      activeSessionResuming = false;
      activeSessionUsageReported = true;
      streamSubscribed = false;
      transcript = [
        {
          kind: 'assistant',
          uuid: `mock-respawn-marker-${respawnCounter}`,
          ts: Date.now(),
          agentName: 'Claude Code',
          model: MOCK_MODEL_SONNET.displayName,
          // The successor's id is deliberately NOT rendered: these fixtures reach
          // published screenshots and, since the demo pairing shipped, an App
          // Review device, and the internal ids read as scaffolding.
          blocks: [{ type: 'text', text: 'Session restarted. Picking up where the previous run left off.' }],
        },
      ];
      transcriptRevision = 1;
      if (respawningTask) respawningTask.spawn_progress = null;
      setTaskSession(successorSessionId);
    });
  }

  function raiseQuestionPrompt(): void {
    questionRaised = true;
    const toolId = nextQuestionToolId();
    questionToolId = toolId;
    questionDialog = null;
    appendTranscriptEntry({
      kind: 'assistant',
      uuid: `mock-assistant-${toolId}`,
      ts: Date.now(),
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      blocks: [
        { type: 'text', text: 'The fix works. One decision before I write the regression test:' },
        {
          type: 'tool_use',
          id: toolId,
          name: 'AskUserQuestion',
          input: {
            // Shape mirrored from a REAL Claude Code AskUserQuestion tool_use
            // (session 3f4dd05b, "Auto-approve kill"): questions[] of
            // {question, header, multiSelect, options[{label, description,
            // preview?}]}. Four options exercises the digit-select ceiling;
            // the TUI adds its own implicit fifth "type your own answer".
            questions: [
              {
                question: 'Where should the redirect regression test live?',
                header: 'Test tier',
                multiSelect: false,
                options: [
                  {
                    label: 'Unit (vitest) (recommended)',
                    description: 'Fast, pure redirect-builder coverage; no browser needed.',
                    preview: 'tests/unit/loginRedirect.test.ts\nexpect(buildRedirect(path)).toContain("next=")',
                  },
                  { label: 'Component (RTL)', description: 'Covers the login form wiring too.' },
                  {
                    label: 'Both tiers',
                    description: 'Unit for the builder plus a component test for the form wiring.',
                  },
                  { label: 'E2E only', description: 'One Playwright run through the real login screen.' },
                ],
              },
            ],
          },
        },
      ],
    });
    raisePrompt(`${MOCK_SESSION_ID}:${toolId}`);
  }

  /** `/questions`: several questions in one call, answered together. */
  function raiseQuestionRound(): void {
    questionRaised = true;
    const toolId = nextQuestionToolId();
    questionToolId = toolId;
    questionDialog = createQuestionDialog(MOCK_QUESTION_ROUND);
    appendTranscriptEntry({
      kind: 'assistant',
      uuid: `mock-assistant-${toolId}`,
      ts: Date.now(),
      agentName: 'Claude Code',
      model: MOCK_MODEL_SONNET.displayName,
      blocks: [
        { type: 'text', text: 'A few decisions before I finish this:' },
        { type: 'tool_use', id: toolId, name: 'AskUserQuestion', input: { questions: MOCK_QUESTION_ROUND } },
      ],
    });
    raisePrompt(`${MOCK_SESSION_ID}:${toolId}`);
  }

  /** Cancel any running replay. Safe to call when none is running. */
  function stopTerminalPlayback(): void {
    terminalPlayback?.stop();
    terminalPlayback = null;
  }

  /**
   * Start (or restart) the recorded terminal replay for the streaming session.
   *
   * Restarted on every terminal-bearing subscribe rather than started once,
   * because the seed frame the subscriber just received is the state the
   * recording opens at. Leaving an older playback running would stream chunks
   * that assume a screen further along than the one the phone was just handed,
   * and the two would drift apart cell by cell.
   */
  function startTerminalPlayback(wantsTerminal: boolean): void {
    stopTerminalPlayback();
    if (!wantsTerminal) return;
    const capture = activeCapture();
    terminalPlayback = playRecordedTerminal(capture, (data) => {
      if (activeSessionId === null) return;
      emit({ kind: 'terminal', sessionId: activeSessionId, taskId: MOCK_TASK_ID, payload: { data } });
    });
  }

  // The agent-life simulator: the recorded terminal replays on its own timing;
  // every 12 ticks the transcript grows; at tick 20 a permission prompt raises;
  // 10 ticks after it is answered, an AskUserQuestion card raises.
  function startFeed(): void {
    if (feedTimer) return;
    feedTimer = setInterval(() => {
      if (!peer.isEstablished) return;
      feedTick += 1;
      // The codex and gemini sessions repaint their fullscreen TUIs every
      // other tick - live terminals for live agents, alongside their
      // structured transcripts.
      // Not while the link-scan probe's stream owns the codex terminal: a
      // full repaint every 2 s would wipe the screen it streams over.
      if (codexStreamSubscribed && linkStreamMode === null && feedTick % 2 === 0) {
        emit({
          kind: 'terminal',
          sessionId: MOCK_CODEX_SESSION_ID,
          taskId: MOCK_CODEX_TASK_ID,
          payload: { data: codexTuiFrame(feedTick / 2) },
        });
      }
      if (geminiStreamSubscribed && feedTick % 2 === 0) {
        emit({
          kind: 'terminal',
          sessionId: MOCK_GEMINI_SESSION_ID,
          taskId: MOCK_GEMINI_TASK_ID,
          payload: { data: geminiTuiFrame(feedTick / 2) },
        });
      }
      if (!streamSubscribed || activeSessionId === null) return;
      // PTY bytes are the only thing the terminal flag gates. Everything
      // below - usage, transcript growth, the permission prompt - is what a
      // list-only subscriber came for, and gating it on the terminal froze
      // the whole simulated agent whenever no session screen was open.
      // PTY bytes no longer ride this tick at all - the capture replays on its
      // own recorded timing, started by the read-stream subscribe below.
      if (feedTick % 5 === 0) {
        // Grows the board card's context bar over the session, like a real
        // one - not tied to any other cadence, just a steady drip.
        emitUsage();
      }
      // The mid-session resize to 100x28 that used to fire here is GONE, and it
      // cannot come back while the terminal replays a recording. Claude Code
      // reflows to its PTY, so a capture is only coherent at the grid it was
      // recorded at; announcing a different one leaves the phone rendering
      // 120-column bytes into a 100-column grid, which shreds every box border
      // in the frame. The phone's read-only adopt-resize path is still
      // exercised by scripts/stubDesktopPeer.mjs, which emits synthetic lines
      // and can therefore reshape freely.
      if (pendingTickResult !== null && feedTick >= pendingTickResult.dueTick) {
        appendTranscriptEntry({
          kind: 'tool_result',
          uuid: `${pendingTickResult.toolUseId}-result`,
          ts: Date.now(),
          toolUseId: pendingTickResult.toolUseId,
          content: pendingTickResult.content,
        });
        pendingTickResult = null;
      }
      if (feedTick % 12 === 0 && pendingPromptId === null && tickEntryCount < MOCK_MAX_TICK_ENTRIES) {
        tickEntryCount += 1;
        entryCounter += 1;
        // Varied realistic commands (real sessions never repeat one Bash
        // cell verbatim), mirroring the repo's actual verification loop.
        const tickInvocations = [
          { command: 'npm run typecheck', result: '> storefront-web@2.4.0 typecheck\n> tsc --noEmit' },
          { command: 'npm run lint', result: '> storefront-web@2.4.0 lint\n> eslint . --max-warnings 0' },
          {
            command: 'npx vitest run tests/unit',
            result: ' Test Files  38 passed (38)\n      Tests  305 passed (305)\n   Duration  2.72s',
          },
        ];
        const invocation = tickInvocations[entryCounter % tickInvocations.length];
        const toolUseId = `mock-tool-tick-${entryCounter}`;
        appendTranscriptEntry({
          kind: 'assistant',
          uuid: `mock-assistant-tick-${entryCounter}`,
          ts: Date.now(),
          agentName: 'Claude Code',
          model: MOCK_MODEL_SONNET.displayName,
          blocks: [
            {
              type: 'tool_use',
              id: toolUseId,
              name: 'Bash',
              input: { command: invocation.command },
            },
          ],
        });
        pendingTickResult = { toolUseId, content: invocation.result, dueTick: feedTick + 3 };
      }
      if (feedTick === 20 && pendingPromptId === null && !questionRaised) {
        appendTranscriptEntry({
          kind: 'assistant',
          uuid: 'mock-assistant-permission',
          ts: Date.now(),
          agentName: 'Claude Code',
          model: MOCK_MODEL_SONNET.displayName,
          blocks: [{ type: 'tool_use', id: PERMISSION_TOOL_ID, name: 'Bash', input: { command: 'npx jest tests/components' } }],
        });
        raisePrompt(PERMISSION_PROMPT_ID);
      }
    }, 1000);
  }

  function ok(request: CapabilityRequestMessage, payload?: JsonValue): CapabilityResponseMessage {
    return { type: 'capability-response', requestId: request.requestId, ok: true, ...(payload === undefined ? {} : { payload }) };
  }

  function failWith(request: CapabilityRequestMessage, error: string): CapabilityResponseMessage {
    return { type: 'capability-response', requestId: request.requestId, ok: false, error };
  }

  /**
   * Each workflow's live state (protocol 0.21.0). Reset per connection with the
   * rest of the scenario; `pause_workflow` and `resume_workflow` flip it.
   */
  const workflowStates = new Map<string, string>(MOCK_WORKFLOWS.map((workflow) => [workflow.id, workflow.initialState]));

  function mockWorkflowDefinition(workflowId: string | undefined): MockWorkflowDefinition | null {
    return MOCK_WORKFLOWS.find((workflow) => workflow.id === workflowId) ?? null;
  }

  /** A task finished by the workflow's own count: the static first task, or one sitting in Done. */
  function workflowTaskDone(key: string): boolean {
    if (key === MOCK_WORKFLOW_DONE_MEMBER.key) return true;
    const seed = MOCK_WORKFLOW_TASK_SEEDS.find((candidate) => `#${candidate.displayId}` === key);
    const task = seed ? tasks2.find((candidate) => candidate.id === seed.taskId) : undefined;
    return task !== undefined && (task.archived_at !== null || mockColumnRoleOf(task, MOCK_PROJECT_2.id) === 'done');
  }

  /** The workflow `task` belongs to, its seed, and that workflow's current state; null for a task in none. */
  function mockWorkflowOf(task: BoardTaskWire): { seed: MockWorkflowTaskSeed; definition: MockWorkflowDefinition; state: string } | null {
    const seed = MOCK_WORKFLOW_TASK_SEEDS.find((candidate) => candidate.taskId === task.id);
    const definition = seed ? mockWorkflowDefinition(seed.workflowId) : null;
    if (!seed || !definition) return null;
    return { seed, definition, state: workflowStates.get(definition.id) ?? definition.initialState };
  }

  /**
   * A row's `workflow`, as the v0.55.0 desktop's workflow-wire.ts builds it:
   * the lock sentence while the workflow runs and the card is in motion, and
   * for a stopped card no lock and the next column on its route, the move a
   * person is most likely waiting to make (a hand may take it to any column
   * but To Do). A card in To Do or Done is never stopped, as the desktop's
   * `isWorkflowTaskStopped` says. A running or paused workflow's task cannot
   * pause its automations, which `automations_pausable` says; the phone reads
   * that `false` as the desktop that moves stopped cards (workflowMove.ts).
   */
  function mockWorkflowWire(task: BoardTaskWire): BoardTaskWorkflowWire | null {
    const membership = mockWorkflowOf(task);
    if (!membership) return null;
    const { seed, definition, state } = membership;
    const columnRole = mockColumnRoleOf(task, MOCK_PROJECT_2.id);
    const stopped = state === 'running' && seed.stopped && !isTodoRole(columnRole) && !isDoneRole(columnRole);
    const gateTargetId = stopped ? mockNextOnRoute(seed.route, task.swimlane_id) : null;
    return {
      id: definition.id,
      title: definition.title,
      project_id: MOCK_PROJECT_2.id,
      state,
      color_slot: definition.colorSlot,
      route: seed.route,
      waiting_for: seed.waitsFor.filter((key) => !workflowTaskDone(key)),
      lock_reason: state === 'running' && !stopped ? `#${task.display_id} is locked while ${definition.title} runs.` : null,
      gate_target_id: gateTargetId,
      automations_pausable: state !== 'running' && state !== 'paused',
    };
  }

  /**
   * Why `update_task` refuses to pause this task's automations, in the words
   * the desktop's handleUpdateTask sends (`taskHoldRefusal` plus its "The task
   * was not updated."), or null when it may: a running or paused workflow's
   * task cannot pause them; to stop work, pause the workflow.
   */
  function mockTaskHoldRefusal(task: BoardTaskWire): string | null {
    const membership = mockWorkflowOf(task);
    if (!membership) return null;
    const { definition, state } = membership;
    if (state !== 'running' && state !== 'paused') return null;
    return (
      `#${task.display_id} is in ${definition.title}, so its automations cannot be paused. ` +
      'To review its plan, set planApproval to manual. To wait on something outside, end a turn on the "Needs owner:" line. ' +
      'If it must never start on its own, leave it out of the workflow. To stop work, pause the workflow. The task was not updated.'
    );
  }

  /** `list_workflows`: a project's unfinished workflows. Only checkout-api has any, so storefront-web's Board shows no Workflows button. */
  function mockWorkflowList(projectId: string | undefined): JsonValue {
    if (projectId !== MOCK_PROJECT_2.id) return [];
    return MOCK_WORKFLOWS.map((workflow) => {
      const state = workflowStates.get(workflow.id) ?? workflow.initialState;
      return { id: workflow.id, title: workflow.title, state, shownState: state };
    });
  }

  /** `get_workflow`: the workflow, its home, and its tasks with their columns, routes and links. */
  function mockWorkflowDetail(workflowId: string | undefined): JsonValue | null {
    const definition = mockWorkflowDefinition(workflowId);
    if (!definition) return null;
    const state = workflowStates.get(definition.id) ?? definition.initialState;
    const columns = mockColumns2();
    const columnName = (columnId: string) => columns.find((column) => column.id === columnId)?.name ?? '';
    let members: JsonValue[];
    if (state === 'draft') {
      members = MOCK_WORKFLOW_PLANNED_TITLES.map((title, plannedIndex) => ({
        key: `plan-${plannedIndex + 1}`,
        taskId: null,
        displayId: null,
        projectId: MOCK_PROJECT_2.id,
        board: null,
        title,
        column: 'To Do (created at Start)',
        place: 'planned',
        route: [],
        waitsFor: plannedIndex === 0 ? [] : [`plan-${plannedIndex}`],
      }));
    } else {
      members = [];
      if (definition.id === MOCK_WORKFLOW_DONE_MEMBER.workflowId) {
        members.push({
          key: MOCK_WORKFLOW_DONE_MEMBER.key,
          // In no projection the phone can open, so nothing to link to.
          taskId: null,
          displayId: MOCK_WORKFLOW_DONE_MEMBER.displayId,
          projectId: MOCK_PROJECT_2.id,
          board: null,
          title: MOCK_WORKFLOW_DONE_MEMBER.title,
          column: 'Done',
          place: 'done',
          route: ['Executing'],
          waitsFor: [],
        });
      }
      for (const seed of MOCK_WORKFLOW_TASK_SEEDS) {
        if (seed.workflowId !== definition.id) continue;
        const task = tasks2.find((candidate) => candidate.id === seed.taskId);
        if (!task) continue;
        const role = mockColumnRoleOf(task, MOCK_PROJECT_2.id);
        members.push({
          key: `#${task.display_id}`,
          taskId: task.id,
          displayId: task.display_id,
          projectId: MOCK_PROJECT_2.id,
          board: null,
          title: task.title,
          column: columnName(task.swimlane_id),
          place: task.archived_at !== null || role === 'done' ? 'done' : role === 'todo' ? 'todo' : 'working',
          route: seed.route.map(columnName),
          waitsFor: seed.waitsFor,
        });
      }
    }
    return {
      workflow: { id: definition.id, title: definition.title, state, color_slot: definition.colorSlot },
      homeProjectId: MOCK_PROJECT_2.id,
      shownState: state,
      tasks: members,
    };
  }

  /** Pause or resume a workflow, refusing in the desktop's words when there is nothing to do. */
  function controlMockWorkflow(request: CapabilityRequestMessage, workflowId: string | undefined, control: 'pause' | 'resume'): CapabilityResponseMessage {
    const definition = mockWorkflowDefinition(workflowId);
    if (!definition) return failWith(request, `No workflow "${workflowId ?? ''}".`);
    const state = workflowStates.get(definition.id) ?? definition.initialState;
    if (control === 'pause' && state !== 'running') return failWith(request, `"${definition.title}" is ${state}, so there is nothing to pause.`);
    if (control === 'resume' && state !== 'paused') return failWith(request, `"${definition.title}" is ${state}, not paused.`);
    workflowStates.set(definition.id, control === 'pause' ? 'paused' : 'running');
    const memberIds = MOCK_WORKFLOW_TASK_SEEDS.filter((seed) => seed.workflowId === definition.id).map((seed) => seed.taskId);
    later(50, () => {
      emit({ kind: 'board', projectId: MOCK_PROJECT_2.id, taskId: memberIds[0] ?? '', payload: { change: 'task-updated', ids: memberIds } });
    });
    // The desktop's success carries no data, so the bridge sends `{}`.
    return ok(request, {});
  }

  /**
   * Mirrors the desktop handler: a request that names a `view` gets no
   * backlog, 'sessions' gets the session-bearing tasks plus whole-column
   * counts, and a request that names none gets the pre-0.9.0 payload. From
   * protocol 0.16.0 'sessions' also keeps a sessionless task with a spawn
   * label in flight or a Resume on offer (the desktop's read-board.ts keeps
   * exactly those two), so the feed can draw "Resuming session..." and a
   * lasting Paused card.
   */
  function boardSnapshot(projectId: string, view: ReadBoardView | undefined): JsonValue {
    const isSecondProject = projectId === MOCK_PROJECT_2.id;
    const allTasks = isSecondProject ? [...tasks2] : [...tasks];
    const taskCountsByColumnId: Record<string, number> = {};
    for (const task of allTasks) {
      if (task.archived_at !== null) continue;
      taskCountsByColumnId[task.swimlane_id] = (taskCountsByColumnId[task.swimlane_id] ?? 0) + 1;
    }
    const servedProjectId = isSecondProject ? MOCK_PROJECT_2.id : MOCK_PROJECT.id;
    // A 0.18.0 desktop sends `pausable` on every row, computed from the live
    // session state at serve time (isTaskPausable), and a 0.21.0 one its
    // `workflow`, from the workflow's live state (mockWorkflowWire).
    const servedTasks = allTasks.map((task) => ({
      ...task,
      pausable: isTaskPausable(task, servedProjectId),
      workflow: mockWorkflowWire(task),
    }));
    return {
      projectId: servedProjectId,
      columns: isSecondProject ? mockColumns2() : mockColumns(),
      tasks:
        view === 'sessions'
          ? servedTasks.filter((task) => task.session_id !== null || hasSpawnLabel(task) || task.resumable === true)
          : servedTasks,
      ...(view === undefined ? { backlog: [] } : {}),
      projectColor: isSecondProject ? MOCK_PROJECT_2.color : MOCK_PROJECT.color,
      // Exercises the desktop's "hide ticket numbers" layout setting - the
      // first project leaves it at the true default, the second turns it off.
      showTicketNumbers: !isSecondProject,
      ...(view !== undefined ? { view } : {}),
      ...(view === 'sessions' ? { taskCountsByColumnId } : {}),
      // Protocol 0.20.0: on every view, and offered, as the default pairing
      // grant on a current desktop offers it.
      commandTerminals: commandTerminals.filter((terminal) => terminal.projectId === servedProjectId).map(mockCommandTerminalWire),
      commandTerminalsOffered: true,
      // Protocol 0.24.0: the Earlier list and its resume, served below.
      earlierConversationsOffered: true,
      // Protocol 0.28.0: the resume on open is offered (see start-session's
      // `trigger: 'open'` below), and the desktop's default priority scale.
      resumeOnOpenOffered: true,
      // Protocol 0.34.0: the pull request section in Changes, whatever the
      // phone was granted (the flag says only what the desktop serves).
      pullRequestChecksOffered: true,
      // Protocol 0.32.0: files from the phone, served by the upload-attachment
      // case below, so the paperclip is live on the rig and the store shelves.
      attachmentsOffered: true,
      priorities: MOCK_PRIORITY_SCALE,
      // Protocol 0.29.0: the desktop's card switches, all at their default in
      // both projects, so the rig and the store shelves look like most people's
      // boards. The off state is covered by tests.
      showTaskPriority: true,
      showTaskLabels: true,
      showTaskPullRequests: true,
      showTaskArtifacts: true,
      showTaskIssues: true,
      // Protocol 0.33.0: only under a grant (a test's, or a rig's `/grant`),
      // after the flags above so the grant sets them as the desktop does.
      ...grantSnapshotFields(),
    } as unknown as JsonValue;
  }

  function failWithCode(request: CapabilityRequestMessage, code: CapabilityErrorCode, error: string): CapabilityResponseMessage {
    return { type: 'capability-response', requestId: request.requestId, ok: false, error, code };
  }

  /**
   * The uploads a request names, or the refusal the desktop's resolveUploads
   * gives: `unknown-upload` for an id it does not hold, `upload-incomplete` for
   * one still arriving (upload-store.ts).
   */
  /** The desktop's refusal for an upload id it does not hold: gone, expired, or never begun. */
  function unknownUploadRefusal(request: CapabilityRequestMessage): CapabilityResponseMessage {
    return failWithCode(request, 'unknown-upload', 'The upload is gone or was never begun.');
  }

  function resolveMockUploads(
    request: CapabilityRequestMessage,
    uploadIds: readonly string[],
  ): { uploads: MockUpload[] } | { refusal: CapabilityResponseMessage } {
    const uploads: MockUpload[] = [];
    for (const uploadId of uploadIds) {
      const upload = mockUploads.get(uploadId);
      if (upload === undefined) return { refusal: unknownUploadRefusal(request) };
      if (!upload.finished) return { refusal: failWithCode(request, 'upload-incomplete', 'The upload has not received every byte yet.') };
      uploads.push(upload);
    }
    return { uploads };
  }

  /** Whether the mock has a live terminal for this session, the way the desktop's paste checks one. */
  function hasLiveMockSession(sessionId: string): boolean {
    if (pausedSessionIds.has(sessionId)) return false;
    if (commandTerminals.some((terminal) => terminal.sessionId === sessionId)) return true;
    if (staticSessionStates.has(sessionId)) return true;
    return activeSessionId !== null && sessionId === activeSessionId;
  }

  /**
   * upload-attachment (protocol 0.32.0, task #172), answered as the desktop's
   * handler and upload-store.ts answer it: a piece starts at the bytes held,
   * the last piece again is a no-op, `finish` is idempotent, and the caps and
   * refusal codes are the protocol's. Nothing is written anywhere: a paste
   * answers `pasted` and the agent's input is left as it is.
   */
  function answerUploadAttachment(request: CapabilityRequestMessage): CapabilityResponseMessage {
    const payload = parseCapabilityRequestPayload('upload-attachment', request.payload);
    switch (payload.action) {
      case 'begin': {
        if (payload.projectId !== MOCK_PROJECT.id && payload.projectId !== MOCK_PROJECT_2.id) {
          return failWithCode(request, 'unknown-project', `No such project: ${payload.projectId}`);
        }
        if (payload.sizeBytes > UPLOAD_ATTACHMENT_MAX_BYTES) {
          return failWithCode(request, 'attachment-too-large', 'The file is larger than a task attachment may be.');
        }
        const heldCount = [...mockUploads.values()].filter((upload) => !upload.pasted).length;
        if (heldCount >= MOCK_UPLOADS_HELD_MAX) {
          return failWithCode(request, 'upload-limit', 'This device already holds as many uploads as the desktop keeps.');
        }
        mockUploadCounter += 1;
        const uploadId = `mock-upload-${mockUploadCounter}`;
        mockUploads.set(uploadId, {
          projectId: payload.projectId,
          filename: payload.filename,
          sizeBytes: payload.sizeBytes,
          receivedBytes: 0,
          lastPiece: null,
          finished: payload.sizeBytes === 0,
          pasted: false,
        });
        return ok(request, { uploadId, pieceBytes: UPLOAD_PIECE_MAX_BYTES });
      }
      case 'piece': {
        const upload = mockUploads.get(payload.uploadId);
        if (upload === undefined) return unknownUploadRefusal(request);
        const length = base64UrlDecode(payload.data).length;
        if (upload.lastPiece !== null && upload.lastPiece.offset === payload.offset && upload.lastPiece.length === length) {
          return ok(request, { receivedBytes: upload.receivedBytes });
        }
        if (upload.finished) return failWithCode(request, 'upload-out-of-order', 'The upload already received every byte.');
        if (length > UPLOAD_PIECE_MAX_BYTES || payload.offset + length > upload.sizeBytes) {
          return failWithCode(request, 'attachment-too-large', 'The piece runs past the declared size.');
        }
        if (payload.offset !== upload.receivedBytes) {
          return failWithCode(request, 'upload-out-of-order', `Expected a piece at ${upload.receivedBytes}.`);
        }
        upload.receivedBytes += length;
        upload.lastPiece = { offset: payload.offset, length };
        return ok(request, { receivedBytes: upload.receivedBytes });
      }
      case 'status': {
        const upload = mockUploads.get(payload.uploadId);
        if (upload === undefined) return unknownUploadRefusal(request);
        return ok(request, { receivedBytes: upload.receivedBytes, finished: upload.finished });
      }
      case 'finish': {
        const upload = mockUploads.get(payload.uploadId);
        if (upload === undefined) return unknownUploadRefusal(request);
        if (upload.receivedBytes !== upload.sizeBytes) {
          return failWithCode(request, 'upload-incomplete', 'The upload has not received every byte yet.');
        }
        upload.finished = true;
        return ok(request, { uploadId: payload.uploadId, sizeBytes: upload.sizeBytes, mediaType: resolveMediaType(null, upload.filename) });
      }
      case 'discard':
        return ok(request, { discarded: mockUploads.delete(payload.uploadId) });
      case 'paste': {
        if (!hasLiveMockSession(payload.sessionId)) return failWithCode(request, 'unknown-session', `No such session: ${payload.sessionId}`);
        const resolved = resolveMockUploads(request, payload.uploadIds);
        if ('refusal' in resolved) return resolved.refusal;
        for (const upload of resolved.uploads) upload.pasted = true;
        return ok(request, { pasted: true });
      }
    }
  }

  /**
   * The Done column's rows, which live in neither board projection and so have
   * to be paged by their own `archived` action. Without this the mock answers
   * an archived read with an ordinary snapshot, verbClient rejects it as the
   * wrong shape, and mock mode shows a permanently empty Done column and an
   * unreachable completed-task screen.
   */
  function archivedPage(projectId: string, limit: number | undefined, offset: number | undefined): JsonValue {
    const archivedTasks = (archivedByProject.get(projectId) ?? []).map((task) => ({
      ...task,
      pausable: isTaskPausable(task, projectId),
    }));
    const pageOffset = offset ?? 0;
    const pageLimit = limit ?? ARCHIVED_MOCK_PAGE_SIZE;
    return {
      projectId,
      archivedTasks: archivedTasks.slice(pageOffset, pageOffset + pageLimit),
      archivedTotalCount: archivedTasks.length,
      // Only the session-bearing task carries a summary, so the screen's
      // no-summary branch stays reachable in mock mode too. Distinct numbers
      // per project for the same reason the rows differ: two completed-task
      // screens reporting identical cost and duration read as fixtures.
      summariesByTaskId: {
        [`${projectId}-archived-1`]:
          projectId === MOCK_PROJECT_2.id
            ? {
                sessionId: `${projectId}-archived-session-1`,
                totalCostUsd: 0.8712,
                totalInputTokens: 84_000,
                totalOutputTokens: 5_100,
                modelDisplayName: 'Fable 5',
                durationMs: 2_040_000,
                toolCallCount: 23,
                compactionCount: 0,
                linesAdded: 96,
                linesRemoved: 31,
                filesChanged: 3,
                taskCreatedAt: '2026-07-21T09:30:00.000Z',
                startedAt: '2026-07-22T15:00:00.000Z',
                exitedAt: '2026-07-22T15:34:00.000Z',
                exitCode: 0,
              }
            : {
                sessionId: `${projectId}-archived-session-1`,
                totalCostUsd: 1.2345,
                totalInputTokens: 120_000,
                totalOutputTokens: 8_400,
                modelDisplayName: 'Sonnet 5',
                durationMs: 3_720_000,
                toolCallCount: 42,
                compactionCount: 1,
                linesAdded: 210,
                linesRemoved: 18,
                filesChanged: 7,
                taskCreatedAt: '2026-07-19T12:00:00.000Z',
                startedAt: '2026-07-20T17:00:00.000Z',
                exitedAt: '2026-07-20T18:02:00.000Z',
                exitCode: 0,
              },
      },
    } as unknown as JsonValue;
  }

  /** The live tasks of one project: the list its board snapshot is built from. */
  function liveTasksOf(projectId: string): BoardTaskWire[] {
    return projectId === MOCK_PROJECT_2.id ? tasks2 : tasks;
  }

  /**
   * Board write verbs address tasks by id only; resolve which project owns one.
   * A finished task is found too, in its project's archive, as on the desktop,
   * where it is the same row with `archived_at` set.
   */
  function locateTask(taskId: string | undefined): { task: BoardTaskWire; taskList: BoardTaskWire[]; projectId: string } | null {
    for (const projectId of [MOCK_PROJECT.id, MOCK_PROJECT_2.id]) {
      for (const taskList of [liveTasksOf(projectId), archivedByProject.get(projectId) ?? []]) {
        const task = taskList.find((candidate) => candidate.id === taskId);
        if (task) return { task, taskList, projectId };
      }
    }
    return null;
  }

  /**
   * `pull-request-problems` (protocol 0.34.0): the desktop writes the message
   * itself and submits it to the task's agent, or holds it for the next one.
   * Here it lands in the task's own chat, as a message from the person does.
   */
  function sendMockPullRequestProblems(request: CapabilityRequestMessage, taskId: string): CapabilityResponseMessage {
    const task = locateTask(taskId)?.task ?? null;
    const count = task === null ? 0 : pullRequestProblemCount(task, mockPullRequestChecks(task));
    if (task === null || count === 0) return failWith(request, 'This pull request has nothing to fix.');
    const sessionId = task.session_id;
    const text = `Pull request #${task.pr_number} has ${count} ${count === 1 ? 'problem' : 'problems'} to fix.`;
    entryCounter += 1;
    const entry: TranscriptEntryWire = { kind: 'user', uuid: `mock-pull-request-problems-${entryCounter}`, ts: Date.now(), text };
    const staticState = sessionId === null ? undefined : staticSessionStates.get(sessionId);
    if (staticState !== undefined && !pausedSessionIds.has(staticState.spec.sessionId)) {
      appendStaticSessionEntry(staticState, entry);
      emitStaticSessionActivity(staticState.spec, 'thinking');
      return ok(request, { outcome: 'sent', count });
    }
    if (sessionId !== null && sessionId === activeSessionId) {
      appendTranscriptEntry(entry);
      emitActivity('thinking');
      return ok(request, { outcome: 'sent', count });
    }
    return ok(request, { outcome: 'held', count });
  }

  peer.setRequestHandler((request) => {
    // The desktop's capability router checks the grant before any handler
    // runs (protocol 0.33.0), so every action of a verb the phone lost is
    // refused, unsubscribes included.
    if (!isGranted(request.verb)) {
      return failWithCode(request, NOT_GRANTED_ERROR_CODE, `Device is not authorized for verb: ${request.verb}`);
    }
    switch (request.verb) {
      case 'read-board': {
        const payload = parseCapabilityRequestPayload('read-board', request.payload);
        if (!payload.projectId) return ok(request, { projects: [MOCK_PROJECT, MOCK_PROJECT_2] });
        if (payload.action === 'unsubscribe') return ok(request);
        if (payload.action === 'archived') return ok(request, archivedPage(payload.projectId, payload.limit, payload.offset));
        return ok(request, boardSnapshot(payload.projectId, payload.view));
      }
      case 'read-stream': {
        const payload = parseCapabilityRequestPayload('read-stream', request.payload);
        // A Command Terminal first, before the unsubscribe branch below, whose
        // fallthrough would stop the streaming task's playback.
        const streamedTerminal = commandTerminals.find((terminal) => terminal.sessionId === payload.sessionId);
        if (streamedTerminal !== undefined) {
          if (payload.action === 'unsubscribe') return ok(request);
          if (payload.action === 'transcript-window') {
            // No conversation to read: the desktop's own empty answer, which
            // settles the Chat lens on the reading view of the live terminal.
            if (streamedTerminal.transcript === null) return ok(request, { revision: 0, totalEntries: 0, startIndex: 0, entries: [] });
            return ok(
              request,
              mockTranscriptWindow(streamedTerminal.transcript, streamedTerminal.transcriptRevision, payload) as unknown as JsonValue,
            );
          }
          // After the response, as for a static session below.
          later(MOCK_SUBSCRIBE_PREVIEW_DELAY_MS, () => {
            if (commandTerminals.includes(streamedTerminal)) emitCommandTerminalPreview(streamedTerminal);
          });
          const terminalSnapshot: ReadStreamResponsePayload = {
            scrollback: (payload.terminal ?? true) ? streamedTerminal.scrollback : '',
            activity: mockCommandTerminalActivity(streamedTerminal),
            usage: null,
            awaitedPromptId: null,
            ptyDimensions: activeGrid(),
            sessionStatus: 'running',
            resuming: false,
            resumable: false,
          };
          return ok(request, terminalSnapshot as unknown as JsonValue);
        }
        if (payload.action === 'unsubscribe') {
          if (payload.sessionId === MOCK_CODEX_SESSION_ID) endCodexTerminalStream();
          else if (payload.sessionId === MOCK_GEMINI_SESSION_ID) geminiStreamSubscribed = false;
          else if (!staticSessionStates.has(payload.sessionId)) {
            streamSubscribed = false;
            stopTerminalPlayback();
          }
          return ok(request);
        }
        // Mirrors the desktop: a list-only subscription (`terminal: false`)
        // attaches no PTY tap and returns an empty scrollback. Omitted means
        // true, per the protocol. Without this the mock streamed terminal
        // bytes to every subscriber and no dev run could ever show that a
        // caller had re-armed PTY streaming by accident.
        const wantsTerminal = payload.terminal ?? true;
        // The codex, opencode, gemini, idle, paused, and extra-thinking
        // sessions, all answered from the one registry: snapshot from the
        // spec, transcript from LIVE state (so a message sent into any of
        // them shows up and stays). The codex and gemini TERMINALS are the
        // registry overrides: their scrollbacks are the live fullscreen
        // TUIs, repainted by the tick.
        const staticState = staticSessionStates.get(payload.sessionId);
        if (staticState) {
          if (payload.action === 'transcript-window') {
            return ok(request, {
              revision: staticState.revision,
              totalEntries: staticState.transcript.length,
              startIndex: 0,
              entries: staticState.transcript,
            } as unknown as JsonValue);
          }
          // Assignment, not `= true`: a list-only re-subscribe (the
          // subscription manager re-subscribes rather than unsubscribing when
          // a session screen closes) must also DISARM the repaint, or the 1 Hz
          // feed keeps encrypting TUI frames for a session nobody is viewing.
          if (payload.sessionId === MOCK_CODEX_SESSION_ID) {
            codexStreamSubscribed = wantsTerminal;
            if (wantsTerminal) startFeed();
            // Stops on a list-only re-subscribe, restarts from tick 1 on a
            // fresh terminal subscribe, which hands over the seed below. The
            // first tick fires a timer period after this response goes out.
            startLinkStream();
            const codexSnapshot: ReadStreamResponsePayload = {
              ...staticSessionSnapshot(staticState.spec, wantsTerminal),
              scrollback: wantsTerminal ? codexTerminalSeed() : '',
            };
            return ok(request, codexSnapshot as unknown as JsonValue);
          }
          if (payload.sessionId === MOCK_GEMINI_SESSION_ID) {
            geminiStreamSubscribed = wantsTerminal;
            if (wantsTerminal) startFeed();
            const geminiSnapshot: ReadStreamResponsePayload = {
              ...staticSessionSnapshot(staticState.spec, wantsTerminal),
              scrollback: wantsTerminal ? geminiTuiFrame(0) : '',
            };
            return ok(request, geminiSnapshot as unknown as JsonValue);
          }
          // The preview a real desktop pushes once its seed read finishes,
          // which is always after the response: deferred so the phone holds
          // the snapshot before the preview reaches it, in the desktop's order.
          const previewText = staticState.spec.previewAtSubscribe;
          if (previewText !== undefined) {
            const { sessionId, taskId } = staticState.spec;
            later(MOCK_SUBSCRIBE_PREVIEW_DELAY_MS, () => {
              emit({ kind: 'activity', sessionId, taskId, payload: { type: 'message-preview', text: previewText } });
            });
          }
          return ok(request, staticSessionSnapshot(staticState.spec, wantsTerminal, staticState.usageReported) as unknown as JsonValue);
        }
        if (activeSessionId === null || payload.sessionId !== activeSessionId) {
          return failWithCode(request, 'unknown-session', `No such session: ${payload.sessionId}`);
        }
        if (payload.action === 'transcript-window') {
          return ok(request, mockTranscriptWindow(transcript, transcriptRevision, payload) as unknown as JsonValue);
        }
        streamSubscribed = true;
        startFeed();
        startTerminalPlayback(wantsTerminal);
        const snapshot: ReadStreamResponsePayload = {
          scrollback: wantsTerminal ? mockTerminalScrollback() : '',
          activity: pendingPromptId
            ? {
                state: 'permission',
                reason: { kind: 'permission', since: waitingSinceFor(activeSessionId, true), waitKind: mockWaitKind(pendingPromptId) },
              }
            : { state: 'thinking', reason: { kind: 'turn-active' } },
          usage: activeSessionUsageReported ? mockUsage(streamingUsedTokens(feedTick), MOCK_MODEL_SONNET) : null,
          awaitedPromptId: pendingPromptId,
          awaitedPromptOptions: pendingPromptId === PERMISSION_PROMPT_ID ? MOCK_PERMISSION_OPTIONS : null,
          ptyDimensions: { ...ptyDimensions },
          sessionStatus: 'running',
          resuming: activeSessionResuming,
          resumable: false,
        };
        return ok(request, snapshot as unknown as JsonValue);
      }
      case 'read-diff': {
        const payload = parseCapabilityRequestPayload('read-diff', request.payload);
        if (payload.action === 'unsubscribe') return ok(request);
        if (payload.action === 'pull-request-checks') {
          const checkedTask = locateTask(payload.taskId)?.task ?? null;
          return ok(request, {
            pullRequestChecks: checkedTask === null ? null : mockPullRequestChecks(checkedTask),
          } as unknown as JsonValue);
        }
        // The project folder (protocol 0.20.0, a Command Terminal's Changes):
        // the mock's folders are clean, which is the honest answer.
        if (payload.taskId === undefined) {
          if (payload.filePath) return ok(request, { original: '', modified: '', language: 'plaintext' });
          return ok(request, { files: [], totalInsertions: 0, totalDeletions: 0 });
        }
        // Routed by the TASK, because a reviewer can open any of them. This
        // used to serve the streaming session's sign-in diff to every task,
        // so seven of eight Changes tabs contradicted their own session's
        // terminal and chat one swipe away.
        if (payload.taskId === MOCK_TASK_ID) {
          if (payload.filePath) return ok(request, diffFileContent(payload.filePath) as unknown as JsonValue);
          return ok(request, diffFileList() as unknown as JsonValue);
        }
        const sessionDiff = MOCK_STATIC_SESSIONS.find((candidate) => candidate.taskId === payload.taskId)?.diff ?? null;
        if (sessionDiff) {
          if (payload.filePath) {
            // The empty-content shape for a path outside the list, matching
            // diffFileContent's own fallthrough reasoning: visibly wrong
            // beats another file's changes under the requested name.
            return ok(request, (sessionDiff.contents[payload.filePath] ?? { original: '', modified: '', language: 'typescript' }) as unknown as JsonValue);
          }
          return ok(request, {
            files: sessionDiff.files,
            totalInsertions: sessionDiff.files.reduce((sum, file) => sum + file.insertions, 0),
            totalDeletions: sessionDiff.files.reduce((sum, file) => sum + file.deletions, 0),
          } as unknown as JsonValue);
        }
        // A task with no diff story (a card the reviewer just created): an
        // EMPTY list, never a borrowed one.
        return ok(request, { files: [], totalInsertions: 0, totalDeletions: 0 } as unknown as JsonValue);
      }
      case 'send-user-message': {
        const payload = parseCapabilityRequestPayload('send-user-message', request.payload);
        if (payload.action === 'pull-request-problems') return sendMockPullRequestProblems(request, payload.taskId);
        // Protocol 0.32.0: finished uploads pasted ahead of the text, which may
        // then be empty. Checked before anything is held or typed, as the
        // desktop does; a session the message would be held for refuses them.
        let pastedFiles: MockUpload[] = [];
        if (payload.uploadIds !== undefined) {
          const resolved = resolveMockUploads(request, payload.uploadIds);
          if ('refusal' in resolved) return resolved.refusal;
          if (pausedSessionIds.has(payload.sessionId)) {
            return failWithCode(request, 'upload-needs-live-session', 'Files go only to a session that is running.');
          }
          pastedFiles = resolved.uploads;
          for (const upload of pastedFiles) upload.pasted = true;
        }
        // What the transcript shows the person sent: each file as the agent
        // names a pasted one, then the text.
        const sentText = pastedFiles.length > 0 ? `${pastedFiles.map((upload) => `[${upload.filename}]`).join(' ')} ${payload.text}`.trim() : payload.text;
        // The two Resume-failure arms are accepted from any session's
        // composer, since the paused task's own chat is the natural place to
        // arm one before tapping Resume.
        if (payload.text.trim() === '/stall-resume') {
          stallNextResume = true;
          return ok(request, { delivered: true });
        }
        if (payload.text.trim() === '/fail-resume') {
          failNextResume = true;
          return ok(request, { delivered: true });
        }
        // The rig's `/grant` (task #177): what the desktop's Edit phone dialog
        // sets, from any session's composer. Dev builds only: in the shipped
        // demo it is an ordinary message. Announced a beat later, as the
        // desktop's change lands after the dialog's save, not inside this send.
        const grantCommand = parseGrantCommand(payload.text);
        if (grantCommand !== null && __DEV__) {
          rigGrantOverride = grantCommand;
          later(50, announceGrantChanged);
          return ok(request, { delivered: true });
        }
        // The link-scan probe's stream (task #147), from any session's
        // composer. Only in a retention-probe build: everywhere else, the
        // shipped demo included, it is an ordinary message.
        const linkStreamCommand = retentionProbeEnabled() ? parseLinkStreamCommand(payload.text) : null;
        if (linkStreamCommand !== null) {
          linkStreamMode = linkStreamCommand === 'off' ? null : linkStreamCommand;
          if (codexStreamSubscribed) {
            // An open codex terminal switches at once: a full repaint from the
            // new scenario's seed (or the codex TUI's), then its ticks.
            emit({
              kind: 'terminal',
              sessionId: MOCK_CODEX_SESSION_ID,
              taskId: MOCK_CODEX_TASK_ID,
              payload: { data: codexTerminalSeed() },
            });
          }
          startLinkStream();
          return ok(request, { delivered: true });
        }
        // Route by the session the composer actually sent into. Ignoring
        // payload.sessionId and appending to the active transcript - what this
        // handler did before the demo pairing shipped - made chat a dead end
        // in every session but the streaming one: the message went to a feed
        // the sender was not looking at.
        const chatTerminal = commandTerminals.find((terminal) => terminal.sessionId === payload.sessionId);
        if (chatTerminal !== undefined) {
          // No echo: the submitted frame draws the prompt in Claude Code's own
          // transcript, and a raw line written first would scroll it.
          submitCommandTerminalPrompt(chatTerminal, payload.text);
          return ok(request, { delivered: true });
        }
        // Held for the task's next agent, never delivered to the paused one
        // (pausedSessionIds). Checked before the static sessions: a paused
        // static session's state lingers until its suspend completes.
        if (pausedSessionIds.has(payload.sessionId)) {
          return ok(request, { delivered: true });
        }
        const staticChatState = staticSessionStates.get(payload.sessionId);
        if (staticChatState) {
          entryCounter += 1;
          appendStaticSessionEntry(staticChatState, { kind: 'user', uuid: `${payload.sessionId}-sent-${entryCounter}`, ts: Date.now(), text: sentText });
          // A new turn ends the board's stop (protocol 0.28.0), as the
          // desktop's next turn does: the reply settles to a plain idle, and a
          // re-subscribe no longer reads `stopped`. A copy, never the shared spec.
          if (staticChatState.spec.stopped === true) {
            const unstopped: MockStaticSessionSpec = { ...staticChatState.spec };
            delete unstopped.stopped;
            staticChatState.spec = unstopped;
          }
          emitStaticSessionActivity(staticChatState.spec, 'thinking');
          const staticReplyCounter = entryCounter;
          later(2500, () => {
            appendStaticSessionEntry(staticChatState, {
              kind: 'assistant',
              uuid: `${payload.sessionId}-reply-${staticReplyCounter}`,
              ts: Date.now(),
              agentName: staticSessionAgentName(staticChatState.spec),
              model: staticChatState.spec.model.displayName,
              blocks: [{ type: 'text', text: staticChatState.spec.replyText }],
            });
            // An idle or paused session settles back to quiet after replying,
            // so its Agents-feed row does not stay "Thinking" forever.
            if (staticChatState.spec.activityState === 'idle') emitStaticSessionActivity(staticChatState.spec, 'idle');
          });
          return ok(request, { delivered: true });
        }
        if (activeSessionId === null || payload.sessionId !== activeSessionId) {
          return failWithCode(request, 'unknown-session', `No such session: ${payload.sessionId}`);
        }
        // Magic dev commands for exercising session-lifecycle paths that a
        // real desktop only hits on a model switch or process exit.
        if (payload.text.trim() === '/respawn') {
          respawnActiveSession();
          return ok(request, { delivered: true });
        }
        if (payload.text.trim() === '/respawn-quiet') {
          respawnActiveSession(null);
          return ok(request, { delivered: true });
        }
        if (payload.text.trim() === '/end-session') {
          endActiveSession();
          return ok(request, { delivered: true });
        }
        if (payload.text.trim() === '/pause') {
          pauseActiveSession();
          return ok(request, { delivered: true });
        }
        if (payload.text.trim() === '/questions') {
          raiseQuestionRound();
          return ok(request, { delivered: true });
        }
        entryCounter += 1;
        appendTranscriptEntry({ kind: 'user', uuid: `mock-user-sent-${entryCounter}`, ts: Date.now(), text: sentText });
        emitActivity('thinking');
        const replyCounter = entryCounter;
        later(2500, () => {
          appendTranscriptEntry({
            kind: 'assistant',
            uuid: `mock-assistant-reply-${replyCounter}`,
            ts: Date.now(),
            // Without these the badge falls back to a bare "Agent" and the
            // model caption disappears, so sending a message in mock mode
            // visibly changed the turn header mid-session.
            agentName: 'Claude Code',
            model: MOCK_MODEL_SONNET.displayName,
            blocks: [{ type: 'text', text: 'Got it - folding that into the fix.' }],
          });
        });
        return ok(request, { delivered: true });
      }
      case 'move-task': {
        const payload = parseCapabilityRequestPayload('move-task', request.payload);
        const located = locateTask(payload.taskId);
        if (!located) return failWith(request, `No such task: ${payload.taskId}`);
        // A move into the done-role column IS the archive (the phone's
        // archiveTask and the desktop's cross-column move handler both work
        // this way). Mirror the desktop's semantics: the task leaves the board
        // projection and joins the archived page, so the card lands in the
        // Done column instead of vanishing from every screen at once.
        const targetColumns = mockColumnsFor(located.projectId);
        const targetColumn = targetColumns.find((candidate) => candidate.id === payload.targetSwimlaneId);
        if (payload.confirmUnsavedWork !== true && located.task.swimlane_id !== payload.targetSwimlaneId) {
          const unsavedWork = mockUnsavedWork(located.task, targetColumn?.role ?? null);
          if (unsavedWork !== null) {
            return {
              ...failWithCode(request, UNSAVED_WORK_ERROR_CODE, 'This move would delete unsaved work.'),
              payload: { ...unsavedWork },
            };
          }
        }
        if (located.task.archived_at !== null) {
          // A finished task coming back: the desktop un-archives the row and
          // resumes what it suspended on the way in, so the phone is offered
          // Resume on it wherever it lands but To Do.
          if (isDoneRole(targetColumn?.role ?? null)) return ok(request, { ok: true });
          located.taskList.splice(located.taskList.indexOf(located.task), 1);
          liveTasksOf(located.projectId).push(located.task);
          located.task.archived_at = null;
          located.task.resumable = located.task.paused === true;
        }
        if (isDoneRole(targetColumn?.role ?? null)) {
          const taskIndex = located.taskList.findIndex((candidate) => candidate.id === located.task.id);
          if (taskIndex >= 0) located.taskList.splice(taskIndex, 1);
          located.task.swimlane_id = payload.targetSwimlaneId;
          located.task.archived_at = new Date().toISOString();
          located.task.updated_at = located.task.archived_at;
          // Done offers no Resume (protocol 0.16.0), but the paused fact
          // (0.17.0) stays: the desktop suspends a live agent on its way into
          // Done and keeps the suspended row, so a task that held a session is
          // paused from here on. The row stops naming that session, as the
          // desktop nulls `session_id` on the move. The phone drops the feed
          // itself once the row leaves the board (reconcileSessionsFromBoards).
          located.task.paused = located.task.paused === true || located.task.session_id !== null;
          located.task.paused_session_id = located.task.paused_session_id ?? located.task.session_id;
          // A suspend that names nobody keeps who paused first (protocol
          // 0.29.0): an idle-paused task moved into Done still reads `idle`.
          // A live agent suspended by the move is the desktop's own pause.
          located.task.paused_by = located.task.paused_by ?? (located.task.session_id !== null ? 'system' : null);
          located.task.resumable = false;
          located.task.session_id = null;
          archivedByProject.get(located.projectId)?.unshift(located.task);
        } else if (isTodoRole(targetColumn?.role ?? null)) {
          located.task.swimlane_id = payload.targetSwimlaneId;
          located.task.position = payload.targetPosition;
          resetTaskForTodo(located.task);
        } else {
          located.task.swimlane_id = payload.targetSwimlaneId;
          located.task.position = payload.targetPosition;
          located.task.updated_at = new Date().toISOString();
        }
        later(50, () => {
          emit({ kind: 'board', projectId: located.projectId, taskId: located.task.id, payload: { change: 'task-updated', ids: [located.task.id] } });
        });
        return ok(request, { ok: true });
      }
      case 'answer-permission-prompt': {
        const payload = parseCapabilityRequestPayload('answer-permission-prompt', request.payload);
        if (pendingPromptId === null || payload.promptId !== pendingPromptId) {
          return failWith(request, 'promptId does not match the currently outstanding prompt (stale or already answered)');
        }
        const answeredPromptId = pendingPromptId;
        const answersQuestion = mockWaitKind(answeredPromptId) === 'question';
        if (answersQuestion && questionDialog !== null) {
          // Each key is accepted and typed. The prompt stays pending until one submits the dialog.
          questionDialog.write(payload.keystrokes);
          if (questionDialog.submittedAnswers() === null) return ok(request, { answered: true });
        }
        clearPrompt(answeredPromptId);
        // The real agent always follows an answered prompt with the awaited
        // tool's result (or a rejection notice); without it the tool_use
        // cell stays pending forever once the card clears.
        if (answeredPromptId === PERMISSION_PROMPT_ID) {
          const denied = payload.keystrokes.startsWith('\u001b');
          later(600, () => {
            appendTranscriptEntry({
              kind: 'tool_result',
              uuid: 'mock-result-permission',
              ts: Date.now(),
              toolUseId: PERMISSION_TOOL_ID,
              content: denied
                ? "The user doesn't want to proceed with this tool use."
                : 'Test Suites: 41 passed, 41 total\nTests:       244 passed, 244 total\nTime:        27.1 s',
            });
          });
        }
        if (answersQuestion && questionToolId !== null) {
          const answeredToolId = questionToolId;
          const roundAnswers = questionDialog?.submittedAnswers() ?? null;
          const selectedDigit = payload.keystrokes.replace(/[^1-9]/g, '').slice(0, 1) || '1';
          // Worded as the real tool result is.
          const content =
            roundAnswers === null
              ? `User selected option ${selectedDigit}.`
              : `Your questions have been answered: ${roundAnswers
                  .map((labels, questionIndex) => `"${MOCK_QUESTION_ROUND[questionIndex].question}"="${labels.join(', ')}"`)
                  .join(', ')}. You can now continue with these answers in mind.`;
          later(600, () => {
            appendTranscriptEntry({
              kind: 'tool_result',
              uuid: `mock-result-${answeredToolId}`,
              ts: Date.now(),
              toolUseId: answeredToolId,
              content,
            });
          });
        }
        if (answeredPromptId === PERMISSION_PROMPT_ID && !questionRaised) {
          later(10_000, () => {
            if (pendingPromptId === null) raiseQuestionPrompt();
          });
        }
        return ok(request, { answered: true });
      }
      case 'interactive-terminal': {
        const payload = parseCapabilityRequestPayload('interactive-terminal', request.payload);
        // Mirrors the desktop's action union: resize holds the grid until
        // release-size restores the grid the active capture was recorded at
        // (activeGrid()). There is no fixed desktop-default any more - the
        // capture is the only source of a grid this mock reports.
        if (payload.action === 'resize') {
          const colsChanged = payload.dimensions.cols !== ptyDimensions.cols;
          ptyDimensions = { cols: payload.dimensions.cols, rows: payload.dimensions.rows };
          emitPtyResize();
          return ok(request, { resized: true, colsChanged });
        }
        if (payload.action === 'release-size') {
          ptyDimensions = activeGrid();
          emitPtyResize();
          return ok(request, { released: true });
        }
        // A Command Terminal echoes its own keys and acts on each Enter.
        const typedTerminal = commandTerminals.find((terminal) => terminal.sessionId === payload.sessionId);
        if (typedTerminal !== undefined) {
          typeIntoCommandTerminal(typedTerminal, payload.data);
          return ok(request, { written: true });
        }
        // Echo into the session the keystrokes were TYPED IN, not blindly into
        // the active one. The pre-demo version emitted to activeSessionId for
        // every write, so typing in any other session's terminal returned
        // `written: true` while the echo landed in a feed the typist could not
        // see - a keyboard that looks simply dead, on the screen App Review is
        // told to try.
        const terminalTarget =
          payload.sessionId === activeSessionId && activeSessionId !== null
            ? { sessionId: activeSessionId, taskId: MOCK_TASK_ID }
            : (() => {
                const targetState = staticSessionStates.get(payload.sessionId);
                return targetState ? { sessionId: targetState.spec.sessionId, taskId: targetState.spec.taskId } : null;
              })();
        if (!terminalTarget) return failWithCode(request, 'unknown-session', `No such session: ${payload.sessionId}`);
        emit({
          kind: 'terminal',
          sessionId: terminalTarget.sessionId,
          taskId: terminalTarget.taskId,
          payload: { data: payload.data.replace(/\r/g, '\r\n') },
        });
        return ok(request, { written: true });
      }
      case 'board-tool-read': {
        const payload = parseCapabilityRequestPayload('board-tool-read', request.payload);
        const readParams = (payload.params ?? {}) as { project?: string; workflow?: string };
        if (payload.tool === 'list_workflows') return ok(request, { result: mockWorkflowList(readParams.project) });
        if (payload.tool === 'get_workflow') {
          const detail = mockWorkflowDetail(readParams.workflow);
          return detail === null ? failWith(request, `No workflow "${readParams.workflow ?? ''}".`) : ok(request, { result: detail });
        }
        if (payload.tool === 'get_task_report') {
          if (options.refuseTaskReport === true) return failWith(request, `Tool not allowed for board-tool-read: ${payload.tool}`);
          const reportParams = (payload.params ?? {}) as { project?: string; taskId?: string };
          const record =
            reportParams.project !== undefined && reportParams.taskId !== undefined
              ? archivedTaskRecordFor(reportParams.project, reportParams.taskId)
              : null;
          return record === null
            ? failWith(request, `Task not found: ${reportParams.taskId ?? ''}`)
            : ok(request, { result: record.report as unknown as JsonValue });
        }
        if (payload.tool === 'find_task') {
          const findParams = (payload.params ?? {}) as { project?: string; id?: string };
          return ok(request, {
            result:
              findParams.project !== undefined && findParams.id !== undefined
                ? archivedFindTaskResultFor(findParams.project, findParams.id)
                : { tasks: [], backlog: [] },
          });
        }
        return ok(request, { result: { note: `${payload.tool} completed.` } });
      }
      case 'board-tool-write': {
        const payload = parseCapabilityRequestPayload('board-tool-write', request.payload);
        // Every branch resolves WHICH project's board it is writing, because
        // the app has two. The pre-demo version hardcoded the first: editing
        // or deleting a checkout-api task failed "No such task", and a task
        // created while browsing checkout-api landed on the other board.
        // Protocol 0.32.0: create_task and update_task store finished uploads
        // as the task's attachments (the count rises) and consume them, the
        // way the desktop's board-tool handler does. They are consumed only
        // once the write succeeds (consumeStoredUploads at each success): a
        // refused id, or a task that is not there, leaves every one held.
        const requestedUploadIds = isRecord(payload.params) ? payload.params.uploadIds : undefined;
        const storedUploadIds = Array.isArray(requestedUploadIds)
          ? requestedUploadIds.filter((uploadId): uploadId is string => typeof uploadId === 'string')
          : [];
        let storedUploadCount = 0;
        if ((payload.tool === 'create_task' || payload.tool === 'update_task') && storedUploadIds.length > 0) {
          const resolved = resolveMockUploads(request, storedUploadIds);
          if ('refusal' in resolved) return resolved.refusal;
          storedUploadCount = resolved.uploads.length;
        }
        const consumeStoredUploads = (): void => {
          for (const uploadId of storedUploadIds) mockUploads.delete(uploadId);
        };
        if (payload.tool === 'create_task') {
          const params = (payload.params ?? {}) as {
            project?: string;
            title?: string;
            description?: string;
            column?: string;
            priority?: number;
            labels?: string[];
          };
          const isSecondProject = params.project === MOCK_PROJECT_2.id;
          const projectTasks = isSecondProject ? tasks2 : tasks;
          const projectColumns = isSecondProject ? mockColumns2() : mockColumns();
          const column = projectColumns.find((candidate) => candidate.name.toLowerCase() === params.column?.toLowerCase()) ?? projectColumns[0];
          entryCounter += 1;
          const created = mockTaskRow({
            id: `mock-created-${entryCounter}`,
            display_id: 100 + entryCounter,
            title: params.title ?? 'Untitled task',
            description: params.description ?? '',
            priority: params.priority ?? 0,
            labels: params.labels ?? [],
            swimlane_id: column.id,
            position: projectTasks.filter((candidate) => candidate.swimlane_id === column.id).length,
            attachment_count: storedUploadCount,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
          projectTasks.push(created);
          consumeStoredUploads();
          const createdProjectId = isSecondProject ? MOCK_PROJECT_2.id : MOCK_PROJECT.id;
          later(50, () => {
            emit({ kind: 'board', projectId: createdProjectId, taskId: created.id, payload: { change: 'task-created', ids: [created.id] } });
          });
          return ok(request, { result: { created: created.id } });
        }
        if (payload.tool === 'update_task') {
          const params = (payload.params ?? {}) as {
            taskId?: string;
            title?: string;
            description?: string;
            priority?: number;
            labels?: string[];
            automationsDisabled?: unknown;
          };
          // The automations switch (protocol 0.22.0), checked the way the
          // desktop's handleUpdateTask checks it, in its words, and before
          // anything is written: a truthy string must not pause a task. Then,
          // once the task is found, a running or paused workflow's task refuses
          // a pause (v0.55.0, 7aff391f1, `taskHoldRefusal`); a resume is always
          // taken, so a card left held has a way back.
          const automationsDisabled = params.automationsDisabled;
          if (automationsDisabled !== undefined && automationsDisabled !== null && typeof automationsDisabled !== 'boolean') {
            return failWith(request, 'automationsDisabled must be true or false.');
          }
          const located = locateTask(params.taskId);
          if (!located) return failWith(request, `No such task: ${params.taskId}`);
          if (automationsDisabled === true) {
            const holdRefusal = mockTaskHoldRefusal(located.task);
            if (holdRefusal !== null) return failWith(request, holdRefusal);
          }
          if (typeof params.title === 'string') located.task.title = params.title;
          if (typeof params.description === 'string') located.task.description = params.description;
          if (typeof params.priority === 'number') located.task.priority = params.priority;
          if (Array.isArray(params.labels)) located.task.labels = params.labels;
          if (typeof automationsDisabled === 'boolean') located.task.automations_disabled = automationsDisabled;
          located.task.attachment_count += storedUploadCount;
          consumeStoredUploads();
          located.task.updated_at = new Date().toISOString();
          later(50, () => {
            emit({ kind: 'board', projectId: located.projectId, taskId: located.task.id, payload: { change: 'task-updated', ids: [located.task.id] } });
          });
          return ok(request, { result: { updated: located.task.id } });
        }
        if (payload.tool === 'delete_task') {
          const params = (payload.params ?? {}) as { taskId?: string };
          const located = locateTask(params.taskId);
          if (!located) return failWith(request, `No such task: ${params.taskId}`);
          const taskIndex = located.taskList.findIndex((candidate) => candidate.id === located.task.id);
          const [removed] = located.taskList.splice(taskIndex, 1);
          if (removed.session_id !== null && removed.session_id === activeSessionId) endActiveSession();
          later(50, () => {
            emit({ kind: 'board', projectId: located.projectId, taskId: removed.id, payload: { change: 'task-deleted', ids: [removed.id] } });
          });
          return ok(request, { result: { deleted: removed.id } });
        }
        if (payload.tool === 'pause_workflow' || payload.tool === 'resume_workflow') {
          const params = (payload.params ?? {}) as { workflow?: string };
          return controlMockWorkflow(request, params.workflow, payload.tool === 'pause_workflow' ? 'pause' : 'resume');
        }
        return ok(request, { result: { note: `${payload.tool} completed.` } });
      }
      case 'register-push': {
        // Nothing to deliver to - there is no push infrastructure behind the
        // in-process peer - but the request must SUCCEED: registration fires
        // on every established handshake, and in a release build a failure
        // here surfaces in Settings as a push-registration error on a screen
        // App Review will read. Acknowledging is also honest: the desktop's
        // answer means "registration recorded", not "a push was proven".
        const payload = parseCapabilityRequestPayload('register-push', request.payload);
        return ok(request, { registered: payload.action === 'register' });
      }
      case 'start-session': {
        // The phone sends this only for Resume, gated on the board row's
        // `resumable` (protocol 0.16.0), so the resume is the path that
        // matters. Answered on ACCEPT, as the desktop does: the successor's
        // arrival reaches the phone as board and stream events.
        const payload = parseCapabilityRequestPayload('start-session', request.payload);
        const located = locateTask(payload.taskId);
        if (!located) return failWith(request, `No such task: ${payload.taskId}`);
        const startInFlight = hasSpawnLabel(located.task);
        if (payload.trigger === 'open') {
          // The resume on open (protocol 0.28.0), as the desktop's
          // openTaskSession answers it: a live (or queued) session is `live`;
          // a task the idle timeout paused resumes; everything else is
          // `not-eligible`, never an error. The row says which pause it was
          // (protocol 0.29.0's `paused_by`): only `idle` resumes, so a
          // person's Pause and the desktop's own are declined. A blocked start
          // is declined too: there is no plain resume of a task whose worktree
          // has to be made again.
          if (located.task.session_id !== null && located.task.resumable !== true) return ok(request, { ok: true, outcome: 'live' });
          if (startInFlight) return ok(request, { ok: true, outcome: 'starting' });
          const idlePaused =
            located.task.resumable === true && located.task.paused_by === 'idle' && (located.task.start_blocked_reason ?? null) === null;
          if (!idlePaused) return ok(request, { ok: true, outcome: 'not-eligible' });
          resumePausedTask(located.task, located.projectId);
          return ok(request, { ok: true, outcome: 'starting' });
        }
        if (located.task.resumable === true && !startInFlight) {
          if (stallNextResume) {
            // Accepted, then nothing: see stallNextResume.
            stallNextResume = false;
            return ok(request, { ok: true, outcome: 'starting' });
          }
          resumePausedTask(located.task, located.projectId);
          return ok(request, { ok: true, outcome: 'starting' });
        }
        // A session already running (or a start already under way): nothing
        // is spawned and no event is coming, which is what `live` says.
        if (located.task.session_id !== null || startInFlight) {
          return ok(request, { ok: true, outcome: 'live' });
        }
        const startColumns = mockColumnsFor(located.projectId);
        const startColumn = startColumns.find((candidate) => candidate.id === located.task.swimlane_id);
        // The desktop's own refusal copy (resumeBlockMessage) for To Do; the
        // mock starts no fresh agents, so anything else is refused plainly.
        return failWith(
          request,
          startColumn?.role === 'todo' ? 'Cannot resume a session for a task in the To Do column' : 'This task has no paused session to resume.',
        );
      }
      case 'pause-session': {
        // The phone sends this only for Pause, gated on the board row's
        // `pausable` (protocol 0.18.0). Answered on ACCEPT, as the desktop
        // does: the agent shuts down behind the response, and the paused row
        // reaches the phone as a board event. The refusals are the desktop's
        // own copy.
        const payload = parseCapabilityRequestPayload('pause-session', request.payload);
        if (payload.projectId !== MOCK_PROJECT.id && payload.projectId !== MOCK_PROJECT_2.id) {
          return failWith(request, `No such project: ${payload.projectId}`);
        }
        const located = locateTask(payload.taskId);
        if (!located || !isTaskPausable(located.task, located.projectId)) {
          return failWith(request, 'This task has no running session to pause.');
        }
        if (located.task.id === MOCK_TASK_ID) pauseActiveSession();
        else pauseStaticSession(located.task, located.projectId);
        return ok(request, { ok: true });
      }
      case 'command-terminal': {
        // Mirrors the desktop's handler (protocol 0.20.0): a start names only
        // the project and is answered with the session the moment it exists;
        // a stop ends only a Command Terminal. Protocol 0.24.0 adds the Earlier
        // list and a resume of one of its conversations, answered as a start.
        // Every refusal carries the desktop's typed code, which is all the
        // phone reads.
        const payload = parseCapabilityRequestPayload('command-terminal', request.payload);
        if (payload.action === 'stop') {
          const stopped = commandTerminals.find((terminal) => terminal.sessionId === payload.sessionId);
          if (stopped === undefined) {
            const isTaskSession = payload.sessionId === activeSessionId || staticSessionStates.has(payload.sessionId);
            return isTaskSession
              ? failWithCode(request, 'not-command-terminal', 'That session is not a Command Terminal.')
              : failWithCode(request, 'unknown-session', `No live Command Terminal: ${payload.sessionId}`);
          }
          endMockCommandTerminal(stopped);
          return ok(request, { ok: true });
        }
        if (payload.projectId !== MOCK_PROJECT.id && payload.projectId !== MOCK_PROJECT_2.id) {
          return failWithCode(request, 'unknown-project', `No such project: ${payload.projectId}`);
        }
        const projectId = payload.projectId;
        if (payload.action === 'list-earlier') {
          // Protocol 0.24.0: newest first, and never one a live terminal holds.
          const conversations = earlierConversations
            .filter(
              (conversation) =>
                conversation.projectId === projectId &&
                !commandTerminals.some((terminal) => terminal.agentSessionId === conversation.agentSessionId),
            )
            .map((conversation) => ({
              agentSessionId: conversation.agentSessionId,
              name: conversation.label ?? conversation.firstPrompt,
              endedAt: conversation.endedAt,
            }));
          return ok(request, { ok: true, projectId, conversations });
        }
        if (payload.action === 'resume') {
          // The desktop's own refusal words, with its typed codes.
          const resumeId = payload.agentSessionId;
          if (commandTerminals.some((terminal) => terminal.agentSessionId === resumeId)) {
            return failWithCode(request, 'conversation-open', 'That conversation is already open in another terminal.');
          }
          const resumable = earlierConversations.find((conversation) => conversation.projectId === projectId && conversation.agentSessionId === resumeId);
          if (resumable === undefined) return failWithCode(request, 'conversation-gone', 'That conversation can no longer be resumed.');
          const resumed = startMockCommandTerminal(projectId, resumable);
          if (resumed === null) return failWithCode(request, 'command-terminal-limit', 'Command Terminal limit reached');
          return ok(request, { ok: true, sessionId: resumed.sessionId, slot: resumed.slot, name: resumed.name });
        }
        const started = startMockCommandTerminal(projectId);
        if (started === null) return failWithCode(request, 'command-terminal-limit', 'Command Terminal limit reached');
        return ok(request, { ok: true, sessionId: started.sessionId, slot: started.slot, name: started.name });
      }
      case 'upload-attachment':
        return answerUploadAttachment(request);
      default:
        return failWith(request, `Mock desktop has no handler for ${request.verb}`);
    }
  });

  return {
    identity,
    desktopStaticPublicKey: desktopStatic.publicKey,
    phoneTransport,
    async start(): Promise<void> {
      await desktopTransport.connect();
      peer.beginHandshake();
    },
    dispose(): void {
      if (feedTimer) clearInterval(feedTimer);
      feedTimer = null;
      stopTerminalPlayback();
      stopLinkStream();
      for (const timer of oneShotTimers) clearTimeout(timer);
      oneShotTimers.clear();
      peer.dispose();
      desktopTransport.close();
    },
  };
}
