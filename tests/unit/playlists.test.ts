import { describe, expect, it, vi } from 'vitest';
import {
  parsePlaylistUrl,
  playlistQueueSchema,
  playlistMutationSchema,
} from '../../src/shared/playlists';
import { YouTubeService } from '../../src/server/youtube';
import { PlaylistService } from '../../src/server/services/library';
import type { RoomStore } from '../../src/server/ports';
import type { Song } from '../../src/shared/contracts';

const raw = (id: string) => ({
  id,
  snippet: {
    title: `Song ${id}`,
    channelTitle: 'Artist',
    liveBroadcastContent: 'none',
    thumbnails: { medium: { url: 'https://i.ytimg.com/test.jpg' } },
  },
  contentDetails: { duration: 'PT3M' },
  status: { embeddable: true, privacyStatus: 'public', uploadStatus: 'processed' },
});
const song = (id: string): Song => ({
  youtube_video_id: id,
  title: id,
  channel: 'Artist',
  thumbnail: 'https://i.ytimg.com/test.jpg',
  duration: 180,
  verified_at: new Date().toISOString(),
});
describe('playlist links and input boundaries', () => {
  it.each([
    'https://www.youtube.com/playlist?list=PLabc_123',
    'https://music.youtube.com/watch?v=abcdefghijk&list=PLabc_123',
    'https://youtu.be/abcdefghijk?list=PLabc_123',
  ])('accepts and canonicalizes %s', (url) =>
    expect(parsePlaylistUrl(url)?.url).toBe('https://www.youtube.com/playlist?list=PLabc_123'),
  );
  it.each([
    'https://youtube.com.evil.test/?list=PLabc',
    'http://localhost/?list=PLabc',
    'file:///playlist?list=PLabc',
    'https://u:p@youtube.com/?list=PLabc',
    'https://youtube.com:8080/?list=PLabc',
    'https://www.youtube.com/watch?v=abcdefghijk',
  ])('rejects unsupported URL %s', (url) => expect(parsePlaylistUrl(url)).toBeNull());
  it('recognizes Mix snapshots while keeping private special lists unsupported', () => {
    expect(
      parsePlaylistUrl('https://youtube.com/watch?v=abcdefghijk&list=RDabcdefghijk')?.unsupported,
    ).toBe(false);
    expect(parsePlaylistUrl('https://youtube.com/playlist?list=RDabcdefghijk')).toMatchObject({
      mix: true,
      videoId: 'abcdefghijk',
      url: 'https://www.youtube.com/watch?v=abcdefghijk&list=RDabcdefghijk',
    });
    expect(parsePlaylistUrl('https://youtube.com/playlist?list=WL')?.unsupported).toBe(true);
    expect(parsePlaylistUrl('https://youtube.com/playlist?list=LL')?.unsupported).toBe(true);
  });
  it('rejects duplicate IDs and overlarge payloads at the HTTP contract', () => {
    expect(
      playlistQueueSchema.safeParse({ video_ids: ['abcdefghijk', 'abcdefghijk'] }).success,
    ).toBe(false);
    expect(
      playlistMutationSchema.safeParse({
        action: 'playlist.save',
        name: 'Test',
        video_ids: Array.from({ length: 501 }, (_, i) => 'video' + String(i).padStart(6, '0')),
      }).success,
    ).toBe(false);
  });
});
describe('YouTube playlist import', () => {
  it('uses playlistItems pagination, preserves provider order and filters unavailable videos', async () => {
    const calls: URL[] = [];
    const fetcher = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      calls.push(url);
      const type = url.pathname.split('/').at(-1);
      return Response.json(
        type === 'playlists'
          ? { items: [{ snippet: { title: 'Evening' }, contentDetails: { itemCount: 64 } }] }
          : type === 'playlistItems'
            ? {
                nextPageToken: 'page-b',
                items: ['bbbbbbbbbbb', 'aaaaaaaaaaa', 'ccccccccccc'].map((videoId) => ({
                  contentDetails: { videoId },
                })),
              }
            : {
                items: [
                  raw('aaaaaaaaaaa'),
                  raw('bbbbbbbbbbb'),
                  {
                    ...raw('ccccccccccc'),
                    status: {
                      embeddable: false,
                      privacyStatus: 'public',
                      uploadStatus: 'processed',
                    },
                  },
                ],
              },
      );
    });
    const result = await new YouTubeService('fixture-key', fetcher as typeof fetch).playlist(
      'PLtest',
      'page-a',
    );
    expect(result.items.map((s) => s.youtube_video_id)).toEqual(['bbbbbbbbbbb', 'aaaaaaaaaaa']);
    expect(result.unavailable).toBe(1);
    expect(result.total).toBe(64);
    expect(result.next_page_token).toBe('page-b');
    expect(
      calls.find((c) => c.pathname.endsWith('playlistItems'))?.searchParams.get('pageToken'),
    ).toBe('page-a');
    expect(calls.every((c) => c.origin === 'https://www.googleapis.com')).toBe(true);
  });
  it('reports private/missing playlists and upstream quota distinctly', async () => {
    const privateApi = new YouTubeService(
      'key',
      vi.fn(async () =>
        Response.json({ error: { errors: [{ reason: 'playlistNotFound' }] } }, { status: 404 }),
      ),
    );
    await expect(privateApi.playlist('PLmissing')).rejects.toMatchObject({
      code: 'PLAYLIST_INACCESSIBLE',
    });
    const quotaApi = new YouTubeService(
      'key',
      vi.fn(async () =>
        Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 }),
      ),
    );
    await expect(quotaApi.playlist('PLquota')).rejects.toMatchObject({
      code: 'YOUTUBE_QUOTA_EXCEEDED',
    });
  });
  it('supports embeddable unlisted videos accessed through a shared playlist', async () => {
    const api = new YouTubeService(
      'key',
      vi.fn(async () =>
        Response.json({
          items: [
            {
              ...raw('aaaaaaaaaaa'),
              status: { embeddable: true, privacyStatus: 'unlisted', uploadStatus: 'processed' },
            },
          ],
        }),
      ),
    );
    expect(await api.videos(['aaaaaaaaaaa'])).toHaveLength(1);
  });
});
describe('playlist service', () => {
  function setup() {
    const call = vi.fn(async (name: string) => (name === 'playlist_known_songs' ? [] : null));
    const store = { call, consume: vi.fn(), requireMember: vi.fn() } as unknown as RoomStore;
    const youtube = {
      video: vi.fn(),
      search: vi.fn(),
      popularMusic: vi.fn(),
      videos: vi.fn(async (ids: string[]) => ids.map(song)),
      playlist: vi.fn(),
      mix: vi.fn(),
    };
    return { call, store, youtube, service: new PlaylistService(store, 'actor', youtube) };
  }
  it('serves a cached preview without spending YouTube quota', async () => {
    const x = setup(),
      page = {
        playlist_id: 'PLabc',
        items: [song('aaaaaaaaaaa')],
        title: 'Saved',
        total: 1,
        unavailable: 0,
      };
    x.call.mockResolvedValueOnce(page as never);
    expect(await x.service.importPage('https://youtube.com/playlist?list=PLabc')).toEqual(page);
    expect(x.youtube.playlist).not.toHaveBeenCalled();
  });
  it('verifies uncached songs in batches of at most 50, preserving requested order', async () => {
    const x = setup(),
      ids = Array.from({ length: 160 }, (_, i) => 'video' + String(i).padStart(6, '0'));
    expect((await x.service.prepare(ids)).items.map((s) => s.youtube_video_id)).toEqual(ids);
    expect(x.youtube.videos.mock.calls.every(([ids]) => ids.length <= 50)).toBe(true);
    expect(x.call.mock.calls.filter(([name]) => name === 'playlist_cache_songs')).toHaveLength(2);
  });
  it('reads and caches the Mix snapshot separately for its starting video', async () => {
    const x = setup();
    const page = {
      playlist_id: 'RDabcdefghijk',
      title: 'Mix',
      total: 2,
      items: [song('abcdefghijk'), song('bbbbbbbbbbb')],
      unavailable: 0,
      source_kind: 'mix',
    };
    x.youtube.mix.mockResolvedValue(page);
    expect(
      await x.service.importPage('https://youtube.com/watch?v=bbbbbbbbbbb&list=RDabcdefghijk'),
    ).toEqual(page);
    expect(x.youtube.mix).toHaveBeenCalledWith('RDabcdefghijk', 'bbbbbbbbbbb');
    expect(x.youtube.playlist).not.toHaveBeenCalled();
    expect(x.call).toHaveBeenCalledWith('playlist_import_cache', {
      p_actor: 'actor',
      p_key: 'mix:RDabcdefghijk:bbbbbbbbbbb',
      p_payload: page,
    });
  });
  it('does not cache a failed Mix or substitute a single starting video', async () => {
    const x = setup();
    x.youtube.mix.mockRejectedValue(new Error('YOUTUBE_MIX_UNAVAILABLE'));
    await expect(
      x.service.importPage('https://youtube.com/playlist?list=RDabcdefghijk'),
    ).rejects.toThrow('YOUTUBE_MIX_UNAVAILABLE');
    expect(x.youtube.video).not.toHaveBeenCalled();
    expect(x.call).not.toHaveBeenCalledWith(
      'playlist_import_cache',
      expect.objectContaining({ p_payload: expect.anything() }),
    );
  });
  it('requires a starting video for non-video Mix IDs and refuses fake continuations', async () => {
    const x = setup();
    await expect(
      x.service.importPage('https://youtube.com/playlist?list=RDMM'),
    ).rejects.toMatchObject({ code: 'YOUTUBE_MIX_SEED_REQUIRED' });
    await expect(
      x.service.importPage('https://youtube.com/playlist?list=RDabcdefghijk', 'next'),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(x.call).not.toHaveBeenCalled();
  });
  it('saves Mix tracks as an ordinary playlist with its canonical source link', async () => {
    const x = setup();
    await x.service.execute(
      {
        action: 'playlist.save',
        name: 'My Mix',
        video_ids: ['abcdefghijk', 'bbbbbbbbbbb'],
        source_url: 'https://youtube.com/watch?v=abcdefghijk&list=RDabcdefghijk&start_radio=1',
      },
      'receipt',
    );
    expect(x.call).toHaveBeenCalledWith(
      'library_command',
      expect.objectContaining({
        p_command: expect.objectContaining({
          source_url: 'https://www.youtube.com/watch?v=abcdefghijk&list=RDabcdefghijk',
          video_ids: ['abcdefghijk', 'bbbbbbbbbbb'],
        }),
      }),
    );
  });
  it('does not fetch YouTube for an unauthorized room preview', async () => {
    const x = setup();
    vi.mocked(x.store.requireMember).mockRejectedValueOnce(new Error('PERMISSION_DENIED'));
    await expect(x.service.previewQueue('other-room', ['aaaaaaaaaaa'])).rejects.toThrow(
      'PERMISSION_DENIED',
    );
    expect(x.youtube.videos).not.toHaveBeenCalled();
  });
  it('does not turn provider failures into false unavailable results or commit a partial save', async () => {
    const x = setup();
    x.youtube.videos.mockRejectedValueOnce(new Error('QUOTA'));
    await expect(
      x.service.execute(
        { action: 'playlist.save', name: 'Mix', video_ids: ['aaaaaaaaaaa'] },
        'key',
      ),
    ).rejects.toThrow('QUOTA');
    expect(x.call.mock.calls.some(([name]) => name === 'library_command')).toBe(false);
  });
});
