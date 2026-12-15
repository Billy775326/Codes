import type { Message, Thread } from '../../shared/types';
import {
  isQuestionSummary,
  parseQuestionReplies,
  questionSourceItemId,
} from '../../shared/question-replies';

export function transcriptQuestions(
  thread: Thread | undefined,
  visibleMessages: Message[],
  timelineLatest: boolean,
) {
  const unresolvedQuestions =
    thread?.actions.filter(
      (action) => action.kind === 'questions' && ['pending', 'responding'].includes(action.status),
    ) ?? [];
  const inlineQuestions = new Map(
    thread?.actions
      .filter((action) => action.kind === 'questions')
      .map((action) => [action.id, action]),
  );
  const questionsByItem = new Map(
    [...inlineQuestions.values()]
      .filter((action) => action.async && action.afterMessageId)
      .flatMap((action) =>
        [action.afterMessageId, ...(action.legacyQuestion?.itemIds ?? [])]
          .filter(Boolean)
          .map((id) => [id, action] as const),
      ),
  );
  const pendingFollowUps =
    thread?.steering?.filter(
      (entry) =>
        !entry.questionReply && (entry.state === 'dispatching' || entry.state === 'unknown'),
    ) ?? [];
  const pending = thread?.pending;
  // A native turn owns an accepted prompt even after it leaves the live window.
  // Reviews have no guaranteed native user item to replace their preview.
  const pendingPreview =
    timelineLatest &&
    pending &&
    (pending.kind === 'review' || (!pending.turnId && pending.state !== 'acknowledged')) &&
    !parseQuestionReplies(pending.text ?? '') &&
    !visibleMessages.some((item) => item.clientId === pending.id)
      ? pending
      : undefined;
  const visibleTurnIds = new Set(visibleMessages.map((item) => item.turnId));
  const transcriptMessages = visibleMessages.flatMap((item) => {
    if (!item.answeredQuestions?.length) return [item];
    const standalone = item.answeredQuestions.filter(({ questionItemId, question }) => {
      if (!questionItemId) return true;
      const source = questionSourceItemId(questionItemId);
      const action = questionsByItem.get(source);
      if (!action?.submittedAnswers) return true;
      const answers = action.submittedAnswers;
      // Older reply envelopes used the source item ID and the question text.
      return (
        !Object.hasOwn(
          answers,
          action.legacyQuestion?.questionIds[questionItemId] ?? questionItemId,
        ) &&
        (questionItemId !== source ||
          !action.questions?.some(
            (entry) => entry.question === question && Object.hasOwn(answers, entry.id),
          ))
      );
    });
    if (!standalone.length) return [];
    return standalone.length === item.answeredQuestions.length
      ? [item]
      : [{ ...item, answeredQuestions: standalone }];
  });
  for (const action of [...inlineQuestions.values()].reverse()) {
    // A resolved question belongs to its history page. Open requests must remain reachable.
    if (
      !visibleTurnIds.has(action.turnId) &&
      (!timelineLatest || action.status === 'answered' || action.status === 'expired')
    )
      continue;
    const last = transcriptMessages.findLastIndex((item) => item.turnId === action.turnId);
    const anchor = transcriptMessages.findLastIndex(
      (item) => item.id === action.afterMessageId && item.turnId === action.turnId,
    );
    const legacyAnchor =
      anchor < 0 && action.legacyQuestion
        ? transcriptMessages.findLastIndex(
            (item) =>
              action.legacyQuestion?.itemIds.includes(item.id) && item.turnId === action.turnId,
          )
        : -1;
    const at = anchor >= 0 ? anchor : legacyAnchor >= 0 ? legacyAnchor : last;
    transcriptMessages.splice(at < 0 ? transcriptMessages.length : at + 1, 0, {
      id: action.id,
      kind: 'question',
      turnId: action.turnId,
      text: '',
    });
  }
  const renderedMessages = transcriptMessages.filter(
    (item) =>
      !item.asyncQuestions ||
      questionsByItem.get(item.id)?.turnId !== item.turnId ||
      !isQuestionSummary(item.text, item.asyncQuestions),
  );

  return {
    inlineQuestions,
    unresolvedQuestions,
    renderedMessages,
    pendingPreview,
    pendingFollowUps,
  };
}
