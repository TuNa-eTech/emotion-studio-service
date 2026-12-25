# Emotion Studio Service

Backend, CMS và landing page cho Emotion Studio, chạy trên Cloudflare Workers. Dữ liệu nào cũng gắn với một app, nên thêm app thứ hai không phải sửa cấu trúc.

| Thư mục | Là gì | Địa chỉ local |
| --- | --- | --- |
| `apps/api` | API (Hono, D1, R2, Queues) | http://localhost:8787 |
| `apps/cms` | Trang quản trị (React, TanStack Router + Query, shadcn/ui) | http://localhost:5173 |
| `apps/landing` | Trang giới thiệu, blog, changelog, trang duyệt đăng nhập (Astro) | http://localhost:4321 |
| `packages/contracts` | Schema Zod dùng chung cho cả ba app | |
| `config/environments.ts` | Tên miền và tài nguyên của từng môi trường | |

Cách các phần nối với nhau và lý do chọn: [docs/architecture.md](docs/architecture.md).

## Chạy trên máy

Cần Node 22.23.4 trở lên và pnpm 9.

```bash
nvm install
pnpm install
cp apps/api/.dev.vars.example apps/api/.dev.vars
pnpm db:migrate
pnpm dev
```

- CMS ở máy local không cần đăng nhập.
- Mã đăng nhập của người dùng app được in ra terminal của API, không gửi email.
- Tài liệu API: http://localhost:8787/openapi.json
- `pnpm --filter @app-hub/landing build` lấy nội dung từ môi trường production. Thêm `--mode development` để lấy từ API local, hoặc đặt `LANDING_OFFLINE=1` để build với nội dung rỗng.

## Đổi database

Sửa `apps/api/src/db/schema`, rồi:

```bash
pnpm db:generate
pnpm db:migrate
```

Các bảng trong `schema/auth.ts` phải khớp với những gì Better Auth cần.

## Kiểm tra

```bash
pnpm typecheck
pnpm test
```

Test API chạy trong workerd với D1 và R2 giả lập, cùng cấu hình với bản deploy.

## Deploy lần đầu

Làm từng môi trường một. Ví dụ dưới đây là `staging`; với production thì đổi mode và bỏ đuôi `-staging`.

1. Kiểm tra tên miền trong `config/environments.ts`. Tên miền phải nằm trong tài khoản Cloudflare của bạn. Với tài khoản mới, bật R2 và Zero Trust, rồi mở trang Workers trong bảng điều khiển một lần để có subdomain `workers.dev`. Thiếu subdomain này thì lịch chạy và hàng đợi không gắn được.
2. Bật Email Sending cho tên miền của `emailFrom`. Gói Workers Free chỉ gửi được tới địa chỉ đã xác minh trong tài khoản; gửi cho mọi người dùng cần gói Workers Paid.
3. Tạo ứng dụng Cloudflare Access (self-hosted) cho tên miền CMS và chọn ai được vào. Điền `teamDomain` và `aud` vào `config/environments.ts`. Bỏ trống thì API quản trị từ chối mọi yêu cầu.
4. Đăng nhập, tạo database và hàng đợi cho job AI. R2 bucket được tạo tự động khi deploy.

   ```bash
   pnpm --filter @app-hub/api exec cf auth login
   pnpm --filter @app-hub/api exec cf d1 create --name app-hub-staging
   pnpm --filter @app-hub/api exec cf queues create --queue-name app-hub-ai-jobs-staging
   ```

5. Tạo file `apps/api/.env.secrets` (đã nằm trong `.gitignore`) chứa một dòng `BETTER_AUTH_SECRET=<chuỗi ngẫu nhiên>`. Tạo chuỗi bằng `openssl rand -base64 32`, mỗi môi trường một chuỗi riêng. Rồi deploy API lần đầu kèm file đó:

   ```bash
   pnpm db:migrate --mode staging
   pnpm --filter @app-hub/api exec cf deploy --mode staging --secrets-file .env.secrets
   ```

6. Deploy CMS, tạo app có slug `emotion-studio` trong CMS, rồi mới deploy landing. Landing lấy nội dung của app đó lúc build, chưa có app thì build dừng.

   ```bash
   pnpm --filter @app-hub/cms deploy:staging
   pnpm --filter @app-hub/landing deploy:staging
   ```

## Những lần deploy sau

```bash
pnpm deploy:staging
pnpm deploy:production
```

Lệnh chạy theo thứ tự migrate, API, CMS, landing. Bản API cũ vẫn chạy trong lúc migrate, nên migration phải tương thích với nó: thêm cột trước, xóa cột ở lần deploy sau.

**Landing là HTML tĩnh.** Công bố bài viết, FAQ hoặc phiên bản mới xong phải deploy lại landing thì trang mới đổi. Riêng nút tải luôn trỏ tới bản mới nhất.

```bash
pnpm --filter @app-hub/landing deploy:production
```

Deploy từ GitHub: chạy workflow **Deploy** bằng tay. Workflow cần hai GitHub environment `staging` và `production`, mỗi cái có secret `CLOUDFLARE_API_TOKEN` và `CLOUDFLARE_ACCOUNT_ID`.
