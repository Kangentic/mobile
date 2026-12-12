import { create } from 'zustand';
import type {
  BoardColumnWire,
  BoardTaskWire,
  CapabilityVerb,
  CommandTerminalWire,
  PriorityLevelWire,
  ReadBoardArchivedResponsePayload,
  ReadBoardProjectGroup,
  ReadBoardProjectSummary,
  ReadBoardSnapshotResponsePayload,
  ReadBoardView,
  SessionSummaryWire,
} from '@kangentic/protocol';

export interface ProjectBoard {
  columns: BoardColumnWire[];
  tasksById: Record<string, BoardTaskWire>;
  /** Epoch ms when this snapshot was applied. */
  snapshotAt: number;
  /** The desktop's Layout "Ticket Numbers" setting; absent on the wire (pre-0.6.0 desktop) means true, the desktop default. */
  showTicketNumbers: boolean;
  /**
   * The desktop's Settings > Task > Cards "Priority" and "Labels" switches
   * (protocol 0.29.0): whether cards draw the priority meter and the labels
   * row. Absent on the wire (an older desktop) means true, the desktop
   * default. They hide each on the Board (Done included), the Agents feed and
   * workflow cards. Surfaces outside the card (the long-press hub, the
   * completed task) draw neither today, so the switches have nothing there to
   * hide; the desktop's task window keeps both. A change arrives with the next
   * snapshot: the desktop raises no board event for its settings.
   */
  showTaskPriority: boolean;
  showTaskLabels: boolean;
  /**
   * The same page's "Pull requests", "Artifacts" and "Issues" switches
   * (protocol 0.33.0): whether cards draw each pill in their link row
   * (`useCardLinks`). Absent means true, as above. The long-press hub keeps
   * every row either way, as the desktop's task window does.
   */
  showTaskPullRequests: boolean;
  showTaskArtifacts: boolean;
  showTaskIssues: boolean;
  /**
   * Which projection `tasksById` holds. 'sessions' carries only the tasks
   * with an agent on them, which is all the Agents feed draws; the Board tab
   * needs 'full' and must not paint until it has one. A pre-0.9.0 desktop
   * sends no `view` at all and always means a full board.
   */
  view: ReadBoardView;
  /**
   * Whole-column task counts from a 'sessions' snapshot, where `tasksById` is
   * filtered and counting it would undercount. Empty under 'full', where the
   * local task list is both complete and fresher (it carries pending
   * optimistic moves).
   */
  taskCountsByColumnId: Record<string, number>;
  /**
   * The project's live Command Terminals by slot (protocol 0.20.0), from every
   * snapshot view. Empty against an older desktop, which cannot report them. A
   * `command-terminals-changed` board event re-reads it (the debounced board
   * refresh), on a start, an end or a rename; a terminal's activity rides its
   * own read-stream, not this list.
   */
  commandTerminals: CommandTerminalWire[];
  /**
   * Whether this desktop serves `command-terminal` AND this phone holds it
   * (protocol 0.20.0). Against a desktop that sends no grant (pre-0.33.0) this
   * one flag decides whether the Board header offers Terminals at all, the
   * way `pausable` gates Pause. Absent on the wire (an older desktop) reads
   * false. Read it through `selectCommandTerminalsOffered` /
   * `selectCommandTerminalsLive`, which weigh it against the grant.
   */
  commandTerminalsOffered: boolean;
  /**
   * Whether this desktop serves the `command-terminal` verb's `list-earlier`
   * and `resume` actions AND this phone holds the verb (protocol 0.24.0): the
   * Terminals sheet's Earlier list. Absent on the wire (an older desktop, which
   * refuses both actions as malformed) reads false, and the phone sends
   * neither.
   */
  earlierConversationsOffered: boolean;
  /**
   * Whether this desktop answers `start-session` with `trigger: 'open'` AND
   * this phone holds `start-session` (protocol 0.28.0): the resume on open.
   * Absent on the wire (an older desktop, which would drop the trigger and take
   * the Resume button's paid path) reads false, and the phone sends nothing.
   *
   * The read-stream response carries the same flag, for a client that reads a
   * stream before any board. This phone never does (bootstrap reads the boards
   * first, and the open needs the task's row to decide anyway), so the board's
   * copy is the only one kept.
   */
  resumeOnOpenOffered: boolean;
  /**
   * Whether this desktop lists a pull request's checks and sends its problems
   * to the agent (protocol 0.34.0): Changes' Pull request section. Unlike the
   * flags around it, it says only what the DESKTOP serves, whatever this phone
   * was granted. Absent on the wire (an older desktop) reads false. It also
   * stands for that desktop's other 0.34.0 promise, the unsaved-work refusal:
   * read it for that through `desktopAsksBeforeDeletingWork`.
   */
  pullRequestChecksOffered: boolean;
  /**
   * Whether this desktop serves `upload-attachment` AND this phone holds it
   * (protocol 0.32.0): the paperclip in the session footer and on the task
   * sheets is live only on this flag, and `uploadIds` ride `send-user-message`
   * and the board tools only then. Absent on the wire (an older desktop) reads
   * false, and the paperclip stays dimmed and inert rather than hidden, so the
   * quick keys keep their seven slots.
   */
  attachmentsOffered: boolean;
  /**
   * The project's priority scale, lowest first (protocol 0.28.0): a task's
   * `priority` is an index into it (see `priorityLevelFor`). Null from an older
   * desktop, which never said what an index means, so no card draws one.
   */
  priorities: PriorityLevelWire[] | null;
}

/**
 * A project's completed tasks, held apart from `ProjectBoard` because they
 * arrive on their own one-shot read rather than with the board snapshot, and
 * a snapshot must never clear them.
 */
export interface ArchivedTasks {
  /** Newest-archived first, as the desktop ordered them. */
  tasks: BoardTaskWire[];
  /** Total in the project, which exceeds `tasks.length` until every page is in. */
  totalCount: number;
  /** Sparse: a task archived without ever running an agent has no summary. */
  summariesByTaskId: Record<string, SessionSummaryWire>;
  /**
   * Offset the NEXT page should ask for: how many rows the desktop has handed
   * over, which is not the same as how many are held.
   *
   * Tracked separately because pages are de-duplicated on arrival, so
   * `tasks.length` can grow by less than a page. Deriving the offset from it
   * would then re-request ground already covered, and a page that happened to
   * be entirely duplicates would leave the offset frozen - paging stuck with
   * rows still unfetched, refiring on every scroll to the end.
   */
  nextOffset: number;
  /** True while a page request is in flight, so the column can show it. */
  loading: boolean;
}

