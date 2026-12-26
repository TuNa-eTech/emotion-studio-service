---
title: "Đọc thời gian sau phiên bản ví để không bỏ qua khoản vừa nạp"
author: Tu_SE
date: 2026-12-26
branch: TuNa-eTech/ai-core-26
id: l-000c3d77
scope: repo
status: active
src: agent
touches:
  - apps/api/src/services/studio-access.ts
  - apps/api/src/services/paid-credits.ts
  - apps/api/test/paid-credits.test.ts
---

## Decided
Đọc phiên bản tài khoản từ D1 trước khi lấy thời gian đánh giá các lô. Nếu có thay đổi sau đó, kiểm tra lại phiên bản ví sẽ yêu cầu đọc lại. Khi thử gia hạn sớm, dùng một đồng hồ logic cho cả cấp credit và đọc ví.

## Tried and ruled out
Một lần đọc ở mốc chụp ngay trước khi dựng các câu lệnh cấp credit có thể thiếu khoản nạp dù sổ đã ghi đủ. Việc chạy lại tình cờ qua nếu đồng hồ không đổi giữa hai bước. Tách hai mốc đúng 1 ms tái hiện 2.200.000 thay cho 2.700.000 mà không cần chờ.

## Watch out
Không dùng thời gian của trình duyệt làm mốc nhận tiền. Thời điểm cấp lô nạp và thời điểm mở kỳ Pro có ý nghĩa khác nhau.

In the code: apps/api/src/services/studio-access.ts syncPeriods, apps/api/src/services/paid-credits.ts paidGrantStatements và apps/api/test/paid-credits.test.ts.
