import { z } from 'zod';
import { AppError } from '../shared/domain';

// A Mix is an infinite, personalized queue. Read one anonymous public snapshot;
// never follow its continuations, use user cookies or substitute search results.
export const mixSnapshotLimit = 50;
const maxPageBytes = 6 * 1024 * 1024;
const video = z.object({ videoId: z.string().optional() });
const pageSchema = z.object({
  contents: z.object({
    twoColumnWatchNextResults: z.object({
      playlist: z.object({
        playlist: z.object({
          playlistId: z.string(),
          title: z.string().max(1000).optional(),
          contents: z.array(
            z.object({
              playlistPanelVideoRenderer: video.optional(),
              playlistPanelVideoWrapperRenderer: z
                .object({
                  primaryRenderer: z.object({ playlistPanelVideoRenderer: video.optional() }),
                })
                .optional(),
            }),
          ),
        }),
      }),
    }),
  }),
});

function initialData(html: string): unknown {
  const marker = /(?:\bvar\s+ytInitialData\s*=|window\[(["'])ytInitialData\1\]\s*=)\s*\{/g;
  const match = marker.exec(html);
  if (!match) return null;
  const start = marker.lastIndex - 1;
  let depth = 0,
    quoted = false,
    escaped = false;
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function boundedText(response: Response) {
  if (!response.body || Number(response.headers.get('content-length')) > maxPageBytes) {
    await response.body?.cancel();
    throw new AppError('YOUTUBE_MIX_UNAVAILABLE', 502);
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let bytes = 0,
    text = '',
    complete = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        complete = true;
        break;
      }
      bytes += chunk.value.byteLength;
      if (bytes > maxPageBytes) throw new AppError('YOUTUBE_MIX_UNAVAILABLE', 502);
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readMixSnapshot(id: string, seed: string, request: typeof fetch) {
  if (!/^RD[\w-]{0,148}$/.test(id) || !/^[\w-]{11}$/.test(seed))
    throw new AppError('PLAYLIST_LINK_INVALID');
  const url = new URL('https://www.youtube.com/watch');
  url.search = new URLSearchParams({ v: seed, list: id, hl: 'vi', gl: 'VN' }).toString();
  let html: string;
  try {
    const response = await request(url, {
      signal: AbortSignal.timeout(10000),
      // workerd supports manual/follow only. Reject 3xx below without following it.
      redirect: 'manual',
      credentials: 'omit',
      headers: { Accept: 'text/html', 'Accept-Language': 'vi,en;q=0.8' },
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel();
      throw new AppError('YOUTUBE_MIX_UNAVAILABLE', 502);
    }
    html = await boundedText(response);
  } catch {
    throw new AppError('YOUTUBE_MIX_UNAVAILABLE', 502);
  }
  const result = pageSchema.safeParse(initialData(html));
  if (!result.success) throw new AppError('YOUTUBE_MIX_UNAVAILABLE', 502);
  const playlist = result.data.contents.twoColumnWatchNextResults.playlist.playlist;
  if (playlist.playlistId !== id) throw new AppError('YOUTUBE_MIX_UNAVAILABLE', 502);
  const entries = playlist.contents
    .flatMap((entry) => {
      const item =
        entry.playlistPanelVideoRenderer ??
        entry.playlistPanelVideoWrapperRenderer?.primaryRenderer.playlistPanelVideoRenderer;
      return item ? [item] : [];
    })
    .slice(0, mixSnapshotLimit);
  const ids = entries.flatMap((entry) =>
    entry.videoId && /^[\w-]{11}$/.test(entry.videoId) ? [entry.videoId] : [],
  );
  if (!ids.length) throw new AppError('YOUTUBE_MIX_UNAVAILABLE', 502);
  return {
    title: playlist.title?.trim() || 'Mix từ YouTube',
    ids,
    unavailable: entries.length - ids.length,
    snapshot_at: new Date().toISOString(),
  };
}
