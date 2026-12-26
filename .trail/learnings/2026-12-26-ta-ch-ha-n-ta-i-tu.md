---
title: Tách hạn tải sau quyết toán khỏi thời điểm thử xóa lại tệp
author: Tu_SE
date: 2026-12-26
branch: TuNa-eTech/ai-media-26
id: l-3818a0b2
scope: repo
status: active
src: agent
touches:
  - apps/api/src/services/media-files.ts
  - apps/api/src/services/media-assets.ts
  - apps/api/test/media-core.test.ts
---

## Decided
Dùng thời điểm ví đã chốt trong D1 để tính hạn tải kết quả. Mốc được ghi khi lưu tệp phải có thể thay đổi để xếp lại lượt dọn khi R2 bị lỗi. Hai mốc có mục đích khác nhau.

## Tried and ruled out
Thử dừng ngay trước khi thu rồi giả lập hết hạn tệp. Lúc chạy lại ví đã thu nhưng API trả danh sách rỗng. Chỉ đặt lại hạn sau khi hàm quyết toán trả về vẫn bỏ sót trường hợp ví đã ghi thành công rồi mất phản hồi. Nếu lấy lịch dọn làm hạn tải, một lần xóa thất bại còn có thể mở lại quyền truy cập.

## Watch out
Để kiểm thử hết hạn cần đưa cả thời điểm chốt ví về quá khứ. Thử cả tình huống gián đoạn sau khi ví đã ghi và kiểm tra tải trước khi quét lại. Không suy ra tệp còn được tải chỉ vì vẫn có trong R2.

In the code: apps/api/src/services/media-files.ts và apps/api/src/services/media-assets.ts cùng dùng ai_jobs.finishedAt và DELIVERY_WINDOW. apps/api/test/media-core.test.ts kiểm tra hai phía của lần ghi ví.
