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
    batches: Record<string, unknown>[] = [],
    roomCommands: Record<string, unknown>[] = [],
    searches: string[] = [];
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
    if (path.endsWith('/youtube/search')) {
      searches.push(new URL(route.request().url()).searchParams.get('q') ?? '');
      return route.fulfill({ json: { items: songs.slice(0, 12) } });
    }
    if (path.endsWith('/commands')) {
      roomCommands.push(body);
      return route.fulfill({ json: state });
    }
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
      if (body.action === 'playlist.create' || (body.action === 'playlist.save' && !body.id)) {
        const created: SavedPlaylist = {
          id: crypto.randomUUID(),
          name: body.name ?? 'Đã nhập',
          user_id: uid,
          room_id: body.room_id ?? null,
          can_manage: true,
          can_edit: true,
          collaborative: false,
          revision: 1,
          source_url: body.source_url ?? null,
          updated_at: new Date().toISOString(),
          items: (body.video_ids ?? []).map((id: string) => ({
            id: crypto.randomUUID(),
            song: songs.find((s) => s.youtube_video_id === id)!,
          })),
        };
        playlists.push(created);
        return route.fulfill({ json: { id: created.id, added: created.items.length } });
      }
      if (body.action === 'playlist.save' && body.id) {
        if (!p?.can_edit)
          return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } });
        const fresh = (body.video_ids as string[])
          .filter((id) => !p.items.some((item) => item.song.youtube_video_id === id))
          .map((id) => songs.find((song) => song.youtube_video_id === id)!);
        if (p.items.length + fresh.length > 500)
          return route.fulfill({ status: 409, json: { error: { code: 'PLAYLIST_FULL' } } });
        p.items.push(...fresh.map((song) => ({ id: crypto.randomUUID(), song })));
        p.revision++;
        return route.fulfill({ json: { id: p.id, added: fresh.length } });
      }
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
  return { commands, batches, roomCommands, searches, playlists, songs, state };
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