export interface PendingMove {
  moveId: string;
  projectId: string;
  taskId: string;
  fromSwimlaneId: string;
  fromPosition: number;
  toSwimlaneId: string;
  toPosition: number;
}

/**
 * The task fields an `update_task` edit can patch optimistically. A key is
 * present only when the edit touches it, so an absent key means "untouched"
 * on a field whose own value can be null (`automations_disabled`).
 */
export type TaskEditFields = Partial<Pick<BoardTaskWire, 'title' | 'description' | 'priority' | 'labels' | 'automations_disabled'>>;

/** What an edit changes, as `updateTaskFields` takes it. */
export interface TaskEdit {
  title?: string;
  description?: string;
  priority?: number;
  labels?: readonly string[];
  automationsDisabled?: boolean;
}

export interface PendingTaskEdit {
  editId: string;
  projectId: string;
  taskId: string;
  /** The touched fields' values before the edit, and only those, so a rollback leaves the rest as the latest snapshot has them. */
  previous: TaskEditFields;
  next: TaskEditFields;
}

export interface PendingTaskRemoval {
  removalId: string;
  projectId: string;
  removedTask: BoardTaskWire;
}

/**
 * What this phone may do, as far as it knows (protocol 0.33.0). Device-wide,
 * so it sits beside the boards rather than on each one.
 */
export interface GrantState {
  /**
   * The verbs the desktop granted this phone, from the latest board snapshot.
   * `undefined` means the desktop sends no grant (pre-0.33.0), where every
   * phone holds every verb, and is never the same as `[]`, a phone narrowed to
   * nothing. While Boards is off no snapshot can arrive, so this stays at its
   * last value and `refusedCapabilities` corrects it verb by verb.
   */
  grantedCapabilities: readonly CapabilityVerb[] | undefined;
  /**
   * Verbs a `not-granted` refusal has named since the last snapshot: the
   * desktop narrowed the phone and the phone heard of it from a tap before
   * the `grant-changed` re-read landed. A snapshot clears it, being newer.
   */
  refusedCapabilities: ReadonlySet<CapabilityVerb>;
}

interface BoardStoreState extends GrantState {
  projects: ReadBoardProjectSummary[];
  boardsByProjectId: Record<string, ProjectBoard>;
  /**
   * Latched true the first time any board snapshot lands. Bootstrap flips
   * `channelStore.established` before the first snapshot arrives, so the
   * home feed gates its "All quiet" empty state on this flag too - otherwise
   * it flashes "All quiet" during the window between channel-up and
   * first-snapshot. Reset alongside the rest of the board on `reset()`
   * (unpair), so a fresh pairing gets the same cold-start gating.
   */
  hasHydratedSnapshot: boolean;
  /**
   * Which project the Board tab is showing, or null to fall back to the first.
   *
   * Store state rather than BoardScreen's own useState because the project
   * picker is a form sheet ROUTE now, and a route cannot reach into another
   * screen's local state to set it.
   */
  selectedProjectId: string | null;
  pendingMoves: PendingMove[];
  pendingEdits: PendingTaskEdit[];
  pendingRemovals: PendingTaskRemoval[];
  /** Completed tasks per project, filled on demand by the Done column. */
  archivedByProjectId: Record<string, ArchivedTasks>;
  /** LRU over the projects whose archives are held, most recently loaded last. */
  archivedProjectOrder: string[];
  /** Releases every held archive but the most recent, for memory pressure. */
  shedArchivedPages: () => void;
  /** Desktop project groups in display order; empty against a pre-0.11.0 desktop, which means one flat list. */
  projectGroups: ReadBoardProjectGroup[];
  applyProjectList: (projects: ReadBoardProjectSummary[], groups?: ReadBoardProjectGroup[]) => void;
  selectProject: (projectId: string) => void;
  applyBoardSnapshot: (snapshot: ReadBoardSnapshotResponsePayload) => void;
  setArchivedLoading: (projectId: string, loading: boolean) => void;
  applyArchivedPage: (page: ReadBoardArchivedResponsePayload, options: { append: boolean }) => void;
  /**
   * Drops one finished task's row, once the desktop has moved it out of Done or
   * deleted it. No board event covers the archive, so without this the row
   * would stay in the Done column until the next archived read. A no-op for a
   * row that is not held.
   */
  removeArchivedTask: (projectId: string, taskId: string) => void;
  applyOptimisticMove: (move: { projectId: string; taskId: string; toSwimlaneId: string; toPosition: number }) => string | null;
  commitMove: (moveId: string) => void;
  rollbackMove: (moveId: string) => void;
  applyOptimisticTaskEdit: (edit: TaskEdit & { projectId: string; taskId: string }) => string | null;
  commitTaskEdit: (editId: string) => void;
  rollbackTaskEdit: (editId: string) => void;
  applyOptimisticRemoval: (removal: { projectId: string; taskId: string }) => string | null;
  commitRemoval: (removalId: string) => void;
  rollbackRemoval: (removalId: string) => void;
  /** Records a `not-granted` refusal of `verb`, so its controls dim before the next snapshot says so. */
  markNotGranted: (verb: CapabilityVerb) => void;
  reset: () => void;
}

/** Shared empty value, so a store with no refusals hands selectors a stable set. */
const NO_REFUSED_CAPABILITIES: ReadonlySet<CapabilityVerb> = new Set();

/** Shared empty value, so a project with no page yet still has a shape to read. */
const EMPTY_ARCHIVED: ArchivedTasks = { tasks: [], totalCount: 0, summariesByTaskId: {}, nextOffset: 0, loading: false };

/**
 * How many projects' archives are held at once. Two, not one: switching to a
 * project and straight back is an ordinary gesture, and a cap of one would
 * refetch on every such bounce. See the eviction comment in applyArchivedPage
 * for why this is capped by project rather than by page.
 */
export const ARCHIVED_PROJECT_CAP = 2;

let nextMoveSequence = 0;
let nextEditSequence = 0;
let nextRemovalSequence = 0;

function moveTaskInBoard(board: ProjectBoard, taskId: string, toSwimlaneId: string, toPosition: number): ProjectBoard {
  const task = board.tasksById[taskId];
  if (!task) return board;
  const movedTask: BoardTaskWire = { ...task, swimlane_id: toSwimlaneId, position: toPosition };
  const tasksById: Record<string, BoardTaskWire> = { ...board.tasksById, [taskId]: movedTask };
  // Shift positions in the target column so the moved task slots in without
  // duplicate positions; the authoritative ordering arrives with the next
  // snapshot refresh, this only has to look right until then.
  for (const otherTask of Object.values(board.tasksById)) {
    if (otherTask.id === taskId) continue;
    if (otherTask.swimlane_id === toSwimlaneId && otherTask.position >= toPosition) {
      tasksById[otherTask.id] = { ...otherTask, position: otherTask.position + 1 };
    }
  }
  return { ...board, tasksById };
}

