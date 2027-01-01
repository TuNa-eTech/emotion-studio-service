---
title: Giữ nguyên khung PNG khi hủy xuất video trên trình duyệt
author: Tu_SE
date: 2027-01-01
branch: main
id: l-32c4facc
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/lib/live/editor.ts
  - apps/landing/src/lib/live/render.ts
  - apps/landing/src/lib/record-cut.ts
  - scripts/live-demo-ui.mjs
---

## Decided
Khi hộp xuất đã có khung người xem chọn, giữ bản sao điểm ảnh đó cho tới khi đóng. Chỉ chờ cập nhật ảnh nếu người xem mở hộp lúc phim chưa sẵn sàng hoặc đang tua. Trình ghi dùng lại bộ giải mã của bản xem trước nên nó sẽ đổi vị trí phim.

## Tried and ruled out
Lấy ảnh ngay lúc hủy dùng nhầm khung đang ghi hoặc ảnh dự phòng. Vẽ lại mỗi khi tua xong khắc phục mạng chậm nhưng phép thử so sánh PNG trước và sau khi hủy vẫn thất bại khi trình phát quay về cùng mốc thời gian. Cùng số giây chưa đảm bảo cùng điểm ảnh.

## Watch out
Thử cả hai chiều. Mở hộp trong lúc phim tải chậm phải chờ đúng cảnh. Hủy khi đang ghi cảnh đầu phải trả lại chính xác ảnh đã chọn ở cảnh khác.

In the code: apps/landing/src/lib/live/editor.ts, scripts/live-demo-ui.mjs. Chạy thử trên Chrome và WebKit, so sánh nội dung PNG thay vì chỉ kiểm tra currentTime.