test('new manual playlist has a direct song picker, debounced search and link add', async ({
  page,
}, info) => {
  const { commands, batches, roomCommands, searches, playlists, songs } = await fixture(page);
  await page.getByRole('button', { name: 'Tạo playlist', exact: true }).click();
  await page.getByRole('textbox', { name: 'Tên playlist', exact: true }).fill('Nhạc cuối tuần');
  await page.getByRole('button', { name: 'Lưu playlist', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nhạc cuối tuần', exact: true })).toBeVisible();
  await page.screenshot({
    path: `test-results/playlists-${info.project.name}-empty-add.png`,
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Thêm bài đầu tiên', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Thêm bài vào playlist', exact: true });
  const search = dialog.getByRole('textbox', { name: 'Tìm bài hát trên YouTube' });
  await search.pressSequentially('bình yên', { delay: 45 });
  await expect(dialog.locator('.song-row')).toHaveCount(12);
  expect(searches).toEqual(['bình yên']);
  let finishSave!: () => void;
  const saving = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  await page.route('**/api/v1/library', async (route) => {
    if (route.request().postDataJSON()?.action === 'playlist.save') {
      await saving;
    }
    return route.fallback();
  });
  const row = dialog.locator('.song-row').first();
  await row.getByRole('button').click();
  await expect(row.getByRole('button')).toHaveAttribute('aria-busy', 'true');
  await expect(dialog.getByRole('button', { name: 'Xong', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  finishSave();
  await expect(row.getByRole('button')).toHaveText('Đã có');
  await expect(row.getByRole('button')).toBeDisabled();
  const link = dialog.getByRole('textbox', { name: 'Liên kết YouTube', exact: true });
  await link.fill(`https://youtu.be/${songs[1].youtube_video_id}`);
  await dialog.getByRole('button', { name: 'Thêm bài', exact: true }).click();
  await expect(dialog.locator('.song-row').nth(1).getByRole('button')).toHaveText('Đã có');
  await expect(link).toHaveValue('');
  await link.fill(`https://youtu.be/${songs[1].youtube_video_id}`);
  await dialog.getByRole('button', { name: 'Thêm bài', exact: true }).click();
  await expect(page.getByText('Bài này đã có trong playlist.', { exact: true })).toBeVisible();
  expect(commands.filter((c) => c.action === 'playlist.save')).toHaveLength(2);
  const created = playlists.find((p) => p.name === 'Nhạc cuối tuần')!;
  expect(commands.filter((c) => c.action === 'playlist.save').map((c) => c.id)).toEqual([
    created.id,
    created.id,
  ]);
  await expect(dialog.locator('.collection-add-destination')).toContainText('2 bài');
  await expect(
    dialog.getByRole('heading', { name: 'Thêm bài vào playlist', exact: true }),
  ).toBeInViewport();
  await expect(dialog.getByRole('button', { name: 'Đóng', exact: true })).toBeInViewport();
  await expect(dialog.getByRole('button', { name: 'Xong', exact: true })).toBeInViewport();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const a11y = await new AxeBuilder({ page })
    .include('[role=dialog]')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(a11y.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );
  await page.screenshot({ path: `test-results/playlists-${info.project.name}-add-songs.png` });
  await dialog.getByRole('button', { name: 'Xong', exact: true }).click();
  await expect(page.locator('.collection-track')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Thêm bài', exact: true })).toBeVisible();
  await page.reload();
  await chooseRoomTab(page, 'Thư viện của tôi');
  await page.getByRole('button', { name: /Nhạc cuối tuần/ }).click();
  await expect(page.locator('.collection-track')).toHaveCount(2);
  expect(batches).toEqual([]);
  expect(roomCommands).toEqual([]);
});

test('existing playlist picker preselects the same destination for a YouTube import', async ({
  page,
}) => {
  const { commands, playlists, batches, roomCommands, songs } = await fixture(page);
  const target = playlists[1];
  await page.getByRole('button', { name: /Một chút bình yên/ }).click();
  await page.getByRole('button', { name: 'Thêm bài', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Thêm bài vào playlist', exact: true });
  await picker
    .getByRole('textbox', { name: 'Liên kết YouTube', exact: true })
    .fill(`https://youtube.com/watch?v=${songs[8].youtube_video_id}&list=PLdemo`);
  await picker.getByRole('button', { name: 'Nhập cả playlist', exact: true }).click();
  const importer = page.getByRole('dialog', { name: 'Mang playlist YouTube về đây' });
  await importer.getByRole('button', { name: 'Xem trước', exact: true }).click();
  await expect(importer.getByRole('combobox', { name: 'Lưu vào', exact: true })).toHaveValue(
    target.id,
  );
  await importer.getByRole('checkbox', { name: 'Chọn tất cả', exact: true }).uncheck();
  await importer.locator('.collection-pick input').nth(0).check();
  await importer.locator('.collection-pick input').nth(8).check();
  await importer.getByRole('button', { name: 'Nhập 2 bài đã chọn' }).click();
  await expect(importer).toHaveCount(0);
  await expect(picker).toBeVisible();
  await expect(picker.locator('.collection-add-destination')).toContainText('9 bài');
  expect(playlists).toHaveLength(3);
  expect(commands.find((c) => c.action === 'playlist.save')).toMatchObject({
    id: target.id,
    video_ids: [songs[0].youtube_video_id, songs[8].youtube_video_id],
  });
  await picker.getByRole('button', { name: 'Xong', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Thêm bài', exact: true })).toBeFocused();
  await expect(page.locator('.collection-track')).toHaveCount(9);
  expect(batches).toEqual([]);
  expect(roomCommands).toEqual([]);
});

test('failed song save keeps search and retries the same receipt without duplicating', async ({
  page,
}) => {
  const { playlists, songs, commands, roomCommands } = await fixture(page);
  await page.getByRole('button', { name: /Một chút bình yên/ }).click();
  await page.getByRole('button', { name: 'Thêm bài', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Thêm bài vào playlist', exact: true });
  await dialog.getByRole('textbox', { name: 'Tìm bài hát trên YouTube' }).fill('nhạc');
  const row = dialog.locator('.song-row').nth(8);
  const keys: string[] = [];
  await page.route('**/api/v1/library', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1)
      return route.fulfill({ status: 429, json: { error: { code: 'RATE_LIMITED' } } });
    return route.fallback();
  });
  await row.getByRole('button').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Tìm bài hát trên YouTube' })).toHaveValue(
    'nhạc',
  );
  await expect(row.getByRole('button')).toBeEnabled();
  await row.getByRole('button').click();
  await expect(row.getByRole('button')).toHaveText('Đã có');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(playlists[1].items).toHaveLength(9);
  expect(commands.find((c) => c.action === 'playlist.save')?.video_ids).toEqual([
    songs[8].youtube_video_id,
  ]);
  expect(roomCommands).toEqual([]);
});

test('shared playlist add follows collaboration permission, including revocation while open', async ({
  page,
}) => {
  const { playlists, commands } = await fixture(page);
  playlists[2].can_edit = false;
  playlists[2].can_manage = false;
  playlists[2].collaborative = false;
  async function openShared() {
    await page.reload();
    await chooseRoomTab(page, 'Thư viện của tôi');
    await page.getByRole('tab', { name: 'Của phòng', exact: true }).click();
    await page.getByRole('button', { name: /Gu nhạc của cả phòng/ }).click();
  }
  await openShared();
  await expect(page.getByRole('button', { name: 'Thêm bài', exact: true })).toHaveCount(0);
  playlists[2].can_edit = true;
  playlists[2].collaborative = true;
  await openShared();
  await page.getByRole('button', { name: 'Thêm bài', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Thêm bài vào playlist', exact: true });
  await dialog.getByRole('textbox', { name: 'Tìm bài hát trên YouTube' }).fill('nhạc');
  await dialog.locator('.song-row').nth(8).getByRole('button').click();
  await expect(dialog.locator('.collection-add-destination')).toContainText('9 bài');
  playlists[2].can_edit = false;
  await dialog.locator('.song-row').nth(9).getByRole('button').click();
  await expect(
    dialog.getByText('Bạn không còn quyền thêm bài vào playlist này.', { exact: true }),
  ).toBeVisible();
  await expect(dialog.locator('.song-row').nth(9).getByRole('button')).toBeDisabled();
  expect(playlists[2].items).toHaveLength(9);
  expect(
    commands.filter((c) => c.action === 'playlist.save').every((c) => c.id === playlists[2].id),
  ).toBe(true);
});

test('full playlist shows its limit and prevents an add', async ({ page }) => {
  const { playlists, songs, commands } = await fixture(page);
  playlists[1].items = Array.from({ length: 500 }, (_, i) => ({
    id: crypto.randomUUID(),
    song: { ...songs[0], youtube_video_id: `fullsong${String(i).padStart(3, '0')}` },
  }));
  await page.reload();
  await chooseRoomTab(page, 'Thư viện của tôi');
  await page.getByRole('button', { name: /Một chút bình yên/ }).click();
  await page.getByRole('button', { name: 'Thêm bài', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Thêm bài vào playlist', exact: true });
  await expect(
    dialog.getByText('Playlist đã đủ 500 bài. Xóa bớt bài để thêm bài mới.'),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Thêm bài', exact: true })).toBeDisabled();
  await expect(
    dialog.getByRole('button', { name: 'Nhập playlist YouTube', exact: true }),
  ).toBeDisabled();
  expect(commands).toEqual([]);
});

test('member can queue a long playlist despite retired limits, while total capacity still applies', async ({
  page,
}) => {
  const { state, songs, batches } = await fixture(page);
  state.role = 'member';
  state.members[0].role = 'member';
  state.settings = Object.assign({}, state.settings, {
    max_per_member: 1,
    max_duration: 30,
    max_queue: 40,
  });
  songs[0].duration = 18000;
  async function replay() {
    await page.reload();
    await chooseRoomTab(page, 'Thư viện của tôi');
    await page.getByRole('button', { name: /Chiều nay nghe gì/ }).click();
    await page.getByRole('button', { name: 'Nghe lại', exact: true }).click();
    await expect(page.locator('.collection-pick')).toHaveCount(30);
  }
  await replay();
  await expect(page.getByText('Vượt thời lượng của phòng', { exact: true })).toHaveCount(0);
  await expect(page.locator('.collection-pick input:checked')).toHaveCount(30);
  await page.getByRole('button', { name: 'Thêm vào hàng chờ · 30 bài', exact: true }).click();
  await expect.poll(() => batches.length).toBe(1);
  expect(batches[0].video_ids).toHaveLength(30);
  state.settings.max_queue = 10;
  await replay();
  await expect(
    page.getByRole('button', { name: 'Thêm vào hàng chờ · 30 bài', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Chọn 10 bài đầu', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Thêm vào hàng chờ · 10 bài', exact: true }),
  ).toBeEnabled();
  expect(batches).toHaveLength(1);
});
