import { useInterfaceLanguage } from '../interface-language';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFileRead, type FileCacheScope } from './useFileRead';
import {
  previewKind,
  type DocumentPreview,
  type DocumentPreviewRead,
  type FileSample,
} from '../../shared/document-previews';
import {
  hasHiddenPathSegment,
  type FileBrowserResult,
  type FileEntry,
  type FileLocation,
  type ProjectFilePage,
  type ProjectFileReferenceAttachment,
} from '../../shared/project-files';
import { limits, type FileContent } from '../../shared/types';
import { ApiError, message, readHtmlPreview, request } from '../api';
import { fileBrowserUrl, projectFileUrl } from './file-browser';
import { ProjectFileControls } from './ProjectFileControls';
import { BrowserImagePreview, HtmlPreview } from '../ContentPreview';
import { Icon, IconButton } from '../primitives';
import type { ProjectFileReference } from './links';
import type { FilesReadCache } from './files-read-cache';
import '../files-panel.css';

function ReadError({ error, retry }: { error: string; retry: () => void }) {
  const { t } = useInterfaceLanguage();
  return (
    <div className="file-state" role="alert">
      <span>{t(error)}</span>
      <button onClick={retry}>{t('Retry')}</button>
    </div>
  );
}

const linesPerPage = 200;

interface AttachmentControls {
  onAttach: (file: FileContent, from: number, to: number) => void;
  attachmentBlocked: boolean;
}

