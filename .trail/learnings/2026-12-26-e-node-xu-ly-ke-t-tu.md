---
title: "Để Node xử lý kết nối hết hạn trong lúc build landing"
author: Tu_SE
date: 2026-12-26
branch: TuNa-eTech/ai-cms-26
id: l-3b4f16ac
scope: repo
status: active
src: agent
touches:
  - scripts/lib/servers.ts
  - scripts/smoke.ts
---

## Decided

Dùng tiến trình con bất đồng bộ ở giữa các bước gọi HTTP. Node cần xử lý sự kiện đóng kết nối trong thời gian đợi build.

## Tried and ruled out

Lỗi kiểm tra đăng nhập xuất hiện khi build landing chạy lâu. Chạy lại rồi thấy thành công chưa phân biệt được sai CORS với lỗi kết nối. Khi cố ý kéo dài build thêm 7 giây và theo dõi undici, OPTIONS dùng đúng socket của lượt tải trước đó rồi gặp ECONNRESET. Sau khi đợi tiến trình con bất đồng bộ, cùng tình huống đã mở socket mới và qua đủ sáu bước.

## Watch out

Nếu chỉ thấy fetch failed, kiểm tra mã lỗi kết nối trước khi đổi chính sách CORS. Không in giá trị header, nội dung người dùng hay token trong nhật ký.

In the code: scripts/lib/servers.ts chạy pnpm bằng execFile. scripts/smoke.ts đợi build trước khi kiểm tra OPTIONS. Khi cần tái hiện, dùng wrapper tạm cục bộ làm chậm riêng lệnh astro build và ghi cổng socket qua undici:client:sendHeaders cùng mã lỗi từ undici:request:error.
