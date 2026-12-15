import { projectImageType } from './images.js';
export function documentPreviewFormat(path: string) {
  if (/\.docx?$/i.test(path)) return 'word';
  if (/\.pdf$/i.test(path)) return 'pdf';
  return undefined;
}

export function previewKind(path: string) {
  if (projectImageType(path)) return 'image';
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.(?:md|markdown)$/i.test(path)) return 'markdown';
  return documentPreviewFormat(path) ?? 'text';
}

export type DocumentPreview =
  { format: 'word'; text: string; truncated: boolean; version?: string } | { format: 'pdf' };
export type DocumentPreviewRead = DocumentPreview | { format: 'unchanged'; version: string };
