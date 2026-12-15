import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectContext, Summary, Thread, Snapshot } from '../../shared/types';
import { saved } from '../browser-storage';
import { linkedConversation, projectViews } from '../project-navigation';
import { ConversationViewCache } from './conversation-view-cache';
import { ConversationSnapshot } from './conversation-snapshot';
import { historyLimit } from '../history';
import type { Feed } from '../feed';

export function useConversationState(auth: string) {
  const [selection, setSelection] = useState(() => {
    const projectId = saved('codes.project');
    const threadId =
      linkedConversation(location.search) ||
      saved('codes.thread') ||
      (saved('codes.native-navigation')
        ? ''
        : projectViews(saved('codes.project-views'))[projectId]) ||
      '';
    return { projectId, threadId };
  });
  const { projectId, threadId } = selection;
  const [sidebarUpdates, setSidebarUpdates] = useState<Summary[]>([]);
  const [context, setContext] = useState<ProjectContext>();
  const [thread, setThread] = useState<Thread>();
  const conversationViews = useMemo(() => new ConversationViewCache(), []);

  const liveThread = useRef(thread);
  liveThread.current = thread;
  const preview =
    auth === 'ready' && threadId && thread?.id !== threadId
      ? conversationViews.peek(threadId, projectId)
      : undefined;
  const contextProjectId = threadId ? (thread?.id === threadId ? thread.projectId : '') : projectId;
  const contextBase = threadId ? '/threads/' + threadId : '/projects/' + projectId;
  const contextReady = !!contextProjectId && context?.project.id === contextProjectId;
  const directoryBlocked = contextReady && !context.directory.available;

  const selectedSnapshot = useRef<ConversationSnapshot | undefined>(undefined);
  const webFeed = useRef<Feed<{ cursor: { seq: number; epoch: string } }> | undefined>(undefined);
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const [conversationConnection, setConversationConnection] = useState('Connecting');
  const [conversationError, setConversationError] = useState('');
  const threadRef = useRef(threadId);
  threadRef.current = threadId;
  const conversationUpdated = useCallback((value: Summary, updateThread = true) => {
    const {
      id,
      projectId,
      title,
      state,
      updatedAt,
      archived,
      managementPending,
      executionPending,
      forkedFromId,
      queueCount,
      queuePaused,
      queueIssue,
      executionUnknown,
      sidebarActivity,
      expiredQuestion,
    } = value;
    const summary: Summary = {
      id,
      projectId,
      title,
      state,
      updatedAt,
      archived,
      managementPending,
      executionPending,
      forkedFromId,
      queueCount,
      queuePaused,
      queueIssue,
      executionUnknown,
      sidebarActivity,
      expiredQuestion,
    };
    setSidebarUpdates((rows) => [summary, ...rows.filter((row) => row.id !== id)].slice(0, 100));
    if (updateThread)
      setThread((current) => (current?.id === summary.id ? { ...current, ...summary } : current));
  }, []);
  useEffect(() => {
    if (auth !== 'ready') {
      conversationViews.clear();
      setSidebarUpdates([]);
      setContext(undefined);
    }
  }, [auth, conversationViews]);

  const selectConversation = useCallback(
    (id: string, owner: string) => {
      const changed = id !== threadRef.current || owner !== projectRef.current;
      if (changed) {
        conversationViews.refreshRecency(id, owner);
        const leaving = liveThread.current;
        if (
          auth === 'ready' &&
          leaving?.id === threadRef.current &&
          leaving.projectId === projectRef.current
        )
          conversationViews.remember(leaving);
        selectedSnapshot.current?.close();
        setConversationConnection('Connecting');
        setConversationError('');
      }
      setThread((current) =>
        current?.id === id && current.projectId === owner ? current : undefined,
      );
      setSelection({ projectId: owner, threadId: id });
      if (changed) setContext(undefined);
    },
    [auth, conversationViews],
  );

  const applySnapshot = useCallback(
    (snapshot: Snapshot) => {
      if (snapshot.thread.id !== threadRef.current) return;
      if (snapshot.thread.projectId !== projectRef.current)
        setSelection({ projectId: snapshot.thread.projectId, threadId: snapshot.thread.id });
      if (snapshot.context) setContext(snapshot.context);
      setThread({ ...snapshot.thread, messages: snapshot.thread.messages.slice(-historyLimit) });
      conversationUpdated(snapshot.thread, false);
    },
    [conversationUpdated],
  );

  const snapshotStatus = useCallback(
    (status: string, error: string) => {
      if (status === 'Unavailable') conversationViews.forget(threadRef.current);
      setConversationConnection(status);
      setConversationError(error);
    },
    [conversationViews],
  );
  return {
    directoryIssue: directoryBlocked ? context.directory.message : undefined,
    loadingConversation: !!threadId && thread?.id !== threadId,
    projectId,
    threadId,
    thread,
    threadRef,
    projectRef,
    preview,
    sidebarUpdates,
    context,
    contextBase,
    contextProjectId,
    contextReady,
    directoryBlocked,
    conversationConnection,
    conversationError,
    selectedSnapshot,
    webFeed,
    setThread,
    setSelection,
    setContext,
    selectConversation,
    conversationUpdated,
    applySnapshot,
    snapshotStatus,
    setConversationError,
  };
}
