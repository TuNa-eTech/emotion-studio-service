---
title: Use the same Worker bindings for catalog and upload tests
author: Tu_SE
date: 2026-12-26
branch: TuNa-eTech/ai-media-26
id: l-725e3e2a
scope: repo
status: active
src: agent
touches:
  - apps/api/test/media-flow.test.ts
---

## Decided
Trong kiểm thử tích hợp Worker, chạy mỗi lượt gọi với cùng bộ binding tại cả ngữ cảnh Worker và ứng dụng Hono vì quyền tải lên và danh mục phải cùng đọc danh sách model được cho phép.

## Tried and ruled out
Chỉ truyền bản sao môi trường khi gọi ứng dụng khiến kiểm thử tạo từ chữ thành công nhưng mọi ca có tệp dừng ở bước mở phiên. Hàm kiểm tra quyền được liên kết từ core đọc môi trường của Worker, còn router dùng môi trường truyền vào. Đổi trần hoặc bật thêm quyền cho người dùng đều sai nguyên nhân.

## Watch out
Giữ bộ binding và khóa thử trong phạm vi từng lượt, không sửa biến của máy. Kiểm tra ít nhất một thao tác có tệp cùng với thao tác từ chữ trước khi kết luận lỗi danh mục.

In the code: `apps/api/test/media-flow.test.ts` dùng `withEnv(local, ...)` từ `cloudflare:workers` quanh `app.fetch(..., local, ctx)`. Dấu hiệu là POST /ai/uploads trả 503 dù cùng tài khoản vẫn tạo được job không cần tệp.
