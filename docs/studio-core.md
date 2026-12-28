# Quyền, ví và tiếp nhận tác vụ AI

Mốc kiểm tra ban đầu của service là `bad7931`, của desktop là `1fcd303b`. Giữ API v1. Client mới cần thấy đường `/v1/me/apps/{app}/ai/access` và `/ai/catalog` trước khi mở công cụ. Dữ liệu mẫu trao đổi nằm trong `apps/api/test/fixtures/studio.json`. Mọi thao tác người dùng đi qua phiên Emotion và slug ứng dụng. Quyền sở hữu lấy từ phiên.

## Bật tính năng

Tạo ảnh, video và Trial đều tắt lúc khởi tạo. Mặc định Trial là 400.000 credit mỗi tháng UTC. Các mức 5 ảnh, 1 video, 10 âm thanh là giá trị khởi tạo minh họa. Thay đổi định mức có hiệu lực từ kỳ mới. Nút tắt có hiệu lực ngay. Một loại có hạn mức 0 bị khóa riêng. Tắt rồi bật lại không cấp thêm quà.

API quản trị chỉ qua service binding từ CMS. Dùng `GET /api/apps/{app}/ai/permissions` để dựng giao diện. Máy chủ kiểm tra từng thao tác. Ngoài development và test, thiếu phân quyền thì từ chối quản trị AI, cấp credit và thanh toán. Quy trình cấp, sửa và thu hồi license thủ công vẫn dùng Cloudflare Access như trước.

