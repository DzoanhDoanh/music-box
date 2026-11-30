import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ListMusic, Youtube } from 'lucide-react';
import { toast } from 'sonner';
import type { Snapshot } from '../../shared/contracts';
import { playlistLimit, type SavedPlaylist } from '../../shared/playlists';
import { useLibraryMutation } from '../lib/useLibraryMutation';
import { Button, Modal } from './ui';
import SearchPanel from './SearchPanel';
import PlaylistImport from './PlaylistImport';

export default function PlaylistAddSongs({
  playlist,
  snapshot,
  onClose,
}: {
  playlist: SavedPlaylist;
  snapshot: Snapshot;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const saveLibrary = useLibraryMutation();
  const running = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [importUrl, setImportUrl] = useState<string | null>(null);
  const full = playlist.items.length >= playlistLimit;
  const disabled = !playlist.can_edit || full;
  async function add(id: string) {
    if (running.current || disabled) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await saveLibrary<{ added: number }>({
        action: 'playlist.save',
        id: playlist.id,
        video_ids: [id],
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: ['playlists'] }),
        client.invalidateQueries({ queryKey: ['library'] }),
      ]);
      if (result.added) toast.success(`Đã thêm bài vào “${playlist.name}”.`);
      else toast.info('Bài này đã có trong playlist.');
    } catch (e) {
      setError((e as Error).message);
      toast.error((e as Error).message);
      void client.invalidateQueries({ queryKey: ['playlists'] });
      throw e;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Modal
        open
        onOpenChange={(open) => {
          if (!open && !running.current && importUrl === null) onClose();
        }}
        className="collection-modal collection-add-modal"
        title="Thêm bài vào playlist"
        description={`Chọn những bài bạn muốn giữ trong “${playlist.name}”.`}
      >
        <div className="collection-add-destination">
          <ListMusic size={22} aria-hidden />
          <div>
            <strong>{playlist.name}</strong>
            <span aria-live="polite">
              {playlist.items.length} bài ·{' '}
              {playlist.room_id ? 'Playlist của phòng' : 'Playlist của bạn'}
            </span>
          </div>
          <Button disabled={busy || disabled} onClick={() => setImportUrl('')}>
            <Youtube size={17} /> Nhập playlist YouTube
          </Button>
        </div>
        {disabled && (
          <p className="collection-notice" role="status">
            {!playlist.can_edit
              ? 'Bạn không còn quyền thêm bài vào playlist này.'
              : `Playlist đã đủ ${playlistLimit} bài. Xóa bớt bài để thêm bài mới.`}
          </p>
        )}
        {error && (
          <p className="collection-notice" role="alert">
            {error} Bạn có thể thử thêm lại bài.
          </p>
        )}
        <SearchPanel
          snapshot={snapshot}
          playlist={{
            videoIds: playlist.items.map((item) => item.song.youtube_video_id),
            disabled,
            add,
            import: setImportUrl,
          }}
        />
        <div className="collection-add-footer">
          <span>Bài được lưu vào playlist. Nhạc trong phòng vẫn tiếp tục.</span>
          <Button disabled={busy} onClick={onClose}>
            Xong
          </Button>
        </div>
      </Modal>
      {importUrl !== null && (
        <PlaylistImport
          roomId={snapshot.room.id}
          manager={snapshot.role !== 'member'}
          initialUrl={importUrl}
          initialPlaylistId={playlist.id}
          onClose={() => setImportUrl(null)}
        />
      )}
    </>
  );
}
