import type { Thread } from '../../shared/types.js';
import type { Store } from '../store.js';
import { settleQueuedOperations } from '../queue/queue-transitions.js';
import { recoverExecution, type RecoveryHistory } from './recovery.js';

/** Keep the live object and outgoing events behind the SQLite commit. */
export function persistTransition(store: Store, thread: Thread, history?: RecoveryHistory) {
  const next = { ...thread };
  const changedDiff = store.transaction(() => {
    const recovered = history ? recoverExecution(store, next, history) : false;
    next.expiredQuestion =
      !next.actions.some(
        (a) => a.kind === 'questions' && (a.status === 'pending' || a.status === 'responding'),
      ) && store.hasExpiredQuestion(next.id);
    settleQueuedOperations(store, next);
    next.composerSettings = store.settingsProfile(next.id);
    store.saveThread(next, next.settings);
    next.steering = store.steers(next.id);
    return recovered;
  });
  const summary = store.thread(next.id)!;
  Object.assign(thread, next, summary);
  return { summary, changedDiff };
}
