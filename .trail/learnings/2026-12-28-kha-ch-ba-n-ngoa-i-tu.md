---
title: Khách bán ngoài Polar nhận credit theo email đã xác minh và dùng được trên Free
author: Tu_SE
date: 2026-12-28
branch: feature/cms-manual-sales
cost: { minutes: 58, tokens: 419402 }
id: l-92f53e52
scope: repo
status: active
src: agent
touches:
  - apps/api/src/services/manual-grants.ts
  - apps/api/src/services/wallet-funding.ts
  - apps/cms/src/components/grants/dialog.tsx
  - apps/api/src/services/agent/turns.ts
  - apps/api/src/services/licenses.ts
  - packages/contracts/src/manual-grants.ts
---

## Decided
Chủ sản phẩm muốn nhận đơn trước lần đăng nhập đầu. Email chỉ xác định nơi chờ nhận. Phải xác minh chủ email ở đúng ứng dụng khi nhận vì tài khoản được dùng chung cho nhiều app. Khách Free và Trial được tiêu phần cấp tay độc lập với Pro. Dùng quà Trial còn lượt trước vì quà có hạn, phần cấp tay còn lại dùng tiếp được sau khi hết hạn license.
Khách đã xác minh email vẫn có thể đang chờ nhận license vì ứng dụng chỉ nhận đơn ở lần gọi API đầu tiên cho đúng app. Cả đường cấp cũ và mới phải kiểm tra đơn chờ trong cùng giao dịch.

## Tried and ruled out
Tạo lại license cho khách cũ gặp ràng buộc mỗi người chỉ có một license trong app. Cần sửa đúng phiên bản đã xem để tránh hai lần gia hạn ghi đè nhau. Tự cho Pro để tiêu credit sẽ mở luôn phần nạp Polar đang khóa. Một điều kiện kiểm tra số dư ở cả lúc giữ và lúc gọi model cũng sai vì lần giữ có thể đã dùng hết phần cấp tay.
Chỉ kiểm tra tài khoản đã xác minh không đủ. Trong khoảng giữa đăng nhập và mở app, API cũ tạo được license Trial và khiến đơn Pro kèm credit không thể giao. Không tự sửa license mới phát sinh khi nhận đơn vì có thể ghi đè thao tác khác.

## Watch out
Cùng một mã đơn có thể được gửi lại sau khi mất phản hồi. Dùng lại đúng mã yêu cầu và đối chiếu biên nhận. Chỉ tính lượt Trial cho yêu cầu dùng quà, kể cả khi một phần còn thiếu phải lấy từ credit cấp tay.

In the code: apps/api/src/services/manual-grants.ts dùng claimGrants. apps/api/src/services/wallet-funding.ts chọn nguồn cho báo giá và giữ credit. apps/api/src/services/agent/turns.ts dùng manualOnly cho lượt đã giữ. Kiểm tra bằng pnpm --filter @app-hub/api exec vitest run test/manual-grants.test.ts test/studio.test.ts test/agent-api.test.ts.
Khi bán tiếp cùng gói, kiểm tra hạn theo thời điểm. Hai chuỗi ISO có số chữ số thập phân khác nhau vẫn có thể đại diện cùng phiên bản D1. Đã tái hiện một lần thu tiền không tăng thời hạn khi so chuỗi.

In the code: apps/api/src/services/licenses.ts dùng noPendingLicense. packages/contracts/src/manual-grants.ts dùng renewalError ở cả form và API. Chạy pnpm --filter @app-hub/api exec vitest run test/manual-grants.test.ts.
