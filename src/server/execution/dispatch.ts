import type { Driver } from '../../codex/driver.js';
import { startNativeTurn, type NativeInput } from '../../codex/turns.js';
import { AppError } from '../../shared/errors.js';
import {
  limits,
  type Thread,
  type Project,
  type State,
  type Attachment,
  type ReviewTarget,
  type Settings,
} from '../../shared/types.js';
import { nativeExecutionSettings } from '../native-configuration.js';
import type { ModelSettings } from '../model-settings.js';
import { pauseQueueAfterTurn } from '../queue/queue-transitions.js';
import type { Store } from '../store.js';

interface ExecutionContext {
  store: Store;
  driver: Driver;
  models: ModelSettings;
  loaded: Set<string>;
  appliedNativeConfig: WeakMap<Thread, string>;
  terminals: ReadonlyMap<string, State>;
  remember(thread: Thread): Promise<void>;
  isActive(id: string): Promise<boolean>;
  commit(thread: Thread): void;
}

interface TurnRequest {
  prompt: string;
  settings: Settings;
  attachments: Attachment[];
  review?: ReviewTarget;
}

/** The receipt is durable before dispatch. Only native evidence resolves an uncertain send. */
export async function dispatchTurn(
  context: ExecutionContext,
  thread: Thread,
  project: Project,
  operationId: string,
  input: TurnRequest,
  nativeInput: NativeInput[],
  previousState: State,
) {
  const { store, driver, models } = context;
  const { prompt, settings, attachments, review } = input;
  const id = thread.id;
  const kind = review ? 'review' : 'send';
  const { existing } = store.begin(operationId, id, kind, input, prompt);
  if (existing) return existing;
  thread.pending = { id: operationId, text: prompt, state: 'dispatching', kind };
  let dispatched = false;
  try {
    // A concurrent history read may have evicted this object while it was idle.
    // Re-admit the now-leased thread before it can receive any execution events.
    await context.remember(thread);
    if (store.activeCount() > limits.active)
      throw new AppError('CAPACITY', 'Finish an active conversation before starting another.', 429);
    if (!context.loaded.has(id)) {
      const resumed = await driver.call('thread/resume', {
        threadId: id,
        excludeTurns: true,
        cwd: project.path,
      });
      thread.resolvedModel = typeof resumed.model === 'string' ? resumed.model : undefined;
      thread.nativeSettings = nativeExecutionSettings(resumed);
      context.loaded.add(id);
      context.appliedNativeConfig.delete(thread);
    }
    thread.writerConflict = false;
    const native = await models.configuration.read(project.path);
    if (review || context.appliedNativeConfig.get(thread) !== native.key) {
      if (await context.isActive(id))
        throw new AppError('CONVERSATION_ACTIVE', 'Finish the active native task first.', 409);
    }
    if (context.appliedNativeConfig.get(thread) !== native.key) {
      thread.nativeSettings = await models.configuration.synchronizeThread(
        id,
        project.path,
        native.key,
      );
      if ((await models.configuration.read(project.path)).key !== native.key)
        throw new AppError(
          'SETTINGS_CONFLICT',
          'Codex configuration changed. Review it before retrying.',
          409,
        );
      thread.resolvedModel = thread.nativeSettings.model;
      context.appliedNativeConfig.set(thread, native.key);
    }
    const collaborationMode = review
      ? undefined
      : (
          await models.resolve(
            settings,
            project.path,
            nativeInput.some((entry) => entry.type === 'localImage'),
            thread.resolvedModel,
            native,
          )
        ).collaborationMode;
    thread.settings = settings;
    thread.title =
      thread.title === 'Untitled conversation'
        ? prompt.trim().slice(0, 64) ||
          attachments.find((entry) => entry.kind === 'image')?.name ||
          'Image conversation'
        : thread.title;
    thread.state = 'running';
    thread.updatedAt = Date.now();
    context.commit(thread);
    dispatched = true;
    const turnId = await startNativeTurn(
      driver,
      {
        threadId: id,
        clientUserMessageId: operationId,
        cwd: project.path,
        input: nativeInput,
        collaborationMode,
      },
      review,
    );
    const stored = store.operation(operationId)!;
    if (stored.state !== 'completed') {
      store.update(operationId, 'acknowledged', turnId);
      if (thread.pending) {
        thread.pending.state = 'acknowledged';
        thread.pending.turnId = turnId;
      }
    }
    const completed = context.terminals.get(id + '/' + turnId);
    if (completed) {
      store.complete(id, turnId);
      delete thread.pending;
      thread.state = completed;
      thread.turnId = turnId;
    } else if (!review || !thread.turnId || thread.state !== 'running') thread.turnId = turnId;
    context.commit(thread);
    return store.operation(operationId)!;
  } catch (error) {
    const terminalReceipt = store.operation(operationId);
    // A matching terminal event is stronger evidence than a late acknowledgement timeout.
    if (terminalReceipt?.state === 'completed') return terminalReceipt;
    const uncertain = dispatched && (!(error instanceof AppError) || error.uncertain);
    store.update(
      operationId,
      uncertain ? 'unknown' : 'failed',
      undefined,
      error instanceof AppError ? error.message : 'The request failed.',
    );
    if (uncertain) {
      thread.state = 'unknown';
      store.queue.pauseForReview(id, 'An execution result is unknown.');
      if (thread.pending) thread.pending.state = 'unknown';
    } else {
      delete thread.pending;
      thread.state =
        error instanceof AppError && error.code === 'THREAD_WRITER_BUSY' ? previousState : 'failed';
      if (error instanceof AppError && error.code === 'THREAD_WRITER_BUSY')
        thread.writerConflict = true;
      else pauseQueueAfterTurn(store, id, thread.state);
    }
    context.commit(thread);
    throw error;
  }
}
