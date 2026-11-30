# Playlist và nghe lại

Vào phòng → **Cá nhân → Thư viện của tôi**. Trên điện thoại chọn **Thêm → Thư viện của tôi**.

- **Playlist của tôi**: bộ nhạc riêng, dùng được ở các phòng bạn tham gia.
- **Của phòng**: bộ nhạc chung. Chủ phòng/quản trị viên tạo và quản lý; bật “Cho thành viên thêm, xóa và sắp xếp…” để mọi thành viên cùng đóng góp.
- **Đã nghe gần đây**: tối đa 500 bài khác nhau đã thực sự bắt đầu phát trong phòng, mới nghe trước. Bài lỗi lúc chuẩn bị không được tính. Có thể nghe lại hoặc lưu thành playlist riêng.
- **Yêu thích**: các bài đã đánh dấu trước đây vẫn được giữ nguyên.

Nút **Lưu vào playlist** có tại tìm kiếm, bài đang nghe, hàng chờ và lịch sử. **Lưu hàng chờ** giữ bộ nhạc hiện có để dùng lần sau. Trong playlist, dùng nút kéo ở đầu dòng; bàn phím hỗ trợ Enter, mũi tên và Enter để xác nhận. Khi đang lọc bài, việc kéo tạm khóa để tránh đổi nhầm vị trí.

**Thêm bài trực tiếp:** mở playlist → **Thêm bài**, hoặc **Thêm bài đầu tiên** khi vừa tạo playlist trống. Tìm bằng tên/giọng nói hoặc dán link YouTube; nhấn **Thêm** ở bài muốn lưu. Kết quả đã có được đánh dấu, mỗi lần thêm có loading và thông báo. Hộp thêm vẫn mở để chọn tiếp. **Nhập playlist YouTube** trong hộp này chọn sẵn playlist đang mở làm đích lưu. Chỉ người có quyền chỉnh sửa thấy nút thêm; việc lưu không đổi hàng chờ hay ngắt bài đang nghe.

**Nhập từ YouTube** đọc playlist công khai hoặc không công khai nhưng truy cập được bằng link. Xem trước, bỏ chọn bài và chọn đích lưu trước khi nhập. Giữ thứ tự nguồn, bỏ bài trùng và báo số video không khả dụng. Mỗi playlist ROOMTUNE tối đa 500 bài; nếu nguồn dài hơn, giao diện báo rõ chỉ đọc 500 mục đầu. Chưa hỗ trợ playlist riêng tư, Xem sau hoặc tự đồng bộ thay đổi từ YouTube. Dữ liệu được nhập thành một bản lưu độc lập.

**Mix / Radio (`list=RD…`) — đã public ngày 30/11/2026:** dán link khi đang mở một bài trong Mix, xem trước rồi chọn bài để lưu vào playlist mới hoặc playlist có sẵn. ROOMTUNE đọc một lần danh sách công khai YouTube trả về, tối đa 50 mục, không chạy theo Mix vô hạn. Giao diện ghi rõ thời điểm đọc và số bài; danh sách có thể khác Mix cá nhân hóa trong tài khoản YouTube. Các bài lưu lại là playlist ROOMTUNE bình thường, có thể đổi tên, sắp xếp và phát lại; nhập không làm thay đổi hàng chờ hay bài đang phát.

Mix không dùng `playlistItems.list`: máy chủ chỉ đọc phần danh sách của trang xem công khai thuộc đúng mã Mix, không gửi cookie/tài khoản người dùng. Không đọc đề xuất ngoài danh sách, không thay thế bằng kết quả tìm kiếm hoặc chỉ bài đầu. Giữ thứ tự rồi kiểm tra khả năng nhúng bằng `videos.list` như import thường. Bộ đọc giới hạn 10 giây, 6 MiB, 50 mục, chỉ gọi URL YouTube cố định và không theo chuyển hướng. Cache riêng theo người nhập, mã Mix và bài bắt đầu; tiếp tục dùng giới hạn đọc import hiện hành. Trang yêu cầu đăng nhập, bị chặn hoặc đổi cấu trúc sẽ trả lỗi rõ ràng, cho phép thử lại/mở trên YouTube. Không cần migration mới.

Kiểm tra nhà cung cấp thật, chỉ đọc và không đổi database: `node scripts/check-youtube-mix.mjs [link-Mix]`; thêm `--worker` để chạy trên workerd/Miniflare ở localhost và tự đóng khi xong. Kết quả riêng tư lưu trong `.roomtune/mix-check/provider-result.json`.

Xác minh bổ sung Mix ngày 30/11/2026: link `RDQN1UbY3S_SM` trả 25/25 bài khả dụng qua cả Node và workerd; 43 unit/service tests playlist + Mix và 16 ca browser desktop/mobile đạt, bao gồm chọn bài, lưu đúng thứ tự, lỗi đọc và thử lại, không đổi hàng chờ, accessibility và tràn ngang. TypeScript, lint và build riêng đạt. Chạy bộ tổng lần đầu đạt 657/659: test xúc xắc Tỷ Phú phụ thuộc kết quả ngẫu nhiên thất bại ở kiểm tra `dice != null`, còn một test Tarot hết thời gian khi chạy đồng thời nhiều worker; chạy riêng hai file này với 2 worker đạt cả 15 tests. Không sửa phần game trong thay đổi Mix.

Commit Mix `6150656` đã lên GitHub (`master` và `codex/voice-lucky-wheel`) và public tại https://roomtune.dzoanh.me. Kiểm tra thực tế qua HTTPS: đọc 25 bài từ Mix, xem trước/chọn/lưu thành playlist mới trên desktop và mobile, giữ đúng thứ tự và không đổi hàng chờ. Phòng và tài khoản thử đã được dọn theo ID của lượt chạy; toàn bộ asset public khớp bản phát hành, health và bảo vệ đường dẫn riêng đều đạt. Không có migration database; chỉ tiến trình ứng dụng được đổi bản, tunnel được giữ nguyên, bản ứng dụng cũ được lưu để khôi phục. Nếu đang mở tab cũ, tải lại trang một lần để dùng phần nhập Mix.

**Nghe lại** mở hộp chọn bài, nối vào hàng chờ hoặc xác nhận thay hàng chờ; có thể trộn thứ tự cho lượt nghe. Thay hàng chờ chỉ dành cho chủ phòng/quản trị viên khi biểu quyết đổi vị trí đang tắt. Bài đang phát được giữ trừ khi máy giữ host chọn phát ngay. Quyền yêu cầu bài, duyệt bài, tổng sức chứa hàng chờ và chế độ sắp xếp của phòng vẫn được kiểm tra ở server. Không giới hạn riêng số bài theo thành viên hoặc thời lượng mỗi bài; không tự cắt playlist còn 20 bài như luồng cũ.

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
