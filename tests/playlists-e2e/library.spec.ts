import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { chooseRoomTab } from '../helpers/room-navigation';
import { defaultSettings, type Song, type Snapshot } from '../../src/shared/contracts';
import type { SavedPlaylist } from '../../src/shared/playlists';
const rid = '10000000-0000-4000-8000-000000000001',
  uid = '20000000-0000-4000-8000-000000000001';
async function fixture(page: Page) {
  const songs: Song[] = Array.from({ length: 30 }, (_, i) => ({
    youtube_video_id: 'playlist' + String(i).padStart(3, '0'),
    title:
      [
        'Có những ngày thật bình yên',
        'Chuyện đôi ta',
        'Một chiều cùng nhau',
        'Đi qua những mùa nhớ',
        'Nắng ở trong tim',
      ][i % 5] + (i > 4 ? ` · ${i + 1}` : ''),
    channel: ['ROOMTUNE Sessions', 'Nhạc cùng bạn', 'Acoustic Việt'][i % 3],
    thumbnail: `/covers/${i % 4}.svg`,
    duration: 180 + i,
    verified_at: new Date().toISOString(),
  }));
  const playlists: SavedPlaylist[] = Array.from({ length: 3 }, (_, i) => ({
    id: `40000000-0000-4000-8000-00000000000${i + 1}`,
    name: ['Chiều nay nghe gì?', 'Một chút bình yên', 'Gu nhạc của cả phòng'][i],
    user_id: uid,
    room_id: i === 2 ? rid : null,
    can_manage: true,
    can_edit: true,
    collaborative: i === 2,
    revision: 1,
    source_url: i === 1 ? 'https://youtube.com/playlist?list=PLdemo' : null,
    updated_at: new Date().toISOString(),
    items: songs.slice(0, i ? 8 : 30).map((song, j) => ({
      id: `50000000-0000-4000-8000-${String(i * 50 + j).padStart(12, '0')}`,
      song,
    })),
  }));
  const state: Snapshot = {
    room: {
      id: rid,
      code: 'PLAYLIST',
      name: 'Nhạc cùng Doanh',
      description: 'Một chút âm nhạc, một ngày dễ chịu hơn.',
      owner_id: uid,
      version: 1,
      created_at: new Date().toISOString(),
    },
    settings: { ...defaultSettings },
    members: [{ user_id: uid, name: 'Doanh', role: 'owner', joined_at: new Date().toISOString() }],
    queue: [],
    playback: {
      controller_id: null,
      fence: 0,
      lease_until: null,
      run_id: null,
      entry_id: null,
      state: 'IDLE',
      intent: 'PAUSED',
      position: 0,
      updated_at: new Date().toISOString(),
    },
    me: uid,
    role: 'owner',
    version: 1,
  };
  const commands: Record<string, unknown>[] = [],
    batches: Record<string, unknown>[] = [];
  await page.addInitScript((uid) => {
    localStorage.setItem(
      'sb-roomtune-fixture-auth-token',
      JSON.stringify({
        access_token: 'fixture-access-token',
        refresh_token: 'fixture-refresh-token',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        expires_in: 3600,
        token_type: 'bearer',
        user: {
          id: uid,
          aud: 'authenticated',
          role: 'authenticated',
          is_anonymous: false,
          app_metadata: {},
          user_metadata: {},
          created_at: new Date().toISOString(),
        },
      }),
    );
  }, uid);
  await page.context().routeWebSocket('**/realtime/**', (ws) => ws.close());
  await page.route('**/covers/*.svg', (route) => {
    const n = Number(new URL(route.request().url()).pathname.match(/(\d)\.svg/)?.[1] ?? 0),
      color = ['#9271c2', '#4f938e', '#b78a63', '#4c688f'][n];
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${color}"/><stop offset="1" stop-color="#20222e"/></linearGradient></defs><path fill="url(#g)" d="M0 0h200v200H0z"/><circle cx="100" cy="105" r="64" fill="none" stroke="#ffffff33" stroke-width="28"/><circle cx="100" cy="105" r="23" fill="#ffffffaa"/><text x="15" y="28" fill="#fff" font-family="sans-serif" font-size="12">ROOMTUNE / SESSIONS</text></svg>`,
    });
  });
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname,
      body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
    if (path.endsWith('/workspace'))
      return route.fulfill({
        json: {
          playlists,
          recent: songs
            .slice(0, 12)
            .map((song) => ({ song, last_played_at: new Date().toISOString(), play_count: 3 })),
        },
      });
    if (path.endsWith('/import-preview'))
      return route.fulfill({
        json: {
          playlist_id: 'PLdemo',
          title: 'Nhạc từ YouTube',
          total: 32,
          items: songs,
          unavailable: 2,
        },
      });
    if (path.endsWith('/playlist-preview'))
      return route.fulfill({
        json: {
          items: songs.filter((s) => body.video_ids.includes(s.youtube_video_id)),
          unavailable: [],
        },
      });
    if (path.endsWith('/playlist-queue')) {
      batches.push(body);
      return route.fulfill({ json: { added: body.video_ids.length, skipped: [] } });
    }
    if (path.endsWith('/library')) {
      if (!body)
        return route.fulfill({
          json: { favorites: songs.slice(0, 3), playlists: [], name: 'Doanh' },
        });
      commands.push(body);
      const p = playlists.find((p) => p.id === body.id);
      if (body.action === 'playlist.reorder' && p) {
        p.items = body.item_ids.map((id: string) => p.items.find((i) => i.id === id)!);
        p.revision++;
      }
      if (body.action === 'playlist.rename' && p) p.name = body.name;
      if (body.action === 'playlist.save')
        playlists.push({
          ...playlists[0],
          id: crypto.randomUUID(),
          name: body.name ?? 'Đã nhập',
          items: songs
            .filter((s) => body.video_ids.includes(s.youtube_video_id))
            .map((song) => ({ id: crypto.randomUUID(), song })),
        });
      return route.fulfill({ json: { added: body.video_ids?.length ?? 0 } });
    }
    if (path.endsWith('/snapshot')) return route.fulfill({ json: state });
    if (path.endsWith('/rooms'))
      return route.fulfill({
        json: { rooms: [{ role: 'owner', room: state.room }], canCreate: true },
      });
    if (path.endsWith('/presence')) return route.fulfill({ json: { online_count: 1 } });
    if (path.endsWith('/chat'))
      return route.fulfill({
        json: { messages: [], latest_sequence: 0, read_sequence: 0, unread_count: 0 },
      });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/room/${rid}`);
  await chooseRoomTab(page, 'Thư viện của tôi');
  await expect(page.getByRole('heading', { name: 'Giai điệu muốn giữ lại.' })).toBeVisible();
  return { commands, batches, songs, state };
}
test('library desktop/mobile layout, recent replay and batch over 20', async ({ page }, info) => {
  const { batches } = await fixture(page);
  await page.screenshot({
    path: `test-results/playlists-${info.project.name}-library.png`,
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const results = await new AxeBuilder({ page })
    .include('.collection-library')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(
    results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious'),
  ).toEqual([]);
  await page.getByRole('button', { name: /Chiều nay nghe gì/ }).click();
  await expect(page.locator('.collection-track')).toHaveCount(30);
  await page.getByRole('button', { name: 'Nghe lại', exact: true }).click();
  await page.getByRole('button', { name: 'Thêm vào hàng chờ · 30 bài' }).click();
  await expect.poll(() => batches.length).toBe(1);
  expect(batches[0].video_ids).toHaveLength(30);
  await expect(page.getByRole('button', { name: 'Nghe lại', exact: true })).toBeFocused();
  await page.getByRole('tab', { name: 'Đã nghe gần đây' }).click();
  await expect(page.locator('.collection-track')).toHaveCount(12);
  await page.screenshot({
    path: `test-results/playlists-${info.project.name}-recent.png`,
    fullPage: true,
  });
});
test('import preview, selection and saving without enqueuing', async ({ page }, info) => {
  const { commands, batches } = await fixture(page);
  await page.getByRole('button', { name: 'Nhập từ YouTube' }).click();
  await page
    .getByRole('textbox', { name: 'Link playlist YouTube' })
    .fill('https://youtube.com/playlist?list=PLdemo');
  await page.getByRole('button', { name: 'Xem trước', exact: true }).click();
  await expect(page.getByText('30 bài có thể nhập · 2 bài không khả dụng')).toBeVisible();
  const accessibility = await new AxeBuilder({ page })
    .include('[role=dialog]')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(
    accessibility.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious'),
  ).toEqual([]);
  expect(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page
    .getByRole('dialog')
    .getByRole('checkbox', { name: 'Chọn tất cả', exact: true })
    .uncheck();
  await page.locator('.collection-pick input').nth(0).check();
  await page.locator('.collection-pick input').nth(1).check();
  await page.screenshot({
    path: `test-results/playlists-${info.project.name}-import.png`,
    fullPage: false,
  });
  await page.getByRole('button', { name: 'Nhập 2 bài đã chọn' }).click();
  await expect.poll(() => commands.some((c) => c.action === 'playlist.save')).toBe(true);
  expect(commands.find((c) => c.action === 'playlist.save')?.video_ids).toHaveLength(2);
  expect(batches).toHaveLength(0);
});
test('keyboard reorder retains all tracks', async ({ page }) => {
  const { commands } = await fixture(page);
  await page.getByRole('button', { name: /Chiều nay nghe gì/ }).click();
  const handle = page.getByRole('button', { name: /Kéo đổi vị trí/ }).first();
  await handle.focus();
  await handle.press('Enter');
  await handle.press('ArrowDown');
  await handle.press('Enter');
  await expect.poll(() => commands.some((c) => c.action === 'playlist.reorder')).toBe(true);
  expect(commands.find((c) => c.action === 'playlist.reorder')?.item_ids).toHaveLength(30);
  await expect(page.locator('.collection-track')).toHaveCount(30);
});

test('Mix preview saves exactly the selected snapshot in order without changing playback', async ({
  page,
}, info) => {
  const { commands, batches, songs } = await fixture(page);
  const source = 'https://www.youtube.com/watch?v=QN1UbY3S_SM&list=RDQN1UbY3S_SM';
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/v1/library/import-preview', async (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        playlist_id: 'RDQN1UbY3S_SM',
        title: 'Mix — Những bài muốn giữ lại',
        items: [songs[2], songs[0], songs[1]],
        total: 4,
        unavailable: 1,
        source_kind: 'mix',
        snapshot_at: '2026-11-30T05:00:00Z',
      },
    });
  });
  await page.getByRole('button', { name: 'Nhập từ YouTube' }).click();
  await page
    .getByRole('textbox', { name: 'Link playlist YouTube' })
    .fill(source + '&start_radio=1');
  await expect(page.getByText('Lưu Mix thành playlist', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xem trước', exact: true }).click();
  await expect(page.getByText('3 bài có thể nhập · 1 bài không khả dụng')).toBeVisible();
  await expect(page.locator('.collection-pick')).toHaveCount(3);
  await page.locator('.collection-pick input').nth(1).uncheck();
  await page.getByRole('textbox', { name: 'Tên playlist', exact: true }).fill('Mix của mình');
  expect(requests).toEqual([{ url: source }]);
  expect(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  const a11y = await new AxeBuilder({ page })
    .include('[role=dialog]')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(a11y.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );
  await page.screenshot({
    path: `test-results/playlists-${info.project.name}-mix.png`,
    fullPage: false,
  });
  await page.getByRole('button', { name: 'Nhập 2 bài đã chọn' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands.find((c) => c.action === 'playlist.save')).toMatchObject({
    name: 'Mix của mình',
    source_url: source,
    video_ids: [songs[2].youtube_video_id, songs[1].youtube_video_id],
  });
  expect(batches).toHaveLength(0);
});

test('failed Mix stays recoverable and does not offer a fabricated one-song playlist', async ({
  page,
}) => {
  const { commands, songs } = await fixture(page);
  let attempts = 0;
  await page.route('**/api/v1/library/import-preview', async (route) => {
    attempts++;
    if (attempts === 1)
      return route.fulfill({ status: 502, json: { error: { code: 'YOUTUBE_MIX_UNAVAILABLE' } } });
    return route.fulfill({
      json: {
        playlist_id: 'RDQN1UbY3S_SM',
        title: 'Mix',
        items: songs.slice(0, 3),
        total: 3,
        unavailable: 0,
        source_kind: 'mix',
      },
    });
  });
  await page.getByRole('button', { name: 'Nhập từ YouTube' }).click();
  await page
    .getByRole('textbox', { name: 'Link playlist YouTube' })
    .fill('https://www.youtube.com/playlist?list=RDQN1UbY3S_SM');
  await page.getByRole('button', { name: 'Xem trước', exact: true }).click();
  await expect(page.locator('.collection-notice[role=alert]')).toContainText(
    'YouTube chưa trả về danh sách bài',
  );
  await expect(page.getByRole('link', { name: 'Mở Mix trên YouTube' })).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=QN1UbY3S_SM&list=RDQN1UbY3S_SM',
  );
  await expect(page.locator('.collection-pick')).toHaveCount(0);
  expect(commands).toHaveLength(0);
  await page.getByRole('button', { name: 'Xem trước', exact: true }).click();
  await expect(page.locator('.collection-pick')).toHaveCount(3);
  await expect(page.locator('.collection-notice[role=alert]')).toHaveCount(0);
});

test('saving the current song stays usable in the compact playback panel', async ({
  page,
}, info) => {
  const { commands, songs, state } = await fixture(page);
  state.queue = [
    {
      id: '60000000-0000-4000-8000-000000000001',
      room_id: rid,
      youtube_video_id: songs[0].youtube_video_id,
      requested_by: uid,
      requested_at: new Date().toISOString(),
      status: 'PLAYING',
      position: 1,
      vote_count: 0,
      song: songs[0],
      requester: 'Doanh',
      voted: false,
    },
  ];
  state.playback.entry_id = state.queue[0].id;
  state.playback.state = 'WAITING_FOR_HOST';
  await page.reload();
  await chooseRoomTab(page, 'Thư viện của tôi');
  const button = page.getByRole('button', { name: 'Lưu bài đang nghe', exact: true });
  await expect(button).toBeVisible();
  expect(
    await page.locator('.now-playing').evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page
    .locator('.now-playing')
    .screenshot({ path: `test-results/playlists-${info.project.name}-now-playing.png` });
  await button.click();
  await page.getByRole('textbox', { name: 'Tên playlist', exact: true }).fill('Bài mình muốn giữ');
  await page.getByRole('button', { name: 'Lưu playlist', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(commands.find((c) => c.action === 'playlist.save')?.video_ids).toEqual([
    songs[0].youtube_video_id,
  ]);
});

test('resuming a partial import keeps unchecked tracks unchecked', async ({ page }) => {
  const { songs } = await fixture(page);
  let failed = false;
  await page.route('**/api/v1/library/import-preview', async (route) => {
    const body = route.request().postDataJSON();
    if (body.page_token && !failed) {
      failed = true;
      return route.fulfill({ status: 429, json: { error: { code: 'YOUTUBE_QUOTA_EXCEEDED' } } });
    }
    return route.fulfill({
      json: {
        playlist_id: 'PLdemo',
        title: 'Nhạc từ YouTube',
        total: 4,
        unavailable: 0,
        items: body.page_token ? songs.slice(2, 4) : songs.slice(0, 2),
        ...(body.page_token ? {} : { next_page_token: 'next' }),
      },
    });
  });
  await page.getByRole('button', { name: 'Nhập từ YouTube' }).click();
  await page
    .getByRole('textbox', { name: 'Link playlist YouTube' })
    .fill('https://youtube.com/playlist?list=PLdemo');
  await page.getByRole('button', { name: 'Xem trước', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Tải tiếp phần còn lại' })).toBeVisible();
  await page.locator('.collection-pick input').first().uncheck();
  await page.getByRole('button', { name: 'Tải tiếp phần còn lại' }).click();
  await expect(page.locator('.collection-pick')).toHaveCount(4);
  await expect(page.locator('.collection-pick input').first()).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Nhập 3 bài đã chọn' })).toBeVisible();
});

test('a manual save retry reuses its receipt and does not create a second playlist', async ({
  page,
}) => {
  await fixture(page);
  const keys: string[] = [];
  await page.route('**/api/v1/library', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1)
      return route.fulfill({ status: 429, json: { error: { code: 'RATE_LIMITED' } } });
    return route.fulfill({ json: { added: 2 } });
  });
  await page.getByRole('button', { name: 'Nhập từ YouTube' }).click();
  await page
    .getByRole('textbox', { name: 'Link playlist YouTube' })
    .fill('https://youtube.com/playlist?list=PLdemo');
  await page.getByRole('button', { name: 'Xem trước', exact: true }).click();
  const save = page.getByRole('button', { name: 'Nhập 30 bài đã chọn' });
  await save.click();
  await expect(page.locator('.collection-notice[role=alert]')).toBeVisible();
  await save.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});
