# Database

## Bỏ giới hạn số bài theo người và thời lượng

Migration `202611300002_retire_song_limits.sql` bỏ kiểm tra `max_per_member` và `max_duration` trong thêm bài đơn, đưa playlist vào hàng chờ và khôi phục bài sau hình phạt Bầu Cua. Cài đặt và gợi ý cũng bỏ hai giới hạn này. Tổng hàng chờ, số thành viên, quyền yêu cầu/duyệt bài, chống trùng và kiểm tra video khả dụng vẫn giữ nguyên.

Hai cột cũ giữ lại để tương thích snapshot và tab cũ; RPC không đọc chúng để giới hạn và không cập nhật chúng khi lưu cài đặt. API tiếp nhận payload cũ để giữ nguyên receipt khi thử lại. Cả phòng cũ lẫn mới đều áp dụng hành vi mới sau migration; không sửa hoặc xóa dữ liệu hàng chờ/playback. Khi public: sao lưu rồi áp dụng migration này trước khi chuyển ứng dụng; chỉ đổi ứng dụng sau khi migration thành công. Các tab đang mở cần tải lại để bỏ bộ lọc cũ trong hộp nghe playlist.

Kiểm chứng cục bộ: 78 kiểm thử unit/API, 10 nhóm PostgreSQL playlist, 30 nhóm PostgreSQL Bầu Cua và 8 ca trình duyệt PC/mobile đều đạt. Typecheck, lint và build tách biệt cũng đạt; kiểm tra gồm video dài 5 giờ, hơn 30 bài của cùng thành viên, tương thích lệnh cũ và giữ nguyên giới hạn tổng hàng chờ.

Migration `202611160001_lucky_wheel.sql` thêm `queue_entries.priority` mặc định 0,
`private.wheel_spins` và RPC service-only `wheel_snapshot`/`wheel_spin`. Giao dịch khóa cùng
room, receipts chống lặp và chọn ngẫu nhiên mật mã; reward sửa priority của bài QUEUED,
Next ưu tiên giá trị này ở cả bốn chế độ, reorder hợp lệ đặt lại 0. Các cột queue cũ và
playback không bị thay đổi khi quay. Schema đã được backup/migrate ngày 16/11;
UI/API public đã bật lúc 20:40 cùng ngày (giờ Việt Nam). Dry-run trước phát hành không có
migration còn thiếu. Xem [ACTIVITIES.md](ACTIVITIES.md).

Chat bổ sung bằng migration `202611140003_room_chat.sql`, không sửa các migration đã áp dụng.
`rooms.chat_sequence` là bộ đếm riêng (JS safe integer), không tăng room version hay cập nhật playback.
`private.chat_messages` có unique `(room_id,sequence)`, FK cascade tới room/profile, giới hạn body 1.000 ký tự,
và tombstone khi xóa (body rỗng). RPC service-only: `room_chat(actor,room,since)`,
`room_chat_command(actor,room,request,command)`, `chat_export(actor,offset)` (500 tin/trang).

Chat command dùng actor/request advisory lock rồi room row lock theo cùng thứ tự với room command.
Xác minh membership/ban trước receipt replay; receipt scope `chat:<room>` và SHA-256 digest body.
20 lần gửi mới/phút/actor/phòng được kiểm tra trong giao dịch sau receipt, nên retry cùng key không
tiêu thêm quota. Send tăng sequence; remove giữ sequence, xóa body, audit ID. Cả hai phát private
`chat.updated` với payload `{}`. Read luôn lấy 100 tin gần nhất trong 30 ngày theo sequence tăng dần;
unread chỉ đếm tin chưa xóa của người khác sau cursor. Retention qua mutation và maintenance_cleanup.

Migrations `202611130001_schema.sql`, `202611130002_rpc.sql`, `202611130003_maintenance.sql`, `202611130004_account_lifecycle.sql`, `202611140001_device_playback.sql`, `202611140002_reorder_approval.sql` áp dụng theo thứ tự. Bảng public: profiles, system_admins, rooms, room_settings, room_members, songs, queue_entries, votes, playback_sessions, playback_history, playlists, playlist_items, favorites, bans, audit_logs, youtube_search_cache (service-only). Schema private: room_pins (bcrypt), operation_receipts, rate_limits, room_presence, reorder_proposals, reorder_votes.

Migration `202611140002` thêm `room_settings.reorder_approval` default false và constraint chỉ bật cùng MANUAL. Private presence có khóa (room,user,session), sequence tăng, lease 60s; proposal chốt queue_order/electorate, ngưỡng tối thiểu 2, TTL 2 phút, unique partial index chỉ một OPEN mỗi room. Votes khóa (proposal,user), đổi phiếu bằng upsert. SQL tính trạng thái từ thời gian/cấu hình/membership/queue; room command khóa phòng, kiểm tra receipt và áp dụng tất cả vị trí QUEUED trong một transaction khi đủ phiếu, không đổi playback. RPC/helpers/tables không cấp trực tiếp cho anon/authenticated. Maintenance dọn presence cũ hơn 1 ngày và proposals/votes hơn 30 ngày; triển khai cron vẫn cần kiểm chứng vận hành.

Không có room_admins riêng vì role owner/moderator nằm trong room_members. Playback commands và moderation actions được lưu bằng receipt/audit thay vì thêm bảng trùng chức năng. Rooms/queue có version/position monotonic. Unique constraints votes(entry,user), song video ID, playlist items và một bài active. FK và check constraints bảo vệ status/limits.

Read policy kiểm tra membership, thư viện theo chủ sở hữu. authenticated không được insert/update/delete trực tiếp. Mutation RPC chỉ service_role được EXECUTE. Các hàm SECURITY DEFINER đặt search_path rỗng và tham chiếu schema tường minh.

Anonymous Auth vẫn là authenticated; không có policy cho phép toàn bộ authenticated đọc mọi phòng. Không dùng user_metadata để cấp admin. Admin provision bằng Auth dashboard và INSERT system_admins bởi operator.

History phân trang 25; audit phân trang 50, thư viện tối đa 50 playlist × 200 bài, favorites read 200 bài. Migration 004 cho phép bỏ liên kết requested_by khi xóa identity, giữ queue/history và thu hồi host. Maintenance job và metadata refresh có trong Worker, cần deploy và xác minh lịch chạy trước production. Không xóa production để sửa migration.
