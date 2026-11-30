import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { chromium, expect } from '@playwright/test';

// Opt-in smoke test. Only exact run-owned users/rooms are mutated and deleted.
const env = parseEnv(await readFile('.dev.vars', 'utf8'));
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
assert.ok(process.argv.includes('--project-ref'));
const project = arg('--project-ref');
assert.equal(new URL(env.SUPABASE_URL).hostname, `${project}.supabase.co`);
const base = process.argv.includes('--base-url')
  ? new URL(arg('--base-url')).origin
  : 'http://127.0.0.1:5187';
assert.ok(base === 'http://127.0.0.1:5187' || base === new URL(env.APP_BASE_URL).origin);
const options = {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20000) }) },
};
const service = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, options);
const run = randomUUID(),
  directory = `.roomtune/playlist-check/${run}`;
const users = [],
  rooms = [],
  clients = [],
  checks = [];
await mkdir(directory, { recursive: true });
let failed = false,
  browser;
function checked(result, label) {
  if (result.error)
    throw new Error(`${label}: ${result.error.code ?? result.error.status ?? 'upstream'}`);
  return result.data;
}
const record = () => writeFile(`${directory}/owned.json`, JSON.stringify({ users, rooms }));
const pass = (label) => {
  checks.push(label);
  console.log('PASS ' + label);
};
async function identity(label, admin = false) {
  const email = `roomtune-playlists-${label}-${run}@example.invalid`,
    password = `${randomUUID()}Aa9!`;
  const { user } = checked(
    await service.auth.admin.createUser({ email, password, email_confirm: true }),
    'create test user',
  );
  users.push(user.id);
  await record();
  if (admin)
    checked(await service.from('system_admins').insert({ user_id: user.id }), 'grant test owner');
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, options);
  clients.push(client);
  return {
    client,
    session: checked(await client.auth.signInWithPassword({ email, password }), 'test login')
      .session,
  };
}
async function api(session, path, body, status = 200, key = randomUUID()) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
      Origin: base,
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  const data = await response.json();
  assert.equal(
    response.status,
    status,
    `${path}: HTTP ${response.status} (${data.error?.code ?? 'unexpected'})`,
  );
  return data;
}
async function waitUntil(condition) {
  const deadline = Date.now() + 12000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'Realtime invalidation timeout');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
