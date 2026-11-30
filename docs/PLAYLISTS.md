# Playlist và nghe lại

Vào phòng → **Cá nhân → Thư viện của tôi**. Trên điện thoại chọn **Thêm → Thư viện của tôi**.

- **Playlist của tôi**: bộ nhạc riêng, dùng được ở các phòng bạn tham gia.
- **Của phòng**: bộ nhạc chung. Chủ phòng/quản trị viên tạo và quản lý; bật “Cho thành viên thêm, xóa và sắp xếp…” để mọi thành viên cùng đóng góp.
- **Đã nghe gần đây**: tối đa 500 bài khác nhau đã thực sự bắt đầu phát trong phòng, mới nghe trước. Bài lỗi lúc chuẩn bị không được tính. Có thể nghe lại hoặc lưu thành playlist riêng.
- **Yêu thích**: các bài đã đánh dấu trước đây vẫn được giữ nguyên.

Nút **Lưu vào playlist** có tại tìm kiếm, bài đang nghe, hàng chờ và lịch sử. **Lưu hàng chờ** giữ bộ nhạc hiện có để dùng lần sau. Trong playlist, dùng nút kéo ở đầu dòng; bàn phím hỗ trợ Enter, mũi tên và Enter để xác nhận. Khi đang lọc bài, việc kéo tạm khóa để tránh đổi nhầm vị trí.

**Nhập từ YouTube** đọc playlist công khai hoặc không công khai nhưng truy cập được bằng link. Xem trước, bỏ chọn bài và chọn đích lưu trước khi nhập. Giữ thứ tự nguồn, bỏ bài trùng và báo số video không khả dụng. Mỗi playlist ROOMTUNE tối đa 500 bài; nếu nguồn dài hơn, giao diện báo rõ chỉ đọc 500 mục đầu. Chưa hỗ trợ playlist riêng tư, Mix/Radio, Xem sau hoặc tự đồng bộ thay đổi từ YouTube. Dữ liệu được nhập thành một bản lưu độc lập.

**Nghe lại** mở hộp chọn bài, nối vào hàng chờ hoặc xác nhận thay hàng chờ; có thể trộn thứ tự cho lượt nghe. Thay hàng chờ chỉ dành cho chủ phòng/quản trị viên khi biểu quyết đổi vị trí đang tắt. Bài đang phát được giữ trừ khi máy giữ host chọn phát ngay. Quyền yêu cầu bài, duyệt bài, sức chứa, thời lượng và chế độ sắp xếp của phòng vẫn được kiểm tra ở server. Không tự cắt playlist còn 20 bài như luồng cũ.

## Kiểm thử và phát hành

Các lệnh dưới đây chạy từ thư mục dự án, không cần pnpm:

```powershell
node node_modules/vitest/vitest.mjs run tests/unit/playlists.test.ts tests/unit/realtime.test.ts tests/integration/api.test.ts
node scripts/test-playlists.mjs
node node_modules/@playwright/test/cli.js test --config playwright.playlists.config.ts
node scripts/build-playlists.mjs
```

Database tests tạo PostgreSQL dùng một lần trên `127.0.0.1:55452`, áp dụng tất cả migration và dừng khi kết thúc. Browser tests dùng API giả lập, cổng 5186, không gọi Supabase hay YouTube thật. Build riêng nằm ở `.roomtune/playlist-build`; script kiểm tra `dist`, các bản game thử và khôi phục deploy pointer, không khởi động lại public. Không phục vụ thư mục worker dưới dạng file tĩnh vì chứa cấu hình server.

Ngày 30/11/2026, migration `202611300001_playlists.sql` đã áp dụng vào Supabase ROOMTUNE sau khi tạo bản sao lưu. Migration bổ sung dữ liệu và giữ tương thích với API thư viện cũ. Bản thử riêng đã qua kiểm tra YouTube thật, quyền playlist cá nhân/chung, sắp xếp, Realtime riêng tư, thêm hàng chờ có chống gửi trùng, cập nhật bài đã nghe sau playback report và giao diện desktop/mobile với đăng nhập thật. Phòng/tài khoản kiểm thử được dọn theo đúng ID của lượt chạy; kiểm tra playback report không khẳng định đã nghe âm thanh thực tế.

Kiểm tra dịch vụ thật có chủ đích (tạo rồi dọn phòng/tài khoản thử):

```powershell
node scripts/test-playlists-hosted.mjs --project-ref zhcnyadfkpszgdmesxvi --base-url https://roomtune.dzoanh.me --browser
```

Kiểm thử local: 634 unit/API/React tests, 12 ca desktop/mobile, 9 nhóm PostgreSQL; TypeScript, lint, format và build riêng đều đạt.

## Bản public ngày 30/11/2026

Commit tính năng `d643ddc` đã lên `master` và `codex/voice-lucky-wheel`. Bản ứng dụng mới chạy tại https://roomtune.dzoanh.me; chỉ tiến trình preview được khởi động lại, tunnel được giữ nguyên. Bản ứng dụng cũ và bản sao lưu database nằm ngoài Git để phục vụ khôi phục.

Đã kiểm tra qua HTTPS public: trang chính/join/login, health `configured`, API yêu cầu đăng nhập, toàn bộ assets khớp bản phát hành và các đường dẫn file riêng/debug không được công khai. Bộ kiểm tra playlist với Supabase/YouTube thật đã xác minh nhập playlist, quyền cá nhân/chung, sắp xếp, Realtime, chống gửi trùng, lịch sử sau playback report và giao diện desktop/mobile. Mọi phòng và tài khoản kiểm thử đã được dọn.

Vào **Thư viện của tôi** để dùng playlist mới. Nếu tab cũ đang mở, tải lại trang một lần để nhận giao diện mới; các chunk cũ vẫn được giữ để hạn chế lỗi tải giao diện khi chuyển bản.

Tham khảo API chính thức: [playlistItems.list](https://developers.google.com/youtube/v3/docs/playlistItems/list), [playlists.list](https://developers.google.com/youtube/v3/docs/playlists/list). Mỗi trang đọc tối đa 50 mục, có cache ngắn hạn theo người nhập và kiểm tra metadata video theo lô.
