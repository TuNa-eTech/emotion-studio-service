---
title: Trả con trỏ về ô tiêu đề sau khi đóng khung xem lớn trên WebKit
author: Tu_SE
date: 2027-01-01
branch: main
id: l-1d243620
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/lib/live/editor.ts
  - scripts/live-demo-ui.mjs
---

## Decided
Khi chuyển từ chế độ xem lớn sang sửa tiêu đề hoặc nhập lời nhắn, đưa trình xem về bàn dựng trước, rồi đợi khung hình tiếp theo mới đặt con trỏ. Cần đợi vì trên WebKit lúc sự kiện đóng chạy, ô nhập đã xuất hiện nhưng chưa nhận bàn phím.

## Tried and ruled out
Đặt con trỏ ngay trong sự kiện đóng hoạt động với Chrome. Trên WebKit, bảng tiêu đề đã hiển thị đúng nhưng phần tử nhận bàn phím vẫn là thân trang. Kiểm tra riêng khả năng nhìn thấy ô nhập đã bỏ sót lỗi.

## Watch out
Giữ kiểm thử vị trí con trỏ khi chuyển giữa hộp thoại và bàn dựng. Trình xem được chuyển giữa hai nơi để giữ nguyên trạng thái phim.

In the code:
- apps/landing/src/lib/live/editor.ts — theater.onclose, requestAnimationFrame, editTitle.
- scripts/live-demo-ui.mjs — testEditor, #title-input:focus trên WebKit ở 375 × 812.
