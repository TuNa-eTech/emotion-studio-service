# Emotion Studio Service

API, CMS và landing cho Emotion Studio, chạy trên Cloudflare Workers. Đọc [docs/architecture.md](docs/architecture.md) trước khi sửa cách các phần nối với nhau, đăng nhập, credit hoặc job AI.

## Lệnh

| Lệnh | Khi nào |
| --- | --- |
| `pnpm bootstrap` | Bản checkout hoặc worktree mới. Chạy lại không sao. |
| `pnpm dev` | API 8787, CMS 5173, landing 4321. |
| `pnpm check` | Sau mỗi thay đổi, khoảng 10 giây. Tự chọn phần cần kiểm tra. |
| `pnpm smoke` | Khi đụng tới migration, đăng nhập, tải file, binding, cấu hình Vite hoặc cách landing đọc API. Khoảng 10 giây, dùng cổng và dữ liệu riêng. |
| `pnpm --filter @app-hub/api exec vitest run test/<file>` | Lặp nhanh trên một file test. |

- Chạy hai worktree cùng lúc: đặt `DEV_PORT_OFFSET=100` cho worktree thứ hai. `pnpm smoke` dùng độ lệch 1000.
- Đăng nhập ở máy local: `tester@localhost.test`, mã luôn là `000000`. CMS local không cần đăng nhập. `pnpm db:seed` in ra Bearer token để gọi `/v1/me`.
- Dữ liệu local nằm ngay trong checkout, không cần Docker hay server database.

## Production

Máy của người phát triển thường đang đăng nhập Cloudflare thật. Chỉ deploy, migrate bằng `--mode staging|production`, hoặc sửa tài nguyên Cloudflare (qua `cf`, API hay MCP) khi người dùng yêu cầu đúng việc đó. Không in hay commit nội dung `.dev.vars` và `.env.secrets`.

## Firebase

Repo này chỉ dùng project **Emotion Studio**, ID `emotion-studio-a2d26` (ứng dụng web `1:573324680234:web:d7824d5335ca9af7547753`, tên hiển thị `emotionhome.me`). Dùng cho đăng nhập ở trang `/device`; cấu hình nằm ở `firebase` trong `config/environments.ts`.

Tài khoản Firebase của người phát triển có nhiều project khác, và Firebase MCP hay CLI có thể đang trỏ sang project khác. Trước mọi thao tác, kiểm tra project đang chọn (`firebase_get_environment`); nếu không phải `emotion-studio-a2d26` thì chuyển bằng `firebase_update_environment`, hoặc thêm `--project emotion-studio-a2d26` khi dùng CLI. Chỉ đổi cài đặt trên project khi người dùng yêu cầu đúng việc đó.

## Quy ước

- Schema đầu vào và đầu ra nằm ở `packages/contracts`. Cả ba app dùng chung, nên sửa ở đó trước.
- Route kiểm tra đầu vào rồi gọi service. SQL chỉ nằm trong `apps/api/src/services`. CMS và landing không import code của API. Lint chặn cả hai.
- Đổi `apps/api/src/db/schema` thì chạy `pnpm db:generate` và commit migration. Không sửa migration đã có trên `main`. Bản API cũ vẫn chạy trong lúc migrate, nên thêm cột trước, xóa cột ở lần deploy sau.
- Sửa lỗi thì thêm test tái hiện lỗi đó trong `apps/api/test`.
- Chữ hiện cho người dùng và ghi chú trong code viết bằng tiếng Việt; tên trong code và commit viết bằng tiếng Anh.

## Dễ vấp

- Lệnh `cf` là Cloudflare CLI, không phải Wrangler. Không thêm file cấu hình Wrangler. Tài liệu Cloudflare thường chỉ ghi lệnh Wrangler; tìm lệnh tương đương bằng `cf cli search "<việc cần làm>"`.
- Giữ `cors: false` trong `apps/api/vite.config.ts`. Bỏ đi thì đăng nhập ở landing hỏng, chỉ khi chạy local.
- CMS local trả lỗi "Network connection lost" nghĩa là nó không tìm thấy API đang chạy trong cùng checkout. Kiểm tra `pnpm dev:api` trước.
- Giữ `--ignore-lock` trong lệnh `dev` của landing. Thiếu nó, Astro tự chạy nền khi agent gọi và không tắt theo `pnpm dev`.
- Landing là HTML tĩnh, lấy nội dung lúc build. Nội dung mới trong CMS chưa hiện cho tới lần build sau.
- `.npmrc` và `.nvmrc` ghi cùng một phiên bản Node. Đổi thì đổi cả hai.
