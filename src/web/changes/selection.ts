import type { Thread, Message, FileChange } from '../../shared/types';

export function changesForTurn(
  thread: Thread | undefined,
  reviewMessages: Message[],
  diffTurn: string | undefined,
) {
  const lastTurn = thread?.turnId;
  const changeTurns = new Set(
    reviewMessages
      .filter((item) => item.kind === 'change' && item.files?.length)
      .map((item) => item.turnId),
  );
  const earlierChangeTurns = [...changeTurns].filter((id) => id !== lastTurn).reverse();
  const lastTurnHasChanges = !!thread?.diff || (!!lastTurn && changeTurns.has(lastTurn));
  const defaultDiffScope = lastTurnHasChanges ? '' : (earlierChangeTurns[0] ?? '');
  const selectedDiffScope =
    diffTurn === '' || (diffTurn && earlierChangeTurns.includes(diffTurn))
      ? diffTurn
      : defaultDiffScope;
  const selectedDiffTurn = selectedDiffScope || lastTurn;
  const changeFiles = new Map<string, FileChange>();
  for (const message of reviewMessages)
    if (message.kind === 'change' && message.turnId === selectedDiffTurn)
      for (const file of message.files ?? [])
        changeFiles.set(message.id + ':' + (file.movePath ?? file.path), file);
  const diffPatch = selectedDiffTurn === thread?.turnId ? thread?.diff : undefined;
  const changeTruncated = reviewMessages.some(
    (item) => item.kind === 'change' && item.turnId === selectedDiffTurn && item.truncated,
  );

  return {
    earlierChangeTurns,
    lastTurnHasChanges,
    selectedDiffScope,
    selectedDiffTurn,
    changeFiles,
    diffPatch,
    changeTruncated,
  };
}
