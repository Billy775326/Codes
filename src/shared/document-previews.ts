import { previewImageType } from './images.js';
export function documentPreviewFormat(path: string) {
  if (/\.docx?$/i.test(path)) return 'word';
  if (/\.pdf$/i.test(path)) return 'pdf';
  return undefined;
}

export function previewKind(path: string) {
  if (previewImageType(path)) return 'image';
  if (/\.(?:zip|jar|epub|xlsx|pptx|ods|odp|odt)$/i.test(path)) return 'archive';
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.(?:md|markdown)$/i.test(path)) return 'markdown';
  return documentPreviewFormat(path) ?? 'text';
}

export type DocumentPreview =
  { format: 'word'; text: string; truncated: boolean; version?: string } | { format: 'pdf' };
export type DocumentPreviewRead = DocumentPreview | { format: 'unchanged'; version: string };

export type FileSample = { size: number } & (
  | { kind: 'archive'; entries: string[]; total: number }
  | { kind: 'text' | 'binary'; sample: string; truncated: boolean }
);
