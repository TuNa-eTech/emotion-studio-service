# Emotion Studio Service

Backend, CMS và landing page cho Emotion Studio, chạy trên Cloudflare Workers. Dữ liệu nào cũng gắn với một app, nên thêm app thứ hai không phải sửa cấu trúc.

Xem [quy trình phát hành, dừng và quay lui AI](docs/ai-release.md) trước khi nâng cấp hoặc mở dịch vụ.

| Thư mục | Là gì | Địa chỉ local |
| --- | --- | --- |
| `apps/api` | API (Hono, D1, R2, Queues) | http://localhost:8787 |
| `apps/cms` | Trang quản trị (React, TanStack Router + Query, shadcn/ui) | http://localhost:5173 |
| `apps/landing` | Trang giới thiệu, blog, changelog, đăng nhập web và duyệt thiết bị (Astro) | http://localhost:4321 |
| `packages/contracts` | Schema Zod dùng chung cho cả ba app | |
| `config/environments.ts` | Tên miền và tài nguyên của từng môi trường | |

Cách các phần nối với nhau và lý do chọn: [docs/architecture.md](docs/architecture.md).

## Chạy trên máy

Cần pnpm 9. pnpm tự tải đúng bản Node ghi trong `.npmrc`.

```bash
pnpm bootstrap
pnpm dev
```

`pnpm bootstrap` cài thư viện, tạo các file môi trường còn thiếu từ mẫu, tạo database local và nạp dữ liệu mẫu. File hiện có được giữ nguyên. Không cần Docker vì D1, R2 và hàng đợi được giả lập ngay trong dev server của API.

- CMS ở máy local không cần đăng nhập.
- Người dùng mẫu là `tester@localhost.test`. Ở máy local, mã đăng nhập luôn là `000000` và không gửi email.
- Chạy hai bản checkout cùng lúc: đặt `DEV_PORT_OFFSET=100` cho bản thứ hai.
- Tài liệu API: http://localhost:8787/openapi.json
- `pnpm --filter @app-hub/landing build` lấy nội dung từ môi trường production. Thêm `--mode development` để lấy từ API local, hoặc đặt `LANDING_OFFLINE=1` để build với nội dung rỗng.

### Cấu hình local

| File | Biến và mục đích |
|---|---|
| `.env` | `DEV_PORT_OFFSET` cộng thêm vào tất cả cổng local |
| `apps/api/.env` | `API_PORT`, `API_INSPECTOR_PORT` |
| `apps/cms/.env` | `CMS_PORT`, `CMS_INSPECTOR_PORT` |
| `apps/landing/.env` | `LANDING_PORT`, `LANDING_OFFLINE`, `PUBLIC_DEMO_YOUTUBE_URL` |
| `apps/api/.dev.vars` | Secret của Worker local, xem `.dev.vars.example` |

Với các biến trong `.env`, giá trị trên dòng lệnh được ưu tiên, tiếp theo là `.env.local`, `.env` cùng thư mục rồi đến mặc định trong code. Khởi động lại app sau khi sửa. Chỉ commit các file mẫu `.example`.

Để xem giao diện riêng, đặt `LANDING_OFFLINE=1` trong `apps/landing/.env` rồi chạy `pnpm dev:landing`. Đặt lại `0` để đọc nội dung từ API. Bản build chỉ bỏ qua API khi truyền `LANDING_OFFLINE=1` qua môi trường của tiến trình, chẳng hạn trong CI.