function editTaskInBoard(board: ProjectBoard, taskId: string, fields: TaskEditFields): ProjectBoard {
  const task = board.tasksById[taskId];
  if (!task) return board;
  const editedTask: BoardTaskWire = { ...task, ...fields };
  return { ...board, tasksById: { ...board.tasksById, [taskId]: editedTask } };
}

/** The fields an edit input touches, keyed as the wire names them. */
function touchedTaskFields(edit: TaskEdit): TaskEditFields {
  return {
    ...(edit.title !== undefined ? { title: edit.title } : {}),
    ...(edit.description !== undefined ? { description: edit.description } : {}),
    ...(edit.priority !== undefined ? { priority: edit.priority } : {}),
    ...(edit.labels !== undefined ? { labels: [...edit.labels] } : {}),
    ...(edit.automationsDisabled !== undefined ? { automations_disabled: edit.automationsDisabled } : {}),
  };
}

/** `task`'s current values for exactly the keys `fields` touches. */
function currentTaskFields(task: BoardTaskWire, fields: TaskEditFields): TaskEditFields {
  return {
    ...('title' in fields ? { title: task.title } : {}),
    ...('description' in fields ? { description: task.description } : {}),
    ...('priority' in fields ? { priority: task.priority } : {}),
    ...('labels' in fields ? { labels: task.labels } : {}),
    ...('automations_disabled' in fields ? { automations_disabled: task.automations_disabled } : {}),
  };
}

function removeTaskFromBoard(board: ProjectBoard, taskId: string): ProjectBoard {
  if (!(taskId in board.tasksById)) return board;
  const tasksById = { ...board.tasksById };
  delete tasksById[taskId];
  return { ...board, tasksById };
}