Ở production, `studioSecretsEnabled` bật để quản trị viên cấu hình dịch vụ qua CMS. Worker cần đủ hai secret bên dưới. Dùng đúng UUID từ bảng `apps`, không dùng slug. Mọi model thật bị chặn cho tới khi có người duyệt trong CMS. Staging tắt cả hai cờ. Bật một trong hai cờ cần có `AI_ADMIN_GRANTS`. Thanh toán tắt ở staging. Production bật `polar.enabled` nhưng chỉ bán khi đã mở trong CMS, xem [quy trình thanh toán](architecture.md#thanh-toán).

| Worker secret | Dạng dữ liệu |
| --- | --- |
| `AI_ADMIN_GRANTS` | JSON ánh xạ email Access viết thường tới UUID ứng dụng rồi tới mảng quyền. `view` đọc, `edit` lưu nháp, `secrets` quản lý kết nối, `publish` công bố và duyệt model, `review` đối soát và cấp credit. |
| `AI_MASTER_KEY` | 32 byte ngẫu nhiên dạng base64, tách riêng theo môi trường. Chỉ Worker được dùng để mã hóa AES-GCM và giải mã. Đổi khóa gốc cần kế hoạch mã hóa lại các phiên bản trước. |

Không đưa giá trị thật vào Git, phản hồi API, ảnh minh họa hoặc nhật ký. Trạng thái `unverified` cần được giữ đến khi có phép thử đầu cuối an toàn. Đổi khóa trong một kết nối chỉ áp dụng cho chính tài khoản dịch vụ đó. Khi đổi tài khoản, tạo kết nối mới và giữ kết nối cũ để tra cứu hoặc chuyển sang đối soát.

ViLao và Runway có URL cố định trong `packages/contracts/src/providers.ts`. Loại `custom` cho nhập URL gốc của một API tương thích OpenAI. Chỉ nhận https với tên miền công khai. URL không đổi được sau khi tạo và nằm trong dữ liệu xác thực của khóa, nên sửa URL trong D1 thì khóa không giải mã được. Muốn dùng URL khác thì tạo kết nối mới. Không adapter nào đi theo chuyển hướng.

Model được duyệt theo từng bộ kết nối, tên model, mục đích và [cách gọi](ai-media.md#cách-gọi-từng-model), lưu ở `model_approvals` và ghi vào nhật ký. Thiếu duyệt thì không công bố được. Thu hồi có hiệu lực ngay, kể cả với job đã nhận mà chưa gửi. `POST /connections/{id}/models` hỏi `GET /models` của nhà cung cấp để kiểm tra khóa và gợi ý tên model, không tạo nội dung. Runway chưa có phép kiểm tra này.

`POST /trials` gọi thật một lần bằng cấu hình đang soạn, cần quyền `publish` và không cần duyệt trước. Nhà cung cấp có thể tính phí. Chi phí này **không** đi qua ví credit, trần ngày hay báo cáo chi phí, nên đối chiếu ở nhà cung cấp. Lệnh được ghi vào nhật ký với tên `model.trial` trước khi gửi. Video trả về mã, tra tiếp bằng `POST /trials/{id}/check` mà không tạo lần mới. Kết quả qua cùng phép kiểm tra tệp như job của người dùng. Tệp thử nằm ở `ai-private/trials/` và bị cron xóa sau 24 giờ.

Với tiền tố quản trị `/api/apps/{app}/ai`, tạo kết nối ở `POST /connections`, đổi tên, đổi khóa hoặc vô hiệu hóa ở `PATCH /connections/{id}`. Duyệt hoặc thu hồi model ở `POST /approvals`. Đọc `GET /settings/catalog` hoặc `GET /settings/trial`. Lưu nháp bằng `PUT` kèm revision, lý do và settings. Đối chiếu các trường giữa draft và published. Gọi `POST /settings/{scope}/publish` với revision hiện hành, lý do và ID bản nháp. Dùng ID bản đã công bố ở `GET /settings/{scope}/history` để quay lại dưới revision mới. API trả 409 nếu phiên bản đã thay đổi.

Giá nhập tay được ưu tiên, tiếp đến công thức của model rồi công thức chung. `POST /preview-price` trả gợi ý, giá áp dụng, lãi dự kiến trước phí và số credit chịu rủi ro. Giá vốn thiếu vẫn có thể báo giá thủ công. Cách làm tròn là tính trên tổng trước, làm tròn lên một lần. Giá vốn có thể nhập bằng VND (`costVnd`) với tỷ giá `vndPerUsd` do quản trị viên nhập cho cả danh mục. Hệ thống không tự lấy tỷ giá, và quy đổi luôn làm tròn lên. Giá và tỷ lệ hoàn được chốt trong job. Tỷ lệ hoàn của model ưu tiên hơn của tài khoản dịch vụ, sau cùng là 100%.

## Điểm nối khi tích hợp

Worker gọi `bindLedger(billingLedger)` và `connectMedia(media, mediaRuntime)` trước khi tạo router. Hai cổng core nằm trong `services/core-runtime.ts`. Queue xử lý bước media trước. Bộ xử lý audio cũ chỉ nhận job không có snapshot. Cron quét ví, job cũ, bước media, tệp riêng và thanh toán. Xem [hướng dẫn media](ai-media.md). Cấu hình trần USD, tốc độ, số việc đồng thời và nút dừng của media trước khi chạy kể cả thử cục bộ. Nếu thiếu cổng, core không nhận job quản lý mới. Polar quản lý phiên bản gói bán, đồng bộ sản phẩm, ngưỡng nạp và trạng thái cho bán. Khi chưa nối sổ, phải giữ tắt Checkout.

| Bước | Điều kiện và kết quả |
| --- | --- |
| Xem giá | `POST /ai/quotes` với request. Khi chuẩn bị tải tệp, dùng thêm `preflight:true` và plannedAssets. Mã tạm không dùng để tạo job. Chỉ ghi ý định bị từ chối khi có requestKey. |
| Báo giá cuối | Dùng assetId đã xác thực. Báo giá gắn với tài khoản, nội dung chuẩn hóa, phiên bản, giá, tỷ lệ hoàn và hạn 5 phút. |
| Tạo và phục hồi | `POST /ai/jobs` kèm requestKey, quoteId và request. Khi mất phản hồi, dùng `GET /ai/jobs?requestKey=…`. Cùng mã khác nội dung trả 409. Cùng mã cùng nội dung trả job cũ trước khi tra lại giá hoặc quyền. |
| Giao dịch | Job, giữ từng lô, lượt Trial, sổ, dự toán USD và bản ghi chờ đều trong một D1 batch có điều kiện. Chỉ đưa ID vào Queue sau commit. Khi dịch vụ trả lỗi chưa xác định, giữ khoản chờ và chuyển kiểm tra. |
| Kết thúc | Media xác minh tất cả tệp và quyền tải trước khi gọi quyết toán. Kết quả theo chỉ số bắt đầu từ 0, qua `/ai/jobs/{id}/result?index=0`. Không gửi đường dẫn R2 hoặc URL dịch vụ về desktop. |
| Đối soát | Quản trị viên dùng `POST /jobs/{id}/resolve` với lý do và kết luận `unbilled` hoặc `billed_failure`. Nếu đã thu, `POST /jobs/{id}/adjustments` cần requestKey riêng, lý do và số hoàn. Mọi điều chỉnh có dấu vết ở `GET /audit`. |

## Sổ và di chuyển

Mỗi đơn Polar có một lô duy nhất theo khóa gồm môi trường, tổ chức và đơn. Mỗi đầu kỳ thuê bao chỉ có một lô Pro, kể cả khi nhận trước ngày gia hạn. Cùng batch ghi sự kiện và đơn, dùng các câu lệnh do `billingLedger` trả về. Tạo hoặc lấy ID ví trước batch chỉ tạo tài khoản số dư 0. Quyền Pro đến từ từng kỳ đã thanh toán hoặc license đang hiệu lực, độc lập với số dư. Thu hồi một nguồn giữ nguyên các nguồn khác. Khi Pro hết hạn, phần nạp khóa đến khi có Pro trở lại. Khi tranh chấp, chỉ đóng băng phần chưa dùng của đúng lô. Nếu số hoàn vượt phần còn lại, giao dịch bị hủy để kiểm tra.

Mỗi lô lưu tổng gốc bằng tổng còn lại, đang giữ, đã thu ròng, hết hạn và đã đảo. Ví D1 bằng tổng sổ và phần còn lại của các lô đã mở, bao gồm cả phần đang khóa. Số khả dụng dành cho yêu cầu mới được tính theo quyền. Trừ Pro sắp hết hạn trước, sau đó phần cấp tay đã xác minh rồi phần nạp theo thứ tự ổn định. Trial dùng quà đúng tháng trước rồi đến [credit cấp tay](manual-sales.md). Khi hết lượt của loại tác vụ hoặc tắt Trial, chỉ dùng phần cấp tay. Free cũng dùng được phần cấp tay. Phần trả thừa và điều chỉnh quay về lô gốc, phần hết hạn có dòng riêng. Lịch sử phân trang bằng `GET /credits/entries?before={entryId}&limit=200`. Trường allocations của một dòng trả tình trạng hiện tại theo từng nguồn của job.

Chạy kiểm kê trên bản sao local đã ẩn danh. Đảm bảo API và CMS đang chạy cùng checkout. Không truyền địa chỉ từ ngoài hoặc thông tin đăng nhập. Với worktree thứ hai, dùng cùng độ lệch cổng cho tất cả các lệnh.

```sh
export DEV_PORT_OFFSET=100
pnpm db:migrate
pnpm dev
# Terminal khác trong cùng worktree
export DEV_PORT_OFFSET=100
node apps/api/scripts/wallet-audit.ts --app emotion-studio --limit 20
```

Mỗi lần xử lý một trang. Tiếp tục với `--after` và giá trị next. Tổng license chỉ nằm ở trang đầu. Mã thoát 2 báo có ngoại lệ cần đối soát. Ghi lại tổng ví, sổ, khoản giữ, số dòng, số license và mã ngoại lệ. Sau khi đã kiểm tra bản sao, thêm `--apply --reason "Diễn tập trên dữ liệu mẫu"` cho từng trang cần nhập. Chạy lại kiểm kê để so sánh. Các đường nội bộ tương ứng là `POST /wallets/audit` và `POST /wallets/migrate`.

Ví cũ chỉ được liên kết nếu có chứng từ cấp tay, sổ và từng khoản giữ khớp. Gộp chứng từ cấp tay cũ thành một nguồn của ví, giữ lịch sử và liên kết công việc, không ghi thêm tiền hoặc tạo ngày hết hạn. Ví thiếu bằng chứng hoặc sai lệch giữ cách đọc cũ và bị chặn nhận việc mới. Chuyển từng ví trong một batch với điều kiện số dư, số dòng và revision chưa đổi. Có thể chạy lại từ đầu hoặc tiếp tục theo con trỏ. Khi quay lui giữ các bảng và dữ liệu đã thêm, dừng yêu cầu mới, tiếp tục đối soát việc đang giữ.

## Kiểm chứng

`pnpm check` kiểm tra cả migration và API. `pnpm smoke` giữ vùng local riêng và cổng lệch 1000. Khi lặp nhanh, dùng `pnpm --filter @app-hub/api exec vitest run test/studio.test.ts` hoặc thay tên tệp trong bảng. Các số dưới đây là ca kiểm tra, giá thật cần bản công bố và quyền dùng dịch vụ.

| Ca | Đầu vào và kết quả cần thấy | Kiểm tra |
| --- | --- | --- |
| A01, A02 | Free bị chặn. Pro còn 200.000 khi cần 320.000 nhận 402 thiếu 120.000. Đủ 320.000 nhận đúng một job. | studio.test.ts, studio-contracts.test.ts |
| A03 | Hai thiết bị tranh một lượt video. Một job được nhận, một 429. Tắt rồi bật giữ hạn mức gốc. Hoàn về đúng tháng. | studio.test.ts |
| A04, A05 | 2.800.000 Pro và 1.000.000 nạp cấp một lần. Kỳ sau còn 500.000 nạp, cộng Pro mới ra 3.300.000. | paid-credits.test.ts, wallet-migration.test.ts |
| A06, A07 | Đổi giá từ 320.000 lên 350.000. Mã đã nhận giữ job cũ. Lỗi trong batch không còn khoản giữ. | studio.test.ts, ai.test.ts |
| A08 | 75% của 320.000 hoàn 240.000. Phần Pro 120.000 đã hết hạn, chỉ 80.000 nạp khả dụng khi có Pro. | studio.test.ts |
| A09, A12 | Sai chủ, hết hạn, đổi tệp và sai chỉ số không được cấp quyền. Khi dừng, job chưa gửi trả đủ. | studio.test.ts, studio-admin.test.ts |
| Giá minh họa | Vốn 0,40 USD, 20% theo biên hoặc cộng vốn, tỷ lệ 200.000 credit/USD cho 100.000 hoặc 96.000 credit. Giá tay 800 hợp lệ. | studio-admin.test.ts |
| A11 | Mô phỏng lợi nhuận tháng đầu 4,574 USD và còn 4,454 USD sau khi ba lượt tăng vốn 0,04 USD mỗi lượt. Cần đối chiếu riêng trên dữ liệu chi phí và phí thanh toán. | Bước tích hợp báo cáo |

Bộ `billing-worker.test.ts` phát lại sự kiện Polar đã ẩn danh qua webhook có chữ ký cục bộ và sổ D1. Bộ `studio-integration.test.ts` đi từ đơn Pro qua báo giá, giới hạn chi phí, giữ tiền, giao Queue trùng, HTTP mô phỏng, R2 riêng và quyết toán. Kiểm tra riêng việc tắt model trước gửi, nhận lỗi 503 khi chưa biết phí, chốt lỗi có phí từ CMS và người dùng Trial khác dùng cùng mã yêu cầu. A10 thuộc desktop. Chưa kiểm chứng dịch vụ trả phí, số liệu thật, webhook Polar, tải lên diện rộng và thanh toán thật trong bộ này. Tách riêng sandbox. Chỉ mở từng khả năng khi có bằng chứng liên repo, tác vụ chạy qua hàng đợi, ngân sách, đối soát, quyền gọi thật và phê duyệt riêng.

## Quản trị Emotion

Phạm vi phiên bản `agent` dùng chung quyền xem, sửa, công bố và khôi phục với danh mục. Xem [hướng dẫn quản trị](agent.md). Quyền công bố cho phép chạy thử và duyệt. Sau `/api/apps/{app}/studio/agent`, `POST /estimate` tính ví dụ bằng giá bản nháp và tỷ lệ credit/USD đã công bố, `POST /tests` trả từng kết quả qua SSE, `GET /turns` trả 25 tin một trang cùng các lần gọi. Chỉ người có quyền xem được tra danh sách. Người có quyền duyệt điều chỉnh dùng `POST /api/apps/{app}/ai/jobs/{id}/adjustments` với `target: "agent"`, số tiền, lý do và khóa yêu cầu. Khóa được dùng lại khi gửi lại cùng một khoản hoàn.

`agent_tests` nhận khóa trước khi gọi và lưu người chạy, kết nối, model, cách gọi, các kết luận, token, chi phí và dự phòng. Nhật ký ghi lúc nhận và khi hoàn tất. Ngân sách dùng mức nhỏ hơn giữa bản thử và bản công bố nếu đã có. Dự phòng chưa tất toán ngừng giữ sau bốn phút. Bản Trial cũ thiếu `limits.chat` được hiểu là 0. Điều chỉnh credit sau thu không đổi bộ đếm chat.
