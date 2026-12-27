---
title: Serve HTML verification files directly at the requested URL
author: Tu_SE
date: 2026-12-27
branch: main
id: l-248ed037
scope: repo
status: active
src: agent
touches:
  - apps/landing/cloudflare.config.ts
---

## Decided
Với file xác minh HTML trên landing, dùng quy tắc viết lại nội bộ cho đúng đường dẫn được cấp để giữ nguyên URL và nhận HTTP 200 ngay lần gọi đầu.

## Tried and ruled out
Chỉ chép file vào thư mục tĩnh khiến Cloudflare trả 307 sang URL bỏ đuôi .html. Nếu tự theo chuyển hướng thì nội dung vẫn khớp nên dễ bỏ sót hành vi này.

## Watch out
Kiểm tra bằng GET không theo chuyển hướng và so từng byte với bản gốc.

In the code: apps/landing/public/_redirects dùng mã 200 với đích là đường dẫn không có đuôi .html. Giữ nguyên cấu hình chung trong apps/landing/cloudflare.config.ts để tránh thay đổi URL của các trang khác.
