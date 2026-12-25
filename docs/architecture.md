# Kiến trúc

```mermaid
flowchart LR
  App[Emotion Studio trên máy người dùng] -->|/v1, /auth, /files| API
  Visitor[Khách xem web] --> Landing[Landing: HTML tĩnh]
  Landing -.->|lấy nội dung lúc build| API
  Landing -->|trang /device| API
  Staff[Nhân sự] --> Access[Cloudflare Access] --> CMS[CMS Worker]
  CMS -->|service binding tới Admin| API[API Worker]
  API --> D1[(D1)]
  API --> R2[(R2)]
  API --> Email[Email Sending]
```

## Ba Worker

**API** có hai cửa vào trong cùng một Worker:

- Mặc định, ở `api.<tên miền>`: nội dung đã công bố, tải file, đăng nhập của người dùng app.
- `Admin`: toàn bộ API quản trị. Cửa này không có địa chỉ trên internet, chỉ Worker CMS gọi được qua service binding.

**CMS** là SPA. Worker của nó chỉ chuyển `/api/*` sang `Admin`, nên trình duyệt chỉ nói chuyện với một tên miền và không cần CORS.

**Landing** là HTML tĩnh. Lượt xem không chạm tới API hay database. Đổi lại, nội dung mới chỉ hiện sau lần build tiếp theo.

## Bên trong API

```
src/
  routes/public   đường dẫn công khai
  routes/admin    đường dẫn cho CMS
  services        nghiệp vụ và truy vấn; route không viết SQL
  auth            access.ts: nhân sự CMS; user.ts: người dùng app
  db/schema       bảng Drizzle, nguồn của migration
  lib             lỗi và router dùng chung
```

Schema trong `packages/contracts` làm ba việc: kiểm tra đầu vào, sinh tài liệu OpenAPI, và cho CMS cùng landing kiểu dữ liệu. CMS và landing cũng kiểm tra phản hồi bằng chính schema đó.

## Hai loại người dùng

| | Nhân sự CMS | Người dùng app |
| --- | --- | --- |
| Đăng nhập | Cloudflare Access | Mã 6 số qua email (Better Auth) |
| Nơi quản lý | Bảng điều khiển Cloudflare | Bảng `user` trong D1 |
| API nhận | JWT của Access, tự kiểm tra chữ ký | Cookie (trang `/device`) hoặc Bearer token (app) |

API tự kiểm tra JWT thay vì tin CMS, vì thông tin Access của nền tảng không đi qua service binding. Chưa cấu hình Access thì mọi yêu cầu quản trị bị từ chối.

App desktop đăng nhập theo device flow (RFC 8628):

1. App gọi `POST /auth/device/code` với `client_id: "emotion-studio"`, hiện `user_code` và mở `verification_uri_complete`.
2. Người dùng đăng nhập bằng email trên trang `/device` rồi bấm đồng ý.
3. App gọi `POST /auth/device/token` mỗi `interval` giây cho tới khi có `access_token`.
4. App gọi `GET /v1/me/apps/emotion-studio/entitlement` kèm token để biết người dùng có license không.

## Phát hành phiên bản

- Phiên bản đã từng công bố thì không đổi file và không xóa được, kể cả sau khi gỡ xuống. Muốn sửa thì ra phiên bản mới. Nhờ vậy file đã tải về luôn khớp SHA-256 đã công bố.
- `/v1/apps/{app}/download/{platform}` luôn chuyển hướng tới bản mới nhất, nên link trên landing không bao giờ cũ.
- "Mới nhất" tính theo ngày công bố, không theo số phiên bản.

## Tải file lên

CMS chia file thành các phần 16 MB và gửi qua Worker vào R2 multipart, vì Workers giới hạn dung lượng mỗi yêu cầu. Cách này không cần khóa S3 hay CORS cho bucket, và chạy được ở máy local. SHA-256 do trình duyệt tính, server chỉ so dung lượng, nên hash bảo vệ khỏi file hỏng chứ không khỏi nhân sự cố ý gửi sai.

## Môi trường

`config/environments.ts` là nơi duy nhất khai báo môi trường. Cả ba app chọn bằng `--mode`; không có mode thì coi là production. Staging và production có Worker, D1 và R2 riêng.

`cf d1` chỉ nhận ID database. Ở máy local ID là hằng số trong file trên; với môi trường thật, `apps/api/scripts/migrate.ts` tra ID theo tên.

## Chưa làm

- Tự build lại landing khi công bố nội dung trong CMS.
- Thanh toán. License hiện do nhân sự cấp tay trong CMS.
- Phía app desktop: tự kiểm tra bản mới, tải catalog mẫu, đăng nhập. API cho ba việc này đã có.
- Dọn các lần tải file lên bị bỏ dở.
