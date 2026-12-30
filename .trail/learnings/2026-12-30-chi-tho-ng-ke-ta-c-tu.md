---
title: Chỉ thống kê tác vụ dùng dịch vụ AI của Emotion Studio
author: Tu_SE
date: 2026-12-30
branch: main
id: l-e2d38c40
scope: repo
status: active
src: agent
touches:
  - docs/ai-reports.md
---

## Decided
Phạm vi sử dụng tính theo đường thực thi của từng yêu cầu vì một người có thể đăng nhập Emotion Studio để quản lý license nhưng chạy AI hoàn toàn bằng tài khoản riêng.

## Tried and ruled out
Đã thử tùy chọn Share AI usage statistics và gửi tổng theo ngày khi người dùng bật. Chủ sản phẩm loại phương án này vì người dùng có thể chỉ dùng công cụ cá nhân. Ẩn nút mà vẫn gửi bộ đếm cũng trái với quyết định đó.

## Watch out
Người dùng Free vẫn có thể làm phát sinh chi phí AI của Emotion Studio. Chọn dịch vụ Emotion cho một tác vụ chỉ đưa tác vụ đó vào báo cáo.

In the code: apps/api/src/services/reports/insight-data.ts chọn các ai_jobs có snapshot quản lý. apps/api/test/insights.test.ts kiểm tra HTTP 404 với lô thống kê cá nhân kể cả khi đã đăng nhập và kiểm tra giá vốn Free.
