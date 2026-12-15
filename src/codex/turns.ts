import { AppError, record } from '../shared/errors.js';
import type { ReviewTarget } from '../shared/types.js';
import type { Driver } from './driver.js';

export interface NativeTurn {
  id: string;
  status?: string;
  itemsView?: string;
  items?: unknown[];
  startedAt?: unknown;
  completedAt?: unknown;
  durationMs?: unknown;
}

export function isNativeTurn(value: unknown): value is NativeTurn {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    (value.status === undefined || typeof value.status === 'string') &&
    (value.itemsView === undefined || typeof value.itemsView === 'string') &&
    (value.items === undefined || Array.isArray(value.items))
  );
}

export function turnPage(value: unknown) {
  if (!record(value) || !Array.isArray(value.data) || !value.data.every(isNativeTurn))
    throw new AppError('PROTOCOL_ERROR', 'Invalid conversation history.', 502);
  const { nextCursor, backwardsCursor } = value;
  for (const cursor of [nextCursor, backwardsCursor])
    if (cursor != null && typeof cursor !== 'string')
      throw new AppError('PROTOCOL_ERROR', 'Invalid history continuation.', 502);
  return { turns: value.data as NativeTurn[], nextCursor, backwardsCursor };
}

export function unmaterializedThread(error: unknown) {
  return (
    error instanceof AppError &&
    error.code === 'CLI_ERROR' &&
    error.message.includes(
      'is not materialized yet; thread/turns/list is unavailable before first user message',
    )
  );
}

export async function hasUnfinishedTurn(driver: Pick<Driver, 'call'>, threadId: string) {
  let page: unknown;
  try {
    page = await driver.call('thread/turns/list', {
      threadId,
      limit: 1,
      itemsView: 'notLoaded',
      sortDirection: 'desc',
    });
  } catch (error) {
    if (unmaterializedThread(error)) return false;
    throw error;
  }
  if (!record(page) || !Array.isArray(page.data) || page.data.length > 1)
    throw new AppError('PROTOCOL_ERROR', 'Invalid native readiness metadata.', 502);
  if (!page.data.length) return false;
  const turn = page.data[0];
  if (!record(turn) || !['inProgress', 'completed', 'interrupted', 'failed'].includes(turn.status))
    throw new AppError('PROTOCOL_ERROR', 'Unrecognized native turn status.', 502);
  return turn.status === 'inProgress';
}

export type NativeInput =
  { type: 'localImage'; path: string } | { type: 'text'; text: string; text_elements: [] };

interface TurnInput {
  threadId: string;
  clientUserMessageId: string;
  cwd: string;
  input: readonly NativeInput[];
  collaborationMode?: unknown;
}

export async function startNativeTurn(
  driver: Pick<Driver, 'call'>,
  input: TurnInput,
  review?: ReviewTarget,
) {
  const result: unknown = review
    ? await driver.call('review/start', {
        threadId: input.threadId,
        target: review,
        delivery: 'inline',
      })
    : await driver.call('turn/start', input);
  if (
    !record(result) ||
    !record(result.turn) ||
    typeof result.turn.id !== 'string' ||
    !result.turn.id
  )
    throw new AppError('PROTOCOL_ERROR', 'The CLI did not return a turn identity.', 502, true);
  return result.turn.id;
}
