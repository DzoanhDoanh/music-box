import { describe, expect, it, vi } from 'vitest';
import { readMixSnapshot } from '../../src/server/youtube-mix';
import { YouTubeService } from '../../src/server/youtube';
import { parsePlaylistUrl } from '../../src/shared/playlists';

const mixId = 'RDQN1UbY3S_SM',
  seed = 'QN1UbY3S_SM';
const ids = [seed, 'OkaE2w3J7UU', 'c8qRXTEWUEM'];
const entry = (videoId: string) => ({ playlistPanelVideoRenderer: { videoId } });
const payload = (contents: unknown[], id = mixId) => ({
  contents: {
    twoColumnWatchNextResults: {
      playlist: {
        playlist: {
          playlistId: id,
          title: 'Mix: "A}B" \\ Nhạc',
          contents,
        },
      },
    },
  },
  unrelatedRecommendations: [entry('ZZZZZZZZZZZ')],
});
const html = (data: unknown, windowStyle = false) =>
  `<html><script>${windowStyle ? 'window["ytInitialData"]' : 'var ytInitialData'} = ${JSON.stringify(data)};</script><script>notJson()</script></html>`;
const response = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

describe('public YouTube Mix snapshots', () => {
  it.each([false, true])(
    'reads only the requested panel, handles JSON strings and preserves order (%s)',
    async (windowStyle) => {
      const request = vi.fn(async () =>
        response(
          html(
            payload([
              entry(ids[0]),
              { playlistPanelVideoWrapperRenderer: { primaryRenderer: entry(ids[1]) } },
              entry(ids[2]),
              entry(ids[0]),
              { continuationItemRenderer: {} },
              { playlistPanelVideoRenderer: {} },
            ]),
            windowStyle,
          ),
        ),
      );
      const result = await readMixSnapshot(mixId, seed, request);
      expect(result).toMatchObject({
        ids: [...ids, seed],
        unavailable: 1,
        title: 'Mix: "A}B" \\ Nhạc',
      });
      expect(new Date(result.snapshot_at).getTime()).toBeGreaterThan(0);
      expect(request).toHaveBeenCalledWith(
        new URL(`https://www.youtube.com/watch?v=${seed}&list=${mixId}&hl=vi&gl=VN`),
        expect.objectContaining({ redirect: 'manual', credentials: 'omit' }),
      );
    },
  );
  it('bounds infinite mixes to the currently returned first 50 entries', async () => {
    const result = await readMixSnapshot(mixId, seed, async () =>
      response(
        html(
          payload(
            Array.from({ length: 100 }, (_, i) => entry('video' + String(i).padStart(6, '0'))),
          ),
        ),
      ),
    );
    expect(result.ids).toHaveLength(50);
    expect(result.ids.at(-1)).toBe('video000049');
  });
  it.each([
    '<html>Sign in to confirm / consent required</html>',
    '<script>var ytInitialData = {invalid json};</script>',
    html({ related: ids.map(entry) }),
    html(payload(ids.map(entry), 'RDdifferent')),
    html(payload([])),
    html(payload([entry('invalid')])),
  ])('fails explicitly for inaccessible or changed provider pages', async (body) => {
    await expect(readMixSnapshot(mixId, seed, async () => response(body))).rejects.toMatchObject({
      code: 'YOUTUBE_MIX_UNAVAILABLE',
    });
  });
  it.each([403, 429, 500])(
    'reports upstream status %s without returning fake songs',
    async (status) => {
      await expect(
        readMixSnapshot(mixId, seed, async () => new Response('blocked', { status })),
      ).rejects.toMatchObject({ code: 'YOUTUBE_MIX_UNAVAILABLE' });
    },
  );
  it('reports network failures and does not follow redirects', async () => {
    await expect(
      readMixSnapshot(mixId, seed, async () => {
        throw new TypeError('fetch failed');
      }),
    ).rejects.toMatchObject({ code: 'YOUTUBE_MIX_UNAVAILABLE' });
    await expect(
      readMixSnapshot(
        mixId,
        seed,
        async () => new Response('', { status: 302, headers: { location: 'https://other.test/' } }),
      ),
    ).rejects.toMatchObject({ code: 'YOUTUBE_MIX_UNAVAILABLE' });
  });
  it('cancels streamed provider bodies over the size limit', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
      cancel,
    });
    await expect(
      readMixSnapshot(
        mixId,
        seed,
        async () => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
      ),
    ).rejects.toMatchObject({ code: 'YOUTUBE_MIX_UNAVAILABLE' });
    expect(cancel).toHaveBeenCalled();
  });
  it('rejects arbitrary URLs/IDs before any network request', async () => {
    const request = vi.fn();
    await expect(readMixSnapshot('https://localhost', seed, request)).rejects.toMatchObject({
      code: 'PLAYLIST_LINK_INVALID',
    });
    await expect(readMixSnapshot(mixId, 'bad&v=value', request)).rejects.toMatchObject({
      code: 'PLAYLIST_LINK_INVALID',
    });
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    `https://www.youtube.com/watch?v=${seed}&list=${mixId}&start_radio=1`,
    `https://music.youtube.com/watch?v=${seed}&list=${mixId}`,
    `https://youtu.be/${seed}?list=${mixId}`,
    `https://www.youtube.com/playlist?list=${mixId}`,
  ])('keeps the Mix seed in a canonical safe link: %s', (url) => {
    expect(parsePlaylistUrl(url)).toEqual({
      id: mixId,
      url: `https://www.youtube.com/watch?v=${seed}&list=${mixId}`,
      mix: true,
      videoId: seed,
      unsupported: false,
    });
  });
  it('verifies embed eligibility with the official video API and retains snapshot order', async () => {
    const requests: URL[] = [];
    const api = new YouTubeService('fixture-key', async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      if (url.hostname === 'www.youtube.com') return response(html(payload(ids.map(entry))));
      return Response.json({
        items: [ids[1], ids[0]].map((id) => ({
          id,
          snippet: {
            title: id,
            channelTitle: 'Artist',
            thumbnails: {},
            liveBroadcastContent: 'none',
          },
          contentDetails: { duration: 'PT3M' },
          status: { privacyStatus: 'public', embeddable: true, uploadStatus: 'processed' },
        })),
      });
    });
    const result = await api.mix(mixId, seed);
    expect(result.items.map((s) => s.youtube_video_id)).toEqual(ids.slice(0, 2));
    expect(result).toMatchObject({ source_kind: 'mix', total: 3, unavailable: 1 });
    expect(result.next_page_token).toBeUndefined();
    expect(requests).toHaveLength(2);
    expect(requests[1].pathname).toBe('/youtube/v3/videos');
  });
  it('does not disguise a metadata quota failure as an empty Mix', async () => {
    const api = new YouTubeService('fixture-key', async (input) => {
      if (new URL(String(input)).hostname === 'www.youtube.com')
        return response(html(payload(ids.map(entry))));
      return Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 });
    });
    await expect(api.mix(mixId, seed)).rejects.toMatchObject({ code: 'YOUTUBE_QUOTA_EXCEEDED' });
  });
});
