import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { api, supabase } from '../lib/api';
import { useSession } from '../lib/session';
import { withFeedback } from '../lib/feedback';
import { AsyncButton, Button, Confirm } from './ui';
export default function LibraryProfile({ name }: { name: string }) {
  const session = useSession(),
    navigate = useNavigate(),
    client = useQueryClient();
  const [pending, setPending] = useState(false);
  async function mutate(command: unknown) {
    setPending(true);
    try {
      await withFeedback(() => api('/library', command), 'Đang lưu…', 'Đã lưu hồ sơ.');
      await client.invalidateQueries({ queryKey: ['library'] });
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="panel profile-form">
      <h2>Hồ sơ của bạn</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get('name'));
          void mutate({ action: 'profile', name })
            .then(() => localStorage.setItem('roomtune:name', name))
            .catch(() => {});
        }}
      >
        <label>
          Tên hiển thị
          <input name="name" defaultValue={name} required minLength={2} maxLength={40} />
        </label>
        <Button type="submit" loading={pending} loadingLabel="Đang lưu…">
          Cập nhật tên
        </Button>
      </form>
      <div className="profile-actions">
        <AsyncButton
          loadingLabel="Đang xuất dữ liệu…"
          onClick={async () => {
            try {
              const data = await api<Record<string, unknown>>('/export');
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
              );
              const link = document.createElement('a');
              link.href = url;
              link.download = 'roomtune-data.json';
              link.click();
              toast.success('Đã chuẩn bị tệp dữ liệu để tải xuống.');
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        >
          Xuất dữ liệu của tôi
        </AsyncButton>
        <Button asChild>
          <Link to="/rooms">Các phòng của tôi</Link>
        </Button>
        {session && (
          <Confirm
            title={
              session.user.is_anonymous ? 'Quên phiên trên thiết bị này?' : 'Đăng xuất tài khoản?'
            }
            description={
              session.user.is_anonymous
                ? 'Bạn sẽ mất phiên khách và cần tham gia lại bằng mã phòng. Nếu chỉ muốn nghỉ nghe, hãy dùng Rời phòng để lần sau vào lại ngay.'
                : 'Bạn cần đăng nhập tài khoản để mở lại các phòng. Nếu chỉ muốn nghỉ nghe, hãy dùng Rời phòng.'
            }
            onConfirm={() =>
              withFeedback(
                async () => {
                  const result = await supabase?.auth.signOut();
                  if (result?.error) throw result.error;
                  client.clear();
                  navigate('/');
                },
                'Đang đăng xuất…',
                'Đã đăng xuất trên thiết bị này.',
              )
            }
          >
            <Button variant={session.user.is_anonymous ? 'ghost' : 'danger'}>
              {session.user.is_anonymous ? 'Quên phiên trên thiết bị này' : 'Đăng xuất'}
            </Button>
          </Confirm>
        )}
      </div>
      <Confirm
        title="Xóa tài khoản và dữ liệu cá nhân?"
        onConfirm={() =>
          withFeedback(
            async () => {
              await api('/account/delete', { confirmation: 'DELETE' });
              await supabase?.auth.signOut({ scope: 'local' });
              client.clear();
              navigate('/');
            },
            'Đang xóa dữ liệu tài khoản…',
            'Đã xóa tài khoản và dữ liệu cá nhân.',
          )
        }
      >
        <Button variant="danger">Xóa tài khoản</Button>
      </Confirm>
      <p className="muted">
        Dùng nút Rời phòng để nghỉ nghe. Lần sau mở ROOMTUNE trên cùng trình duyệt, chọn Vào lại
        phòng để nghe tiếp. Phiên khách được giữ cho đến khi bạn quên phiên hoặc xóa dữ liệu trình
        duyệt.
      </p>
    </section>
  );
}
