import { z } from 'zod';
import type { Playlist, Song } from './contracts';
import { uuid } from './contracts';

export const playlistLimit = 500;
export const videoId = z.string().regex(/^[\w-]{11}$/);
const videos = z
  .array(videoId)
  .min(1)
  .max(playlistLimit)
  .refine((v) => new Set(v).size === v.length);
export const playlistMutationSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('playlist.save'),
      id: uuid.optional(),
      name: z.string().trim().min(1).max(80).optional(),
      room_id: uuid.optional(),
      video_ids: videos,
      source_url: z.string().max(300).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('playlist.reorder'),
      id: uuid,
      item_ids: z.array(uuid).max(playlistLimit),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({ action: z.literal('playlist.settings'), id: uuid, collaborative: z.boolean() })
    .strict(),
]);
export const playlistImportSchema = z
  .object({ url: z.string().max(2048), page_token: z.string().max(1024).optional() })
  .strict();
export const playlistQueueSchema = z
  .object({
    video_ids: videos,
    mode: z.enum(['append', 'replace']).default('append'),
    sequential: z.boolean().default(false),
    expected_queue: z.array(uuid).max(500).optional(),
  })
  .strict();
export type PlaylistMutation = z.infer<typeof playlistMutationSchema>;
export type PlaylistQueue = z.infer<typeof playlistQueueSchema>;
export interface SavedPlaylist extends Playlist {
  user_id: string;
  room_id: string | null;
  collaborative: boolean;
  revision: number;
  can_edit: boolean;
  can_manage: boolean;
  source_url: string | null;
  updated_at: string;
}
export interface RecentSong {
  song: Song;
  last_played_at: string;
  play_count: number;
}
export interface PlaylistWorkspace {
  playlists: SavedPlaylist[];
  recent: RecentSong[];
}
export interface ImportPage {
  playlist_id: string;
  title: string;
  total: number;
  items: Song[];
  unavailable: number;
  next_page_token?: string;
  source_kind?: 'playlist' | 'mix';
  snapshot_at?: string;
}
export interface QueueBatchResult {
  added: number;
  skipped: { video_id: string; reason: string }[];
}

/** Parse only supported YouTube hosts. Never fetch a caller-supplied URL. */
export function parsePlaylistUrl(
  input: string,
): { id: string; url: string; unsupported: boolean; mix: boolean; videoId?: string } | null {
  try {
    const url = new URL(input.trim());
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      ![
        'youtube.com',
        'www.youtube.com',
        'm.youtube.com',
        'music.youtube.com',
        'youtu.be',
      ].includes(url.hostname)
    )
      return null;
    const id = url.searchParams.get('list');
    if (!id || !/^[\w-]{2,150}$/.test(id)) return null;
    const mix = id.startsWith('RD');
    const candidate =
      url.hostname === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v');
    const seed =
      candidate && /^[\w-]{11}$/.test(candidate)
        ? candidate
        : /^RD[\w-]{11}$/.test(id)
          ? id.slice(2)
          : undefined;
    return {
      id,
      url:
        mix && seed
          ? `https://www.youtube.com/watch?v=${seed}&list=${encodeURIComponent(id)}`
          : `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`,
      unsupported: /^(WL|LL)$/.test(id),
      mix,
      ...(mix && seed ? { videoId: seed } : {}),
    };
  } catch {
    return null;
  }
}

/** Fisher-Yates changes this listening session, never the saved order. */
export function shuffled<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
