import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowUpRight,
  Clock3,
  Heart,
  ListMusic,
  Music2,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Users,
  Youtube,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Library as LibraryData, RoomCommand, Snapshot, Song } from '../../shared/contracts';
import type { PlaylistWorkspace } from '../../shared/playlists';
import { formatTime, orderQueue } from '../../shared/domain';
import { api, supabase } from '../lib/api';
import { RealtimeService } from '../lib/realtime';
import { useLibraryMutation } from '../lib/useLibraryMutation';
import { AsyncButton, Button, Confirm, Empty, ErrorState, Loading, Modal } from './ui';
import SaveToPlaylist from './SaveToPlaylist';
import PlaylistImport from './PlaylistImport';
import PlaylistAddSongs from './PlaylistAddSongs';
import PlaylistQueue from './PlaylistQueue';
import LibraryProfile from './LibraryProfile';
import QueueDragHandle from './QueueDragHandle';
import './library.css';

function Artwork({ songs, kind = 'personal' }: { songs: Song[]; kind?: string }) {
  const covers = [...new Set(songs.map((s) => s.thumbnail))].slice(0, 4);
  return (
    <div className={`collection-art collection-art-${kind}`} data-count={covers.length}>
      {covers.length ? (
        covers.map((src, i) => <img src={src} key={`${src}:${i}`} alt="" loading="lazy" />)
      ) : (
        <Music2 size={44} strokeWidth={1.3} />
      )}
      <span className="collection-art-symbol">
        <ListMusic size={20} />
      </span>
    </div>
  );
}