export const useBoardStore = create<BoardStoreState>((set, get) => ({
  projects: [],
  boardsByProjectId: {},
  hasHydratedSnapshot: false,
  selectedProjectId: null,
  pendingMoves: [],
  pendingEdits: [],
  pendingRemovals: [],
  archivedByProjectId: {},
  archivedProjectOrder: [],
  projectGroups: [],
  grantedCapabilities: undefined,
  refusedCapabilities: NO_REFUSED_CAPABILITIES,

  applyProjectList: (projects, groups) => set({ projects, projectGroups: groups ?? [] }),

  markNotGranted: (verb) =>
    set((state) => {
      if (state.refusedCapabilities.has(verb)) return state;
      return { refusedCapabilities: new Set([...state.refusedCapabilities, verb]) };
    }),

  selectProject: (projectId) => set({ selectedProjectId: projectId }),

  // Touches the LRU as well as the map. This is the only other writer of
  // `archivedByProjectId`, and it runs BEFORE the network round trip, so
  // leaving the order alone let the two structures disagree for the whole
  // duration of a first-time fetch: the project was held but unordered, which
  // made it invisible to `applyArchivedPage`'s eviction and impossible for
  // `shedArchivedPages` to elect as the one to keep.
  setArchivedLoading: (projectId, loading) =>
    set((state) => ({
      archivedByProjectId: {
        ...state.archivedByProjectId,
        [projectId]: { ...(state.archivedByProjectId[projectId] ?? EMPTY_ARCHIVED), loading },
      },
      archivedProjectOrder: [...state.archivedProjectOrder.filter((heldId) => heldId !== projectId), projectId],
    })),

  /**
   * Releases held archives under memory pressure, keeping the one on screen.
   *
   * Keyed on the project the user is LOOKING AT - spelled the way BoardScreen
   * spells it - rather than the most recently loaded one. The two diverge
   * whenever a board is returned to without a refetch, which the focus effect
   * deliberately skips once the user has paged past page one; dropping the
   * archive under an open Done column blanks it until the next focus, because
   * that effect is the only thing that reloads it and an AppState return does
   * not re-trigger it.
   *
   * A project whose page is still IN FLIGHT is kept too. Such a record costs
   * nothing (no tasks yet, which is the whole point of shedding) and wiping it
   * resets `loading` to false underneath two separate in-flight guards -
   * `loadArchivedTasks`'s own re-entrancy check and SessionScreen's - so the
   * screen reads a live fetch as finished-and-empty and issues a duplicate
   * request for it.
   *
   * Idempotent: a second run elects the same survivors and returns the state
   * untouched, which also covers the nothing-to-drop case.
   */
  shedArchivedPages: () =>
    set((state) => {
      const onScreenProjectId = state.selectedProjectId ?? state.projects[0]?.id ?? null;
      const keptProjectId =
        onScreenProjectId !== null && onScreenProjectId in state.archivedByProjectId
          ? onScreenProjectId
          : state.archivedProjectOrder[state.archivedProjectOrder.length - 1];
      const archivedByProjectId: Record<string, ArchivedTasks> = {};
      for (const [projectId, archived] of Object.entries(state.archivedByProjectId)) {
        if (projectId === keptProjectId || archived.loading) archivedByProjectId[projectId] = archived;
      }
      if (Object.keys(archivedByProjectId).length === Object.keys(state.archivedByProjectId).length) return state;
      return {
        archivedByProjectId,
        archivedProjectOrder: state.archivedProjectOrder.filter((projectId) => projectId in archivedByProjectId),
      };
    }),

  applyArchivedPage: (page, options) =>
    set((state) => {
      const existing = state.archivedByProjectId[page.projectId] ?? EMPTY_ARCHIVED;
      // Appending de-duplicates by id rather than concatenating blindly: a
      // task archived between two page requests shifts every later row down
      // by one, so the next page legitimately re-sends a row already held.
      const tasks = options.append
        ? [...existing.tasks, ...page.archivedTasks.filter((task) => !existing.tasks.some((held) => held.id === task.id))]
        : page.archivedTasks;
      const archivedByProjectId = {
        ...state.archivedByProjectId,
        [page.projectId]: {
          tasks,
          totalCount: page.archivedTotalCount,
          summariesByTaskId: options.append
            ? { ...existing.summariesByTaskId, ...page.summariesByTaskId }
            : page.summariesByTaskId,
          // Advanced by what the desktop RETURNED, so a page thinned by
          // de-duplication still moves the cursor forward by a full page.
          nextOffset: (options.append ? existing.nextOffset : 0) + page.archivedTasks.length,
          loading: false,
        },
      };
      // LRU over PROJECTS, evicting whole archives rather than pages.
      //
      // Archived rows carry the task's FULL description, and descriptions are
      // the largest thing on this wire: measured against the real boards this
      // app is built on, they average ~7 KB with a 45 KB maximum, and one
      // project holds 580 archived tasks totalling 2.3 MB of description text -
      // roughly double that once Hermes holds it as UTF-16. Before this, every
      // archive the user opened stayed until the process died, so browsing a
      // few projects' Done columns could hold more than the entire cold-start
      // saving the MOBILE-8 bound buys, permanently.
      //
      // Whole projects rather than pages, because pages arrive newest-first and
      // the user scrolls DOWNWARD: evicting the oldest-loaded page would remove
      // the TOP of the list they are still looking at. A project they have
      // navigated away from is the only thing safe to drop.
      //
      // Refetch on return is already built: BoardScreen's focus effect reloads
      // page one whenever the archive is absent. The only thing lost is paging
      // position in a project left and returned to, which that effect already
      // discards for anything under a page deep.
      const archivedProjectOrder = [
        ...state.archivedProjectOrder.filter((projectId) => projectId !== page.projectId),
        page.projectId,
      ];
      const evictedIds = archivedProjectOrder.slice(0, Math.max(0, archivedProjectOrder.length - ARCHIVED_PROJECT_CAP));
      for (const evictedId of evictedIds) delete archivedByProjectId[evictedId];
      return {
        archivedByProjectId,
        archivedProjectOrder: archivedProjectOrder.slice(Math.max(0, archivedProjectOrder.length - ARCHIVED_PROJECT_CAP)),
      };
    }),

  removeArchivedTask: (projectId, taskId) =>
    set((state) => {
      const archived = state.archivedByProjectId[projectId];
      if (!archived?.tasks.some((task) => task.id === taskId)) return state;
      return {
        archivedByProjectId: {
          ...state.archivedByProjectId,
          [projectId]: {
            ...archived,
            tasks: archived.tasks.filter((task) => task.id !== taskId),
            totalCount: Math.max(0, archived.totalCount - 1),
            // Every later row moves up one on the desktop, so the next page
            // starts one earlier or it would skip a row.
            nextOffset: Math.max(0, archived.nextOffset - 1),
          },
        },
      };
    }),

  applyBoardSnapshot: (snapshot) =>
    set((state) => {
      let board: ProjectBoard = {
        columns: snapshot.columns,
        tasksById: Object.fromEntries(snapshot.tasks.map((task) => [task.id, task])),
        snapshotAt: Date.now(),
        showTicketNumbers: snapshot.showTicketNumbers ?? true,
        showTaskPriority: snapshot.showTaskPriority ?? true,
        showTaskLabels: snapshot.showTaskLabels ?? true,
        showTaskPullRequests: snapshot.showTaskPullRequests ?? true,
        showTaskArtifacts: snapshot.showTaskArtifacts ?? true,
        showTaskIssues: snapshot.showTaskIssues ?? true,
        // A desktop that echoes no view predates the projection and always
        // sends the whole board - absent means full, never "filtered, unknown".
        view: snapshot.view ?? 'full',
        taskCountsByColumnId: snapshot.taskCountsByColumnId ?? {},
        // Ordered by slot here rather than trusted: the protocol says the
        // desktop sends them that way, and the sheet's rows and every
        // "Command Terminal N" read top to bottom in that order.
        commandTerminals: [...(snapshot.commandTerminals ?? [])]
          .sort((first, second) => first.slot - second.slot)
          .map((terminal) => ({ ...terminal, name: capCommandTerminalName(terminal.name) })),
        commandTerminalsOffered: snapshot.commandTerminalsOffered === true,
        earlierConversationsOffered: snapshot.earlierConversationsOffered === true,
        resumeOnOpenOffered: snapshot.resumeOnOpenOffered === true,
        pullRequestChecksOffered: snapshot.pullRequestChecksOffered === true,
        attachmentsOffered: snapshot.attachmentsOffered === true,
        priorities: snapshot.priorities ?? null,
      };
      // Re-apply in-flight optimistic mutations on top, so a snapshot racing
      // one does not visibly bounce the card before the mutation commits.
      for (const pendingMove of state.pendingMoves) {
        if (pendingMove.projectId === snapshot.projectId) {
          board = moveTaskInBoard(board, pendingMove.taskId, pendingMove.toSwimlaneId, pendingMove.toPosition);
        }
      }
      for (const pendingEdit of state.pendingEdits) {
        if (pendingEdit.projectId === snapshot.projectId) {
          board = editTaskInBoard(board, pendingEdit.taskId, pendingEdit.next);
        }
      }
      for (const pendingRemoval of state.pendingRemovals) {
        if (pendingRemoval.projectId === snapshot.projectId) {
          board = removeTaskFromBoard(board, pendingRemoval.removedTask.id);
        }
      }
      return {
        boardsByProjectId: { ...state.boardsByProjectId, [snapshot.projectId]: board },
        hasHydratedSnapshot: true,
        // Device-wide, so the latest snapshot of any project wins. Absent means
        // a desktop that sends no grant, so it goes back to undefined rather
        // than keeping a narrowing that desktop no longer reports. The stored
        // array is kept when the verbs did not change, so a subscriber to it
        // does not re-run on every board refresh.
        grantedCapabilities: sameGrant(state.grantedCapabilities, snapshot.grantedCapabilities)
          ? state.grantedCapabilities
          : snapshot.grantedCapabilities,
        refusedCapabilities: NO_REFUSED_CAPABILITIES,
      };
    }),

  applyOptimisticMove: (move) => {
    const state = get();
    const board = state.boardsByProjectId[move.projectId];
    const task = board?.tasksById[move.taskId];
    if (!board || !task) return null;
    nextMoveSequence += 1;
    const pendingMove: PendingMove = {
      moveId: `move-${nextMoveSequence}`,
      projectId: move.projectId,
      taskId: move.taskId,
      fromSwimlaneId: task.swimlane_id,
      fromPosition: task.position,
      toSwimlaneId: move.toSwimlaneId,
      toPosition: move.toPosition,
    };
    set({
      pendingMoves: [...state.pendingMoves, pendingMove],
      boardsByProjectId: {
        ...state.boardsByProjectId,
        [move.projectId]: moveTaskInBoard(board, move.taskId, move.toSwimlaneId, move.toPosition),
      },
    });
    return pendingMove.moveId;
  },

  commitMove: (moveId) =>
    set((state) => ({ pendingMoves: state.pendingMoves.filter((pendingMove) => pendingMove.moveId !== moveId) })),

  rollbackMove: (moveId) =>
    set((state) => {
      const pendingMove = state.pendingMoves.find((candidate) => candidate.moveId === moveId);
      if (!pendingMove) return state;
      const board = state.boardsByProjectId[pendingMove.projectId];
      const restoredBoard = board
        ? moveTaskInBoard(board, pendingMove.taskId, pendingMove.fromSwimlaneId, pendingMove.fromPosition)
        : board;
      return {
        pendingMoves: state.pendingMoves.filter((candidate) => candidate.moveId !== moveId),
        ...(restoredBoard ? { boardsByProjectId: { ...state.boardsByProjectId, [pendingMove.projectId]: restoredBoard } } : {}),
      };
    }),

  applyOptimisticTaskEdit: (edit) => {
    const state = get();
    const board = state.boardsByProjectId[edit.projectId];
    const task = board?.tasksById[edit.taskId];
    if (!board || !task) return null;
    nextEditSequence += 1;
    const next = touchedTaskFields(edit);
    const pendingEdit: PendingTaskEdit = {
      editId: `edit-${nextEditSequence}`,
      projectId: edit.projectId,
      taskId: edit.taskId,
      previous: currentTaskFields(task, next),
      next,
    };
    set({
      pendingEdits: [...state.pendingEdits, pendingEdit],
      boardsByProjectId: {
        ...state.boardsByProjectId,
        [edit.projectId]: editTaskInBoard(board, edit.taskId, next),
      },
    });
    return pendingEdit.editId;
  },

  commitTaskEdit: (editId) =>
    set((state) => ({ pendingEdits: state.pendingEdits.filter((pendingEdit) => pendingEdit.editId !== editId) })),

  rollbackTaskEdit: (editId) =>
    set((state) => {
      const pendingEdit = state.pendingEdits.find((candidate) => candidate.editId === editId);
      if (!pendingEdit) return state;
      const board = state.boardsByProjectId[pendingEdit.projectId];
      // Only the fields this edit touched: a snapshot that changed another one
      // while the write was in flight already holds the newer value.
      const restoredBoard = board ? editTaskInBoard(board, pendingEdit.taskId, pendingEdit.previous) : board;
      return {
        pendingEdits: state.pendingEdits.filter((candidate) => candidate.editId !== editId),
        ...(restoredBoard ? { boardsByProjectId: { ...state.boardsByProjectId, [pendingEdit.projectId]: restoredBoard } } : {}),
      };
    }),

  applyOptimisticRemoval: (removal) => {
    const state = get();
    const board = state.boardsByProjectId[removal.projectId];
    const task = board?.tasksById[removal.taskId];
    if (!board || !task) return null;
    nextRemovalSequence += 1;
    const pendingRemoval: PendingTaskRemoval = {
      removalId: `removal-${nextRemovalSequence}`,
      projectId: removal.projectId,
      removedTask: task,
    };
    set({
      pendingRemovals: [...state.pendingRemovals, pendingRemoval],
      boardsByProjectId: {
        ...state.boardsByProjectId,
        [removal.projectId]: removeTaskFromBoard(board, removal.taskId),
      },
    });
    return pendingRemoval.removalId;
  },

  commitRemoval: (removalId) =>
    set((state) => ({ pendingRemovals: state.pendingRemovals.filter((pendingRemoval) => pendingRemoval.removalId !== removalId) })),

  rollbackRemoval: (removalId) =>
    set((state) => {
      const pendingRemoval = state.pendingRemovals.find((candidate) => candidate.removalId === removalId);
      if (!pendingRemoval) return state;
      const board = state.boardsByProjectId[pendingRemoval.projectId];
      const restoredBoard = board
        ? { ...board, tasksById: { ...board.tasksById, [pendingRemoval.removedTask.id]: pendingRemoval.removedTask } }
        : board;
      return {
        pendingRemovals: state.pendingRemovals.filter((candidate) => candidate.removalId !== removalId),
        ...(restoredBoard ? { boardsByProjectId: { ...state.boardsByProjectId, [pendingRemoval.projectId]: restoredBoard } } : {}),
      };
    }),

  reset: () =>
    set({
      projects: [],
      boardsByProjectId: {},
      hasHydratedSnapshot: false,
      selectedProjectId: null,
      pendingMoves: [],
      pendingEdits: [],
      pendingRemovals: [],
      archivedByProjectId: {},
      archivedProjectOrder: [],
      projectGroups: [],
      // Unpair or a new pairing: the next desktop says its own grant. A
      // reconnect to the same desktop never comes here, so its controls do not
      // flash live while the first snapshot is in flight.
      grantedCapabilities: undefined,
      refusedCapabilities: NO_REFUSED_CAPABILITIES,
    }),
}));

