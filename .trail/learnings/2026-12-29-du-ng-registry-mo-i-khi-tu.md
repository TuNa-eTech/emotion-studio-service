---
title: Dùng registry mới khi thử CMS nhiều lần với cùng dữ liệu Worker cục bộ
author: Tu_SE
date: 2026-12-29
branch: feature/cms-code-purpose
id: l-3182b5ba
scope: repo
status: active
src: agent
touches:
  - config/dev.ts
---

## Decided
Giữ nguyên dữ liệu D1 mô phỏng sau bước tạo mẫu. Mỗi khi khởi động lại cả cặp Worker để kiểm thử, dùng một thư mục registry mới chung cho API và CMS. Điều này giúp CMS tìm đúng tiến trình API vừa khởi động.

## Tried and ruled out
Sau khi lệnh tạo mẫu tự bật rồi tắt hai Worker, chỉ khởi động lại CMS, đổi cổng và khởi động lại cả hai với registry cũ vẫn trả 500 Network connection lost. Chính API vẫn trả 200 ở đường kiểm tra sức khỏe. Đổi riêng thư mục registry khôi phục được kết nối và vẫn giữ đúng model đã tạo mẫu.

## Watch out
Kiểm tra từ phía CMS trước khi kết luận kết nối hay model không dùng được. Không xóa thư mục dữ liệu để chữa lỗi tìm tiến trình.

In the code:
- config/dev.ts và scripts/lib/servers.ts. Cùng DEV_STATE_DIR đã seed cho cặp Worker, xuất CLOUDFLARE_DEV_REGISTRY_PATH trỏ vào một thư mục tạm mới trước khi khởi động cả hai.
- Dùng GET /api/me trên cổng CMS trước khi chạy apps/cms/test/agent-model.cjs.
