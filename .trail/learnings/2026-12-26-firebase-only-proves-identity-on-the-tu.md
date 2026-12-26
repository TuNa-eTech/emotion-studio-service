---
title: Firebase only proves identity on the web sign-in page; the API keeps issuing its own sessions and refuses unverified emails
author: Tu_SE
date: 2026-12-26
branch: main
cost: { minutes: 1, tokens: 3211 }
id: l-0d75d07c
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/pages/device.astro
---

## Decided
- Chỉ dùng hai cách của Firebase: Google và Email/Password. Chủ dự án đã bỏ Apple và GitHub (26/12/2026) để giới hạn phạm vi. Mã 6 số qua email vẫn còn làm cách dự phòng.
- Firebase đứng trước Better Auth chứ không thay nó: ID token đổi lấy phiên Better Auth, nên device flow, license và credit không phải đổi.
- API chỉ nhận token có email đã xác minh, vì tài khoản nối theo email. Tài khoản mật khẩu mới luôn chưa xác minh, nên trang web tự gửi thư xác minh.

- Mọi môi trường dùng chung project Firebase "Emotion Studio" (emotion-studio-a2d26), vì đây là project duy nhất của sản phẩm. Tài khoản Google của người phát triển có nhiều project khác, nên phải kiểm tra project đang chọn trước khi thao tác.

## Tried and ruled out
- Cho đổi tài khoản mà giữ nguyên mã thiết bị: Better Auth gắn mã với tài khoản đầu tiên mở nó, tài khoản thứ hai duyệt thì nhận access_denied. Nút "Use a different account" vì vậy từ chối mã cũ và yêu cầu lấy mã mới trong app.
- Giả lập jose bằng vi.mock trong test chạy ở workerd: không có tác dụng, token hợp lệ vẫn bị từ chối. Chặn fetch tới địa chỉ khóa của Google thì được.

## Watch out
- pnpm smoke hỏng khi pnpm dev đang chạy trong cùng checkout, dù khác cổng, vì Vite khóa theo project ("Found another Vite dev process"). Tắt pnpm dev hoặc chạy ở bản checkout khác.
- In the code: apps/api/src/auth/firebase.ts, apps/api/test/firebase.test.ts, apps/landing/src/lib/firebase.ts, apps/landing/src/pages/device.astro.