/**
 * Whether two grants hold the same verbs, as sets. Inclusion both ways, not a
 * length check: the protocol's parser drops unknown verbs but never removes a
 * repeat, so `['a', 'a']` then `['a', 'b']` is the same length yet a new grant.
 */
function sameGrant(
  previous: readonly CapabilityVerb[] | undefined,
  next: readonly CapabilityVerb[] | undefined,
): boolean {
  if (previous === undefined || next === undefined) return previous === next;
  return previous.every((verb) => next.includes(verb)) && next.every((verb) => previous.includes(verb));
}

/**
 * Whether this phone may use `verb`, as far as it knows: not refused since the
 * last snapshot, and in the snapshot's grant, or no grant was sent at all (an
 * older desktop grants every verb).
 */
export function selectIsGranted(state: GrantState, verb: CapabilityVerb): boolean {
  if (state.refusedCapabilities.has(verb)) return false;
  return state.grantedCapabilities === undefined || state.grantedCapabilities.includes(verb);
}

/** Whether the desktop told this phone its grant (protocol 0.33.0). */
export function selectGrantKnown(state: GrantState): boolean {
  return state.grantedCapabilities !== undefined;
}

/** Whether this phone may not read boards, so the Agents feed and the Board say so instead of loading. */
export function selectBoardsOff(state: GrantState): boolean {
  return !selectIsGranted(state, 'read-board');
}

/** Whether this phone may use `verb`; re-renders only when that answer changes. */
export function useGranted(verb: CapabilityVerb): boolean {
  return useBoardStore((state) => selectIsGranted(state, verb));
}

/**
 * Visible columns in board order (archived and ghost columns are
 * desktop-internal).
 *
 * The done lane is the deliberate exception: it carries `is_archived` because
 * it ARCHIVES what lands in it, not because it is hidden, and the desktop
 * draws it like any other column. Its own config builder spells the
 * distinction out - `if (lane.is_archived && lane.role !== 'done')` is what
 * marks a column hidden. Reading the flag without that carve-out is what kept
 * completed work off the phone entirely.
 */