try {
  assert.equal((await api(null, '/system/health')).status, 'configured');
  await api(null, '/library/workspace?room=00000000-0000-4000-8000-000000000001', undefined, 401);
  const owner = await identity('owner', true),
    member = await identity('member');
  const room = await api(
    owner.session,
    '/rooms',
    { name: `Kiểm thử playlist ${run.slice(0, 6)}`, description: 'Phòng tạm tự dọn.', pin: '8426' },
    201,
  );
  rooms.push(room.id);
  await record();
  await api(member.session, '/rooms/join', { code: room.code, name: 'Bạn nghe thử', pin: '8426' });
  const path = `/rooms/${room.id}`,
    workspace = (session = owner.session) => api(session, `/library/workspace?room=${room.id}`);
  let events = 0;
  const channel = member.client
    .channel(`room:${room.id}`, { config: { private: true } })
    .on('broadcast', { event: 'library.updated' }, () => events++);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Realtime subscription timeout')), 12000);
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        clearTimeout(timer);
        resolve();
      } else if (['CHANNEL_ERROR', 'TIMED_OUT'].includes(status)) {
        clearTimeout(timer);
        reject(new Error('Realtime subscription failed'));
      }
    });
  });
  const url = process.argv.includes('--playlist-url')
    ? arg('--playlist-url')
    : 'https://www.youtube.com/playlist?list=PLBCF2DAC6FFB574DE';
  const preview = await api(owner.session, '/library/import-preview', { url });
  assert.ok(preview.items.length >= 3, 'Public source needs at least three available videos');
  const ids = preview.items.slice(0, 3).map((s) => s.youtube_video_id);
  pass(`Real YouTube import preview: ${preview.items.length} available videos in first page`);
  const personal = await api(owner.session, '/library', {
    action: 'playlist.save',
    name: 'Bộ nhạc riêng',
    video_ids: ids.slice(0, 2),
    source_url: url,
  });
  const shared = await api(owner.session, '/library', {
    action: 'playlist.save',
    name: 'Bộ nhạc chung',
    room_id: room.id,
    video_ids: ids.slice(0, 2),
  });
  await waitUntil(() => events > 0);
  assert.ok(!(await workspace(member.session)).playlists.some((p) => p.id === personal.id));
  await api(
    member.session,
    '/library',
    { action: 'playlist.save', id: shared.id, video_ids: [ids[2]] },
    403,
  );
  await api(owner.session, '/library', {
    action: 'playlist.settings',
    id: shared.id,
    collaborative: true,
  });
  await api(member.session, '/library', {
    action: 'playlist.save',
    id: shared.id,
    video_ids: [ids[2]],
  });
  const saved = (await workspace()).playlists.find((p) => p.id === shared.id);
  const itemIds = saved.items.map((i) => i.id).reverse();
  await api(member.session, '/library', {
    action: 'playlist.reorder',
    id: shared.id,
    revision: saved.revision,
    item_ids: itemIds,
  });
  assert.deepEqual(
    (await workspace()).playlists.find((p) => p.id === shared.id).items.map((i) => i.id),
    itemIds,
  );
  pass('Personal privacy, shared permissions, full reorder and private Realtime delivery');
  const songs = (await api(owner.session, `${path}/playlist-preview`, { video_ids: ids })).items;
  const snapshot = await api(owner.session, `${path}/snapshot`);
  const playable = songs
    .filter((s) => s.duration <= snapshot.settings.max_duration)
    .map((s) => s.youtube_video_id);
  assert.ok(playable.length > 0, 'Need a video within room duration');
  const body = { video_ids: playable, mode: 'append' },
    key = randomUUID();
  const first = await api(owner.session, `${path}/playlist-queue`, body, 200, key);
  assert.deepEqual(await api(owner.session, `${path}/playlist-queue`, body, 200, key), first);
  assert.equal((await api(owner.session, `${path}/snapshot`)).queue.length, playable.length);
  assert.equal((await workspace()).recent.length, 0);
  const controller = randomUUID();
  const claim = await api(owner.session, `${path}/commands`, {
    action: 'claim',
    controller_id: controller,
  });
  const loading = await api(owner.session, `${path}/commands`, {
    action: 'play',
    controller_id: controller,
    fence: claim.playback.fence,
    run_id: null,
  });
  const report = {
    action: 'report',
    controller_id: controller,
    fence: claim.playback.fence,
    run_id: loading.playback.run_id,
    state: 'PLAYING',
    position: 2,
  };
  await api(owner.session, `${path}/commands`, report);
  await api(owner.session, `${path}/commands`, report);
  const recent = (await workspace()).recent;
  assert.equal(recent.length, 1);
  assert.equal(recent[0].play_count, 1);
  await api(owner.session, `${path}/commands`, {
    action: 'release',
    controller_id: controller,
    fence: claim.playback.fence,
  });
  pass(
    'Atomic enqueue receipt and recent-history update after playback report (no audible playback asserted)',
  );
  if (process.argv.includes('--browser')) {
    browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
    for (const mobile of [false, true]) {
      const context = await browser.newContext(
        mobile
          ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
          : { viewport: { width: 1440, height: 960 } },
      );
      await context.addInitScript(
        ({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
        { key: `sb-${project}-auth-token`, value: owner.session },
      );
      const page = await context.newPage();
      await page.goto(`${base}/room/${room.id}`);
      await page
        .getByRole('button', { name: 'Tìm & thêm bài', exact: true })
        .filter({ visible: true })
        .waitFor();
      const library = page
        .getByRole('button', { name: 'Thư viện của tôi', exact: true })
        .filter({ visible: true });
      if (!(await library.count()))
        await page
          .getByRole('button', { name: mobile ? 'Thêm mục trong phòng' : 'Cá nhân', exact: true })
          .click();
      await library.click();
      await expect(page.getByRole('heading', { name: 'Giai điệu muốn giữ lại.' })).toBeVisible();
      await expect(page.getByRole('button', { name: /Bộ nhạc riêng/ })).toBeVisible();
      await page.getByRole('tab', { name: 'Đã nghe gần đây', exact: true }).click();
      await expect(page.locator('.collection-track')).toHaveCount(1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page
        .locator('.collection-library')
        .screenshot({ path: `${directory}/${mobile ? 'mobile' : 'desktop'}.png` });
      await context.close();
    }
    pass('Real authenticated desktop/mobile library and recent playlist render without overflow');
  }
} catch (error) {
  failed = true;
  console.error(
    'FAIL ' +
      String(error.message).replace(
        /sb_(?:secret|publishable)_[\w-]+|eyJ[\w.-]+|AIza[\w-]+/g,
        '[redacted]',
      ),
  );
} finally {
  await browser?.close();
  for (const client of clients) {
    await client.removeAllChannels();
    client.auth.stopAutoRefresh();
  }
  let cleaned = true;
  for (const id of rooms)
    if ((await service.from('rooms').delete().eq('id', id)).error) cleaned = false;
  for (const id of users) if ((await service.auth.admin.deleteUser(id)).error) cleaned = false;
  if (cleaned) {
    await rm(`${directory}/owned.json`, { force: true });
    pass('Only run-owned room and test users cleaned');
  } else {
    failed = true;
    console.error('Owned cleanup incomplete; inspect private owned.json');
  }
  await writeFile(
    `${directory}/result.json`,
    JSON.stringify({ at: new Date().toISOString(), base, failed, checks }, null, 2),
  );
  process.exitCode = failed ? 1 : 0;
}
