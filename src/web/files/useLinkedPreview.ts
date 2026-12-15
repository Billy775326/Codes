import { useCallback, useRef, useLayoutEffect, useState } from 'react';
import type { ProjectFileReference } from './links';
import type { useWorkspaceLayout } from '../useWorkspaceLayout';

type Panel = ReturnType<typeof useWorkspaceLayout>['panel'];

export function useLinkedPreview(panel: Panel, setPanel: (panel: Panel) => void) {
  const [linkedFile, setLinkedFile] = useState<ProjectFileReference>();
  const previousPanel = useRef<Panel>(null);
  const trigger = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (panel !== 'files') setLinkedFile(undefined);
    if (!linkedFile) previousPanel.current = panel;
  }, [linkedFile, panel]);

  // Keep this callback stable so the Markdown renderer retains the button that opened the preview.
  const openReadOnlyFile = useCallback(
    (file: ProjectFileReference) => {
      trigger.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setLinkedFile(file);
      setPanel('files');
    },
    [setPanel],
  );
  const clearLinkedFile = useCallback(() => setLinkedFile(undefined), []);
  const closeLinkedFile = useCallback(() => {
    clearLinkedFile();
    setPanel(previousPanel.current);
    const source = trigger.current;
    if (source) requestAnimationFrame(() => source.focus({ preventScroll: true }));
  }, [clearLinkedFile, setPanel]);
  return { linkedFile, openReadOnlyFile, clearLinkedFile, closeLinkedFile };
}
