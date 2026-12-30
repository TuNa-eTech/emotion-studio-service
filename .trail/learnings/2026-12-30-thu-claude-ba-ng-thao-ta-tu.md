---
title: Thử Claude bằng thao tác đọc cảnh có tham số như Chat dự án
author: Tu_SE
date: 2026-12-30
branch: main
id: l-5f39d67d
scope: repo
status: active
src: agent
touches:
  - "apps/api/src/services/agent/probe-tools.ts#toolProbe"
  - "apps/api/src/ai/chat-stream.ts#normalizeChat"
  - apps/api/test/agent-probe-tools.test.ts
---

## Decided
Kiểm tra ViLao Claude với lời dẫn vai trò, lệnh đọc cảnh mẫu có tham số bắt buộc và chế độ tự chọn công cụ giống ứng dụng. Chỉ trả tiêu đề ngẫu nhiên sau khi nhận lệnh đúng vì tiêu đề có sẵn trong câu hỏi sẽ không chứng minh model dùng kết quả.

## Tried and ruled out
Bài thử cũ dùng read_code không tham số, hai công cụ có cùng mô tả và một thông báo chung cho nhiều lỗi. ViLao báo OK nhưng bài thử dừng trước khi gửi lại kết quả. Với cùng model, giá và cách gọi, bài đọc cảnh đã qua cả lượt trả kết quả và hai lệnh đồng thời. Không cần ép tool_choice hay coi văn bản là lệnh.

## Watch out
Trong mô phỏng, nối phần mở rỗng với đối số gửi dần tạo hai đối tượng JSON liền nhau. Lượt thật đã đạt mà không cần nhánh bỏ phần mở rỗng. Không quy lỗi cũ cho bộ ghép khi thiếu bằng chứng. Không chạy lại có phí chỉ để chẩn đoán một lượt cũ. Dựa vào loại lỗi cố định và số lần gọi, không ghi lại nội dung trả về.

In the code:
- apps/api/src/services/agent/probe-tools.ts, toolProbe và toolProblem.
- apps/api/src/ai/chat-stream.ts, normalizeChat và replacedEmptyInput.
- apps/api/test/agent-probe-tools.test.ts dùng Worker và D1 cục bộ, giả lập duy nhất đường truyền tới nhà cung cấp.
