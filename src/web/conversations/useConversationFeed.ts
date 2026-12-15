import { useEffect, useEffectEvent } from 'react';
import type { Envelope, Message, Thread, Snapshot } from '../../shared/types';
import { message } from '../api';
import { Feed } from '../feed';
import { ConversationSnapshot } from './conversation-snapshot';
import { applyConversationEvent } from './conversation-events';
import type { useConversationState } from './useConversationState';

const streamBatchMs = 96;

interface FeedOptions {
  conversation: ReturnType<typeof useConversationState>;
  active: boolean;
  retry: number;
  notifyInBackground: boolean;
  onWorkspaceEvent(event: Envelope): boolean;
  onSnapshot(snapshot: Snapshot): void;
  onChange(): void;
  onQueue(): void;
  onAccepted(): void;
  onConnection(status: string, source: 'feed' | 'online'): void;
  onFailure(error: unknown): void;
}

/** Keep one subscription per selection, even as draft and receipt callbacks change. */
export function useConversationFeed(options: FeedOptions) {
  const { active, retry, notifyInBackground, conversation } = options;
  const {
    threadId,
    projectId,
    threadRef,
    setThread,
    selectedSnapshot,
    webFeed,
    applySnapshot,
    snapshotStatus,
  } = conversation;
  const onWorkspaceEvent = useEffectEvent(options.onWorkspaceEvent);
  const onSnapshot = useEffectEvent(options.onSnapshot);
  const onChange = useEffectEvent(options.onChange);
  const onQueue = useEffectEvent(options.onQueue);
  const onAccepted = useEffectEvent(options.onAccepted);
  const onConnection = useEffectEvent(options.onConnection);
  const onFailure = useEffectEvent(options.onFailure);
  useEffect(() => {
    if (!active) return;
    const deltas = new Map<string, string>();
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      if (!deltas.size) return;
      const changes = new Map(deltas);
      deltas.clear();
      setThread((t) =>
        t?.id === threadId
          ? {
              ...t,
              messages: t.messages.map((m) =>
                changes.has(m.id) ? { ...m, text: m.text + changes.get(m.id) } : m,
              ),
            }
          : t,
      );
    };
    const event = (e: Envelope) => {
      if (e.threadId !== threadId || threadRef.current !== threadId) return;
      if (projectId && e.kind === 'item' && (e.data as Message).kind === 'change') onChange();
      if (e.kind === 'text') {
        const d = e.data as { id: string; delta: string };
        deltas.set(d.id, (deltas.get(d.id) ?? '') + d.delta);
        flushTimer ??= setTimeout(flush, streamBatchMs);
        return;
      }
      flush();
      if (e.kind === 'queue') onQueue();
      if (
        e.kind === 'state' &&
        Object.hasOwn(e.data as object, 'pending') &&
        !(e.data as Partial<Thread>).pending
      ) {
        onAccepted();
      }
      setThread((thread) => applyConversationEvent(thread, e));
    };
    const selected = threadId
      ? new ConversationSnapshot(
          threadId,
          (snapshot) => {
            if (threadRef.current !== threadId) return;
            deltas.clear();
            applySnapshot(snapshot);
            onSnapshot(snapshot);
          },
          event,
          (status, error) => {
            snapshotStatus(status, error ? message(error) : '');
          },
        )
      : undefined;
    selectedSnapshot.current = selected;

    const stream = new Feed<{ cursor: { seq: number; epoch: string } }>(
      threadId,
      ({ cursor }) => selected?.prepare(cursor.epoch),
      (event) => {
        if (!onWorkspaceEvent(event)) selected?.receive(event);
      },
      (status) => {
        if (status === 'Connected') void selected?.refresh();
        else selected?.close();
        onConnection(status, 'feed');
      },
      'workspace',
      onFailure,
    );
    webFeed.current = stream;
    const offline = () => stream.offline();
    const focus = () => {
      if (!notifyInBackground && document.visibilityState !== 'visible') stream.suspend();
      else if (!navigator.onLine) offline();
      else void stream.connect();
    };
    focus();
    if (!notifyInBackground) document.addEventListener('visibilitychange', focus);
    const online = () => {
      onConnection('Connecting', 'online');
      if (navigator.onLine && (notifyInBackground || document.visibilityState === 'visible'))
        void stream.reconnect();
      else focus();
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => {
      stream.close();
      webFeed.current = undefined;
      selected?.close();
      selectedSnapshot.current = undefined;
      window.removeEventListener('offline', offline);
      clearTimeout(flushTimer);
      document.removeEventListener('visibilitychange', focus);
      window.removeEventListener('online', online);
    };
  }, [threadId, projectId, retry, active, notifyInBackground, applySnapshot, snapshotStatus]);
}
