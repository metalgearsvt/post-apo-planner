// The game bundle and the source files inside it.
import fs from 'node:fs';
import path from 'node:path';

// The bundle is ~126 files joined with "//# sourceURL=<file>.js" lines. Each marker starts the next file
// (the lines before the first marker go to _prelude.js). Returns the number of files written.
export function splitBundle(source, dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  let name = '_prelude.js', buf = [], n = 0;
  const flush = () => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), buf.join('\n') + '\n');
    n++;
  };
  for (const line of source.split('\n')) {
    const m = /^\/\/# sourceURL=(.+?)\s*$/.exec(line);
    if (m) { flush(); name = m[1].replace(/[<>:"|?*\\]/g, '_').replace(/^\/+/, ''); buf = []; } else buf.push(line);
  }
  flush();
  return n;
}

// Every ALL_CAPS constant declared in town_levels_config.js: level requirements and town upgrade costs.
export function levelConstNames(file) {
  const src = fs.readFileSync(file, 'utf8');
  return [...new Set([...src.matchAll(/^\s*(?:const|let|var)\s+([A-Z][A-Z0-9_]+)/gm)].map((m) => m[1]))];
}