export default function Library({
  execute,
  snapshot,
  onStart,
}: {
  execute: (c: RoomCommand, options?: { feedback?: boolean }) => Promise<unknown>;
  snapshot: Snapshot;
  onStart?: () => Promise<unknown>;
}) {
  const client = useQueryClient(),
    roomId = snapshot.room.id,
    manager = snapshot.role !== 'member';
  const saveLibrary = useLibraryMutation();
  const query = useQuery({ queryKey: ['library'], queryFn: () => api<LibraryData>('/library') });
  const workspace = useQuery({
    queryKey: ['playlists', roomId],
    queryFn: () => api<PlaylistWorkspace>(`/library/workspace?room=${roomId}`),
    refetchInterval: 15000,
  });
  useEffect(() => {
    if (!supabase) return;
    const refresh = () => {
      void client.invalidateQueries({ queryKey: ['playlists', roomId] });
    };
    return new RealtimeService(supabase).subscribeNotices(roomId, snapshot.me, {
      onLibrary: refresh,
      onResync: refresh,
    });
  }, [client, roomId, snapshot.me]);
  const [tab, setTab] = useState<'personal' | 'room' | 'recent' | 'favorites'>('personal'),
    [detail, setDetail] = useState<string | null>(null),
    [filter, setFilter] = useState('');
  const [editor, setEditor] = useState<{ id?: string; name: string; shared: boolean } | null>(null),
    [busy, setBusy] = useState(false),
    [importing, setImporting] = useState(false),
    [addingSongs, setAddingSongs] = useState<string | null>(null);
  const [listening, setListening] = useState<Song[] | null>(null),
    [drag, setDrag] = useState<{ source: string; target: string } | null>(null);
  const playlists = workspace.data?.playlists ?? [],
    recent = workspace.data?.recent ?? [],
    favorites = query.data?.favorites ?? [];
  const current = playlists.find((p) => p.id === detail);
  const isList = Boolean(current) || tab === 'recent' || tab === 'favorites';
  const rows =
    current?.items ??
    (tab === 'recent'
      ? recent.map((r) => ({ id: r.song.youtube_video_id, song: r.song }))
      : tab === 'favorites'
        ? favorites.map((song) => ({ id: song.youtube_video_id, song }))
        : []);
  const songs = rows.map((r) => r.song);
  const shown = rows.filter((r) =>
    `${r.song.title} ${r.song.channel}`
      .toLocaleLowerCase('vi')
      .includes(filter.toLocaleLowerCase('vi')),
  );
  const title = current?.name ?? (tab === 'recent' ? 'Đã nghe gần đây' : 'Bài hát yêu thích');
  const subtitle = current
    ? current.room_id
      ? 'Playlist chung của phòng'
      : 'Bộ sưu tập của bạn'
    : tab === 'recent'
      ? `Những giai điệu đã vang lên trong ${snapshot.room.name}. Tự cập nhật, bài mới nghe nằm đầu.`
      : 'Một nơi dành cho những bài bạn luôn muốn nghe lại.';
  async function mutate(command: unknown, message = 'Đã lưu thay đổi.') {
    setBusy(true);
    try {
      const result = await saveLibrary<{ id?: string }>(command);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['playlists'] }),
        client.invalidateQueries({ queryKey: ['library'] }),
      ]);
      toast.success(message);
      return result;
    } catch (e) {
      toast.error((e as Error).message);
      await client.invalidateQueries({ queryKey: ['playlists'] });
      throw e;
    } finally {
      setBusy(false);
    }
  }
  async function reorder(source: string, target: string) {
    if (!current) return;
    const ids = current.items.map((i) => i.id),
      from = ids.indexOf(source),
      to = ids.indexOf(target);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    await mutate(
      { action: 'playlist.reorder', id: current.id, item_ids: ids, revision: current.revision },
      'Đã đổi thứ tự trong playlist.',
    );
  }
  function selectTab(value: typeof tab) {
    setTab(value);
    setDetail(null);
    setFilter('');
  }
  const queueSongs = [
    ...snapshot.queue.filter((e) => ['PLAYING', 'PREPARING'].includes(e.status)),
    ...orderQueue(snapshot.queue, snapshot.settings.queue_mode),
  ].map((e) => e.song);
  return (
    <section className="collection-library" aria-label="Thư viện nhạc">
      <header className="collection-heading">
        <div>
          <span className="collection-eyebrow">YOUR MUSIC, YOUR MOMENTS</span>
          <h2>
            Giai điệu muốn giữ lại<span>.</span>
          </h2>
          <p>Tạo một bộ nhạc. Cùng nhau nghe lại.</p>
        </div>
        <div className="collection-heading-actions">
          <Button onClick={() => setImporting(true)}>
            <Youtube size={18} /> Nhập từ YouTube
          </Button>
          <Button
            variant="primary"
            onClick={() => setEditor({ name: '', shared: tab === 'room' && manager })}
          >
            <Plus size={18} /> Tạo playlist
          </Button>
        </div>
      </header>
      <div className="collection-tabs" role="tablist" aria-label="Loại thư viện">
        {(
          [
            ['personal', 'Playlist của tôi', ListMusic],
            ['room', 'Của phòng', Users],
            ['recent', 'Đã nghe gần đây', Clock3],
            ['favorites', 'Yêu thích', Heart],
          ] as const
        ).map(([value, label, Icon]) => (
          <button
            role="tab"
            key={value}
            type="button"
            aria-selected={tab === value}
            onClick={() => selectTab(value)}
          >
            <Icon size={17} />
            {label}
          </button>
        ))}
      </div>
      {workspace.isPending || query.isPending ? (
        <Loading>Đang mở thư viện…</Loading>
      ) : workspace.error || query.error ? (
        <ErrorState
          error={workspace.error ?? query.error}
          retry={() => {
            void workspace.refetch();
            void query.refetch();
          }}
        />
      ) : (
        <>
          {isList ? (
            <>
              {current && (
                <button
                  className="collection-back"
                  onClick={() => {
                    setDetail(null);
                    setFilter('');
                  }}
                >
                  <ArrowLeft size={16} /> Tất cả playlist
                </button>
              )}
              <div className="collection-detail-hero">
                <Artwork songs={songs} kind={current?.room_id ? 'room' : tab} />
                <div>
                  <span className="collection-eyebrow">
                    {tab === 'recent' ? 'TỰ ĐỘNG LƯU SAU KHI PHÁT' : 'BỘ SƯU TẬP'}
                  </span>
                  <h3>{title}</h3>
                  <p>{subtitle}</p>
                  <div className="collection-meta">
                    <span>{songs.length} bài</span>
                    <span>{Math.round(songs.reduce((a, s) => a + s.duration, 0) / 60)} phút</span>
                    {current?.collaborative && <span>Cùng đóng góp</span>}
                  </div>
                  <div className="collection-actions">
                    {current?.can_edit && (
                      <Button variant="primary" onClick={() => setAddingSongs(current.id)}>
                        <Plus size={17} /> Thêm bài
                      </Button>
                    )}
                    <Button
                      variant={current?.can_edit ? 'secondary' : 'primary'}
                      disabled={!songs.length}
                      onClick={() => setListening(songs)}
                    >
                      <Play size={17} /> Nghe lại
                    </Button>
                    <SaveToPlaylist
                      roomId={roomId}
                      manager={manager}
                      ids={songs.map((s) => s.youtube_video_id)}
                      label="Lưu thành playlist"
                    />
                    {current?.can_manage && (
                      <>
                        <Button
                          size="icon"
                          aria-label="Đổi tên playlist"
                          onClick={() =>
                            setEditor({
                              id: current.id,
                              name: current.name,
                              shared: !!current.room_id,
                            })
                          }
                        >
                          <Pencil size={17} />
                        </Button>
                        <Confirm
                          title={`Xóa playlist “${current.name}”?`}
                          description="Các bài trong hàng chờ vẫn được giữ. Playlist này sẽ bị xóa khỏi thư viện."
                          onConfirm={async () => {
                            await mutate(
                              { action: 'playlist.delete', id: current.id },
                              'Đã xóa playlist.',
                            );
                            setDetail(null);
                          }}
                        >
                          <Button size="icon" variant="ghost" aria-label="Xóa playlist">
                            <Trash2 size={17} />
                          </Button>
                        </Confirm>
                      </>
                    )}
                  </div>
                  {current?.source_url && (
                    <a
                      className="collection-source"
                      href={current.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Playlist gốc trên YouTube <ArrowUpRight size={14} />
                    </a>
                  )}
                </div>
              </div>
              {current?.room_id && current.can_manage && (
                <label className="collection-check">
                  <input
                    type="checkbox"
                    checked={current.collaborative}
                    disabled={busy}
                    onChange={(e) =>
                      void mutate({
                        action: 'playlist.settings',
                        id: current.id,
                        collaborative: e.target.checked,
                      }).catch(() => {})
                    }
                  />{' '}
                  Cho thành viên thêm, xóa và sắp xếp bài trong playlist này
                </label>
              )}
              {tab === 'recent' && !current && (
                <p className="collection-notice">
                  Mỗi bài chỉ xuất hiện một lần, theo lần nghe mới nhất. Hiển thị tối đa 500 bài gần
                  đây của phòng; lưu thành playlist riêng để giữ bộ nhạc bạn chọn.
                </p>
              )}
              <div className="collection-list-toolbar">
                <label>
                  <Search size={17} />
                  <input
                    aria-label="Tìm trong playlist"
                    placeholder="Tìm bài trong bộ sưu tập…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                </label>
                <span>{shown.length} bài</span>
              </div>
              <div className="collection-tracks queue-panel">
                {shown.map((row, index) => {
                  const last = recent.find(
                    (r) => r.song.youtube_video_id === row.song.youtube_video_id,
                  );
                  return (
                    <article
                      className="collection-track"
                      key={row.id}
                      data-queue-id={row.id}
                      data-drop-target={drag?.target === row.id}
                    >
                      {current?.can_edit ? (
                        <QueueDragHandle
                          entry={row.id}
                          title={row.song.title}
                          ids={current.items.map((i) => i.id)}
                          disabled={busy || !!filter || current.items.length < 2}
                          onPreview={setDrag}
                          onMove={reorder}
                        />
                      ) : (
                        <span className="collection-index">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                      )}
                      <img src={row.song.thumbnail} alt="" loading="lazy" />
                      <div className="collection-track-title">
                        <strong>{row.song.title}</strong>
                        <span>
                          {tab === 'recent' && !current && last
                            ? `${new Date(last.last_played_at).toLocaleString('vi-VN')} · ${last.play_count} lượt nghe`
                            : row.song.channel}
                        </span>
                      </div>
                      <span className="collection-duration">{formatTime(row.song.duration)}</span>
                      <div className="collection-track-actions">
                        <AsyncButton
                          size="icon"
                          title="Thêm vào hàng chờ"
                          aria-label={`Thêm ${row.song.title} vào hàng chờ`}
                          onClick={() =>
                            execute({ action: 'enqueue', video_id: row.song.youtube_video_id })
                          }
                        >
                          <Plus size={18} />
                        </AsyncButton>
                        <SaveToPlaylist
                          roomId={roomId}
                          manager={manager}
                          ids={[row.song.youtube_video_id]}
                        />
                        {current?.can_edit && (
                          <AsyncButton
                            variant="ghost"
                            size="icon"
                            aria-label={`Xóa ${row.song.title} khỏi playlist`}
                            disabled={busy}
                            onClick={() =>
                              mutate({ action: 'playlist.remove', id: current.id, item_id: row.id })
                            }
                          >
                            <Trash2 size={16} />
                          </AsyncButton>
                        )}
                        {tab === 'favorites' && !current && (
                          <AsyncButton
                            variant="ghost"
                            size="icon"
                            aria-label={`Bỏ yêu thích ${row.song.title}`}
                            onClick={() =>
                              mutate({
                                action: 'favorite',
                                video_id: row.song.youtube_video_id,
                                enabled: false,
                              })
                            }
                          >
                            <Heart size={16} fill="currentColor" />
                          </AsyncButton>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
              {!shown.length && (
                <Empty
                  title={filter ? 'Chưa tìm thấy bài phù hợp' : 'Một bộ nhạc đang chờ bạn'}
                  action={
                    current?.can_edit && !filter ? (
                      <Button variant="primary" onClick={() => setAddingSongs(current.id)}>
                        <Plus size={18} /> Thêm bài đầu tiên
                      </Button>
                    ) : undefined
                  }
                >
                  {filter
                    ? 'Thử tên bài hát hoặc nghệ sĩ khác.'
                    : current?.can_edit
                      ? 'Tìm bài hát hoặc dán liên kết YouTube để bắt đầu bộ nhạc của bạn.'
                      : current
                        ? 'Người quản lý playlist sẽ thêm bài tại đây.'
                        : tab === 'recent'
                          ? 'Bài thực sự được phát sẽ tự xuất hiện ở đây.'
                          : 'Thêm từ tìm kiếm, hàng chờ hoặc nhập playlist YouTube.'}
                </Empty>
              )}
            </>
          ) : (
            <>
              <div className="collection-section-heading">
                <div>
                  <h3>{tab === 'room' ? 'Nhạc của cả phòng' : 'Playlist của bạn'}</h3>
                  <p>
                    {tab === 'room'
                      ? 'Một gu nhạc chung, nhiều người cùng góp.'
                      : 'Những bộ nhạc dành cho từng khoảnh khắc.'}
                  </p>
                </div>
                <SaveToPlaylist
                  roomId={roomId}
                  manager={manager}
                  ids={queueSongs.map((s) => s.youtube_video_id)}
                  label="Lưu hàng chờ"
                />
              </div>
              <div className="collection-grid">
                {playlists
                  .filter((p) => (tab === 'room' ? !!p.room_id : !p.room_id))
                  .map((p) => (
                    <button
                      type="button"
                      className="collection-card"
                      key={p.id}
                      onClick={() => {
                        setDetail(p.id);
                        setFilter('');
                      }}
                    >
                      <Artwork
                        songs={p.items.map((i) => i.song)}
                        kind={p.room_id ? 'room' : 'personal'}
                      />
                      <span className="collection-card-info">
                        <strong>{p.name}</strong>
                        <small>
                          {p.items.length} bài
                          {p.source_url
                            ? ' · Từ YouTube'
                            : p.collaborative
                              ? ' · Cùng đóng góp'
                              : ''}
                        </small>
                      </span>
                      <span className="collection-card-open">
                        <ArrowUpRight size={18} />
                      </span>
                    </button>
                  ))}
                <button
                  className="collection-create-card"
                  onClick={() => setEditor({ name: '', shared: tab === 'room' && manager })}
                >
                  <span>
                    <Plus size={28} />
                  </span>
                  <strong>
                    {tab === 'room' && !manager
                      ? 'Tạo bộ nhạc của riêng bạn'
                      : 'Thêm một bộ nhạc mới'}
                  </strong>
                  <small>Từ bài yêu thích đến playlist YouTube</small>
                </button>
              </div>
              <button className="collection-recent-banner" onClick={() => selectTab('recent')}>
                <span className="collection-recent-icon">
                  <Clock3 size={24} />
                </span>
                <span>
                  <strong>Vừa nghe, vẫn còn thích.</strong>
                  <small>
                    {recent.length
                      ? `${recent.length} bài đã nghe trong phòng, sẵn sàng để phát lại.`
                      : 'Nhạc đã phát trong phòng sẽ tự lưu tại đây.'}
                  </small>
                </span>
                <ArrowUpRight size={21} />
              </button>
            </>
          )}
        </>
      )}
      <details className="collection-profile">
        <summary>Hồ sơ & phiên của bạn</summary>
        <LibraryProfile name={query.data?.name ?? ''} />
      </details>
      <Modal
        open={!!editor}
        onOpenChange={(v) => {
          if (!v && !busy) setEditor(null);
        }}
        title={editor?.id ? 'Đổi tên playlist' : 'Một bộ nhạc mới'}
        description="Đặt một cái tên cho tâm trạng của bạn."
      >
        <form
          className="collection-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editor) return;
            try {
              const result = await mutate(
                editor.id
                  ? { action: 'playlist.rename', id: editor.id, name: editor.name.trim() }
                  : {
                      action: 'playlist.create',
                      name: editor.name.trim(),
                      ...(editor.shared ? { room_id: roomId } : {}),
                    },
              );
              setEditor(null);
              if (result.id) {
                setDetail(result.id);
                setTab(editor.shared ? 'room' : 'personal');
                setFilter('');
              }
            } catch {
              /* toast already shown */
            }
          }}
        >
          <label>
            Tên playlist
            <input
              autoFocus
              required
              maxLength={80}
              value={editor?.name ?? ''}
              onChange={(e) =>
                setEditor((prev) => (prev ? { ...prev, name: e.target.value } : prev))
              }
              disabled={busy}
              placeholder="Nhạc cùng nhau, chiều thứ Sáu…"
            />
          </label>
          {!editor?.id && manager && (
            <label className="collection-check">
              <input
                type="checkbox"
                checked={editor?.shared ?? false}
                onChange={(e) =>
                  setEditor((prev) => (prev ? { ...prev, shared: e.target.checked } : prev))
                }
                disabled={busy}
              />{' '}
              Playlist chung của phòng
            </label>
          )}
          <Button type="submit" variant="primary" loading={busy} disabled={!editor?.name.trim()}>
            Lưu playlist
          </Button>
        </form>
      </Modal>
      {importing && (
        <PlaylistImport roomId={roomId} manager={manager} onClose={() => setImporting(false)} />
      )}
      {current && addingSongs === current.id && (
        <PlaylistAddSongs
          key={current.id}
          playlist={current}
          snapshot={snapshot}
          onClose={() => setAddingSongs(null)}
        />
      )}
      {listening && (
        <PlaylistQueue
          snapshot={snapshot}
          songs={listening}
          onClose={() => setListening(null)}
          onStart={onStart}
        />
      )}
    </section>
  );
}
