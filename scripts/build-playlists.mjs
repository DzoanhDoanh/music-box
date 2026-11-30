import { readFile, writeFile, rm, readdir, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
await mkdir('.roomtune', { recursive: true });
const pointer = '.wrangler/deploy/config.json';
const previous = await readFile(pointer).catch((e) => {
  if (e.code !== 'ENOENT') throw e;
  return null;
});
async function fingerprint(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return [];
  });
  const output = {};
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(output, await fingerprint(path));
    else
      output[path] = createHash('sha256')
        .update(await readFile(path))
        .digest('hex');
  }
  return output;
}
const before = {
  public: await fingerprint('dist'),
  trial: await fingerprint('.roomtune/game-build'),
  bau: await fingerprint('.roomtune/bau-build'),
};
let buildError;
try {
  for (const args of [
    ['node_modules/typescript/bin/tsc', '--noEmit'],
    [
      'node_modules/vite/bin/vite.js',
      'build',
      '--mode',
      'playlist-local',
      '--outDir',
      '.roomtune/playlist-build',
    ],
    ['scripts/check-client-secrets.mjs', '.roomtune/playlist-build/client'],
  ]) {
    const result = spawnSync(process.execPath, args, {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        WRANGLER_LOG_PATH: resolve('.roomtune/playlist-build.log'),
      },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Isolated playlist build failed: ' + result.status);
  }
} catch (error) {
  buildError = error;
} finally {
  if (previous) await writeFile(pointer, previous);
  else await rm(pointer, { force: true });
}
if (
  JSON.stringify(before) !==
  JSON.stringify({
    public: await fingerprint('dist'),
    trial: await fingerprint('.roomtune/game-build'),
    bau: await fingerprint('.roomtune/bau-build'),
  })
)
  throw new Error('Public or trial artifacts changed unexpectedly');
if (buildError) throw buildError;
console.log(
  'PASS isolated playlist production build; public/trial files and deploy pointer unchanged. No runtime restarted. Serve client artifacts only.',
);