export function selectColumnsOrdered(board: ProjectBoard): BoardColumnWire[] {
  return board.columns
    .filter((column) => (!column.is_archived || isDoneColumn(column)) && !column.is_ghost)
    .sort((first, second) => first.position - second.position);
}

/**
 * The two SYSTEM roles the desktop assigns; every other column carries null.
 *
 * `BoardColumnWire.role` is an open `string | null` on the wire, so these
 * literals are matched by convention at every call site and a typo is silent.
 * Routing them through here keeps the strings in one place until the protocol
 * package narrows the field itself (which is where the fix belongs - see
 * .claude/rules/protocol-types-from-package.md; a local union here would be
 * exactly the parallel shape that rule forbids).
 *
 * What each one MEANS, which is why callers care:
 * - `done` archives what lands in it, and deletes the task's worktree.
 * - `todo` is a full reset: session killed, worktree removed, no successor.
 */
export function isDoneRole(role: string | null): boolean {
  return role === 'done';
}

export function isTodoRole(role: string | null): boolean {
  return role === 'todo';
}

/** True for the lane that holds completed work; its cards come from the archive, not the board. */
export function isDoneColumn(column: BoardColumnWire): boolean {
  return isDoneRole(column.role);
}

/** A project's completed tasks; a stable empty value until its first page lands. */
export function selectArchived(
  state: { archivedByProjectId: Record<string, ArchivedTasks> },
  projectId: string | null,
): ArchivedTasks {
  return (projectId !== null ? state.archivedByProjectId[projectId] : undefined) ?? EMPTY_ARCHIVED;
}

/** Finds a completed task and its summary across every project's archive. */
export function findArchivedTaskById(
  state: { archivedByProjectId: Record<string, ArchivedTasks> },
  taskId: string,
): { projectId: string; task: BoardTaskWire; summary: SessionSummaryWire | null } | null {
  for (const [projectId, archived] of Object.entries(state.archivedByProjectId)) {
    const task = archived.tasks.find((candidate) => candidate.id === taskId);
    if (task) return { projectId, task, summary: archived.summariesByTaskId[task.id] ?? null };
  }
  return null;
}

/** Non-archived tasks of one column, by position. */
export function selectTasksForColumn(board: ProjectBoard, swimlaneId: string): BoardTaskWire[] {
  return Object.values(board.tasksById)
    .filter((task) => task.swimlane_id === swimlaneId && task.archived_at === null)
    .sort((first, second) => first.position - second.position);
}

/**
 * How many tasks a column really holds - the position a card takes when it is
 * appended to the end of that column.
 *
 * Under a 'sessions' board the local task list is filtered, so counting it
 * would drop the card into the middle of the column (the desktop writes the
 * position it is given and shifts everything at or above it). The snapshot's
 * whole-column count is the only correct source there. Under a 'full' board
 * the local list wins: it is complete AND carries pending optimistic moves the
 * snapshot has not caught up with.
 */
export function selectColumnTaskCount(board: ProjectBoard, swimlaneId: string): number {
  if (board.view === 'sessions') return board.taskCountsByColumnId[swimlaneId] ?? 0;
  return selectTasksForColumn(board, swimlaneId).length;
}

/** Whether a board row names a live session: one is set and the task is not archived. */
function rowHasLiveSession(task: BoardTaskWire): task is BoardTaskWire & { session_id: string } {
  return task.session_id !== null && task.archived_at === null;
}

/** The union of live session ids across every cached board - the bootstrap's stream desired-set source. */
export function selectLiveSessionIds(state: { boardsByProjectId: Record<string, ProjectBoard> }): Set<string> {
  const liveSessionIds = new Set<string>();
  for (const board of Object.values(state.boardsByProjectId)) {
    for (const task of Object.values(board.tasksById)) {
      if (rowHasLiveSession(task)) liveSessionIds.add(task.session_id);
    }
  }
  return liveSessionIds;
}

/**
 * How many Command Terminals one project may run at once: the desktop's own
 * cap (main owns it from protocol 0.20.0). Mirrored here only to grey out New
 * at the limit, as the desktop's New button greys out; the desktop's refusal
 * (`command-terminal-limit`) stays the authority for a start that races
 * another.
 */
export const COMMAND_TERMINAL_LIMIT = 4;

/**
 * A terminal with no name of its own, by its slot: the desktop's own
 * "Command Terminal N" (`commandTerminalTitle` in its command-terminal-name.ts).
 * The desktop sends the finished name with every terminal; this only titles a
 * terminal the phone has asked for and the desktop has not answered yet.
 */
export function commandTerminalTitle(slot: number): string {
  return `Command Terminal ${slot}`;
}

/** What a terminal reads as when neither a board listing nor a launch names it (no slot to number it by). */
export const COMMAND_TERMINAL_FALLBACK_NAME = 'Command Terminal';

/** The desktop namer's own ceiling for a terminal's name (command-terminal-name.ts). */
export const COMMAND_TERMINAL_NAME_MAX_LENGTH = 80;

/**
 * A terminal's name as the phone stores it: desktop-supplied display text,
 * derived from a prompt someone typed, so it is capped where it is stored
 * rather than trusted to arrive at the desktop's own limit. Every surface that
 * draws it (titles, rows, accessibility labels) then holds at most this much.
 */
export function capCommandTerminalName(name: string): string {
  return name.length > COMMAND_TERMINAL_NAME_MAX_LENGTH ? name.slice(0, COMMAND_TERMINAL_NAME_MAX_LENGTH) : name;
}

/**
 * The slot the desktop will give the next terminal: its lowest free one, the
 * way `reserveCommandTerminalSlot` allocates. A PREDICTION, for the title a
 * new terminal's screen shows while the start is in flight; the start's answer
 * carries the real slot. Null at the limit.
 */
export function lowestFreeCommandTerminalSlot(occupiedSlots: ReadonlySet<number>): number | null {
  for (let slot = 1; slot <= COMMAND_TERMINAL_LIMIT; slot += 1) {
    if (!occupiedSlots.has(slot)) return slot;
  }
  return null;
}

/** Shared empty value, so a project with no terminals hands a selector a stable array. */
const NO_COMMAND_TERMINALS: CommandTerminalWire[] = [];

/** A project's live Command Terminals by slot, or a stable empty array. The stored array itself, so safe as a selector. */
export function selectCommandTerminals(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  projectId: string | null,
): CommandTerminalWire[] {
  if (projectId === null) return NO_COMMAND_TERMINALS;
  return state.boardsByProjectId[projectId]?.commandTerminals ?? NO_COMMAND_TERMINALS;
}

type OfferState = GrantState & { boardsByProjectId: Record<string, ProjectBoard> };

