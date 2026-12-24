import { legacyView, rolloutPath } from './rollout.js';
import { unmaterializedThread, turnPage, type NativeTurn } from '../../codex/turns.js';
import type { Driver } from '../../codex/driver.js';
import { AppError, record } from '../../shared/errors.js';
import { activeTurn } from '../../shared/conversation-activity.js';
import { limits, type Message, type State, type TurnInfo } from '../../shared/types.js';
import type { Images } from '../images.js';
import { readPhase } from '../read-diagnostics.js';
import { nativeThreadState, terminal } from './native-thread-status.js';
import { nativeMessage as item, nativeTurn } from '../transcript.js';

const nativeHistoryItemPageSize = 1;
const nativeHistoryItemLimit = 2000;
const summaryNotice = 'This turn is too large to display in full. Showing the Codex summary.';

export function historyPosition(id: string, continuation: string | undefined) {
  let cursor: string | undefined;
  let direction: 'older' | 'newer' = 'older';
  if (continuation) {
    try {
      const decoded = JSON.parse(Buffer.from(continuation, 'base64url').toString());
      if (decoded.id !== id || typeof decoded.cursor !== 'string') throw new Error();
      if (decoded.direction !== undefined && !['older', 'newer'].includes(decoded.direction))
        throw new Error();
      direction = decoded.direction ?? 'older';
      cursor = decoded.cursor || undefined;
    } catch {
      throw new AppError('HISTORY_CURSOR', 'Invalid history cursor.');
    }
  }
  return { cursor, direction };
}