Hai nút **Watch demo** phát tại chỗ [video giới thiệu chính thức của Emotion Studio](https://youtu.be/GQUjRoc2AUo). Để đổi video, đặt `PUBLIC_DEMO_YOUTUBE_URL` trong `apps/landing/.env` hoặc môi trường build thành link YouTube cho phép nhúng (dạng `https://youtu.be/…` hoặc `https://www.youtube.com/watch?v=…`), rồi build lại. Trang chỉ kết nối YouTube khi người xem mở video. Khi đổi vị trí phát, trình phát trước sẽ đóng. Phim mẫu trên timeline dùng tệp riêng `apps/landing/public/showreel.mp4`.

## Đổi database

Sửa `apps/api/src/db/schema`, rồi:

```bash
pnpm db:generate
pnpm db:migrate
```

Các bảng trong `schema/auth.ts` phải khớp với những gì Better Auth cần.

## Kiểm tra

```bash
pnpm check
pnpm smoke
```

`pnpm check` chạy lint, kiểm tra kiểu, test và so migration với schema, chỉ cho phần đã đổi so với `origin/main`. Thêm `--all` để kiểm tra tất cả. `pnpm smoke` bật API và CMS thật trên cổng và dữ liệu riêng, rồi đi hết luồng: tạo nội dung, tải file, build landing, đăng nhập từ app desktop.

Test API chạy trong workerd với D1 và R2 giả lập, cùng cấu hình với bản deploy.

## Deploy lần đầu

Làm từng môi trường một. Ví dụ dưới đây là `staging`; với production thì đổi mode và bỏ đuôi `-staging`.

1. Kiểm tra tên miền trong `config/environments.ts`. Tên miền phải nằm trong tài khoản Cloudflare của bạn. Với tài khoản mới, bật R2 và Zero Trust, rồi mở trang Workers trong bảng điều khiển một lần để có subdomain `workers.dev`. Thiếu subdomain này thì lịch chạy và hàng đợi không gắn được.
2. Bật Email Sending cho tên miền của `emailFrom`. Gói Workers Free chỉ gửi được tới địa chỉ đã xác minh trong tài khoản; gửi cho mọi người dùng cần gói Workers Paid.
3. Tạo ứng dụng Cloudflare Access (self-hosted) cho tên miền CMS và chọn ai được vào. Điền `teamDomain` và `aud` vào `config/environments.ts`. Bỏ trống thì API quản trị từ chối mọi yêu cầu.
   Bật đăng nhập Firebase cho landing và trang `/device` theo [phần bên dưới](#đăng-nhập-firebase). Bỏ qua thì người dùng chỉ có mã qua email.
4. Đăng nhập, tạo database và hàng đợi cho job AI. R2 bucket được tạo tự động khi deploy.

   ```bash
   pnpm --filter @app-hub/api exec cf auth login
   pnpm --filter @app-hub/api exec cf d1 create --name app-hub-staging
   pnpm --filter @app-hub/api exec cf queues create --queue-name app-hub-ai-jobs-staging
   ```

5. Tạo file `apps/api/.env.secrets` (đã nằm trong `.gitignore`) chứa `BETTER_AUTH_SECRET=<chuỗi ngẫu nhiên>`. Tạo chuỗi bằng `openssl rand -base64 32`, mỗi môi trường một chuỗi riêng. **Production** cần thêm hai secret theo [hướng dẫn phân quyền CMS](docs/studio-core.md#bật-tính-năng). Nếu chưa tạo ứng dụng, khởi tạo `AI_ADMIN_GRANTS` bằng `{}`, sau bước 6 cấp quyền theo đúng UUID. Giữ nguyên các khóa đã cấp khi triển khai lại. Deploy API lần đầu kèm file đó:

   ```bash
   pnpm db:migrate --mode staging
   pnpm --filter @app-hub/api exec cf deploy --mode staging --secrets-file .env.secrets
   ```

6. Deploy CMS, tạo app có slug `emotion-studio` trong CMS, rồi mới deploy landing. Landing lấy nội dung của app đó lúc build, chưa có app thì build dừng.

   ```bash
   pnpm --filter @app-hub/cms deploy:staging
   pnpm --filter @app-hub/landing deploy:staging
   ```

## Đăng nhập Firebase

Làm trong [Firebase Console](https://console.firebase.google.com):

1. **Authentication > Sign-in method**: bật Google và Email/Password. Landing chỉ dùng hai cách này của Firebase.
2. **Authentication > Settings > Authorized domains**: thêm tên miền landing của môi trường, và `localhost` nếu muốn thử ở máy local.
3. **Authentication > Settings > User account linking**: giữ mỗi email một tài khoản.
4. **Project settings > Your apps**: tạo ứng dụng web, chép `projectId`, `apiKey`, `authDomain` vào `firebase` trong `config/environments.ts`. Ba giá trị này không phải bí mật và được commit. Không cần service account.

Deploy API trước, landing sau. `pnpm deploy:staging` đã theo thứ tự đó.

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
