# Phát hành và quay lui AI

## Quyết định theo môi trường

| Nơi chạy | Đã có | Còn thiếu trước khi mở |
| --- | --- | --- |
| Local | D1, R2, Queue giả lập, phiên đăng nhập thử, webhook ký bằng khóa thử | Không xác minh thanh toán, hóa đơn hay model thật |
| Staging | Cấu hình mặc định tắt cả hai tích hợp | Kiểm tra Access, quyền, tài nguyên riêng, cảnh báo và diễn tập liên repo trên bản sẽ phát hành |
| Production | Bật phân quyền CMS và mã hóa kết nối. Khi triển khai lần đầu giữ `AI_ALLOWED_MODELS=[]` và `polar.enabled=false` | Cần xác nhận duyệt Polar, ngân sách, hợp đồng dịch vụ và đầu mối trực trước khi mở tính năng trả phí |

Ghi vào biên bản từng môi trường mã commit, phiên bản Worker trước/sau, mốc UTC, migration, cấu hình không nhạy cảm, số liệu đối chiếu, người trực kỹ thuật và tài chính, kênh báo sự cố, người duyệt và kết quả từng bước. Dừng nếu thiếu bằng chứng hoặc còn lỗi quyền, bí mật, số dư hay cấp trùng. Không lưu token, email, prompt, URL phiên hoặc payload gốc.

## Diễn tập cục bộ

Từ thư mục gốc, dùng checkout cô lập và dữ liệu giả. Smoke tự dùng offset 1000 và thư mục tạm riêng.

```sh
export DEV_PORT_OFFSET=800
pnpm bootstrap
pnpm --filter @app-hub/api exec vitest run test/ai-release.test.ts test/wallet-migration.test.ts test/media-worker.test.ts test/studio-integration.test.ts
pnpm --filter @app-hub/api build
pnpm check
pnpm smoke
```

- D1 riêng chạy 0000–0001, tạo phiên, quyền Pro và ví, sau đó nâng từng bước đến 0005. Truy vấn cột cũ và phiên phải còn nguyên. Ví 73 credit thiếu nguồn vẫn trả balance 73 cho client cũ, khả dụng 0, khóa 73, không tạo lô khi chạy lại. Đây là kiểm tra hợp đồng cũ trên API hiện tại, chưa chạy binary cũ.
- Đối chiếu thêm ví hợp lệ, ví lệch sổ, giữ cũ và hoàn. Queue giao trùng, mất tin, R2 gián đoạn và dừng khi đã gửi phải kết thúc đúng một lần. Sau đóng bán, phiên mới bị từ chối, webhook hợp lệ đến muộn và phát lại chỉ cấp một lô.
- Khi cần kiểm kê bản sao local, chạy `pnpm dev` rồi ở terminal cùng offset chạy `node apps/api/scripts/wallet-audit.ts --app emotion-studio --limit 20`. Tiếp tục bằng `--after` với giá trị next. Mã thoát 2 báo ngoại lệ. Chỉ sau kiểm tra mới thêm `--apply --reason "Diễn tập dữ liệu mẫu"` từng trang. Script chỉ gọi localhost.

## Triển khai khi được phép

1. Xác nhận đúng tài khoản, môi trường, D1, R2 riêng, Queue, cron, Access và phiên bản có thể quay lại. Kiểm tra khả năng phục hồi bản sao cô lập. Chốt tổng ví, tổng sổ, số dòng, khoản giữ, license, job và đơn chưa xong trước chuyển đổi. Tính riêng biến động phát sinh sau mốc.
2. Theo [hướng dẫn triển khai](../README.md), chạy từng bước dưới đây **chỉ ở môi trường được duyệt**. Ví dụ cho staging, thay staging bằng production ở cả bốn lệnh khi được phép riêng. Lệnh gộp `pnpm deploy:staging` hoặc `pnpm deploy:production` không dừng giữa các bước để kiểm tra.

```sh
pnpm db:migrate --mode staging
pnpm --filter @app-hub/api deploy:staging
pnpm --filter @app-hub/cms deploy:staging
pnpm --filter @app-hub/landing deploy:staging
```

3. Sau migration kiểm tra phiên cũ, sau API kiểm tra đăng nhập, `/v1/me`, entitlement, credits và AI đóng. Sau CMS kiểm tra Access đúng app và từ chối sai quyền. Qua Admin của CMS dùng `POST /api/apps/{app}/ai/wallets/audit` (view), rồi `migrate` cùng tiền tố (review, apply=true và lý do) chỉ khi được phép liên kết. Phân trang như trên, cộng license một lần. Không cấp bù ví lệch hoặc không rõ nguồn. Kiểm kê lại phải khớp và chạy lại không cấp thêm. Nếu chưa cấp quyền thì hoãn liên kết và mở AI.
4. Kiểm tra landing, tải bản cũ, desktop cũ với API mới và desktop mới khi dịch vụ đóng. Phát desktop cuối cùng sau khi kiểm tra Chat, đúng dự án, nhập tệp và quyền tải. Deploy không cấp phép mở bán hay gọi model.

