---
title: "Đối chiếu lịch sử ViLao trước khi sửa cách gọi hoặc thử lại một lượt Emotion báo sai định dạng"
author: Tu_SE
date: 2026-12-29
branch: main
id: l-a71f5fe1
scope: repo
status: active
src: agent
touches:
  - "apps/api/src/services/agent/probe.ts#probeAdvice"
  - "apps/api/src/services/agent/daily.ts#withinDay"
---

## Decided
Khi luồng thử Emotion không nhận được phần trả lời đầu tiên, đối chiếu cùng model và thời điểm trong lịch sử yêu cầu của ViLao. Một lần thử đã trả SERVICE_UNAVAILABLE bên nhà cung cấp, dù CMS chỉ báo câu trả lời không đúng định dạng. ViLao ghi nhận yêu cầu dưới đúng tên model đã chọn.

## Tried and ruled out
Cùng kết nối và cách gọi đã hoạt động với một model khác. Lần lỗi kết thúc sau khoảng 33 giây, chưa có token đầu ra và nhà cung cấp ghi phí bằng 0. Các dấu hiệu này chưa đủ để kết luận sai trường giới hạn token hay phải đổi khóa.

## Watch out
Nếu thiếu số token, CMS có thể vẫn tính một khoản ước lượng vào ngân sách ngày. Chi phí thực tế ở nhà cung cấp có thể khác vì phí tối thiểu cho mỗi yêu cầu. Tránh bấm Chạy thử thêm lần nữa chỉ để xem lại kết quả.

In the code:
- apps/api/src/services/agent/probe.ts, probeAdvice và startProbe. So sánh estimated, firstMs và calls trong agent_tests.checks với mã trạng thái, thời gian và phí trên trang Lịch sử của nhà cung cấp.
- apps/api/src/services/agent/daily.ts, withinDay cộng cả chi phí chạy thử vào hạn mức ngày UTC.
