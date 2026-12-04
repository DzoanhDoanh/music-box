# Bi-a trong ROOMTUNE

Ba chế độ: 8 bi, 9 bi và phăng tự do; hai ghế chơi, các thành viên còn lại có thể xem. Có máy với ba mức độ. Worker chạy mô phỏng và quyết định kết quả; trình duyệt phát lại cùng mô phỏng để hiển thị chuyển động.

## Luật giao lưu

- **8 bi:** bi trắng không thuộc nhóm trơn. Xếp bi 8 ở giữa, hai góc cuối khác nhóm. Phá bi chưa chia nhóm; bi đầu tiên vào hợp lệ sau phá quyết định nhóm. Phải hết nhóm của mình trước khi vào bi 8. Vào bi 8 sớm hoặc kèm lỗi là thua. Bi 8 vào khi phá được đặt lại; cú phá hợp lệ có bi vào được tiếp tục.
- **9 bi:** chạm bi nhỏ nhất còn trên bàn trước; vào bi 9 hợp lệ thì thắng. Nếu có lỗi, bi 9 được đặt lại và chuyển lượt.
- **Cú phá:** có bi mục tiêu vào lỗ hoặc ít nhất bốn bi mục tiêu khác nhau chạm băng. Chạm sai mục tiêu, không chạm bi hoặc bi cái vào lỗ vẫn tính lỗi.
- **Sau phá:** cú đánh phải có bi vào lỗ hoặc một bi chạm băng sau va chạm. Lỗi cho đối thủ đặt bi cái ở chỗ trống. Đặt bi phá ở phía sau vạch.
- **Phăng:** bi trắng thuộc ghế A, vàng thuộc ghế B; bi cái phải chạm cả hai bi kia để ghi một điểm. Không yêu cầu ba băng. Ghi điểm thì tiếp tục, trượt thì đổi lượt; đích là 5, 10 hoặc 20 điểm.
- Ván mới đổi người phá và giữ tỉ số thắng. Rời phòng khi đang chơi được tính thua. Chủ bàn hoặc chủ phòng được xóa bàn bằng xác nhận tên.

Đây là luật giao lưu, không phải toàn bộ luật thi đấu WPA: không gọi lỗ, không push-out, không lựa chọn phá lại sau cú phá lỗi. Mốc đối chiếu cho các quy tắc pool: [WPA Rules of Play, mục 4–5](https://www.wpapool.com/wp-content/uploads/2026/01/2026.01.02-WPA-Rules.pdf).

## Điều khiển và hiển thị

Chạm/kéo trên bàn để ngắm, chọn lực và bấm **Đánh bi**; vẫn hỗ trợ kéo cơ rồi thả. Khi có quyền đặt bi, kéo bi cái hoặc bật **Đặt bi cái** để chạm vị trí. Mục **Chỉnh xoáy** có chọn điểm chạm và nút bỏ xoáy.

Chọn canvas bằng Tab: trái/phải chỉnh ngắm, Shift chỉnh nhỏ, lên/xuống chỉnh lực, Enter/Space đánh. Alt + mũi tên đặt bi cái. Phím mũi tên trong bộ chọn xoáy chỉnh điểm chạm, phím 0 bỏ xoáy.

Bàn giữ đúng tỉ lệ 2:1, xoay dọc trên điện thoại. Màn hình rộng đặt lực và nút đánh cạnh bàn. Trạng thái lượt và hai người chơi nằm ngay trên mặt bàn. Canvas theo mật độ điểm ảnh thiết bị; mặt bàn được vẽ đệm một lần mỗi kích thước. Hướng dẫn trong bàn giải thích luật hiện hành.

Khi thắng, sau khi bi dừng sẽ xuất hiện cúp vàng, vòng sáng và pháo giấy trên bàn; thẻ người thắng được tô vàng. Hiệu ứng tự thu gọn sau 4,6 giây, có nút đóng và xem lại. Mở lại ván đã kết thúc chỉ hiện kết quả, không tự chạy hiệu ứng lần nữa. Chế độ giảm chuyển động tắt hoạt ảnh trang trí. Nhạc chiến thắng ngắn dùng cùng tùy chọn âm thanh của bàn, chỉ phát khi trình duyệt đã cho phép âm thanh; tắt âm thanh, chơi ván mới hoặc rời bàn sẽ dừng hiệu ứng.

## Đồng bộ và khôi phục

- Máy chủ quyết định cú đánh, kiểm tra thành viên/lượt/phiên bản; PostgreSQL lưu phiên bản cùng receipt.
- Chống bấm trùng ngay trong cùng lượt sự kiện. Cú đánh vẫn khóa điều khiển khi đã lăn xong nhưng mạng chưa xác nhận; không quay lại ảnh bàn cũ.
- Mutation có receipt được thử lại với nguyên payload và khóa. Lỗi vẫn xảy ra thì refetch để đối chiếu kết quả trước khi cho đánh tiếp. Phản hồi cũ không ghi đè phiên bản mới.
- Điểm, số bi còn lại và thông báo thắng đợi phát xong hoạt ảnh. Rời bàn/hủy component dừng frame và âm thanh tiếp theo. Bàn đã xóa hoặc mất quyền thay thế cả dữ liệu đang cache.
- Mỗi bản ghi giữ tối đa 12 cú đánh gần nhất. Vào lại bàn tải vị trí hiện tại; không phát lại toàn bộ ván. Chơi với máy xử lý trọn lượt ở máy chủ, kể cả chuỗi 20 điểm phăng.
- Giới hạn tạo bàn được tính đúng một lần trong transaction SQL, sau khi kiểm tra receipt.

## Kiểm tra và build

```powershell
node node_modules/vitest/vitest.mjs run tests/unit/billiards.test.ts tests/unit/billiards-client.test.tsx tests/unit/api-client.test.ts --maxWorkers=2
node scripts/test-billiards.mjs
node node_modules/@playwright/test/cli.js test --config playwright.billiards.config.ts --workers=2
node scripts/build-playlists.mjs
```

Test trình duyệt dùng fixture cổng 5179, chạy engine thật sau API giả lập; không dùng dữ liệu người chơi thật. PostgreSQL kiểm thử là bản cục bộ tách biệt. Build cách ly vào `.roomtune/playlist-build`, xác minh public và các build thử khác không đổi. Không phục vụ thư mục worker hoặc `.dev.vars` qua HTTP.

Bố cục game dùng chung ở `game/game-shell.css`, được Room nạp độc lập với game cờ cá ngựa. Các selector giới hạn trong `.game-screen`, giữ nguyên DOM máy phát nhạc khi chuyển trang.
