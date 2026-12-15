import { expect, it } from 'vitest';
import { previewKind } from '../src/shared/document-previews';
import { resolveMessageFile, resolveProjectFile, workspaceImagePath } from '../src/web/files/links';

const project = { id: 'test', name: 'workspace', path: '/work area' };
const resolve = (href?: string) => resolveProjectFile(href, [project]);

it.each([
  ['md', 'markdown'],
  ['MARKDOWN', 'markdown'],
  ['htm', 'html'],
  ['HTML', 'html'],
  ['PDF', 'pdf'],
  ['doc', 'word'],
  ['docx', 'word'],
])('uses the same preview classification for .%s links and file reads', (extension, kind) => {
  const path = 'notes/draft 1.' + extension;
  const linked = resolveMessageFile(
    './notes/draft%201.' + extension + ':12:2#part',
    project.path,
    resolve,
  );
  expect(linked).toEqual({ projectId: 'test', path });
  expect(previewKind(linked!.path)).toBe(kind);
});

it('keeps external addresses, malformed paths and traversal out of project link handling', () => {
  for (const href of [
    'https://example.com/a.md',
    '//example.com/b.pdf',
    '%2e%2e/a.doc',
    '%zz.md',
    'notes/%2fsecret.md',
  ])
    expect(resolveMessageFile(href, project.path, resolve)).toBeUndefined();
  expect(workspaceImagePath('images/a%20b.PNG?raw=1', project.path)).toBe(
    '/work area/images/a b.PNG',
  );
  expect(workspaceImagePath('%2e%2e/image.png', project.path)).toBeUndefined();
});
