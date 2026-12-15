import { previewKind } from '../../shared/document-previews';
import type { Project } from '../../shared/types';

export function workspaceImagePath(url: string | undefined, projectPath: string | undefined) {
  if (!url) return;
  const path = messageFilePath(url)?.replace(/^(?:\.\/)+/, '');
  if (!path) return;
  if (
    previewKind(path) !== 'image' ||
    path.startsWith('//') ||
    /^[a-z][a-z\d+.-]*:/i.test(path) ||
    /[\\\x00-\x1f\x7f]/.test(path)
  )
    return;
  const relative = path.replace(/^\//, '');
  if (relative.split('/').some((part) => part === '' || part === '.' || part === '..')) return;
  return path.startsWith('/') ? path : projectPath && `${projectPath.replace(/\/$/, '')}/${path}`;
}

export interface ProjectFileReference {
  projectId?: string;
  path: string;
}

export const encodeFilePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

// Codex artifact URIs refer to files on the CLI host. Never accept a remote authority.
export function localFileHref(href: string) {
  const local = /^(?:sandbox:|file:(?:\/\/localhost)?)(\/(?!\/)|\/\/\/(?!\/))(.+)$/i.exec(href);
  if (local) return '/' + local[2];
  return href;
}

function messageFilePath(href: string) {
  const pathname = localFileHref(href)
    .split(/[?#]/, 1)[0]!
    .replace(/:\d+(?::\d+)?$/, '');
  try {
    return decodeURIComponent(pathname);
  } catch {
    return;
  }
}

export function resolveMessageFile(
  href: string | undefined,
  projectPath: string | undefined,
  resolveFile: (href: string | undefined) => ProjectFileReference | undefined,
): ProjectFileReference | undefined {
  if (!href) return;
  href = localFileHref(href);
  const absolute = resolveFile(href);
  if (absolute) return absolute;
  if (!projectPath || href.startsWith('/')) return;
  if (/^[a-z][a-z\d+.-]*:/i.test(href) && !/^[^/:]+\.[^/:]+:\d+(?::\d+)?(?:[?#].*)?$/.test(href))
    return;
  const relative = href.replace(/^(?:\.\/)+/, '');
  const path = messageFilePath(relative);
  if (!path) return;
  return resolveFile(encodeFilePath(projectPath.replace(/\/$/, '')) + '/' + relative);
}

export function resolveProjectFile(
  href: string | undefined,
  projects: readonly Project[],
  includeServerPaths = false,
): ProjectFileReference | undefined {
  if (!href?.startsWith('/') || href.startsWith('//')) return;
  const path = messageFilePath(href);
  if (!path || /[\\\x00-\x1f\x7f]/.test(path)) return;
  if (
    path
      .slice(1)
      .split('/')
      .some((part) => part === '' || part === '.' || part === '..')
  )
    return;
  let owner: Project | undefined;
  let prefixLength = 0;
  for (const project of projects) {
    const prefix = project.path.replace(/\/$/, '') + '/';
    if (prefix.length > prefixLength && path.startsWith(prefix) && path.length > prefix.length) {
      owner = project;
      prefixLength = prefix.length;
    }
  }
  if (owner) return { projectId: owner.id, path: path.slice(prefixLength) };
  if (includeServerPaths) return { path };
}
