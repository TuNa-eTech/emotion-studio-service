---
title: Giữ credit cho cả lượt Emotion và khóa lượt trước khi cộng tiền
author: Tu_SE
date: 2026-12-28
branch: emotion-agent
cost: { minutes: 226, tokens: 5068320 }
id: l-cf81eb99
scope: repo
status: active
src: agent
touches:
  - apps/api/src/services/studio-access.ts
  - apps/api/src/services/ai-jobs.ts
  - apps/api/src/routes/admin/studio.ts
  - apps/landing/src/components/PaperCuts.astro
  - apps/landing/src/components/PaperFilm.astro
  - apps/landing/src/components/PaperSheet.astro
  - apps/landing/src/components/Showcase.astro
  - apps/landing/src/lib/departure.ts
  - apps/landing/src/lib/paper-film.ts
  - apps/landing/src/lib/paper-scroll.ts
---

## Decided
Một tin nhắn có thể gọi model nhiều lần. Chỉ giữ và quyết toán một lần để làm tròn trên tổng và trả đúng lượt Trial. Đặt mốc đóng trước khi đọc các lần gọi để không có lần gọi mới lọt vào giữa lúc cộng tiền và ghi sổ. Hai bên kết thúc đều phải kiểm tra lại sau khi ghi vì thứ tự không cố định.
Khi gọi model, yêu cầu Worker trả thẳng phản hồi chuyển hướng và coi 3xx là lỗi. Thử nhánh có URL với fetch giả lập để phát hiện lựa chọn không tương thích mà không gửi dữ liệu hoặc tốn tiền.
Dùng thời điểm mở tin cho phân bổ doanh thu và thời điểm bắt đầu từng lần gọi cho giá vốn vì tin nhắn có thể kéo dài qua hai kỳ UTC.

## Tried and ruled out
Tách khoản giữ khỏi job sẽ làm kiểm kê ví thất bại. Dựa vào snapshot khác null để nhận diện media sẽ lẫn các lượt trò chuyện. Đặc biệt, nếu chỉ lọc khi đọc kết quả hoàn tiền thì route media vẫn ghi sổ thành công rồi mới trả 404.
Chỉ chạy model mô phỏng bỏ qua fetch. Với ngày tương thích 2026-12-17 của Worker, chế độ redirect error có thể làm yêu cầu thất bại trước khi gửi. Chặn ở mức 2 MiB trên luồng thô cũng làm ngắt câu trả lời hợp lệ vì mỗi token đi kèm cả một vỏ sự kiện.
Lọc theo danh sách tin mở trong tháng trước khi tính chi phí sẽ bỏ sót lần gọi đầu tháng của tin mở tháng trước. Máy khách giả không kiểm tra được việc Worker hủy kết nối HTTP nên cần cho máy chủ cục bộ xác nhận đã đóng.

## Watch out
Bản Trial cũ đọc thẳng từ D1 chưa có chat. Tạo bộ đếm bằng 0 sẽ khóa cả kỳ dù người quản trị mở giữa tháng. Chỉ thêm khi chính sách đang công bố có hạn mức dương.

In the code: apps/api/src/services/agent/turns.ts (finishTurn, closeCall, reconcile), apps/api/src/services/studio-access.ts (syncPeriods, reserve), apps/api/src/services/ai-jobs.ts (joined), apps/api/src/routes/admin/studio.ts (kiểm tra adminJob trước adjustJob). Chạy pnpm --filter @app-hub/api exec vitest run test/agent-api.test.ts.
Tính riêng tổng byte UTF-8 của văn bản, suy nghĩ và đối số. Giữ mức trần cho cả sự kiện dở dang và luồng thô để tránh tích lũy dữ liệu vô hạn.

In the code: apps/api/src/ai/chat-provider.ts dùng redirect manual, apps/api/src/ai/chat-stream.ts giới hạn 2 MiB nội dung và 64 MiB thô. Hai bài thử ở apps/api/test/agent-provider.test.ts và apps/api/test/agent-stream.test.ts kiểm tra chuyển hướng và 20.000 sự kiện.
Vite khóa theo checkout dù đã tách cổng. Dừng đúng các tiến trình dev do mình chạy trước khi smoke trong cùng checkout.

In the code: apps/api/src/services/reports/read.ts và reconcile.ts, apps/api/test/agent-reports.test.ts, apps/api/test/agent-server.ts. Dùng pnpm smoke sau khi đóng máy chủ thử.