function TextPreview({ file, attachment }: { file: FileContent; attachment?: AttachmentControls }) {
  const { t } = useInterfaceLanguage();
  const [page, setPage] = useState(0);
  const [range, setRange] = useState<[number, number]>();
  const [choosingRange, setChoosingRange] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const lines = useMemo(() => file.text.split('\n'), [file.text]);
  const offset = page * linesPerPage;
  const visible = lines.slice(offset, offset + linesPerPage);
  const first = Number(start);
  const last = Number(end);
  const validRange =
    Number.isInteger(first) &&
    Number.isInteger(last) &&
    first >= 1 &&
    first <= last &&
    last <= file.lines;
  const selected = choosingRange ? (validRange ? [first, last] : undefined) : range;
  const from = selected ? Math.min(...selected) : 0;
  const to = selected ? Math.max(...selected) : 0;
  const scroller = useRef<HTMLDivElement>(null);
  const changePage = (next: number) => {
    setPage(next);
    scroller.current?.scrollTo(0, 0);
  };
  return (
    <>
      <div className="file-preview-scroll" ref={scroller}>
        {previewKind(file.path) === 'html' && <HtmlPreview html={file.text} initiallyOpen />}
        <div
          className="file-lines"
          role="group"
          aria-label={t('File lines')}
          aria-description={attachment ? t('Shift+click selects a range.') : undefined}
        >
          {visible.map((line, index) => {
            const number = offset + index + 1;
            const content = (
              <>
                <span>{number}</span>
                <code>{line || ' '}</code>
              </>
            );
            return attachment ? (
              <button
                key={number}
                aria-pressed={number >= from && number <= to}
                onClick={(event) => {
                  setChoosingRange(false);
                  setRange(event.shiftKey && range ? [range[0], number] : [number, number]);
                }}
              >
                {content}
              </button>
            ) : (
              <div key={number}>{content}</div>
            );
          })}
        </div>
      </div>
      {lines.length > linesPerPage && (
        <div className="file-pages">
          <button
            className="icon-button"
            aria-label={t('Previous lines')}
            data-tooltip=""
            disabled={page === 0}
            onClick={() => changePage(page - 1)}
          >
            <Icon name="chevron" size={14} />
          </button>
          <span role="status">
            {t('{start}–{end} of {total}', {
              start: offset + 1,
              end: offset + visible.length,
              total: lines.length,
            })}
          </span>
          <button
            className="icon-button"
            aria-label={t('Next lines')}
            data-tooltip=""
            disabled={offset + visible.length >= lines.length}
            onClick={() => changePage(page + 1)}
          >
            <Icon name="chevron" size={14} />
          </button>
        </div>
      )}
      {attachment && (
        <div className="selection-toolbar">
          {choosingRange && (
            <div className="file-range" role="group" aria-label={t('Line range')}>
              <label>
                {t('Start line')}
                <input
                  type="number"
                  min={1}
                  max={file.lines}
                  value={start}
                  inputMode="numeric"
                  onChange={(event) => setStart(event.target.value)}
                />
              </label>
              <label>
                {t('End line')}
                <input
                  type="number"
                  min={1}
                  max={file.lines}
                  value={end}
                  inputMode="numeric"
                  onChange={(event) => setEnd(event.target.value)}
                />
              </label>
              {start && end && !validRange && (
                <span role="status">
                  {t('Choose a range within the file, with the start before or equal to the end.')}
                </span>
              )}
            </div>
          )}
          <div className="selection-actions" role="group" aria-label={t('Attach file context')}>
            <button
              aria-expanded={choosingRange}
              onClick={() => {
                if (choosingRange) setRange(selected ? [from, to] : undefined);
                else {
                  setStart(from ? String(from) : '');
                  setEnd(to ? String(to) : '');
                }
                setChoosingRange(!choosingRange);
              }}
            >
              {t(choosingRange ? 'Hide range fields' : 'Select range')}
            </button>
            <button
              onClick={() => attachment.onAttach(file, 1, file.lines)}
              disabled={attachment.attachmentBlocked}
            >
              {t('Attach file')}
            </button>
            <button
              className="primary"
              onClick={() => attachment.onAttach(file, from, to)}
              disabled={attachment.attachmentBlocked || !selected}
            >
              {selected
                ? t('Attach lines {start}–{end}', { start: from, end: to })
                : t('Attach lines')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function LargeHtmlPreview({ url }: { url: string }) {
  const { t } = useInterfaceLanguage();
  const { result, reload } = useFileRead<string>(
    undefined,
    url,
    undefined,
    undefined,
    'preview',
    readHtmlPreview,
  );
  if (!result)
    return (
      <p className="file-state" role="status">
        {t('Loading file…')}
      </p>
    );
  if ('error' in result) return <ReadError error={result.error} retry={reload} />;
  return <HtmlPreview html={result.value} initiallyOpen />;
}

function SamplePreview({ path, showHidden, projectId, onScopeWarning }: FileContentsProps) {
  const { t } = useInterfaceLanguage();
  const { result, reload } = useFileRead<FileSample>(
    undefined,
    fileBrowserUrl('sample', path, showHidden, projectId),
    onScopeWarning,
  );
  if (!result)
    return (
      <p role="status" className="file-state">
        {t('Loading file…')}
      </p>
    );
  if ('error' in result) return <ReadError error={result.error} retry={reload} />;
  const sample = result.value;
  return (
    <div className="file-preview-scroll file-sample">
      {sample.kind === 'text' &&
        previewKind(path) === 'html' &&
        (sample.size <= limits.htmlPreview ? (
          <LargeHtmlPreview url={fileBrowserUrl('download', path, showHidden, projectId)} />
        ) : (
          <p role="status" className="file-state">
            {t('This HTML is too large to preview.')}
          </p>
        ))}
      <div className="file-state">
        {sample.kind === 'archive'
          ? t('Archive contents')
          : sample.kind === 'binary'
            ? t('Binary preview')
            : t('Text preview')}
        <span>{t('{size} bytes', { size: sample.size.toLocaleString() })}</span>
      </div>
      {sample.kind === 'archive' ? (
        <>
          <ul aria-label={t('Archive contents')}>
            {sample.entries.map((entry, index) => (
              <li key={index}>{entry}</li>
            ))}
          </ul>
          {!sample.total && <p>{t('Empty archive')}</p>}
          {sample.total > sample.entries.length && <p>{t('Preview truncated.')}</p>}
        </>
      ) : (
        <>
          <pre>{sample.sample}</pre>
          {sample.truncated && <p>{t('Preview truncated.')}</p>}
        </>
      )}
    </div>
  );
}

function FileTextContents({
  apiBase,
  projectId,
  path,
  showHidden,
  onScopeWarning,
  attachment,
  cacheScope,
}: FileContentsProps) {
  const { t } = useInterfaceLanguage();
  const { result, reload, fromCache } = useFileRead<FileContent>(
    apiBase && !path.startsWith('/') ? fileReadUrl(apiBase, 'file', path, showHidden) : undefined,
    fileBrowserUrl('file', path, showHidden, projectId),
    onScopeWarning,
    cacheScope,
    'preview',
  );
  if (!result)
    return (
      <p className="file-state" role="status">
        {t('Loading file…')}
      </p>
    );
  if ('error' in result) {
    if (result.code === 'BINARY_FILE' || result.code === 'FILE_LIMIT')
      return <SamplePreview {...{ path, projectId, showHidden, onScopeWarning }} />;
    return <ReadError error={result.error} retry={reload} />;
  }
  return (
    <TextPreview
      file={result.value}
      attachment={
        result.outsideScope || !attachment
          ? undefined
          : fromCache
            ? { ...attachment, attachmentBlocked: true }
            : attachment
      }
    />
  );
}

interface FileContentsProps {
  apiBase?: string;
  projectId?: string;
  path: string;
  showHidden: boolean;
  onScopeWarning: () => void;
  attachment?: AttachmentControls;
  cacheScope?: FileCacheScope;
}

async function readDocument(url: string, signal: AbortSignal, previous?: DocumentPreview) {
  const known = previous?.format === 'word' ? previous.version : undefined;
  const response = await request<FileBrowserResult<DocumentPreviewRead>>(
    known ? url + '&version=' + encodeURIComponent(known) : url,
    {},
    signal,
  );
  if (response.value.format !== 'unchanged') return { ...response, value: response.value };
  if (!previous || response.outsideScope || !known || known !== response.value.version)
    throw new ApiError('The requested preview version could not be verified.', 'INVALID_RESPONSE');
  return { value: previous, outsideScope: false };
}

function DocumentContents({
  projectId,
  path,
  showHidden,
  onScopeWarning,
  cacheScope,
}: FileContentsProps) {
  const { t } = useInterfaceLanguage();
  const { result, reload } = useFileRead<DocumentPreview>(
    undefined,
    fileBrowserUrl('document', path, showHidden, projectId),
    onScopeWarning,
    previewKind(path) === 'word' ? cacheScope : undefined,
    'preview',
    readDocument,
  );
  if (!result)
    return (
      <p className="file-state" role="status">
        {t('Loading file…')}
      </p>
    );
  if ('error' in result) return <ReadError error={result.error} retry={reload} />;
  if (result.value.format === 'pdf') {
    const src = '/api' + fileBrowserUrl('pdf', path, showHidden, projectId);
    return (
      <div className="file-pdf-preview">
        <iframe src={src} title={t('PDF preview')} />
        <a href={src} target="_blank" rel="noopener noreferrer">
          {t('Open PDF')}
        </a>
      </div>
    );
  }
  return (
    <article className="file-preview-scroll word-preview" aria-label={t('Word document preview')}>
      {result.value.text || <p>{t('This document contains no previewable text.')}</p>}
      {result.value.truncated && <p role="status">{t('Preview truncated.')}</p>}
    </article>
  );
}

function FileContents(props: FileContentsProps) {
  const kind = previewKind(props.path);
  if (kind === 'archive') return <SamplePreview {...props} />;
  if (kind === 'image')
    return (
      <div className="file-preview-scroll file-image">
        <BrowserImagePreview {...props} label={props.path.split('/').at(-1)} />
      </div>
    );
  if (kind === 'word' || kind === 'pdf') return <DocumentContents {...props} />;
  return <FileTextContents {...props} />;
}

export function LinkedFilePreview({
  file,
  fileCache,
  showHidden,
  onScopeWarning,
  close,
}: {
  file: ProjectFileReference;
  fileCache: FilesReadCache;
  showHidden: boolean;
  onScopeWarning: () => void;
  close: () => void;
}) {
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLInputElement ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      )
        return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [close]);
  return (
    <FilePreview
      cacheScope={file.projectId ? { cache: fileCache, projectId: file.projectId } : undefined}
      apiBase={file.projectId ? '/projects/' + file.projectId : undefined}
      projectId={file.projectId}
      onScopeWarning={onScopeWarning}
      path={file.path}
      showHidden={showHidden}
      narrow={false}
      close={close}
    />
  );
}

function FilePreview({
  apiBase,
  projectId,
  path,
  narrow,
  showHidden,
  cacheScope,
  onScopeWarning,
  close,
  onReference,
  attachment,
}: {
  attachment?: AttachmentControls;
  apiBase?: string;
  projectId?: string;
  path: string;
  narrow: boolean;
  showHidden: boolean;
  onScopeWarning: () => void;
  close: () => void;
  onReference?: () => void;
  cacheScope?: FileCacheScope;
}) {
  const { t } = useInterfaceLanguage();
  const image = previewKind(path) === 'image';
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (narrow) back.current?.focus();
  }, [narrow]);
  return (
    <section className="file-preview" aria-label={t('File preview')}>
      <div className="file-title">
        {narrow && (
          <button
            ref={back}
            className="file-preview-back"
            aria-label={t('Back to files')}
            onClick={close}
          >
            <Icon name="chevron" size={16} />
            {t('Back to files')}
          </button>
        )}
        <Icon name={image ? 'image' : 'file'} size={15} />
        <span className="file-name" title={path}>
          {path.split('/').at(-1)}
        </span>
        <span className="file-read-only">{t('READ ONLY')}</span>
        <a
          className="icon-button"
          aria-label={t('Download')}
          title={t('Download')}
          download={path.split('/').at(-1)}
          href={'/api' + fileBrowserUrl('download', path, showHidden, projectId)}
        >
          <Icon name="download" size={15} />
        </a>
        {!narrow && (
          <button
            className="icon-button"
            aria-label={t('Close file preview')}
            data-tooltip=""
            onClick={close}
          >
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      <FileContents
        cacheScope={cacheScope}
        apiBase={apiBase}
        projectId={projectId}
        onScopeWarning={onScopeWarning}
        path={path}
        showHidden={showHidden}
        attachment={attachment}
      />
      {onReference && attachment && (
        <div className="file-reference-actions">
          <button type="button" onClick={onReference} disabled={attachment.attachmentBlocked}>
            <Icon name="link" size={14} />
            {t('Reference in conversation')}
          </button>
        </div>
      )}
    </section>
  );
}

interface Props extends AttachmentControls {
  fileCache: FilesReadCache;
  apiBase?: string;
  directoryIssue?: string;
  projectId: string;
  projectName: string;
  projectArchived?: boolean;
  onAttachReference: (reference: ProjectFileReferenceAttachment) => void;
  directory: string;
  filePath?: string;
  narrow: boolean;
  showHidden: boolean;
  onShowHiddenChange: (show: boolean) => void;
  onDirectory: (path: string) => void;
  onFile: (path?: string) => void;
  onScopeWarning: () => void;
}

function fileReadUrl(
  apiBase: string,
  endpoint: 'file' | 'files',
  path: string,
  showHidden: boolean,
) {
  return `${apiBase}/${endpoint}?path=${encodeURIComponent(path)}${showHidden ? '&showHidden=true' : ''}`;
}

export const FilesPanel = memo(function FilesPanel({
  fileCache,
  apiBase,
  directoryIssue,
  projectId,
  projectName,
  projectArchived,
  onAttachReference,
  directory,
  filePath,
  narrow,
  showHidden,
  onShowHiddenChange,
  onDirectory,
  onFile,
  onScopeWarning,
  ...attachment
}: Props) {
  const { t } = useInterfaceLanguage();
  const absolute = directory.startsWith('/');
  const scopeProject = projectId || undefined;
  const cacheScope = apiBase && projectId ? { cache: fileCache, projectId } : undefined;
  useEffect(() => {
    if (!apiBase || !projectId) return;
    let last = Date.now();
    const refresh = () => {
      if (Date.now() - last < 15_000) return;
      last = Date.now();
      fileCache.invalidate(projectId);
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [apiBase, projectId, fileCache]);
  const managementUrl =
    apiBase && projectId && !absolute
      ? projectFileUrl(projectId, directory, showHidden)
      : undefined;
  const managed = useFileRead<ProjectFilePage>(managementUrl, undefined, undefined, cacheScope);
  const fallback =
    !managementUrl ||
    (managed.result &&
      'error' in managed.result &&
      managed.result.code === 'FILE_MANAGEMENT_SCOPE');
  const ordinary = useFileRead<FileEntry[]>(
    fallback && apiBase && !absolute && !showHidden
      ? fileReadUrl(apiBase, 'files', directory, false)
      : undefined,
    fallback && (apiBase || absolute)
      ? fileBrowserUrl('directory', directory, showHidden, scopeProject)
      : undefined,
    onScopeWarning,
    absolute ? undefined : cacheScope,
  );
  const firstPage = managed.result && 'value' in managed.result ? managed.result.value : undefined;
  const [pages, setPages] = useState<{
    first: ProjectFilePage;
    rows: FileEntry[];
    next?: ProjectFilePage['next'];
  }>();
  const loaded = pages?.first === firstPage ? pages : undefined;
  const next = managed.fromCache ? undefined : loaded ? loaded.next : firstPage?.next;
  const pageRequest = useRef<AbortController | null>(null);
  const referenceRequest = useRef<AbortController | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [operationError, setOperationError] = useState('');
  const [rowMenu, setRowMenu] = useState('');
  useEffect(() => {
    setOperationError('');
    setLoadingMore(false);
    setRowMenu('');
    return () => {
      pageRequest.current?.abort();
      pageRequest.current = null;
      referenceRequest.current?.abort();
      referenceRequest.current = null;
    };
  }, [managementUrl]);
  const result = fallback
    ? ordinary.result
    : managed.result &&
      ('error' in managed.result
        ? managed.result
        : { ...managed.result, value: loaded?.rows ?? managed.result.value.entries });
  const reload = () => {
    setOperationError('');
    pageRequest.current?.abort();
    pageRequest.current = null;
    setLoadingMore(false);
    if (fallback) ordinary.reload();
    else managed.reload();
  };
  const loadMore = async () => {
    if (!firstPage || !next || pageRequest.current) return;
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingMore(true);
    setOperationError('');
    try {
      const page = await request<ProjectFilePage>(
        projectFileUrl(projectId, directory, showHidden, '', {
          offset: String(next.offset),
          revision: next.revision,
        }),
        {},
        controller.signal,
      );
      if (!controller.signal.aborted)
        setPages({
          first: firstPage,
          rows: [...(loaded?.rows ?? firstPage.entries), ...page.entries],
          next: page.next,
        });
    } catch (error) {
      if (!controller.signal.aborted) setOperationError(message(error));
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  };
  const reference = async (path: string) => {
    if (referenceRequest.current || attachment.attachmentBlocked) return;
    const controller = new AbortController();
    referenceRequest.current = controller;
    setOperationError('');
    try {
      const result = await request<ProjectFileReferenceAttachment>(
        projectFileUrl(projectId, path, showHidden, 'reference'),
        {},
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setRowMenu('');
        onAttachReference(result);
      }
    } catch (error) {
      if (!controller.signal.aborted) setOperationError(message(error));
    } finally {
      if (referenceRequest.current === controller) referenceRequest.current = null;
    }
  };
  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      setRowMenu('');
    } catch {
      setOperationError('Clipboard unavailable.');
    }
  };
  const preview = apiBase || filePath?.startsWith('/') ? filePath : undefined;
  const location = useRef<HTMLSpanElement>(null);
  const pathButton = useRef<HTMLButtonElement>(null);
  const selectedEntry = useRef<HTMLButtonElement>(null);
  const parts = directory.split('/').filter(Boolean);
  const at = (index: number) => (absolute ? '/' : '') + parts.slice(0, index).join('/');
  const breadcrumbs = [absolute ? t('Server') : projectName, ...parts];
  const [pathInput, setPathInput] = useState<string>();
  const [pathError, setPathError] = useState('');
  const opening = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => opening.current?.abort(), [apiBase]);
  const cancelOpening = () => {
    opening.current?.abort();
    opening.current = undefined;
  };
  const hidePathInput = () => {
    cancelOpening();
    setPathError('');
    setPathInput(undefined);
  };
  const openLocation = async (path: string) => {
    if (!path || opening.current) return;
    const controller = new AbortController();
    opening.current = controller;
    setPathError('');
    try {
      const { value } = await request<FileBrowserResult<FileLocation>>(
        fileBrowserUrl('location', path, showHidden, scopeProject),
        {},
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPathInput(undefined);
      if (value.directory) navigate(value.path);
      else {
        onDirectory(value.path.slice(0, value.path.lastIndexOf('/')) || '/');
        onFile(value.path);
      }
    } catch (error) {
      if (!controller.signal.aborted) setPathError(message(error));
    } finally {
      if (opening.current === controller) opening.current = undefined;
    }
  };
  const navigate = (path: string) => {
    cancelOpening();
    setPathError('');
    onDirectory(path);
    requestAnimationFrame(() => location.current?.focus());
  };
  const closePreview = () => {
    const entry = selectedEntry.current;
    onFile();
    requestAnimationFrame(() => (entry?.isConnected ? entry : location.current)?.focus());
  };
  const toggleHidden = () => {
    if (showHidden) {
      const firstHidden = parts.findIndex(hasHiddenPathSegment);
      if (firstHidden >= 0) onDirectory(at(firstHidden));
      else if (preview && hasHiddenPathSegment(preview)) onFile();
    }
    onShowHiddenChange(!showHidden);
  };
  const toolbar = (add?: ReactNode) => (
    <div className="file-location">
      <nav className="file-breadcrumb" aria-label={t('File location')}>
        {breadcrumbs.map((part, index) => {
          const path = at(index);
          const current = index === breadcrumbs.length - 1;
          return (
            <span key={path}>
              {index > 0 && <Icon name="chevron" size={11} />}
              {current ? (
                <span ref={location} tabIndex={-1} aria-current="location" title={path || part}>
                  {part}
                </span>
              ) : (
                <button title={path || part} onClick={() => navigate(path)}>
                  {part}
                </button>
              )}
            </span>
          );
        })}
      </nav>
      <IconButton
        ref={pathButton}
        icon="open-file"
        label={t('Open server path')}
        aria-expanded={pathInput !== undefined}
        aria-controls={pathInput !== undefined ? 'server-file-path' : undefined}
        onClick={() => {
          if (pathInput !== undefined) hidePathInput();
          else {
            setPathError('');
            setPathInput(directory);
          }
        }}
      />
      <IconButton
        icon={showHidden ? 'eye' : 'hidden'}
        label={t('Show hidden files')}
        className={showHidden ? 'selected' : undefined}
        aria-pressed={showHidden}
        disabled={!apiBase && !absolute}
        onClick={toggleHidden}
      />
      <button
        className="icon-button"
        aria-label={t('Refresh file list')}
        data-tooltip=""
        onClick={reload}
        disabled={!result}
      >
        <Icon name="refresh" size={15} />
      </button>
      {add}
    </div>
  );
  return (
    <div className={'files-panel' + (preview ? ' has-file-preview' : '')}>
      <section
        className="file-directory"
        aria-label={t('Project files')}
        hidden={narrow && !!preview}
      >
        {managementUrl && !fallback && !projectArchived ? (
          <ProjectFileControls
            key={managementUrl}
            projectId={projectId}
            directory={directory}
            showHidden={showHidden}
            refresh={reload}
            toolbar={toolbar}
          />
        ) : (
          toolbar()
        )}
        {pathInput !== undefined && (
          <form
            id="server-file-path"
            className="open-file-path"
            onSubmit={(event) => {
              event.preventDefault();
              void openLocation(pathInput.trim());
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              hidePathInput();
              pathButton.current?.focus();
            }}
          >
            <input
              autoFocus
              aria-label={t('Server file or directory path')}
              placeholder="/"
              maxLength={4096}
              value={pathInput}
              onChange={(event) => {
                cancelOpening();
                setPathError('');
                setPathInput(event.target.value);
              }}
            />
            <IconButton
              icon="check"
              type="submit"
              label={t('Open path')}
              disabled={!pathInput.trim()}
            />
          </form>
        )}
        {pathError && (
          <p className="file-state" role="alert">
            {t(pathError)}
          </p>
        )}
        <div className="file-list" key={directory}>
          {directoryIssue && !absolute ? (
            <p className="file-state" role="status">
              {t(directoryIssue)}
            </p>
          ) : !result ? (
            <p className="file-state" role="status">
              {apiBase || absolute ? t('Loading files…') : t('Loading project…')}
            </p>
          ) : 'error' in result ? (
            <ReadError error={result.error} retry={reload} />
          ) : result.value.length ? (
            result.value.map((entry) => (
              <div key={entry.path} className="file-entry-group">
                <div className="file-entry-row">
                  <button
                    className="file-entry"
                    ref={preview === entry.path ? selectedEntry : undefined}
                    aria-current={preview === entry.path ? 'true' : undefined}
                    onClick={() => {
                      if (entry.symbolicLink) void openLocation(entry.path);
                      else if (entry.directory) navigate(entry.path);
                      else {
                        cancelOpening();
                        setPathError('');
                        onFile(entry.path);
                      }
                    }}
                  >
                    <Icon
                      name={
                        entry.directory
                          ? 'folder'
                          : previewKind(entry.path) === 'image'
                            ? 'image'
                            : 'file'
                      }
                      size={16}
                    />
                    <span className="file-name" data-tooltip-overflow="">
                      {entry.name}
                    </span>
                    {entry.directory && <Icon name="chevron" size={12} />}
                  </button>
                  {firstPage && !entry.symbolicLink && (
                    <IconButton
                      icon="more"
                      label={t('Actions for {name}', { name: entry.name })}
                      aria-expanded={rowMenu === entry.path}
                      onClick={() => setRowMenu(rowMenu === entry.path ? '' : entry.path)}
                    />
                  )}
                </div>
                {firstPage && rowMenu === entry.path && (
                  <div className="file-row-actions" role="group" aria-label={t('File actions')}>
                    {!entry.directory && (
                      <>
                        <button
                          type="button"
                          disabled={attachment.attachmentBlocked}
                          onClick={() => void reference(entry.path)}
                        >
                          {t('Reference in conversation')}
                        </button>
                        <a
                          href={
                            '/api' + projectFileUrl(projectId, entry.path, showHidden, 'download')
                          }
                          download={entry.name}
                        >
                          {t('Download')}
                        </a>
                      </>
                    )}
                    <button type="button" onClick={() => void copyPath(entry.path)}>
                      {t('Copy path')}
                    </button>
                  </div>
                )}
              </div>
            ))
          ) : (
            <p className="file-state" role="status">
              {t('No visible files.')}
            </p>
          )}
          {next && (
            <button
              type="button"
              className="file-load-more"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {t(loadingMore ? 'Loading files…' : 'Load more files')}
            </button>
          )}
        </div>
      </section>
      {operationError && (
        <p role="alert" className="file-state">
          {t(operationError)}
        </p>
      )}
      {preview && (
        <FilePreview
          key={preview}
          apiBase={apiBase}
          cacheScope={preview.startsWith('/') ? undefined : cacheScope}
          projectId={scopeProject}
          onScopeWarning={onScopeWarning}
          path={preview}
          narrow={narrow}
          showHidden={showHidden}
          close={closePreview}
          onReference={
            firstPage && !preview.startsWith('/') ? () => void reference(preview) : undefined
          }
          attachment={attachment}
        />
      )}
    </div>
  );
});