export async function readConversationHistory(
  driver: Driver,
  id: string,
  cwd: string,
  continuation: string | undefined,
  signal: AbortSignal,
  imageReference: (path: string) => ReturnType<Images['transcriptReference']>,
  native?: unknown,
) {
  const deadline = Date.now() + 25_000;
  const call = async (method: string, params: unknown) => {
    signal.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      throw new AppError('HISTORY_TIMEOUT', 'History loading timed out. Try again.', 504);
    const startedAt = performance.now();
    try {
      const result = await driver.call(method, params, remaining);
      signal.throwIfAborted();
      return result;
    } finally {
      readPhase(method, startedAt);
    }
  };
  const { cursor, direction } = historyPosition(id, continuation);
  const thread =
    native ?? (await call('thread/read', { threadId: id, includeTurns: false })).thread;
  if (!record(thread) || thread.id !== id || thread.cwd !== cwd)
    throw new AppError(
      'PROJECT_OWNERSHIP',
      'The conversation no longer belongs to this project.',
      403,
    );
  const path = rolloutPath(thread.path, id);
  const notice = (turn: NativeTurn, summary: boolean): Message => ({
    id: 'history-summary:' + turn.id,
    turnId: turn.id,
    kind: 'notice',
    status: 'historySummary',
    text: summary ? summaryNotice : 'This turn exceeds the display limit.',
    ...(path ? { detailCursor: continuation ?? '' } : {}),
  });
  const hydrate = async (turns: NativeTurn[], summary: boolean): Promise<Message[] | undefined> => {
    const messages: Message[] = [];
    let messageBytes = 0;
    const append = (entry: unknown, turn: NativeTurn) => {
      if (!record(entry) || !record(entry.item))
        throw new AppError('PROTOCOL_ERROR', 'Invalid history item.', 502);
      const mapped = item(
        entry.item,
        turn.id,
        imageReference,
        Number.isFinite(entry.completedAtMs) && entry.completedAtMs >= 0
          ? 'completed'
          : Number.isFinite(entry.startedAtMs) &&
              entry.startedAtMs >= 0 &&
              turn.status === 'inProgress'
            ? 'inProgress'
            : undefined,
      );
      if (!mapped) return true;
      messageBytes += Buffer.byteLength(mapped.text);
      // A smaller turn page may fit. Discard this attempted page rather than
      // truncating its items or returning a cursor that skips unread history.
      if (messages.length >= 240 || messageBytes > 2 * 1024 * 1024) return false;
      messages.push(mapped);
      return true;
    };
    for (const turn of turns) {
      if (summary) {
        if (turn.itemsView !== 'summary' || !Array.isArray(turn.items))
          throw new AppError(
            'HISTORY_LIMIT',
            'The CLI could not provide a bounded turn summary.',
            413,
          );
        messages.push(notice(turn, true));
        messageBytes += Buffer.byteLength(summaryNotice);
      }
      if (summary || turn.itemsView === 'full') {
        if (!Array.isArray(turn.items))
          throw new AppError('PROTOCOL_ERROR', 'Invalid full turn history.', 502);
        for (const value of turn.items) if (!append({ item: value }, turn)) return;
        continue;
      }
      let next: string | undefined;
      const seen = new Set<string>();
      do {
        const items = await call('thread/items/list', {
          threadId: id,
          turnId: turn.id,
          cursor: next,
          limit: nativeHistoryItemPageSize,
          sortDirection: 'asc',
        });
        if (
          !Array.isArray(items.data) ||
          (items.nextCursor != null && typeof items.nextCursor !== 'string')
        )
          throw new AppError('PROTOCOL_ERROR', 'Invalid item history.', 502);
        for (const entry of items.data) if (!append(entry, turn)) return;
        next = items.nextCursor ?? undefined;
        if (
          next &&
          (seen.has(next) || seen.size >= nativeHistoryItemLimit / nativeHistoryItemPageSize)
        )
          throw new AppError(
            'HISTORY_LIMIT',
            'History pagination exceeded the supported limit.',
            502,
          );
        if (next) seen.add(next);
      } while (next);
    }
    return messages;
  };
  const legacy = thread.historyMode === 'legacy' || !driver.supports('itemHistory');
  let pageLimit: number = legacy ? 1 : limits.page;
  let view: 'items' | 'probe' | 'summary' | 'full' | 'metadata' = 'items';
  const scanSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.max(1, deadline - Date.now())),
  ]);
  if (legacy)
    view = path ? await legacyView(path, id, scanSignal, cursor ? 'historical' : 'latest') : 'full';
  let expectedId: string | undefined;
  // A retry always keeps the native cursor, sort order and deadline. Only the accepted
  // page supplies the next cursor. Never shrink past one turn or retry a metadata failure.
  for (;;) {
    let page;
    let messages: Message[] | undefined;
    let turns: NativeTurn[];
    try {
      page = turnPage(
        await call('thread/turns/list', {
          threadId: id,
          cursor,
          limit: pageLimit,
          sortDirection: direction === 'newer' ? 'asc' : 'desc',
          itemsView:
            view === 'probe'
              ? 'summary'
              : view === 'summary' || view === 'full'
                ? view
                : 'notLoaded',
        }),
      );
      turns = direction === 'newer' ? page.turns : page.turns.slice().reverse();
      const first = turns[0];
      if (expectedId && (turns.length !== 1 || first?.id !== expectedId))
        throw new AppError('HISTORY_CHANGED', 'History changed. Reopen the turn.', 409);
      if (first && pageLimit === 1) expectedId = first.id;
      if (view === 'probe' && first && path) {
        // Reuse the probe itself for large ranges. Only small turns need a second read.
        view = await legacyView(path, id, scanSignal, { turnId: first.id });
        if (view === 'full') continue;
      }
      if (view === 'summary' && (turns.length > 1 || (!first && !!cursor)))
        throw new AppError('PROTOCOL_ERROR', 'Expected one turn in the history summary.', 502);
      if (view === 'metadata') {
        if (turns.length !== 1 || first?.itemsView !== 'notLoaded')
          throw new AppError('HISTORY_LIMIT', 'This turn exceeds the display limit.', 413);
        messages = [notice(first, false)];
      } else {
        messages = await hydrate(turns, view === 'summary');
      }
      if (!messages) {
        if (turns.length === 1) {
          expectedId = turns[0]!.id;
          pageLimit = 1;
        }
        throw new AppError('HISTORY_LIMIT', 'This turn exceeds the display limit.', 413);
      }
    } catch (error) {
      // Some native threads materialize on their first turn.
      if (!continuation && unmaterializedThread(error))
        return {
          messages: [] as Message[],
          olderCursor: null,
          newerCursor: null,
          hasNewer: false,
          state: 'idle' as State,
          turns: [] as TurnInfo[],
          interruptedTurns: [] as string[],
        };
      if (
        !(error instanceof AppError && error.code === 'HISTORY_LIMIT' && error.status === 413) ||
        view === 'metadata'
      )
        throw error;
      if (pageLimit > 1) pageLimit = Math.floor(pageLimit / 2);
      else view = view === 'summary' || view === 'probe' ? 'metadata' : 'summary';
      continue;
    }
    const latest = turns.at(-1);
    const current = nativeThreadState(thread.status);
    return {
      messages,
      olderCursor: historyCursor(
        id,
        direction === 'older' ? page.nextCursor : page.backwardsCursor,
        'older',
      ),
      // Keep a resumable forward edge even at the live end, so a reader can
      // catch up after the bounded live cache has moved beyond this page.
      newerCursor: historyCursor(
        id,
        direction === 'newer' ? (page.nextCursor ?? cursor) : page.backwardsCursor,
        'newer',
      ),
      hasNewer: direction === 'newer' ? !!page.nextCursor : !!cursor && !!page.backwardsCursor,
      state: (activeTurn(current)
        ? current
        : terminal(latest?.status)
          ? latest.status
          : latest?.status === 'inProgress'
            ? 'unknown'
            : 'idle') as State,
      turns: turns.map(nativeTurn),
      interruptedTurns: turns
        .filter((turn) => turn.status === 'failed' || turn.status === 'interrupted')
        .map((turn) => turn.id),
    };
  }
}
function historyCursor(id: string, cursor: unknown, direction: 'older' | 'newer') {
  return typeof cursor === 'string' && cursor
    ? Buffer.from(JSON.stringify({ id, cursor, direction })).toString('base64url')
    : null;
}
