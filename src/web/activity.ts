import type { Message, TurnInfo } from '../shared/types';
import { interfaceLanguages, type Translate } from './interface-language';

export interface TurnActivity {
  id: string;
  users: Message[];
  segments: ({ kind: 'work'; items: Message[] } | { kind: 'message'; item: Message })[];
  lastReply?: Message;
  replies: Message[];
  changes?: Message;
  info?: TurnInfo;
  active: boolean;
}

/** Keep native item order even when a turn continues after a reply. */
export function groupTurns(
  messages: readonly Message[],
  turns: readonly TurnInfo[] = [],
  activeIds: readonly string[] = [],
): TurnActivity[] {
  const grouped = new Map<string, Message[]>();
  for (const message of messages) {
    const id = message.turnId || `unscoped:${message.id}`;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id)!.push(message);
  }
  return [...grouped].map(([id, items]) => {
    const active = activeIds.includes(id);
    const assistants = items.filter(
      (item) =>
        item.kind === 'assistant' || (item.kind === 'notice' && item.phase === 'final_answer'),
    );
    const declared = assistants.some((item) => item.phase === 'final_answer');
    // Legacy providers do not consistently supply phases. Only infer a final reply
    // after completion, and never promote explicitly marked commentary.
    const legacy = !active && !declared ? assistants.at(-1) : undefined;
    const replies = assistants.filter(
      (item) =>
        item.phase === 'final_answer' ||
        item.phase === 'partial_answer' ||
        (item === legacy && !item.phase),
    );
    const replyIds = new Set(replies.map((item) => item.id));
    const changes = items.filter(
      (item) => item.kind === 'change' && item.files?.length && !isFailedActivity(item),
    );
    const files = changes.flatMap((item) => item.files ?? []);
    const edits = new Set(changes);
    const segments: TurnActivity['segments'] = [];
    for (const item of items) {
      if (edits.has(item)) continue;
      if (
        item.kind === 'user' ||
        item.kind === 'question' ||
        (item.kind === 'notice' && item.status === 'historySummary') ||
        replyIds.has(item.id)
      ) {
        segments.push({ kind: 'message', item });
      } else {
        const previous = segments.at(-1);
        if (previous?.kind === 'work') previous.items.push(item);
        else segments.push({ kind: 'work', items: [item] });
      }
    }
    // A follow-up can leave an earlier final_answer in the middle of a turn.
    const tail = segments.at(-1);
    return {
      id,
      active,
      info: turns.find((turn) => turn.id === id),
      users: items.filter((item) => item.kind === 'user'),
      segments,
      lastReply: tail?.kind === 'message' && replyIds.has(tail.item.id) ? tail.item : undefined,
      replies,
      changes: files.length
        ? {
            id: `turn-changes:${id}`,
            turnId: id,
            kind: 'change',
            text: '',
            files: files.slice(0, 100),
            truncated: files.length > 100 || changes.some((item) => item.truncated),
          }
        : undefined,
    };
  });
}

function failedStatus(status?: string) {
  return status === 'failed' || status === 'declined';
}

export function isFailedActivity(item: Message) {
  return isToolActivity(item) && failedStatus(item.status);
}

export function isToolActivity(item: Message) {
  return item.kind === 'command' || item.kind === 'tool' || item.kind === 'change';
}

export function commandCounts(items: readonly Message[]) {
  const counts = { running: 0, failed: 0, stopped: 0, completed: 0, unknown: 0 };
  for (const item of items) {
    if (['inProgress', 'running', 'pending'].includes(item.status ?? '')) counts.running++;
    else if (failedStatus(item.status)) counts.failed++;
    else if (['interrupted', 'cancelled'].includes(item.status ?? '')) counts.stopped++;
    else if (item.status === 'completed') counts.completed++;
    else counts.unknown++;
  }
  return counts;
}

export function workDuration(
  info?: TurnInfo,
  now?: number,
  t: Translate = interfaceLanguages.en.t,
): string | undefined {
  const elapsed =
    info?.durationMs ??
    (info?.startedAtMs !== undefined && (info.completedAtMs ?? now) !== undefined
      ? (info.completedAtMs ?? now)! - info.startedAtMs
      : undefined);
  if (elapsed === undefined || !Number.isFinite(elapsed) || elapsed < 0) return;
  const seconds = Math.floor(elapsed / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes
    ? t('{minutes}m {seconds}s', { minutes, seconds: seconds % 60 })
    : t('{seconds}s', { seconds });
}
