import { useState, useEffect, useSyncExternalStore } from 'react';
import type { FileBrowserResult } from '../../shared/project-files';
import { ApiError, message, request } from '../api';
import type { FileCacheKind, FilesReadCache } from './files-read-cache';

type ReadResult<T> =
  { url: string; value: T; outsideScope?: boolean } | { url: string; error: string; code?: string };

export type FileCacheScope = { cache: FilesReadCache; projectId: string };
const noSubscription = () => () => {};
const noRevision = () => 0;

export function useFileRead<T>(
  url: string | undefined,
  browserUrl?: string,
  onScopeWarning?: () => void,
  scope?: FileCacheScope,
  kind: FileCacheKind = 'directory',
  readBrowser?: (url: string, signal: AbortSignal, previous?: T) => Promise<FileBrowserResult<T>>,
) {
  const [result, setResult] = useState<{
    value: ReadResult<T>;
    identity: string;
    revision: number;
  }>();
  const [attempt, setAttempt] = useState(0);
  const key = url ?? browserUrl;
  const { cache, projectId } = scope ?? {};
  const revision = useSyncExternalStore(
    cache?.subscribe ?? noSubscription,
    cache?.revision ?? noRevision,
  );
  const identity = JSON.stringify([projectId, kind, url, browserUrl]);
  const cacheKey = cache && key ? identity : undefined;
  useEffect(() => {
    if (!key) return;
    if (cacheKey) cache?.touch(cacheKey);
    const controller = new AbortController();
    const load = async () => {
      if (url) {
        try {
          return { value: await request<T>(url, {}, controller.signal), outsideScope: false };
        } catch (error) {
          if (!browserUrl || !(error instanceof ApiError) || error.code !== 'PATH_DENIED')
            throw error;
        }
      }
      return readBrowser
        ? readBrowser(
            browserUrl!,
            controller.signal,
            cacheKey ? cache?.peek<T>(cacheKey)?.value : undefined,
          )
        : request<FileBrowserResult<T>>(browserUrl!, {}, controller.signal);
    };
    void load().then(
      (value) => {
        if (!controller.signal.aborted && (!cache || cache.revision() === revision)) {
          if (cache && cacheKey && projectId) cache.remember(cacheKey, projectId, kind, value);
          setResult({ value: { url: key, ...value }, identity, revision });
          if (value.outsideScope) onScopeWarning?.();
        }
      },
      (error) => {
        if (!controller.signal.aborted && (!cache || cache.revision() === revision)) {
          if (cacheKey) cache?.forget(cacheKey);
          setResult({
            value: {
              url: key,
              error: message(error),
              code: error instanceof ApiError ? error.code : undefined,
            },
            identity,
            revision,
          });
        }
      },
    );
    return () => controller.abort();
  }, [
    key,
    url,
    browserUrl,
    attempt,
    onScopeWarning,
    cache,
    cacheKey,
    projectId,
    kind,
    revision,
    identity,
    readBrowser,
  ]);
  const current =
    result?.identity === identity && result.revision === revision ? result.value : undefined;
  const cached = !current && cacheKey ? cache?.peek<T>(cacheKey) : undefined;
  return {
    result: current ?? (cached && key ? { url: key, ...cached } : undefined),
    fromCache: !!cached,
    reload() {
      setResult(undefined);
      if (cache && projectId) cache.invalidate(projectId);
      else setAttempt((value) => value + 1);
    },
  };
}
