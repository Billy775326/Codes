import type { Driver } from '../../codex/driver.js';
import { hasUnfinishedTurn } from '../../codex/turns.js';
import { AppError } from '../../shared/errors.js';
import type { Summary } from '../../shared/types.js';
import type {
  NativeConversation,
  NativeConversationDirectory,
} from './native-conversation-directory.js';
import type { Store } from '../store.js';

interface ConversationContext {
  owner(id: string): Promise<{ saved: Summary; row: NativeConversation }>;
  observe(
    id: string,
    change: { title?: string; archived?: boolean },
    force?: boolean,
  ): Summary | undefined;
  unload(id: string): void;
}

export class ConversationManagement {
  readonly busy = new Set<string>();
  constructor(
    private readonly store: Store,
    private readonly driver: Driver,
    private readonly nativeDirectory: NativeConversationDirectory,
    private readonly context: ConversationContext,
  ) {}
  async rename(id: string, operationId: string, name: string) {
    const input = { name };
    const receipt = this.store.existing(operationId, id, 'rename', input);
    if (receipt) {
      if (receipt.state !== 'completed')
        throw new AppError(
          'MANAGEMENT_UNKNOWN',
          'The rename result is not confirmed. Refresh the conversation list.',
          409,
        );
      return this.store.thread(id)!;
    }
    if (this.busy.has(id) || this.store.pendingManagement(id))
      throw new AppError(
        'MANAGEMENT_BUSY',
        'Wait for the current conversation change to finish.',
        409,
      );
    this.busy.add(id);
    try {
      await this.context.owner(id);
      this.store.begin(operationId, id, 'rename', input);
      await this.driver.call('thread/name/set', { threadId: id, name });
      this.store.update(operationId, 'completed');
      return this.context.observe(id, { title: name })!;
    } catch (error) {
      if (this.store.operation(operationId))
        this.store.update(
          operationId,
          error instanceof AppError && !error.uncertain ? 'failed' : 'unknown',
        );
      throw error;
    } finally {
      this.busy.delete(id);
    }
  }
  async archive(id: string, operationId: string, archived: boolean) {
    const input = { archived };
    const receipt = this.store.existing(operationId, id, 'archive', input);
    if (receipt) {
      if (receipt.state !== 'completed')
        throw new AppError(
          'MANAGEMENT_UNKNOWN',
          'The archive result is not confirmed. Refresh its status before continuing.',
          409,
        );
      return this.store.thread(id)!;
    }
    if (this.busy.has(id) || this.store.pendingManagement(id))
      throw new AppError(
        'MANAGEMENT_BUSY',
        'Check the pending conversation change before trying again.',
        409,
      );
    this.busy.add(id);
    try {
      const { saved, row } = await this.context.owner(id);
      if (
        this.store.active(id) ||
        this.store.steers(id).length ||
        this.store.queue.count(id) ||
        row.status?.type === 'active'
      )
        throw new AppError(
          'CONVERSATION_ACTIVE',
          'Stop the current task and confirm its result before archiving this conversation.',
          409,
        );
      if (!!saved.archived === archived) return saved;
      if (archived && (await hasUnfinishedTurn(this.driver, id)))
        throw new AppError(
          'CONVERSATION_ACTIVE',
          'The native conversation still has an unfinished turn. Confirm its result before archiving.',
          409,
        );
      this.store.begin(
        operationId,
        id,
        'archive',
        input,
        JSON.stringify({ archived, epoch: this.driver.epoch }),
      );
      this.context.observe(id, {}, true);
      await this.driver.call(archived ? 'thread/archive' : 'thread/unarchive', { threadId: id });
      this.store.update(operationId, 'completed');
      this.context.unload(id);
      return this.context.observe(id, { archived })!;
    } catch (error) {
      const receipt = this.store.operation(operationId);
      if (receipt?.state === 'completed') return this.store.thread(id)!;
      if (receipt) {
        this.store.update(
          operationId,
          error instanceof AppError && !error.uncertain ? 'failed' : 'unknown',
        );
        this.context.observe(id, {}, true);
      }
      throw error;
    } finally {
      this.busy.delete(id);
    }
  }
  async checkManagement(id: string) {
    const { saved, row } = await this.context.owner(id);
    const operation = this.store.pendingManagement(id);
    if (!operation) return saved;
    return this.context.observe(id, {
      archived: await this.nativeDirectory.archived(row, Date.now() + 20_000, 'MANAGEMENT_UNKNOWN'),
    })!;
  }
}
