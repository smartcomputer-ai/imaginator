import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const extensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'],
  ['image/gif', 'gif'], ['image/avif', 'avif'], ['video/mp4', 'mp4'], ['video/webm', 'webm'],
]);

function escape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function sheet(grid, files) {
  const prompts = new Map(grid.rows.map(row => [row.id, row.prompt]));
  const cards = files.map(({ file, address, row, stale, status }) => {
    const media = /\.(mp4|webm)$/.test(file)
      ? `<video controls preload="metadata" src="${file}"></video>`
      : `<a href="${file}"><img loading="lazy" alt="" src="${file}"></a>`;
    return `<figure>${media}<figcaption><b>${escape(address)}</b> · ${escape(status)}${stale ? ' · STALE' : ''}
      <p>${escape(prompts.get(row) ?? '')}</p></figcaption></figure>`;
  });
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(grid.title)}</title>
<style>
body{font:15px/1.45 system-ui;margin:2rem;color:#222;background:#fafafa}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:1rem}
figure{margin:0;background:white;overflow-wrap:anywhere}figcaption{padding:1rem}
img,video{width:100%;aspect-ratio:1;object-fit:contain;background:#eee}p{white-space:pre-wrap}
</style><h1>${escape(grid.title)}</h1><main>${cards.join('\n') || 'No outputs'}</main>`;
}

export async function exportGrid(grid, directory, request) {
  // A fresh directory prevents accidental overwrites and mixing separate runs.
  await mkdir(directory);
  const files = [];
  for (const cell of grid.cells) {
    const { address, row, column, status, stale } = cell;
    for (const [index, asset] of cell.outputs.entries()) {
      if (![row, column, asset].every(id => typeof id === 'string' && /^[a-z0-9-]+$/.test(id)))
        throw new Error('Invalid output identifier');
      const response = await request('/assets/' + asset);
      const mime = response.headers.get('content-type')?.split(';')[0];
      const ext = extensions.get(mime);
      if (!ext) throw new Error('Unexpected asset type for ' + asset + ': ' + mime);
      const file = `${row}-${column}-${index + 1}-${asset}.${ext}`;
      await writeFile(join(directory, file), new Uint8Array(await response.arrayBuffer()), { flag: 'wx' });
      files.push({ address, row, column, status, stale: !!stale, asset, file });
    }
  }
  const manifest = join(directory, 'manifest.json');
  const contactSheet = join(directory, 'contact-sheet.html');
  await writeFile(manifest, JSON.stringify({ grid, files }, null, 2) + '\n', { flag: 'wx' });
  await writeFile(contactSheet, sheet(grid, files), { flag: 'wx' });
  return { directory, manifest, contactSheet, outputs: files.length };
}
