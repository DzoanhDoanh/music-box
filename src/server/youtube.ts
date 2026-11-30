import { z } from 'zod';
import { AppError, durationSeconds } from '../shared/domain';
import type { MusicRegion, Song } from '../shared/contracts';
import type { ImportPage } from '../shared/playlists';
import { readMixSnapshot } from './youtube-mix';
const videoSchema = z.object({
  id: z.string(),
  snippet: z.object({
    title: z.string(),
    channelTitle: z.string(),
    liveBroadcastContent: z.string(),
    thumbnails: z.record(z.string(), z.object({ url: z.url() })),
  }),
  contentDetails: z.object({
    duration: z.string(),
    contentRating: z.record(z.string(), z.string()).optional(),
    regionRestriction: z
      .object({ allowed: z.array(z.string()).optional(), blocked: z.array(z.string()).optional() })
      .optional(),
  }),
  status: z.object({
    embeddable: z.boolean(),
    privacyStatus: z.string(),
    uploadStatus: z.string(),
  }),
});
export interface YouTubePort {
  video(id: string): Promise<Song>;
  search(query: string): Promise<Song[]>;
  popularMusic(region?: MusicRegion): Promise<Song[]>;
  videos?(ids: string[]): Promise<Song[]>;
  playlist?(id: string, pageToken?: string): Promise<ImportPage>;
  mix?(id: string, seed: string): Promise<ImportPage>;
}
export class YouTubeService implements YouTubePort {
  constructor(
    private key: string,
    private request: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}
  private async call(path: string, params: Record<string, string>): Promise<unknown> {
    if (!this.key) throw new AppError('YOUTUBE_UNAVAILABLE', 503);
    const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
    Object.entries({ ...params, key: this.key }).forEach(([key, value]) =>
      url.searchParams.set(key, value),
    );
    let response: Response;
    try {
      response = await this.request(url, { signal: AbortSignal.timeout(8000) });
    } catch (error) {
      console.warn(
        JSON.stringify({
          service: 'youtube',
          operation: path,
          failure: error instanceof Error ? error.name : 'NETWORK_ERROR',
          detail:
            error instanceof Error
              ? error.message.replaceAll(this.key, '[redacted]').slice(0, 240)
              : undefined,
        }),
      );
      throw new AppError('YOUTUBE_UNAVAILABLE', 503);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const text = JSON.stringify(body);
      const quota = /quotaExceeded|dailyLimitExceeded/.test(text);
      if (path === 'playlistItems' || path === 'playlists') {
        if (/playlistNotFound|playlistItemsNotAccessible|playlistForbidden|forbidden/.test(text))
          throw new AppError('PLAYLIST_INACCESSIBLE', 404);
      }
      console.warn(
        JSON.stringify({
          service: 'youtube',
          operation: path,
          status: response.status,
          reasons: Array.isArray(body?.error?.errors)
            ? body.error.errors
                .map((item: { reason?: unknown } | null) => item?.reason)
                .filter(
                  (reason: unknown) => typeof reason === 'string' && /^[\w]{1,64}$/.test(reason),
                )
            : undefined,
        }),
      );
      throw new AppError(
        quota ? 'YOUTUBE_QUOTA_EXCEEDED' : 'YOUTUBE_UNAVAILABLE',
        quota ? 429 : 503,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new AppError('YOUTUBE_UNAVAILABLE', 503);
    }
  }
  private parse<T>(schema: z.ZodType<T>, body: unknown): T {
    const result = schema.safeParse(body);
    // Invalid provider data is an upstream failure, never a bad user request.
    if (!result.success) throw new AppError('YOUTUBE_UNAVAILABLE', 503);
    return result.data;
  }
  private normalize(raw: unknown): Song | null {
    const parsed = videoSchema.safeParse(raw);
    if (!parsed.success) return null;
    const v = parsed.data,
      duration = durationSeconds(v.contentDetails.duration);
    // Chart origin (US/KR/JP) is independent of the audience's playback country.
    const restriction = v.contentDetails.regionRestriction;
    const blockedInVietnam =
      restriction?.blocked?.includes('VN') ||
      (restriction?.allowed !== undefined && !restriction.allowed.includes('VN'));
    if (
      !v.status.embeddable ||
      !['public', 'unlisted'].includes(v.status.privacyStatus) ||
      v.status.uploadStatus !== 'processed' ||
      v.snippet.liveBroadcastContent !== 'none' ||
      !duration ||
      v.contentDetails.contentRating?.ytRating === 'ytAgeRestricted' ||
      blockedInVietnam
    )
      return null;
    return {
      youtube_video_id: v.id,
      title: v.snippet.title,
      channel: v.snippet.channelTitle,
      thumbnail: v.snippet.thumbnails.medium?.url ?? `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
      duration,
      verified_at: new Date().toISOString(),
    };
  }
  async video(id: string): Promise<Song> {
    const body = this.parse(
      z.object({ items: z.array(z.unknown()) }),
      await this.call('videos', { id, part: 'snippet,contentDetails,status' }),
    );
    const song = this.normalize(body.items[0]);
    if (!song) throw new AppError('VIDEO_UNAVAILABLE');
    return song;
  }
  async videos(ids: string[]): Promise<Song[]> {
    if (!ids.length) return [];
    if (ids.length > 50) throw new AppError('INVALID_INPUT');
    const body = this.parse(
      z.object({ items: z.array(z.unknown()) }),
      await this.call('videos', {
        id: [...new Set(ids)].join(','),
        part: 'snippet,contentDetails,status',
      }),
    );
    return body.items.map((v) => this.normalize(v)).filter((v): v is Song => v !== null);
  }
  async playlist(id: string, pageToken?: string): Promise<ImportPage> {
    const [metadata, page] = await Promise.all([
      this.call('playlists', { id, part: 'snippet,contentDetails' }),
      this.call('playlistItems', {
        playlistId: id,
        part: 'contentDetails',
        maxResults: '50',
        ...(pageToken ? { pageToken } : {}),
      }),
    ]);
    const info = this.parse(
      z.object({
        items: z.array(
          z.object({
            snippet: z.object({ title: z.string() }),
            contentDetails: z.object({ itemCount: z.number() }),
          }),
        ),
      }),
      metadata,
    ).items[0];
    if (!info) throw new AppError('PLAYLIST_INACCESSIBLE', 404);
    const entries = this.parse(
      z.object({
        nextPageToken: z.string().optional(),
        items: z.array(z.object({ contentDetails: z.object({ videoId: z.string() }) })),
      }),
      page,
    );
    const ids = entries.items.map((i) => i.contentDetails.videoId);
    const songs = new Map((await this.videos(ids)).map((s) => [s.youtube_video_id, s]));
    return {
      playlist_id: id,
      title: info.snippet.title,
      total: info.contentDetails.itemCount,
      items: ids.map((id) => songs.get(id)).filter((s): s is Song => Boolean(s)),
      unavailable: ids.filter((id) => !songs.has(id)).length,
      next_page_token: entries.nextPageToken,
    };
  }
  async mix(id: string, seed: string): Promise<ImportPage> {
    const snapshot = await readMixSnapshot(id, seed, this.request);
    const songs = new Map((await this.videos(snapshot.ids)).map((s) => [s.youtube_video_id, s]));
    return {
      playlist_id: id,
      title: snapshot.title,
      total: snapshot.ids.length + snapshot.unavailable,
      items: snapshot.ids.map((id) => songs.get(id)).filter((s): s is Song => Boolean(s)),
      unavailable: snapshot.unavailable + snapshot.ids.filter((id) => !songs.has(id)).length,
      source_kind: 'mix',
      snapshot_at: snapshot.snapshot_at,
    };
  }
  async popularMusic(region: MusicRegion = 'VN'): Promise<Song[]> {
    const body = this.parse(
      z.object({ items: z.array(z.unknown()) }),
      await this.call('videos', {
        part: 'snippet,contentDetails,status',
        chart: 'mostPopular',
        regionCode: region,
        videoCategoryId: '10',
        maxResults: '50',
      }),
    );
    return body.items
      .map((video) => this.normalize(video))
      .filter((song): song is Song => song !== null);
  }
  async search(query: string): Promise<Song[]> {
    const search = this.parse(
      z.object({ items: z.array(z.object({ id: z.object({ videoId: z.string() }) })) }),
      await this.call('search', {
        q: query,
        part: 'snippet',
        type: 'video',
        videoEmbeddable: 'true',
        regionCode: 'VN',
        maxResults: '12',
        safeSearch: 'moderate',
      }),
    );
    if (!search.items.length) return [];
    const videos = this.parse(
      z.object({ items: z.array(z.unknown()) }),
      await this.call('videos', {
        id: search.items.map((i) => i.id.videoId).join(','),
        part: 'snippet,contentDetails,status',
      }),
    );
    return videos.items.map((v) => this.normalize(v)).filter((v): v is Song => v !== null);
  }
}
