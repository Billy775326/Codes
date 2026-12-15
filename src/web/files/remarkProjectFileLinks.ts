import type { Parent, Root } from 'mdast';
import { workspaceImagePath, type ProjectFileReference } from './links';

/** Convert plain project-file anchors while keeping arbitrary HTML escaped. */
export function remarkProjectFileLinks({
  projectPath,
  resolveFile,
}: {
  projectPath?: string;
  resolveFile: (href: string | undefined) => ProjectFileReference | undefined;
}) {
  return (tree: Root) => {
    const rewrite = ({ children }: Parent) => {
      for (let index = 0; index < children.length; index++) {
        const node = children[index]!;
        if ('children' in node) rewrite(node);
        if (node.type !== 'html') continue;
        const label = children[index + 1];
        const end = children[index + 2];
        if (label?.type !== 'text' || end?.type !== 'html' || !/^<\/a\s*>$/i.test(end.value))
          continue;
        const match = /^<a\s+href\s*=\s*(?:"([^"]+)"|'([^']+)')\s*>$/i.exec(node.value);
        const href = match?.[1] ?? match?.[2];
        if (href && (resolveFile(href) || workspaceImagePath(href, projectPath))) {
          children.splice(index, 3, { type: 'link', url: href, children: [label] });
        }
      }
    };
    rewrite(tree);
  };
}
