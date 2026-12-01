import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const configuration = readFileSync('cloudflared.roomtune.yml', 'utf8');
const pattern = configuration.match(/^\s+path: '([^']+)'$/m)?.[1];
if (!pattern) throw new Error('Missing public tunnel path allowlist');
const allowed = new RegExp(pattern);
const room = '00000000-0000-4000-8000-000000000001';
const game = '00000000-0000-4000-8000-000000000002';
const roomSource = readFileSync('src/client/routes/Room.tsx', 'utf8');
// Read the client route declarations so a new game cannot silently miss ingress.
const gameRoutes = [...roomSource.matchAll(/matchPath\('(\/room\/[^']+)'/g)].map(
  (match) => match[1],
);

describe('public tunnel navigation', () => {
  it('covers the declared game routes', () => {
    expect(gameRoutes).toContain('/room/:id/games/bi-a/:game?');
    expect(gameRoutes).toContain('/room/:id/games/co-tuong/:game?');
  });

  it.each(gameRoutes)('allows the lobby, table and refresh for %s', (route) => {
    const lobby = route.replace(':id', room).replace(/\/:\w+\?$/, '');
    for (const path of [lobby, lobby + '/', `${lobby}/${game}`, `${lobby}/${game}/`]) {
      expect(allowed.test(path), path).toBe(true);
    }
  });

  it.each([
    '/',
    '/join',
    '/login',
    '/rooms',
    '/privacy',
    `/room/${room}`,
    `/room/${room}/games`,
    `/room/${room}/games/${game}`,
  ])('keeps navigation reachable: %s', (path) => {
    expect(allowed.test(path)).toBe(true);
  });

  it.each([
    '/.env',
    '/.dev.vars',
    '/dist/roomtune/.dev.vars',
    '/src/server/index.ts',
    '/__debug',
    '/cdn-cgi/local/explorer/api/local/workers',
    `/room/${room}/games/unknown`,
    `/room/${room}/games/bi-a/${game}/.dev.vars`,
  ])('does not publish internal or unknown paths: %s', (path) => {
    expect(allowed.test(path)).toBe(false);
  });
});