type OfferFlag = 'commandTerminalsOffered' | 'earlierConversationsOffered' | 'resumeOnOpenOffered' | 'attachmentsOffered';

/**
 * Whether a feature behind a snapshot flag is there to draw. Each flag is
 * "the desktop serves it AND this phone holds the verb", so against a desktop
 * that sends no grant a false flag cannot say which, and the feature stays
 * hidden as it always has. A desktop that sends the grant serves every one of
 * them (they all predate 0.33.0), so there the feature is drawn, and its
 * control dims on the grant instead (`offerLive`). False until the project's
 * first snapshot.
 */
function offerShown(state: OfferState, projectId: string | null, flag: OfferFlag): boolean {
  if (projectId === null) return false;
  const board = state.boardsByProjectId[projectId];
  if (board === undefined) return false;
  return selectGrantKnown(state) || board[flag];
}

/** Whether a feature behind a snapshot flag may be used now: drawn, and its verb granted. */
function offerLive(state: OfferState, projectId: string | null, flag: OfferFlag, verb: CapabilityVerb): boolean {
  return offerShown(state, projectId, flag) && selectIsGranted(state, verb);
}

/**
 * Whether the Board header draws Terminals (protocol 0.20.0). On a narrowed
 * phone it is drawn and dimmed (`selectCommandTerminalsLive`), so the phone
 * still shows what Kangentic can do.
 */
export function selectCommandTerminalsOffered(state: OfferState, projectId: string | null): boolean {
  return offerShown(state, projectId, 'commandTerminalsOffered');
}

/** Whether Terminals may be used: drawn, and `command-terminal` granted. */
export function selectCommandTerminalsLive(state: OfferState, projectId: string | null): boolean {
  return offerLive(state, projectId, 'commandTerminalsOffered', 'command-terminal');
}

/** Whether the Terminals sheet draws its Earlier list (protocol 0.24.0). */
export function selectEarlierConversationsOffered(state: OfferState, projectId: string | null): boolean {
  return offerShown(state, projectId, 'earlierConversationsOffered');
}

/** Whether the Earlier list may be read and resumed from: drawn, and `command-terminal` granted. Gates the reads too. */
export function selectEarlierConversationsLive(state: OfferState, projectId: string | null): boolean {
  return offerLive(state, projectId, 'earlierConversationsOffered', 'command-terminal');
}

/** Whether the resume on open may be sent (protocol 0.28.0): the desktop offers it and `start-session` is granted. Nothing draws it. */
export function selectResumeOnOpenOffered(state: OfferState, projectId: string | null): boolean {
  if (projectId === null) return false;
  return (state.boardsByProjectId[projectId]?.resumeOnOpenOffered ?? false) && selectIsGranted(state, 'start-session');
}

/** Whether Changes draws its Pull request section (protocol 0.34.0): the desktop serves the checks and `read-diff`, which reads them, is granted. */
export function selectPullRequestChecksOffered(state: OfferState, projectId: string | null): boolean {
  if (projectId === null) return false;
  return (state.boardsByProjectId[projectId]?.pullRequestChecksOffered ?? false) && selectIsGranted(state, 'read-diff');
}

/**
 * Whether the desktop asks before a move deletes work: it refuses a move into
 * To Do or Done `unsaved-work` (protocol 0.34.0) until the person has agreed.
 * An older desktop deletes the work unasked, and drops the phone's
 * `confirmUnsavedWork` unread. False with no board, so that a desktop nothing
 * is known about is never trusted to ask.
 *
 * This has nothing to do with pull requests. The snapshot has no flag for the
 * refusal, and `pullRequestChecksOffered` is the only mark of 0.34.0 it does
 * carry. No desktop has that flag without the refusal: the refusal landed
 * first (desktop b0a6222b4, then 39065025b), with no desktop release between. So
 * the flag is read raw, never through `selectPullRequestChecksOffered`, which
 * also wants `read-diff` and would say no for a phone that was not granted it.
 */
export function desktopAsksBeforeDeletingWork(board: ProjectBoard | null): boolean {
  return board !== null && board.pullRequestChecksOffered;
}

/**
 * Whether the paperclip is live (protocol 0.32.0): the desktop takes files and
 * `upload-attachment` is granted. The paperclip is drawn either way, dimmed
 * when this is false, so the quick keys keep their seven slots.
 */
export function selectAttachmentsOffered(state: OfferState, projectId: string | null): boolean {
  return offerLive(state, projectId, 'attachmentsOffered', 'upload-attachment');
}

/** The project's priority scale (protocol 0.28.0), the stored array itself, or null when no snapshot carried one. */
export function selectPriorityScale(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  projectId: string | null,
): PriorityLevelWire[] | null {
  if (projectId === null) return null;
  return state.boardsByProjectId[projectId]?.priorities ?? null;
}

/**
 * Whether the project's cards draw the priority meter (protocol 0.29.0, the
 * desktop's Priority switch). True until a snapshot says otherwise, so a card
 * drawn before its board loads keeps the desktop default rather than blinking
 * its meter in later.
 */
export function selectShowTaskPriority(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  projectId: string | null,
): boolean {
  if (projectId === null) return true;
  return state.boardsByProjectId[projectId]?.showTaskPriority ?? true;
}

/** Whether the project's cards draw the labels row (protocol 0.29.0, the desktop's Labels switch). True until a snapshot says otherwise, as `selectShowTaskPriority`. */
export function selectShowTaskLabels(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  projectId: string | null,
): boolean {
  if (projectId === null) return true;
  return state.boardsByProjectId[projectId]?.showTaskLabels ?? true;
}

/** Whether the project's cards draw their pull request pill (protocol 0.33.0, the desktop's Pull requests switch). True until a snapshot says otherwise, as `selectShowTaskPriority`. */
export function selectShowTaskPullRequests(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  projectId: string | null,
): boolean {
  if (projectId === null) return true;
  return state.boardsByProjectId[projectId]?.showTaskPullRequests ?? true;
}

/** Whether the project's cards draw their artifacts pill (protocol 0.33.0, the desktop's Artifacts switch). True until a snapshot says otherwise, as `selectShowTaskPriority`. */
export function selectShowTaskArtifacts(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  projectId: string | null,
): boolean {
  if (projectId === null) return true;
  return state.boardsByProjectId[projectId]?.showTaskArtifacts ?? true;
}

/** Whether the project's cards draw their issue pill (protocol 0.33.0, the desktop's Issues switch; the issues themselves arrive with 0.35.0). True until a snapshot says otherwise, as `selectShowTaskPriority`. */
export function selectShowTaskIssues(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  projectId: string | null,
): boolean {
  if (projectId === null) return true;
  return state.boardsByProjectId[projectId]?.showTaskIssues ?? true;
}

