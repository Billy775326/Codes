import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import ts from 'typescript';
import { it, expect } from 'vitest';

it('keeps source imports acyclic and respects runtime boundaries, including type imports', () => {
  const files = new Set(
    readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((path) =>
      /\.tsx?$/.test(path),
    ),
  );
  const visited = new Set<string>();
  const active = new Set<string>();

  function visit(file: string) {
    if (active.has(file)) throw new Error('Circular import: ' + [...active, file].join(' -> '));
    if (visited.has(file)) return;
    active.add(file);
    const source = readFileSync(join('src', file), 'utf8');
    const layer = file.split(sep)[0];
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.') || fileName.endsWith('.css')) continue;
      const base = join(dirname(file), fileName.replace(/\.[jt]sx?$/, ''));
      const target = ['.ts', '.tsx', '/index.ts', '/index.tsx']
        .map((suffix) => base + suffix)
        .find((path) => files.has(path));
      if (!target) throw new Error('Unresolved source import: ' + file + ' -> ' + fileName);
      const allowed = layer === 'server' ? ['server', 'shared', 'codex'] : [layer, 'shared'];
      expect(allowed, file + ' -> ' + target).toContain(target.split(sep)[0]);
      visit(target);
    }
    active.delete(file);
    visited.add(file);
  }

  for (const file of files) visit(file);
});
