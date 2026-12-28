---
title: Load pinned paper scenes in stages because hidden layers still occupy the viewport
author: Tu_SE
date: 2026-12-28
branch: main
id: l-60a67756
scope: repo
status: active
src: agent
touches:
  - apps/landing/src/components/Hero.astro
  - apps/landing/src/components/PaperFilm.astro
  - apps/landing/src/components/PaperSeam.astro
  - apps/landing/src/components/PaperSheet.astro
  - apps/landing/src/components/Studio.astro
  - apps/landing/src/layouts/Base.astro
  - apps/landing/src/layouts/Legal.astro
  - apps/landing/src/lib/legal.ts
  - apps/landing/src/lib/paper-film.ts
  - apps/landing/src/lib/paper-scroll.ts
---

## Decided
Khi ghim các cảnh xé giấy, tải bộ ảnh mở đầu trước và chuẩn bị các ảnh còn lại theo mốc chuyển cảnh. Giữ bố cục đọc bình thường khi giảm chuyển động hoặc tắt JavaScript.

## Tried and ruled out
Chỉ dùng loading="lazy" vẫn tải ảnh của cảnh sau ngay khi vào trang. Các khung position: fixed nằm chồng lên vùng nhìn dù visibility: hidden hoặc inert. Chặn bảy ảnh trong phép đo chẩn đoán giảm khoảng 920 kB nhưng thiếu hình khi cuộn.

## Watch out
Giữ cùng mốc responsive giữa preload, picture và biến CSS cho cả thanh tua, nếu không có thể tải cả bản lớn lẫn bản nhỏ. Khi trì hoãn ảnh cần giữ kích thước phần văn bản để vị trí mốc cuộn không đổi. Kiểm tra cả liên kết trực tiếp và chiều cuộn ngược.

In the code: apps/landing/src/lib/paper-scroll.ts, apps/landing/src/styles/cinema.css, apps/landing/src/styles/passage.css, apps/landing/src/layouts/Base.astro.