## Cấp quyền và mở riêng từng dịch vụ

- Giữ nguyên `BETTER_AUTH_SECRET`. Khi `studioSecretsEnabled` hoặc `polar.enabled` bật trong `config/environments.ts`, Worker yêu cầu `AI_ADMIN_GRANTS` theo email Access chữ thường → UUID app → mảng quyền. Tách view đọc, edit soạn, secrets quản lý kết nối, publish công bố/dừng, review đối soát. Kiểm tra qua `GET /api/apps/{app}/ai/permissions` trong phiên CMS hợp lệ. Khi cả hai cờ tắt, Worker không khai báo secret phân quyền này.
- Cấp secret theo môi trường qua kênh bảo mật. Khi cần nạp cùng bản API, dùng `pnpm --filter @app-hub/api exec cf deploy --mode staging --secrets-file .env.secrets` thay bước API tương ứng, bảo vệ file và không commit. Xác nhận đúng tên binding, không in giá trị.
- **AI** cần `studioSecretsEnabled`, `AI_MASTER_KEY` riêng 32 byte base64 và `AI_ALLOWED_MODELS` ban đầu là mảng rỗng. Không thay khóa gốc khi chưa mã hóa lại. Theo [cấu hình](studio-core.md) và [giới hạn media](ai-media.md), xác minh điều khoản, lưu/xóa dữ liệu, thời hạn, kích thước, phí lỗi, quyền dùng key, số lần và USD được duyệt. Đặt trần ngày theo phần triệu USD, giới hạn đồng thời, lượt/phút và xử lý phí chưa biết. Thử nút dừng trước. Chỉ cho phép đúng app, môi trường, provider, model, capability đã duyệt, kiểm tra kết nối, giá và công bố từng khả năng. Trial duyệt riêng.
- **Bán hàng** cần Polar duyệt tổ chức, sản phẩm và thuế đúng [quy trình](architecture.md#trước-khi-mở-bán), đúng organizationId, `polar.enabled`, `POLAR_ACCESS_TOKEN` và `POLAR_WEBHOOK_SECRET`. Kiểm tra quyền token theo mẫu cấu hình API, webhook `/v1/webhooks/polar` phiên bản 2026-10, đối chiếu ví, giá và kỳ. Chỉ bật bán trong CMS sau khi công bố giá và được phép bán. Không dùng quyền thử AI để mở bán.

## Dừng, xử lý sự cố và quay lui

1. Khi lệch tiền, sai quyền hoặc chi bất thường, báo người trực và lưu mốc UTC. Qua CMS với quyền publish, đóng bán bằng `PUT /api/apps/{app}/billing/sales` với enabled=false và lý do. Đọc `GET /api/apps/{app}/ai/safety`, PUT lại đầy đủ cấu hình cùng revision, paused=true và reason. Đọc lại, kiểm tra yêu cầu mới bị chặn. Không gỡ binding, khóa đọc, webhook hay tắt cron để dừng bán.
2. Giữ Worker tương thích, Queue và R2. Khôi phục consumer nếu gián đoạn, kiểm tra cron mỗi 10 phút quét việc tồn. Việc chắc chắn chưa gửi phải trả giữ một lần. Việc đã gửi chỉ tra mã ngoài, tải và quyết toán, kiểm tra tải lại bằng đúng chủ. Mất phản hồi sau gửi thì giữ tiền, chuyển needs_review, không POST lại. Review đối chiếu phí trước khi [xử lý hoặc điều chỉnh](studio-core.md). Duy trì nhận đơn, gia hạn, hoàn và tranh chấp kể cả sau đóng bán.
3. Theo dõi lỗi auth, tuổi và số lượng tin tồn, job theo trạng thái, khoản giữ, webhook lỗi, đơn chờ, số lần cấp mỗi đơn/kỳ và chênh ví với sổ. Trong [Báo cáo AI](ai-reports.md) kiểm tra chi UTC, dự toán, phí chưa biết, lãi và cảnh báo mềm theo ngưỡng được duyệt. Xác minh người trực nhận cảnh báo, không coi cảnh báo mềm là trần chặn. Chưa biết phí thì không ghi bằng 0.
4. Dừng phân phối desktop mới, quay lại giao diện tương thích. Chỉ quay API về phiên bản đã xác minh đọc được schema hiện tại và tiếp tục xử lý mọi nghĩa vụ còn lại. Bản 0001 không có xử lý Polar và media mới. Nếu chưa có bản tương thích, giữ API tạm dừng nhận mới và sửa tiến. Không hạ schema, ghi đè D1 bằng bản cũ, xóa hàng đợi hay hoàn thủ công hàng loạt.
5. Đối chiếu lại các tổng, biến động và từng ngoại lệ. Xác nhận phiên cũ, đăng nhập mới, quyền Pro, tải lại, webhook phát lại và giao Queue trùng không phát sinh khoản thứ hai. Chỉ mở lại từng phần sau khi xử lý nguyên nhân và được duyệt lại.
