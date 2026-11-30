// Opt-in, read-only provider smoke test. No Supabase users, rooms or playlists are changed.
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

// Reuse the compiler already supplied by Vite; pnpm need not hoist esbuild.
const { build } = createRequire(import.meta.resolve('vite'))('esbuild');

const input =
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
  'https://www.youtube.com/watch?v=QN1UbY3S_SM&list=RDQN1UbY3S_SM&start_radio=1';
const directory = '.roomtune/mix-check';
await mkdir(directory, { recursive: true });
const output = resolve(directory, 'service.mjs');
await build({
  stdin: {
    contents: `export { YouTubeService } from './src/server/youtube';
export { parsePlaylistUrl } from './src/shared/playlists';`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  outfile: output,
  platform: 'node',
  format: 'esm',
  bundle: true,
  logLevel: 'silent',
});
const { YouTubeService, parsePlaylistUrl } = await import(pathToFileURL(output).href);
const parsed = parsePlaylistUrl(input);
assert.ok(parsed?.mix && parsed.videoId, 'Pass a YouTube Mix link with a starting video.');
const env = parseEnv(await readFile('.dev.vars', 'utf8'));
assert.ok(env.YOUTUBE_API_KEY, 'Missing server-side YouTube key.');
const start = Date.now();
const runtime = process.argv.includes('--worker') ? 'workerd' : 'node';
let page;
if (runtime === 'workerd') {
  const { Miniflare, convertV4MiniflareOptions } = createRequire(import.meta.resolve('wrangler'))(
    'miniflare',
  );
  const workerPath = resolve(directory, 'worker.mjs');
  await build({
    stdin: {
      contents: `import { YouTubeService } from './src/server/youtube';
export default { async fetch(request, env) {
  try { return Response.json(await new YouTubeService(env.YOUTUBE_API_KEY).mix(${JSON.stringify(parsed.id)}, ${JSON.stringify(parsed.videoId)})); }
  catch (error) { return Response.json({ code: error.code || 'UPSTREAM_ERROR' }, { status: 502 }); }
}};`,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    outfile: workerPath,
    platform: 'browser',
    format: 'esm',
    bundle: true,
    logLevel: 'silent',
  });
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      workers: [
        {
          name: 'mix-check',
          modules: true,
          scriptPath: workerPath,
          compatibilityDate: '2026-11-13',
          bindings: { YOUTUBE_API_KEY: env.YOUTUBE_API_KEY },
        },
      ],
    }),
  );
  try {
    const response = await worker.dispatchFetch('http://localhost/mix');
    page = await response.json();
    assert.equal(response.status, 200, page.code ?? 'Worker Mix preview failed');
  } finally {
    await worker.dispose();
  }
} else {
  page = await new YouTubeService(env.YOUTUBE_API_KEY).mix(parsed.id, parsed.videoId);
}
assert.equal(page.playlist_id, parsed.id);
assert.equal(page.source_kind, 'mix');
assert.ok(page.items.length > 1, 'Expected a multi-track Mix snapshot.');
assert.ok(page.total <= 50);
assert.equal(page.items.length + page.unavailable, page.total);
assert.equal(page.next_page_token, undefined);
assert.ok(page.items.every((s) => /^[\w-]{11}$/.test(s.youtube_video_id) && s.duration > 0));
const report = {
  runtime,
  checked_at: new Date().toISOString(),
  source: parsed.url,
  total: page.total,
  available: page.items.length,
  unavailable: page.unavailable,
  elapsed_ms: Date.now() - start,
  first_ids: page.items.slice(0, 3).map((s) => s.youtube_video_id),
};
await writeFile(resolve(directory, 'provider-result.json'), JSON.stringify(report, null, 2));
console.log('PASS actual YouTube Mix + official video metadata: ' + JSON.stringify(report));
