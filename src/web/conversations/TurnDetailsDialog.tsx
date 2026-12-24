import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TurnDetails } from '../../shared/types';
import { message, request } from '../api';
import { useInterfaceLanguage } from '../interface-language';
import { InteractionDialog } from '../InteractionDialog';
import { MessageMarkdown } from '../ContentPreview';
import { Icon } from '../primitives';
import type { ProjectFileReference } from '../files/links';
import './turn-details.css';

export function TurnDetailsDialog({
  threadId,
  turnId,
  source,
  projectPath,
  resolveFile,
  onOpenFile,
  onOpenImage,
  close,
}: {
  threadId: string;
  turnId: string;
  source: string;
  projectPath?: string;
  resolveFile: (href: string | undefined) => ProjectFileReference | undefined;
  onOpenFile: (file: ProjectFileReference) => void;
  onOpenImage: (path: string) => void;
  close: () => void;
}) {
  const { t } = useInterfaceLanguage();
  const [pages, setPages] = useState<string[]>(['']);
  const [result, setResult] = useState<TurnDetails>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const page = pages.at(-1)!;
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    const params = new URLSearchParams({ turn: turnId, source, page });
    void request<TurnDetails>(
      '/threads/' + encodeURIComponent(threadId) + '/history-details?' + params,
      {},
      controller.signal,
    ).then(
      (value) => {
        if (!controller.signal.aborted) setResult(value);
      },
      (reason) => {
        if (!controller.signal.aborted) setError(message(reason));
      },
    );
    return () => controller.abort();
  }, [page, threadId, turnId, source, retry]);
  function open(file: ProjectFileReference) {
    close();
    onOpenFile(file);
  }
  return createPortal(
    <InteractionDialog
      title={t('Turn details')}
      close={close}
      closeOnBackdrop
      className="turn-details"
    >
      <div className="turn-records" key={page} tabIndex={0}>
        {error ? (
          <div role="alert">
            {t(error)} <button onClick={() => setRetry((x) => x + 1)}>{t('Retry')}</button>
          </div>
        ) : !result ? (
          <p role="status">{t('Loading turn details…')}</p>
        ) : !result.entries.length ? (
          <p role="status">{t('No displayable events in this turn.')}</p>
        ) : (
          result.entries.map((entry, i) => {
            if (entry.kind === 'omitted')
              return (
                <p role="note" key={i}>
                  {t('Event preview unavailable.')}
                </p>
              );
            if (entry.kind === 'image') {
              const path = entry.path;
              return path ? (
                <button className="turn-image" title={path} key={i} onClick={() => open({ path })}>
                  <Icon name="image" size={16} />
                  <span>{path.split('/').at(-1)}</span>
                </button>
              ) : (
                <p key={i}>{t('No saved image path.')}</p>
              );
            }
            if (entry.kind === 'command')
              return (
                <details key={i}>
                  <summary>{t('Command output')}</summary>
                  <pre>{entry.text}</pre>
                  {entry.truncated && <small>{t('Preview truncated.')}</small>}
                </details>
              );
            return (
              <section key={i}>
                <strong>{entry.kind === 'user' ? t('You') : 'Codex'}</strong>
                <div className="prose">
                  <MessageMarkdown
                    text={entry.text}
                    assistant={entry.kind === 'assistant'}
                    projectPath={projectPath}
                    resolveFile={resolveFile}
                    onOpenFile={open}
                    onOpenImage={(path) => {
                      close();
                      onOpenImage(path);
                    }}
                  />
                </div>
                {entry.truncated && <small>{t('Preview truncated.')}</small>}
              </section>
            );
          })
        )}
      </div>
      {(result?.next || pages.length > 1) && (
        <div className="turn-record-controls">
          <button disabled={pages.length === 1} onClick={() => setPages((p) => p.slice(0, -1))}>
            {t('Previous page')}
          </button>
          <span>{pages.length}</span>
          <button
            disabled={!result?.next}
            onClick={() => {
              const next = result?.next;
              if (next) setPages((p) => [...p, next]);
            }}
          >
            {t('Next page')}
          </button>
        </div>
      )}
    </InteractionDialog>,
    document.body,
  );
}
