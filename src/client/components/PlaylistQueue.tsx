import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ListPlus, Play, Shuffle } from 'lucide-react';
import { toast } from 'sonner';
import type { Snapshot, Song } from '../../shared/contracts';
import { shuffled, type QueueBatchResult } from '../../shared/playlists';
import { api } from '../lib/api';
import { Button, Modal } from './ui';

export default function PlaylistQueue({
  snapshot,
  songs,
  onClose,
  onStart,
}: {
  snapshot: Snapshot;
  songs: Song[];
  onClose: () => void;
  onStart?: () => Promise<unknown>;
}) {
  const [items, setItems] = useState<Song[]>([]),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [unavailable, setUnavailable] = useState<string[]>([]);
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(''),
    [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<'append' | 'replace'>('append'),
    [sequential, setSequential] = useState(false),
    [shuffle, setShuffle] = useState(false),
    [now, setNow] = useState(false);
  const client = useQueryClient(),
    request = useRef<{ signature: string; body: unknown; key: string } | null>(null);
  const manager = snapshot.role !== 'member';
  useEffect(() => {
    let alive = true;
    api<{ items: Song[]; unavailable: string[] }>(`/rooms/${snapshot.room.id}/playlist-preview`, {
      video_ids: [...new Set(songs.map((s) => s.youtube_video_id))],
    })
      .then((data) => {
        if (alive) {
          setItems(data.items);
          setUnavailable(data.unavailable);
          setSelected(new Set(data.items.map((s) => s.youtube_video_id)));
        }
      })
      .catch((e) => {
        if (alive) setError(e.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [snapshot.room.id, songs, attempt]);
  const kept = snapshot.queue.filter(
    (e) =>
      ['PLAYING', 'PREPARING'].includes(e.status) ||
      (mode === 'append' && ['PENDING', 'QUEUED'].includes(e.status)),
  );
  function reason(song: Song) {
    if (song.duration > snapshot.settings.max_duration) return 'Vượt thời lượng của phòng';
    if (
      !snapshot.settings.allow_duplicates &&
      kept.some((e) => e.youtube_video_id === song.youtube_video_id)
    )
      return 'Đã có trong hàng chờ';
    return '';
  }
  const chosen = items.filter((s) => selected.has(s.youtube_video_id) && !reason(s));
  const capacity = Math.max(
    0,
    Math.min(
      snapshot.settings.max_queue - kept.length,
      manager
        ? 500
        : snapshot.settings.max_per_member -
            kept.filter((e) => e.requested_by === snapshot.me).length,
    ),
  );
  async function submit() {
    setSaving(true);
    setError('');
    try {
      const body = {
        video_ids: (shuffle ? shuffled(chosen) : chosen).map((s) => s.youtube_video_id),
        mode,
        sequential: mode === 'replace' && sequential,
        ...(mode === 'replace'
          ? {
              expected_queue: snapshot.queue
                .filter((e) => ['QUEUED', 'PENDING'].includes(e.status))
                .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
                .map((e) => e.id),
            }
          : {}),
      };
      // Preserve the exact body/order and receipt across retry after ambiguous network failure.
      const signature = JSON.stringify({
        ids: chosen.map((s) => s.youtube_video_id),
        mode,
        sequential,
        shuffle,
        queue: body.expected_queue,
      });
      if (!request.current || request.current.signature !== signature)
        request.current = { signature, body, key: crypto.randomUUID() };
      const result = await api<QueueBatchResult>(
        `/rooms/${snapshot.room.id}/playlist-queue`,
        request.current.body,
        request.current.key,
      );
      await client.invalidateQueries({ queryKey: ['room'] });
      toast.success(
        `Đã thêm ${result.added} bài${snapshot.settings.require_approval && !manager ? ' để chờ duyệt' : ' vào hàng chờ'}.`,
      );
      if (now && onStart) {
        try {
          await onStart();
        } catch (e) {
          toast.error(`Đã lưu hàng chờ. Chưa phát ngay được: ${(e as Error).message}`);
        }
      }
      onClose();
    } catch (e) {
      setError((e as Error).message);
      toast.error((e as Error).message);
      await client.invalidateQueries({ queryKey: ['room'] });
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(v) => {
        if (!v && !saving) onClose();
      }}
      className="collection-modal"
      title="Một lượt nghe mới"
      description="Chọn bài và cách phát. Playlist đã lưu luôn được giữ lại."
    >
      {loading ? (
        <p role="status">Đang kiểm tra {songs.length} bài…</p>
      ) : (
        <>
          <div className="collection-play-modes">
            <button
              type="button"
              aria-pressed={mode === 'append'}
              onClick={() => {
                setMode('append');
                setNow(false);
              }}
              disabled={saving}
            >
              <ListPlus />
              <strong>Nối vào hàng chờ</strong>
              <small>Tiếp tục bài đang nghe</small>
            </button>
            <button
              type="button"
              aria-pressed={mode === 'replace'}
              disabled={!manager || saving || snapshot.settings.reorder_approval}
              onClick={() => setMode('replace')}
            >
              <Play />
              <strong>Phát playlist này</strong>
              <small>Thay các bài đang chờ</small>
            </button>
          </div>
          {snapshot.settings.reorder_approval && (
            <p className="collection-notice">
              Phòng đang bật biểu quyết đổi vị trí. Bạn có thể thêm vào cuối hàng chờ; chủ phòng cần
              tắt biểu quyết trước khi thay danh sách.
            </p>
          )}
          {mode === 'replace' && (
            <div className="collection-notice">
              <strong>Các bài đang chờ sẽ được thay bằng lựa chọn bên dưới.</strong>
              <label className="collection-check">
                <input
                  type="checkbox"
                  checked={sequential}
                  onChange={(e) => setSequential(e.target.checked)}
                  disabled={saving}
                />
                Phát theo thứ tự playlist (chuyển phòng sang chế độ lần lượt)
              </label>
              {onStart && (
                <label className="collection-check">
                  <input
                    type="checkbox"
                    checked={now}
                    onChange={(e) => setNow(e.target.checked)}
                    disabled={saving}
                  />
                  Phát ngay từ đầu, bỏ qua bài đang nghe
                </label>
              )}
            </div>
          )}
          {!onStart && (
            <p className="muted">
              Máy host tiếp tục điều khiển phát nhạc. Nếu phòng đang dừng, host cần bấm Phát.
            </p>
          )}
          {(mode === 'append' || !sequential) &&
            ['VOTING', 'FAIR'].includes(snapshot.settings.queue_mode) && (
              <p className="collection-notice">
                Phòng đang xếp bài theo{' '}
                {snapshot.settings.queue_mode === 'VOTING' ? 'bình chọn' : 'lượt thành viên'}. Thứ
                tự phát có thể khác thứ tự playlist.
              </p>
            )}
          <label className="collection-check">
            <input
              type="checkbox"
              checked={shuffle}
              onChange={(e) => setShuffle(e.target.checked)}
              disabled={saving}
            />
            <Shuffle size={16} /> Trộn thứ tự cho lượt nghe này
          </label>
          {unavailable.length > 0 && (
            <p className="collection-notice">
              {unavailable.length} bài không còn khả dụng, đã loại khỏi lựa chọn.
            </p>
          )}
          <div className="collection-selection">
            <label className="collection-check">
              <input
                type="checkbox"
                checked={
                  !!items.length &&
                  items.filter((s) => !reason(s)).every((s) => selected.has(s.youtube_video_id))
                }
                disabled={saving}
                onChange={(e) =>
                  setSelected(
                    new Set(
                      e.target.checked
                        ? items.filter((s) => !reason(s)).map((s) => s.youtube_video_id)
                        : [],
                    ),
                  )
                }
              />
              Chọn tất cả
            </label>
            <span>
              {chosen.length} đã chọn · Còn chỗ cho {capacity} bài
            </span>
          </div>
          {chosen.length > capacity && (
            <p className="collection-notice" role="alert">
              Vượt sức chứa hoặc giới hạn thành viên.{' '}
              <Button
                onClick={() =>
                  setSelected(new Set(chosen.slice(0, capacity).map((s) => s.youtube_video_id)))
                }
              >
                Chọn {capacity} bài đầu
              </Button>
            </p>
          )}
          <div className="collection-import-list">
            {items.map((s) => (
              <label key={s.youtube_video_id} className="collection-pick">
                <input
                  type="checkbox"
                  checked={selected.has(s.youtube_video_id) && !reason(s)}
                  disabled={saving || !!reason(s)}
                  onChange={(e) =>
                    setSelected((prev) => {
                      const copy = new Set(prev);
                      if (e.target.checked) copy.add(s.youtube_video_id);
                      else copy.delete(s.youtube_video_id);
                      return copy;
                    })
                  }
                />
                <img src={s.thumbnail} alt="" loading="lazy" />
                <span>
                  <strong>{s.title}</strong>
                  <small>{reason(s) || s.channel}</small>
                </span>
              </label>
            ))}
          </div>
          <Button
            variant="primary"
            onClick={() => void submit()}
            loading={saving}
            loadingLabel="Đang thêm vào phòng…"
            disabled={
              !chosen.length ||
              chosen.length > capacity ||
              (!manager && !snapshot.settings.requests_enabled)
            }
          >
            {mode === 'replace' ? 'Xác nhận thay hàng chờ' : 'Thêm vào hàng chờ'} · {chosen.length}{' '}
            bài
          </Button>
        </>
      )}
      {error && (
        <p className="collection-notice" role="alert">
          {error}
          {!items.length && !loading && (
            <Button
              onClick={() => {
                setLoading(true);
                setError('');
                setAttempt((x) => x + 1);
              }}
            >
              Thử kiểm tra lại
            </Button>
          )}
        </p>
      )}
    </Modal>
  );
}