/**
 * The Command Terminal a session belongs to, across every cached board, or
 * null when no board lists it. The row is the object the store holds, so this
 * is safe as a Zustand selector (it changes identity only when a snapshot
 * replaces the project's list).
 */
export function selectCommandTerminal(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  sessionId: string | null,
): CommandTerminalWire | null {
  if (sessionId === null) return null;
  for (const board of Object.values(state.boardsByProjectId)) {
    const terminal = board.commandTerminals.find((candidate) => candidate.sessionId === sessionId);
    if (terminal !== undefined) return terminal;
  }
  return null;
}

/** Every Command Terminal session any cached board lists: streamed like a task's agent, for the Agents feed and the Terminals sheet. */
export function selectCommandTerminalSessionIds(state: { boardsByProjectId: Record<string, ProjectBoard> }): Set<string> {
  const sessionIds = new Set<string>();
  for (const board of Object.values(state.boardsByProjectId)) {
    for (const terminal of board.commandTerminals) sessionIds.add(terminal.sessionId);
  }
  return sessionIds;
}

/**
 * Whether the board lists `sessionId` as the task's live session: the task is
 * located, names exactly that session, and is not archived. The same
 * definition selectLiveSessionIds uses, so the session screen and the stream
 * reconciler agree on what "live" means. Returns a primitive, so it is safe as
 * a Zustand selector.
 */
export function selectBoardListsLiveSession(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  taskId: string,
  sessionId: string,
): boolean {
  const located = findTaskById(state, taskId);
  return located !== null && rowHasLiveSession(located.task) && located.task.session_id === sessionId;
}

/**
 * The project's desktop-provided accent color, or null when absent or not a
 * string. The protocol's ReadBoardProjectSummary does not carry a color field
 * yet (it ships as an additive `color`/`projectColor` field in a later
 * protocol release), so this narrows defensively with `in` + typeof checks:
 * it compiles and passes through cleanly against desktops that never send it.
 * Hex validation is NOT done here; the theme layer's projectAccent guardrails
 * own rejecting unusable values.
 */
export function selectProjectAccentColor(
  state: { projects: ReadBoardProjectSummary[] },
  projectId: string,
): string | null {
  const project = state.projects.find((candidate) => candidate.id === projectId);
  if (!project) return null;
  if ('color' in project && typeof project.color === 'string' && project.color.length > 0) {
    return project.color;
  }
  if ('projectColor' in project && typeof project.projectColor === 'string' && project.projectColor.length > 0) {
    return project.projectColor;
  }
  return null;
}

/**
 * What a sessionless board row says the task is waiting on (protocol 0.16.0),
 * or null when it says nothing: `'paused'` for a paused task the desktop
 * offers Resume for (`resumable`), `'preparing'` for a spawn in flight (a
 * non-blank `spawn_progress` label: a first start, or a respawn's gap). A row
 * that carries both is a paused task whose resume or respawn is under way, and
 * reads as `'paused'` here; the CARD reads the label (see cardSessionDisplay),
 * this only says why the desktop kept the task in its `'sessions'` projection.
 *
 * Null for any row with a session, any archived row, and every row from a
 * desktop that predates the two fields (both parse as null there). That is
 * what keeps the phone's sessionless rows - the Agents feed's task rows, a
 * retained ghost entry, the board card's routing - to exactly the tasks the
 * desktop's own `read-board.ts` keeps for the same reason.
 *
 * Protocol 0.17.0's `paused` deliberately does not count. read-board's
 * `'sessions'` projection still leaves out a paused task that offers no
 * Resume, because an agent feed has nothing to act on for it, so this stays
 * on `resumable` (the card reads `paused`, see `boardRowPaused`).
 */
export function sessionlessTaskStatus(
  task: Pick<BoardTaskWire, 'session_id' | 'archived_at' | 'spawn_progress' | 'resumable'>,
): 'paused' | 'preparing' | null {
  if (task.session_id !== null || task.archived_at !== null) return null;
  if (task.resumable === true) return 'paused';
  if (hasSpawnLabel(task)) return 'preparing';
  return null;
}

/** Whether the board row carries the desktop's spawn-progress step (protocol 0.16.0): a non-blank label, so a spawn is under way. */
export function hasSpawnLabel(task: Pick<BoardTaskWire, 'spawn_progress'>): boolean {
  return typeof task.spawn_progress === 'string' && task.spawn_progress.trim().length > 0;
}

/**
 * The task's board row, or null when no cached board holds it. Safe as a
 * Zustand selector, unlike `findTaskById`: the row is the object the store
 * already holds, so its identity only changes when a snapshot (or an
 * optimistic overlay) replaces it. A snapshot replaces EVERY row of its
 * project, though, so a reader of a few fields narrows the row under
 * `useShallow` (`toCardTaskRow`) rather than re-rendering on each one.
 */
export function selectTaskRow(state: { boardsByProjectId: Record<string, ProjectBoard> }, taskId: string | null): BoardTaskWire | null {
  if (taskId === null) return null;
  return findTaskById(state, taskId)?.task ?? null;
}

/** Locates a task (and its project) by id across cached boards - the task screen's param fallback. */
export function findTaskById(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  taskId: string,
): { task: BoardTaskWire; projectId: string } | null {
  for (const [projectId, board] of Object.entries(state.boardsByProjectId)) {
    const task = board.tasksById[taskId];
    if (task) return { task, projectId };
  }
  return null;
}

/**
 * The column a located task sits in, or null when no cached board holds the
 * task or its swimlane_id names no column in that board's snapshot.
 *
 * Safe as a Zustand selector, unlike findTaskById's fresh object: the return
 * value is the column ELEMENT inside the store's own columns array, so for a
 * given state the reference is stable. Raw board.columns deliberately, not
 * selectColumnsOrdered: a task parked in an archived or ghost column must
 * still resolve (its column is status, hidden or not), and the ordered
 * variant returns a fresh sorted array, which would loop useSyncExternalStore
 * anyway. An optimistic move swaps the task's swimlane_id under an unchanged
 * columns array, so the selector re-labels instantly; a re-snapshot replaces
 * the array and repaints.
 */
export function selectTaskColumn(
  state: { boardsByProjectId: Record<string, ProjectBoard> },
  taskId: string,
): BoardColumnWire | null {
  const located = findTaskById(state, taskId);
  if (!located) return null;
  const board = state.boardsByProjectId[located.projectId];
  if (!board) return null;
  return board.columns.find((column) => column.id === located.task.swimlane_id) ?? null;
}
