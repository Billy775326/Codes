import type { Thread } from '../../shared/types.js';
import type { Store } from '../store.js';
import { terminal } from '../conversations/native-thread-status.js';
import { pauseQueueAfterTurn } from '../queue/queue-transitions.js';
import type { readConversationHistory } from '../conversations/conversation-history.js';

export type RecoveryHistory = Omit<
  Awaited<ReturnType<typeof readConversationHistory>>,
  'interruptedTurns'
>;

/** Apply native evidence synchronously. The caller publishes the diff only after commit. */
export function recoverExecution(store: Store, thread: Thread, history: RecoveryHistory) {
  const id = thread.id;
  const pending = store.active(id);
  for (const steer of store.steers(id)) {
    const nativeItem = history.messages.find(
      (entry) =>
        entry.clientId === steer.id &&
        (entry.kind === 'user' || (steer.questionReply && !!entry.answeredQuestions?.length)),
    );
    const known = history.turns.find((turn) => turn.id === (nativeItem?.turnId || steer.turnId));
    if (known && terminal(known.status)) store.update(steer.id, 'completed', known.id);
    // An exact native user item proves acceptance before the enclosing turn finishes.
    else if (steer.state !== 'acknowledged' && nativeItem?.turnId)
      store.update(steer.id, 'acknowledged', nativeItem.turnId);
  }
  const match =
    pending &&
    history.turns.find(
      (turn) =>
        turn.id === pending.turnId ||
        history.messages.some(
          (message) => message.turnId === turn.id && message.clientId === pending.id,
        ),
    );
  if (match && terminal(match.status)) {
    store.complete(id, match.id);
    thread.state = match.status;
    pauseQueueAfterTurn(store, id, match.status);
    thread.messages = history.messages;
    thread.turns = history.turns;
    thread.olderCursor = history.olderCursor;
    thread.newerCursor = history.newerCursor;
    thread.diff = history.messages
      .filter((m) => m.kind === 'change' && m.turnId === match.id)
      .map((m) => m.text)
      .join('\n');
    thread.pending = undefined;
    return true;
  }
  if (!pending && !store.steers(id).length) {
    thread.messages = history.messages;
    thread.turns = history.turns;
    thread.olderCursor = history.olderCursor;
    thread.newerCursor = history.newerCursor;
    thread.state = history.state;
  }
  return false;
}
