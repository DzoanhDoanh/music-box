import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, ExternalLink, Link2, ListMusic, Music2, Youtube } from 'lucide-react';
import { toast } from 'sonner';
import type { Song } from '../../shared/contracts';
import { parsePlaylistUrl, type ImportPage, type PlaylistWorkspace } from '../../shared/playlists';
import { formatTime } from '../../shared/domain';
import { api } from '../lib/api';
import { useLibraryMutation } from '../lib/useLibraryMutation';
import { Button, Modal } from './ui';
import './library.css';

export default function PlaylistImport({
  roomId,
  manager = false,
  initialUrl = '',
  initialPlaylistId = '',
  onClose,
}: {
  roomId: string;
  manager?: boolean;
  initialUrl?: string;
  initialPlaylistId?: string;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(initialUrl),
    [name, setName] = useState(''),
    [target, setTarget] = useState(initialPlaylistId),
    [shared, setShared] = useState(false);
  const [items, setItems] = useState<Song[]>([]),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [meta, setMeta] = useState<ImportPage | null>(null);
  const [busy, setBusy] = useState(false),
    [saving, setSaving] = useState(false),
    [unavailable, setUnavailable] = useState(0),
    [duplicates, setDuplicates] = useState(0),
    [loaded, setLoaded] = useState(0),
    [error, setError] = useState('');
  const [next, setNext] = useState<string | undefined>();
  const cancel = useRef(false),
    source = useRef('');
  const client = useQueryClient();
  const saveLibrary = useLibraryMutation();
  const parsedUrl = parsePlaylistUrl(url);
  const query = useQuery({
    queryKey: ['playlists', roomId],
    queryFn: () => api<PlaylistWorkspace>(`/library/workspace?room=${roomId}`),
  });
  async function load(resume = false) {
    const parsed = parsePlaylistUrl(url);
    if (!parsed || parsed.unsupported) {
      setError(
        parsed?.unsupported
          ? 'Xem sau và danh sách thích riêng của tài khoản chưa được hỗ trợ.'
          : 'Liên kết cần có mã playlist (list=…).',
      );
      return;
    }
    setBusy(true);
    setError('');
    cancel.current = false;
    source.current = parsed.url;
    const songs = new Map((resume ? items : []).map((s) => [s.youtube_video_id, s]));
    const choices = new Set(resume ? selected : []);
    let token = resume ? next : undefined,
      missing = resume ? unavailable : 0,
      repeated = resume ? duplicates : 0,
      seen = resume ? loaded : 0;
    const tokens = new Set<string>();
    if (!resume) {
      setItems([]);
      setSelected(new Set());
      setMeta(null);
      setLoaded(0);
      setUnavailable(0);
      setDuplicates(0);
      setNext(undefined);
    }
    try {
      do {
        const page: ImportPage = await api('/library/import-preview', {
          url: parsed.url,
          ...(token ? { page_token: token } : {}),
        });
        setMeta(page);
        if (!resume && seen === 0) setName(page.title.slice(0, 80));
        seen += page.items.length + page.unavailable;
        missing += page.unavailable;
        for (const song of page.items) {
          if (songs.has(song.youtube_video_id)) repeated++;
          else {
            songs.set(song.youtube_video_id, song);
            choices.add(song.youtube_video_id);
          }
        }
        const valid = [...songs.values()].slice(0, 500);
        setItems(valid);
        setSelected(
          new Set(
            valid.filter((s) => choices.has(s.youtube_video_id)).map((s) => s.youtube_video_id),
          ),
        );
        setLoaded(seen);
        setUnavailable(missing);
        setDuplicates(repeated);
        token = page.next_page_token;
        setNext(token);
        if (token && tokens.has(token))
          throw new Error('YouTube trả lại cùng một trang. Hãy thử lại sau.');
        if (token) tokens.add(token);
      } while (token && seen < 500 && !cancel.current);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setSaving(true);
    setError('');
    try {
      const result = await saveLibrary<{ added: number }>({
        action: 'playlist.save',
        video_ids: items
          .filter((s) => selected.has(s.youtube_video_id))
          .map((s) => s.youtube_video_id),
        ...(target
          ? { id: target }
          : {
              name: name.trim(),
              source_url: source.current,
              ...(shared ? { room_id: roomId } : {}),
            }),
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: ['playlists'] }),
        client.invalidateQueries({ queryKey: ['library'] }),
      ]);
      toast.success(
        `Đã nhập ${result.added} bài. ${selected.size - result.added} bài đã có nên được bỏ qua.`,
      );
      onClose();
    } catch (e) {
      setError((e as Error).message);
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(v) => {
        if (!v && !busy && !saving) onClose();
      }}
      className="collection-modal"
      title="Mang playlist YouTube về đây"
      description="Dán playlist hoặc Mix. Xem trước và chọn những bài bạn muốn giữ lại."
    >
      <div className="collection-import-banner">
        <Youtube size={32} />
        <span>
          YouTube <span aria-hidden>→</span> ROOMTUNE
        </span>
        <Music2 size={28} />
      </div>
      <form
        className="collection-url"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <Link2 size={18} />
        <input
          type="url"
          required
          aria-label="Link playlist YouTube"
          value={url}
          disabled={busy || saving}
          onChange={(e) => {
            setUrl(e.target.value);
            setMeta(null);
            setItems([]);
            setSelected(new Set());
            setNext(undefined);
            setError('');
          }}
          placeholder="https://www.youtube.com/playlist?list=…"
        />
        <Button type="submit" loading={busy} disabled={saving} loadingLabel="Đang đọc…">
          Xem trước
        </Button>
      </form>
      {parsedUrl?.mix && (
        <div className="collection-mix-notice">
          <ListMusic size={21} aria-hidden />
          <div>
            <strong>Lưu Mix thành playlist</strong>
            <p>
              Lấy các bài YouTube trả về tại thời điểm đọc, tối đa 50 bài. Danh sách có thể khác Mix
              trên tài khoản của bạn; playlist đã lưu sẽ không tự thay đổi theo YouTube.
            </p>
            {meta?.source_kind === 'mix' && meta.snapshot_at && (
              <small>
                Đã đọc {meta.total} mục lúc{' '}
                {new Date(meta.snapshot_at).toLocaleTimeString('vi-VN', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </small>
            )}
          </div>
        </div>
      )}
      {busy && (
        <div className="collection-progress" role="status">
          <progress max={Math.min(meta?.total || 500, 500)} value={meta ? loaded : undefined} />
          <span>
            {parsedUrl?.mix && !meta
              ? 'Đang đọc Mix và kiểm tra các bài có thể phát…'
              : `Đã đọc ${loaded}${meta ? ` / ${meta.total}` : ''} bài`}
          </span>
          {!parsedUrl?.mix && (
            <Button
              variant="ghost"
              onClick={() => {
                cancel.current = true;
              }}
            >
              Dừng tải thêm
            </Button>
          )}
        </div>
      )}
      {error && (
        <p className="collection-notice" role="alert">
          {error}
          {parsedUrl?.mix && (
            <a href={parsedUrl.url} target="_blank" rel="noopener noreferrer">
              Mở Mix trên YouTube <ExternalLink size={13} aria-hidden />
            </a>
          )}
          {meta && next && !busy && loaded < 500 && (
            <Button onClick={() => void load(true)}>Tải tiếp phần còn lại</Button>
          )}
        </p>
      )}
      {meta && (
        <>
          <div className="collection-import-summary">
            <div>
              <h3>{meta.title}</h3>
              <p>
                {items.length} bài có thể nhập · {unavailable} bài không khả dụng
                {duplicates ? ` · ${duplicates} bài trùng` : ''}
              </p>
            </div>
            <span className="collection-count">{selected.size} đã chọn</span>
          </div>
          {next && (
            <p className="collection-notice">
              {loaded >= 500
                ? 'Đang xem 500 mục đầu. Mỗi playlist ROOMTUNE tối đa 500 bài; không phải toàn bộ playlist YouTube đã được tải.'
                : 'Bạn đang xem một phần playlist.'}
              {!busy && loaded < 500 && <Button onClick={() => void load(true)}>Tải tiếp</Button>}
            </p>
          )}
          <label className="collection-check">
            <input
              type="checkbox"
              checked={!!items.length && selected.size === items.length}
              disabled={busy || saving}
              onChange={(e) =>
                setSelected(new Set(e.target.checked ? items.map((s) => s.youtube_video_id) : []))
              }
            />{' '}
            Chọn tất cả
          </label>
          <div className="collection-import-list">
            {items.map((s) => (
              <label className="collection-pick" key={s.youtube_video_id}>
                <input
                  type="checkbox"
                  checked={selected.has(s.youtube_video_id)}
                  disabled={busy || saving}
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
                  <small>{s.channel}</small>
                </span>
                <small>{formatTime(s.duration)}</small>
              </label>
            ))}
          </div>
          <div className="collection-form">
            <label>
              Lưu vào
              <select value={target} disabled={saving} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Playlist mới</option>
                {query.data?.playlists
                  .filter((p) => p.can_edit)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.room_id ? ' · Của phòng' : ''}
                    </option>
                  ))}
              </select>
            </label>
            {!target && (
              <>
                <label>
                  Tên playlist
                  <input
                    value={name}
                    maxLength={80}
                    disabled={saving}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                {manager && (
                  <label className="collection-check">
                    <input
                      type="checkbox"
                      checked={shared}
                      onChange={(e) => setShared(e.target.checked)}
                      disabled={saving}
                    />
                    Playlist chung của phòng
                  </label>
                )}
              </>
            )}
            <Button
              variant="primary"
              onClick={() => void save()}
              loading={saving}
              loadingLabel="Đang lưu playlist…"
              disabled={busy || !selected.size || (!target && !name.trim())}
            >
              <Download size={17} /> Nhập {selected.size} bài đã chọn
            </Button>
          </div>
        </>
      )}
      {!meta && !busy && (
        <div className="collection-import-hint">
          <Check size={18} />
          <p>
            Hỗ trợ playlist chia sẻ bằng link và Mix công khai. Video riêng tư, đã xóa hoặc bị chặn
            phát sẽ được báo riêng. Bạn xem trước rồi mới lưu; nhạc trong phòng vẫn tiếp tục.
          </p>
        </div>
      )}
    </Modal>
  );
}
