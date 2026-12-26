---
title: "The desktop app signs in by device flow, and the link that reopens it carries nothing secret"
author: Tu_SE
date: 2026-12-26
branch: main
cost: { minutes: 1, tokens: 1916 }
id: l-a3a758f6
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/pages/device.astro
---

## Decided
- Giữ device flow và thêm deep link chỉ để đưa app lên trước. App tự hỏi server để lấy token, nên trình duyệt chặn link, hay chạy bản debug không nhận link, thì vẫn đăng nhập được.
- Vẫn bắt bấm Approve dù trang tự bỏ qua bước nhập mã: ai cũng gửi được link có sẵn mã, nên đó là chỗ duy nhất chặn lừa duyệt hộ.

## Tried and ruled out
- OAuth với PKCE (web trả mã dùng một lần về app) bỏ được nút Approve nhưng phải thêm endpoint ở API, và hỏng hẳn khi link không mở được app.
- Rút ngắn thời gian chờ khi link đã về: server từ chối hỏi nhanh hơn 5 giây một lần (slow_down), nên app chỉ đổi chữ sang "Finishing sign-in…".

## Watch out
- macOS không nhận link của app nằm trong thư mục tạm, kể cả khi đã đăng ký tay. Muốn thử link thì để bản .app ở nơi khác.
- Trang duyệt giới hạn 5 lần mở mã trong 30 phút cho mỗi địa chỉ IP, thử nhiều lần liên tiếp sẽ gặp 429.
- In the code: apps/landing/src/pages/device.astro ở repo này; crates/app/src/account.rs ở repo emotion-studio; giới hạn nằm trong plugin device-authorization của better-auth.
