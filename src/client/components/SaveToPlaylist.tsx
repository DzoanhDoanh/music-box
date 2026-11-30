import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus } from 'lucide-react';
import { toast } from 'sonner';
import type { PlaylistWorkspace } from '../../shared/playlists';
import { api } from '../lib/api';
import { useLibraryMutation } from '../lib/useLibraryMutation';
import { Button, Modal } from './ui';
import './library.css';

export default function SaveToPlaylist({
  roomId,
  ids,
  label,
  manager = false,
}: {
  roomId: string;
  ids: string[];
  label?: string;
  manager?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [target, setTarget] = useState(''),
    [name, setName] = useState(''),
    [shared, setShared] = useState(false),
    [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const saveLibrary = useLibraryMutation();
  const query = useQuery({
    queryKey: ['playlists', roomId],
    queryFn: () => api<PlaylistWorkspace>(`/library/workspace?room=${roomId}`),
    enabled: open,
  });
  async function save() {
    setBusy(true);
    try {
      const result = await saveLibrary<{ added: number }>({
        action: 'playlist.save',
        ...(target
          ? { id: target }
          : { name: name.trim(), ...(shared ? { room_id: roomId } : {}) }),
        video_ids: [...new Set(ids)],
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: ['playlists'] }),
        client.invalidateQueries({ queryKey: ['library'] }),
      ]);
      toast.success(
        result.added
          ? `Đã lưu ${result.added} bài vào playlist.`
          : 'Các bài đã có trong playlist này.',
      );
      setOpen(false);
      setName('');
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        size={label ? 'default' : 'icon'}
        variant="ghost"
        title="Lưu vào playlist"
        aria-label={label || 'Lưu vào playlist'}
        disabled={!ids.length}
        onClick={() => setOpen(true)}
      >
        <BookmarkPlus size={18} />
        {label}
      </Button>
      <Modal
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v);
        }}
        title="Giữ lại những giai điệu"
        description={`Lưu ${new Set(ids).size} bài để nghe lại bất cứ lúc nào.`}
      >
        <form
          className="collection-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            Playlist
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={busy || query.isPending}
            >
              <option value="">＋ Tạo playlist mới</option>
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
          {query.error && <p role="alert">{query.error.message}</p>}
          {!target && (
            <>
              <label>
                Tên playlist
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  required
                  placeholder="Nhạc cho một ngày đẹp trời"
                  disabled={busy}
                />
              </label>
              {manager && (
                <label className="collection-check">
                  <input
                    type="checkbox"
                    checked={shared}
                    onChange={(e) => setShared(e.target.checked)}
                    disabled={busy}
                  />{' '}
                  Lưu thành playlist chung của phòng
                </label>
              )}
            </>
          )}
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            loadingLabel="Đang lưu playlist…"
            disabled={!target && !name.trim()}
          >
            Lưu playlist
          </Button>
        </form>
      </Modal>
    </>
  );
}
