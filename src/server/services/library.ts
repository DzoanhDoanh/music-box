import type { z } from 'zod';
import type { librarySchema } from '../../shared/contracts';
import type { ReadModel, RoomStore } from '../ports';
import type { YouTubePort } from '../youtube';
import { AppError } from '../../shared/domain';
import type { Song } from '../../shared/contracts';
import {
  parsePlaylistUrl,
  type PlaylistMutation,
  type PlaylistQueue,
  type ImportPage,
  type PlaylistWorkspace,
} from '../../shared/playlists';

export class PlaylistService {
  constructor(
    private store: RoomStore,
    private actor: string,
    private youtube?: YouTubePort,
  ) {}
  read() {
    return this.store.library(this.actor);
  }
  async execute(command: z.infer<typeof librarySchema> | PlaylistMutation, key: string) {
    if (command.action === 'playlist.save' || command.action === 'playlist.add') {
      if (command.action === 'playlist.save' && !command.id && !command.name)
        throw new AppError('INVALID_INPUT');
      if ('source_url' in command && command.source_url) {
        const source = parsePlaylistUrl(command.source_url);
        if (!source || source.unsupported) throw new AppError('PLAYLIST_LINK_INVALID');
        command = { ...command, source_url: source.url };
      }
      const result = await this.prepare(
        command.action === 'playlist.save' ? command.video_ids : [command.video_id],
      );
      if (result.unavailable.length) throw new AppError('VIDEO_UNAVAILABLE');
    }
    return this.store.call<ReadModel>('library_command', {
      p_actor: this.actor,
      p_request: key,
      p_command: command,
    });
  }
  workspace(room: string) {
    return this.store.call<PlaylistWorkspace>('playlist_workspace', {
      p_actor: this.actor,
      p_room: room,
    });
  }
  async importPage(url: string, pageToken?: string) {
    const parsed = parsePlaylistUrl(url);
    if (!parsed) throw new AppError('PLAYLIST_LINK_INVALID');
    if (parsed.unsupported) throw new AppError('PLAYLIST_UNSUPPORTED');
    if (parsed.mix && !parsed.videoId) throw new AppError('YOUTUBE_MIX_SEED_REQUIRED');
    if (parsed.mix && pageToken) throw new AppError('INVALID_INPUT');
    const cacheKey = parsed.mix
      ? `mix:${parsed.id}:${parsed.videoId}`
      : `${parsed.id}:${pageToken ?? ''}`;
    const params = { p_actor: this.actor, p_key: cacheKey };
    const cached = await this.store.call<ImportPage | null>('playlist_import_cache', params);
    if (cached) return cached;
    await this.store.consume(`playlist-import:${this.actor}`, 30);
    if (parsed.mix ? !this.youtube?.mix : !this.youtube?.playlist)
      throw new AppError('YOUTUBE_UNAVAILABLE', 503);
    const page = parsed.mix
      ? await this.youtube!.mix!(parsed.id, parsed.videoId!)
      : await this.youtube!.playlist!(parsed.id, pageToken);
    await this.cacheSongs(page.items);
    await this.store.call('playlist_import_cache', { ...params, p_payload: page });
    return page;
  }
  private async cacheSongs(songs: Song[]) {
    if (songs.length)
      await this.store.call('playlist_cache_songs', {
        p_songs: [...new Map(songs.map((s) => [s.youtube_video_id, s])).values()],
      });
  }
  async prepare(ids: string[]) {
    const unique = [...new Set(ids)];
    const known = await this.store.call<Song[]>('playlist_known_songs', { p_ids: unique });
    const map = new Map(known.map((s) => [s.youtube_video_id, s]));
    const missing = unique.filter((id) => !map.has(id));
    if (missing.length) {
      await this.store.consume(`playlist-verify:${this.actor}`, 20);
      if (!this.youtube?.videos) throw new AppError('YOUTUBE_UNAVAILABLE', 503);
      // Bounded concurrency: quota errors propagate instead of marking videos unavailable.
      for (let i = 0; i < missing.length; i += 150) {
        const groups = [0, 50, 100].map((offset) =>
          missing.slice(i + offset, Math.min(i + offset + 50, i + 150)),
        );
        const found = (await Promise.all(groups.map((ids) => this.youtube!.videos!(ids)))).flat();
        await this.cacheSongs(found);
        for (const song of found) map.set(song.youtube_video_id, song);
      }
    }
    return {
      items: unique.map((id) => map.get(id)).filter((s): s is Song => Boolean(s)),
      unavailable: unique.filter((id) => !map.has(id)),
    };
  }
  async previewQueue(room: string, ids: string[]) {
    await this.store.requireMember(this.actor, room);
    return this.prepare(ids);
  }
  async enqueue(room: string, command: PlaylistQueue, key: string) {
    // Commit only the selection already checked by the preview. SQL rechecks room rules,
    // freshness and authorization under the same lock as ordinary queue commands.
    return this.store.call('playlist_enqueue', {
      p_actor: this.actor,
      p_room: room,
      p_request: key,
      p_command: command,
    });
  }
  async export() {
    await this.store.consume(`export:${this.actor}`, 2, 3600);
    return this.store.exportData(this.actor);
  }
}
