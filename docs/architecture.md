# Kiến trúc

```mermaid
flowchart LR
  App[Emotion Studio trên máy người dùng] -->|/v1, /auth, /files| API
  Visitor[Khách xem web] --> Landing[Landing: HTML tĩnh]
  Landing -.->|lấy nội dung lúc build| API
  Landing -->|đăng nhập, hồ sơ và duyệt thiết bị| API
  Staff[Nhân sự] --> Access[Cloudflare Access] --> CMS[CMS Worker]
  CMS -->|service binding tới Admin| API[API Worker]
  API --> D1[(D1)]
  API --> R2[(R2)]
  API <-->|job AI| Queue[[Queue]]
  API -.->|chưa nối, đang giả lập| AI[Nhà cung cấp AI]
  API --> Email[Email Sending]
  Landing -->|Google hoặc email và mật khẩu| Firebase[Firebase Auth]
```

## Ba Worker

**API** có hai cửa vào trong cùng một Worker:

- Mặc định, ở `api.<tên miền>`: nội dung đã công bố, tải file, đăng nhập của người dùng app.
- `Admin`: toàn bộ API quản trị. Cửa này không có địa chỉ trên internet, chỉ Worker CMS gọi được qua service binding.

**CMS** là SPA. Worker của nó chỉ chuyển `/api/*` sang `Admin`, nên trình duyệt chỉ nói chuyện với một tên miền và không cần CORS.

**Landing** là HTML tĩnh. Trang tải ứng dụng `/download/` và trang lịch sử phiên bản đọc thêm danh sách công bố trực tiếp từ API. Blog và FAQ vẫn lấy nội dung khi build.

## Bên trong API

```
src/
  routes/public   đường dẫn công khai
  routes/admin    đường dẫn cho CMS
  services        nghiệp vụ và truy vấn; route không viết SQL
  ai              bảng giá và các nhà cung cấp AI
  auth            access.ts: nhân sự CMS; user.ts, firebase.ts: người dùng app
  db/schema       bảng Drizzle, nguồn của migration
  lib             lỗi và router dùng chung
```

Schema trong `packages/contracts` làm ba việc: kiểm tra đầu vào, sinh tài liệu OpenAPI, và cho CMS cùng landing kiểu dữ liệu. CMS và landing cũng kiểm tra phản hồi bằng chính schema đó.

## Hai loại người dùng

| | Nhân sự CMS | Người dùng app |
| --- | --- | --- |
| Đăng nhập | Cloudflare Access | Firebase (Google, Email/Password) hoặc mã 6 số qua email |
| Nơi quản lý | Bảng điều khiển Cloudflare | Bảng `user` trong D1 |
| API nhận | JWT của Access, tự kiểm tra chữ ký | Cookie (landing) hoặc Bearer token (app) |

API tự kiểm tra JWT thay vì tin CMS, vì thông tin Access của nền tảng không đi qua service binding. Chưa cấu hình Access thì mọi yêu cầu quản trị bị từ chối.

Trên landing, người dùng bấm **Sign in** để đăng nhập ngay trên web, không cần mã thiết bị. Sau khi kiểm tra cookie qua `GET /auth/get-session`, hộp thoại đóng lại. Trình duyệt chỉ lưu thời điểm hết hạn phiên trong `localStorage` để chọn hiển thị **Sign in** hay **Account**.

**Account** mở `/profile/`. Trang này lấy thông tin tài khoản từ `GET /v1/me` bằng cookie, sau đó đọc gói và số dư AI từ `/v1/me/apps/emotion-studio/entitlement` và `/v1/me/apps/emotion-studio/credits`. HTML tĩnh không chứa dữ liệu cá nhân. Người dùng có thể đăng xuất tại đây.

App desktop đăng nhập theo device flow (RFC 8628):

1. App gọi `POST /auth/device/code` với `client_id: "emotion-studio"`, hiện `user_code` và mở `verification_uri_complete`.
2. Trang `/device` dùng phiên web hiện có hoặc yêu cầu đăng nhập. Người dùng kiểm tra mã rồi bấm đồng ý. Trang mở `emotionstudio://auth/done` để đưa app lên trước.
3. App gọi `POST /auth/device/token` mỗi `interval` giây cho tới khi có `access_token`.
4. App gọi `GET /v1/me/apps/emotion-studio/entitlement` kèm token để biết người dùng có license không.

Link ở bước 2 không mang token hay mã, vì app khác có thể đăng ký trùng `emotionstudio://` và đọc được. Trình duyệt chặn link thì app vẫn nhận token ở bước 3. Tên và link của từng app nằm trong `CLIENTS` ở `device.astro`; thêm app mới thì thêm cả ở đó.

Firebase chỉ chứng minh danh tính. Hộp thoại và trang `/device` dùng chung form đăng nhập. Form gửi ID token tới `POST /auth/sign-in/firebase`, API tự kiểm tra chữ ký rồi cấp phiên Better Auth như khi dùng mã email. App không cần biết người dùng đăng nhập bằng cách nào.

- **Chỉ nhận email đã xác minh.** Tài khoản được nối theo email, nên cùng email là cùng license và credit. Nhận email chưa xác minh thì ai cũng có thể đăng ký Firebase bằng email của người khác rồi vào tài khoản của họ. Form đăng nhập gửi thư xác minh khi Firebase báo email chưa xác minh.
- Sau lần đầu, API nhận ra người dùng theo `uid` của Firebase, kể cả khi họ đổi email bên đó.
- Mã thiết bị gắn với tài khoản đầu tiên mở nó. Đổi tài khoản thì phải lấy mã mới từ app.
- Khóa hay xóa tài khoản trong Firebase không hủy phiên đã cấp ở API.

## Phát hành phiên bản

- Phiên bản đã từng công bố thì không đổi file và không xóa được, kể cả sau khi gỡ xuống. Muốn sửa thì ra phiên bản mới. Nhờ vậy file đã tải về luôn khớp SHA-256 đã công bố.
- `/v1/apps/{app}/download/{platform}` chuyển hướng tới bản mới nhất có file của nền tảng đó. Nếu bản mới chưa có đủ hệ điều hành, landing ghi số phiên bản cũ bên cạnh nút tải tương ứng.
- "Mới nhất" tính theo ngày công bố, không theo số phiên bản.

### Tự động công bố Emotion Studio

Job phát hành trong `TuNa-eTech/emotion-studio/.github/workflows/release.yml` cần quyền `id-token: write`. Job tạo GitHub Release công khai trước, rồi gọi `POST /v1/apps/emotion-studio/github-release` với Bearer JWT do GitHub cấp cho audience `https://api.emotionstudio.dev/releases`. Worker xác minh chữ ký, thời hạn, ID chủ sở hữu, ID và tên repo, đường dẫn workflow và tag trên sự kiện `push` hoặc `workflow_dispatch`. Không cấp token Cloudflare hay quyền CMS cho CI.

Nội dung JSON theo schema `GitHubRelease` gồm `tag` dạng `v1.2.3`, `changelog` và `assets`. Mỗi file có `platform`, `filename`, `size` tính bằng byte và `sha256` gồm 64 chữ số hex thường. Ví dụ tên chuẩn là `Emotion-Studio-1.2.3-macos-arm64.dmg`, `Emotion-Studio-1.2.3-macos-x64.dmg`, `Emotion-Studio-1.2.3-windows-x64.exe` và `Emotion-Studio-1.2.3-linux-x64.deb`.

Từ bản 0.1.1, Windows dùng bộ cài `.exe` theo tài khoản người dùng và Ubuntu 24.04 x64 dùng gói `.deb`. Liên kết trực tiếp tới ZIP và TAR.GZ của bản 0.1.0 vẫn hoạt động. Mỗi phiên bản chỉ có một file cho mỗi nền tảng.

Trình duyệt nhận diện hệ điều hành và kiến trúc CPU tại chỗ để đưa bản cài phù hợp lên đầu trang tải. Nếu chưa xác định được chip, trang để người dùng chọn. Các nền tảng khác vẫn hiện trong danh sách, chỉ có nút tải khi có tệp đã công bố hợp lệ.

Trang tải trên landing dùng `file.url` cố định của file đang hiển thị, kể cả khi phải dùng dữ liệu lúc build vì API tạm lỗi. Phần hướng dẫn ngay dưới danh sách giữ nguyên tên file, liên kết và SHA-256 của lần chọn đó. Nếu API trả về danh sách mới không còn đúng file đã chọn, trang dừng kiểm tra file và quay lại danh sách để người dùng chọn lại. Đường dẫn `/download/{platform}` vẫn dành cho các liên kết luôn trỏ tới bản mới nhất, không dùng kèm với mã SHA-256 cố định.

Người dùng có thể so khớp file trong trình duyệt mà không tải file lên máy chủ. Trình duyệt so dung lượng trước khi đọc file rồi dùng Web Crypto tính SHA-256. Với file trên 256 MiB, trang hướng dẫn so mã thủ công vì Web Crypto cần nạp toàn bộ file vào bộ nhớ. Mã trùng chỉ xác nhận nội dung khớp với bản đã công bố. Xem hướng dẫn cảnh báo của [Apple](https://support.apple.com/en-us/102445) và [Microsoft](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation).

Chỉ lượt chạy trên đúng tag `refs/tags/vX.Y.Z` mới có quyền công bố hoặc bổ sung file cho phiên bản đó. API từ chối yêu cầu từ mọi nhánh, kể cả `workflow_dispatch` trên `main`.

Worker tự tạo URL GitHub, truyền thẳng từng file tới R2 và yêu cầu kiểm tra SHA-256. D1 chỉ công bố sau khi xác minh đủ các file trong yêu cầu. Gửi lại cùng bộ file trả về cùng phiên bản. Có thể bổ sung nền tảng còn thiếu cho bản do workflow tạo mà vẫn giữ ngày công bố và ghi chú hiện tại. Khi CMS gỡ bản xuống, workflow không được tự khôi phục. Nếu bị ngắt sau khi ghi R2 và chưa rõ D1 đã commit chưa, chạy lại cùng tag rồi đối chiếu các khóa trong `emotion-studio/github/{tag}/` với bảng `files` trước khi dọn file dư.

## Credit và job AI

[Emotion](agent.md) mô tả lượt trò chuyện, cách giữ và thu credit, giao thức stream và cách thử model mô phỏng.

[Quyền, ví và tiếp nhận tác vụ AI](studio-core.md) mô tả quy trình dùng danh mục có phiên bản, báo giá, giữ credit theo lô, hạn mức Trial, đối soát, kiểm kê và các cổng tích hợp. Khi chưa cấu hình, dịch vụ tạo nội dung quản lý và Trial đều tắt. Audio giả lập chỉ nhận đơn không báo giá ở môi trường phát triển hoặc kiểm thử khi chưa có danh mục.

### Luồng audio cũ

App không giữ API key của nhà cung cấp. App gửi yêu cầu tới API, API trừ credit và gọi nhà cung cấp.

1. App gọi `POST /v1/me/apps/{app}/ai/jobs` với `requestKey` tự tạo. API giữ credit rồi đưa job vào Queue. Mất phản hồi thì gửi lại cùng `requestKey`, không bị trừ thêm.
2. Queue gọi lại Worker API. Job chuyển từ `queued` sang `running` rồi mới gọi nhà cung cấp.
3. Xong việc, API thu theo lượng dùng thật, trả lại phần dư. Không bao giờ thu quá số đã giữ.
4. App hỏi `GET .../ai/jobs/{id}` cho tới khi xong rồi tải `resultUrl`, có kèm token.

Những điều phải giữ khi sửa phần này:

- **Số dư và sổ đổi cùng nhau trong một `db.batch`.** D1 chạy cả batch như một transaction. `CHECK (balance >= 0)` chặn việc nhiều yêu cầu cùng lúc tiêu quá số dư.
- **Không tự gọi lại nhà cung cấp.** Queue có thể giao một job nhiều lần, nhưng `queued → running` chỉ thành công một lần. Timeout hay lỗi lạ thì job vào `needs_review`, credit vẫn giữ, vì nhà cung cấp có thể đã tính tiền. Nhân sự đối chiếu rồi thu hoặc hoàn.
- **Chỉ ném `ProviderRejected` khi chắc chắn chưa bị tính tiền.** Lỗi này hoàn credit ngay.
- Cứ 10 phút một lần, Worker gửi lại job kẹt ở `queued` và chuyển job bị bỏ dở sang `needs_review`.

Bảng giá `PRICES` và `registry.ts` dành cho audio giả lập. Nhà cung cấp thật cần đi qua bước báo giá, giữ ngân sách và xác minh tư liệu của luồng quản lý.

## Thanh toán

[Bán ngoài hệ thống và cấp credit](manual-sales.md) dùng biên nhận riêng trong `manual_grants`. API nhận đơn chờ khi tài khoản đã xác minh truy cập ứng dụng tương ứng. Trạng thái đã nhận, license, lô credit và sổ ví cùng được ghi trong một giao dịch D1.

### Đơn qua cổng thanh toán

Cổng thanh toán là bên bán ghi trên biên nhận: thu tiền, tính thuế và quản lý thuê bao. Hiện có hai cổng, Polar và Dodo Payments. Mỗi cổng là một module trong `providers/`, chỉ gọi API của cổng và đổi dữ liệu về dạng chung; phần cấp quyền, thu hồi và sổ ví chỉ có một bản.

- **Cổng đang chọn chỉ quyết định lần mua mới.** Nó nằm ở `billing_settings.activeProvider`, đổi trong CMS > Thanh toán > Cổng thanh toán. Webhook, cron, hoàn tiền và trang quản lý thuê bao luôn theo cột `provider` trên đơn hoặc thuê bao, kể cả khi cổng đó đã thôi bán.
- **Một người chỉ có một gói Pro còn hiệu lực, tính trên mọi cổng.** Phiên Pro còn mở ở cổng cũ được hỏi lại đúng cổng cũ.
- **Khóa Polar nằm ở Worker secret, khóa Dodo nhập trong CMS** và mã hóa bằng `AI_MASTER_KEY` trong `billing_connections`, gắn với đúng môi trường, cổng và tài khoản. API không bao giờ trả khóa ra. Đổi `AI_MASTER_KEY` thì phải nhập lại khóa Dodo.
- **Các cột `polar*` giữ mã của mọi cổng.** Tên cũ được giữ để bản API cũ vẫn chạy trong lúc migrate. `organizationId` của đơn Dodo là `business_id`.
- **App gửi `?providers=polar,dodo`.** App không gửi (desktop tới 0.1.9) thì chỉ mở được Polar, nên khi bán bằng cổng khác máy chủ báo không bán thay vì tạo một phiên app không mở được.
- **Thêm cổng mới:** thêm mã vào `BillingProvider` trong contracts, viết module theo `providers/types.ts`, khai báo ở `modules.ts` và `registry.ts`, thêm điều khoản ở `apps/landing/src/lib/sellers.ts` và tên miền ở `payment.ts`, `wallet.rs`.

Các bước dưới đây dùng Polar làm ví dụ; Dodo đi cùng đường, webhook ở `/v1/webhooks/dodo`. API của mình quyết định giá, quyền Pro và credit. Mã nằm trong `apps/api/src/services/billing`.

1. App gọi `POST /v1/me/apps/{app}/billing/checkouts`. API chép giá và tỷ lệ credit đang công bố vào `billing_checkouts`, rồi xin Polar một địa chỉ thanh toán.
2. Khách trả tiền trên trang của Polar. Trình duyệt quay về chưa chứng minh điều gì; app hỏi `GET .../checkouts/{id}` cho tới khi `paid`.
3. Polar gọi `POST /v1/webhooks/polar`. API kiểm tra chữ ký, lưu nguyên văn vào `billing_events`, trả `202` rồi mới xử lý.
4. Đơn có `paid = true` được so với phiên đã chép: người mua, tổ chức, sản phẩm, đơn vị tiền, số lượng, giá. Khớp thì ghi kỳ, đơn và lô credit trong một `db.batch`. Không khớp thì vào `review`, không cấp gì.

Cứ 10 phút một lần, Worker làm tiếp sự kiện còn chờ và đọc lại đơn, thuê bao, hoàn tiền, tranh chấp từ Polar. Mục nào mới hơn bản đang giữ thì đi vào đúng hộp thư đó, nên không có đường cấp quyền thứ hai. Hoàn tiền và tranh chấp chưa xong được hỏi theo mã cho tới khi có kết quả. Phiên mua kẹt cũng được hỏi lại, nhưng chỉ cập nhật trạng thái và không lưu phản hồi của Polar.

Worker nối ví thật trước khi tạo router. Sau Cloudflare Access, mọi thao tác quản trị thanh toán được kiểm tra thêm bằng `requireStudioRole` cho đúng ứng dụng. Đối soát thủ công chỉ xử lý đơn của ứng dụng đó và có mốc đọc riêng trong `billing_sync`. Cron vẫn đối soát toàn tổ chức. Đơn chưa xác định được ứng dụng, sự kiện và lỗi chưa đối chiếu được giữ trong D1 với `appId` rỗng. Nhân sự theo ứng dụng không thể đọc hay xử lý các dòng này. Cần đối chiếu ở cấp vận hành tổ chức với Polar trước khi xác định chủ đơn.

Những điều Polar sandbox trả về khác với suy đoán ban đầu:

- **Phí về muộn.** Đơn mới có phí bằng 0; số thật về vài giây sau. Vì vậy 0 trên đơn có tiền được lưu là `null`, nghĩa là chưa biết.
- **Kỳ đã trả tiền nằm ở `items[]` của đơn.** `subscription.current_period_*` có thể đã sang kỳ sau. Đơn gia hạn về sau khi sang kỳ khoảng 15 phút và không có `checkout_id`; khớp nhờ phiên gốc trong thuê bao hoặc `metadata.checkout_ref` khi thiếu mã Polar.
- **Tranh chấp thua không đổi đơn.** Đơn vẫn `paid`, hoàn 0 đồng. Số phải thu hồi tính từ chính tranh chấp.
- **SDK 1.0.2 không biết `dispute.*`** dù Polar có gửi. Chữ ký đã được kiểm tra trước, nên sự kiện vẫn được nhận.

Những điểm riêng của Dodo:

- **Thuê bao, hoàn tiền và tranh chấp không có ngày sửa.** Webhook chỉ báo có thay đổi; API luôn đọc lại tài nguyên rồi mới áp dụng.
- **Credit cấp theo khoản thu thành công và `service_periods` của nó**, không theo `subscription.renewed`.
- **Phí chỉ được ghi khi quyết toán bằng USD.** Chưa có thì lưu `null`, cron đọc lại sau.
- **Trang của Dodo không cho khách đổi số lượng**, nên lần nạp không kèm số tiền sẽ dùng mức tối thiểu.
- **Trang thử nằm ở `test.checkout.dodopayments.com` và `test.customer.dodopayments.com`**, đã đối chiếu với tài khoản thật ngày 01/01/2027. Lượt nạp 1.000 USD tạo phiên được ở chế độ test.
- **Đã mua thử thật ở chế độ test ngày 01/01/2027**, nhận đơn bằng đối soát: mua Pro, nạp 5 USD, gia hạn, hoàn một phần, hoàn toàn bộ, hủy ngay. Lần gia hạn giữ nguyên `metadata` của phiên đầu. Phí Pro là 1,00 USD, đúng mức ước tính 6% + 0,40 USD. Mỗi lần hoàn Dodo thu thêm 1 USD.
- **Kỳ của thuê bao sang trước, khoản thu gia hạn về sau ít phút.** Chưa có khoản thu thì chưa cấp credit.
- **Chưa nhận webhook có chữ ký thật của Dodo.** Chữ ký mới qua test bằng SDK. Nếu webhook hỏng, cron vẫn lấy đơn về trong 10 phút.

Những điều phải giữ khi sửa phần này:

- **Mỗi đơn cấp một lần, mỗi kỳ cấp một lần.** Khóa duy nhất trong D1 giữ điều này, không phải việc kiểm tra trước khi ghi.
- **So `polarModifiedAt` trước khi ghi đè.** Sự kiện đến lộn thứ tự là bình thường.
- **Hoàn tiền chỉ thu hồi phần chưa dùng của đúng lô đó.** Phần đã tiêu chuyển cho nhân sự. Không trừ sang lô khác, không làm ví âm. Hoàn một phần thì làm tròn xuống.
- **Credit trả về lô còn nợ thì bị thu hồi ngay.** Job hỏng hoặc được điều chỉnh sau khi đơn đã hoàn tiền: `settlement.ts` thu phần nợ trong cùng `db.batch`, chỉ phần còn lại mới dùng được. Cron là lưới đỡ và đọc từ đơn, nên bỏ qua lời nhắc không bỏ khoản phải thu.
- **Điều kiện cấp được kiểm tra lại trong giao dịch cấp.** Phiên bản đơn, chủ sở hữu, các lần hoàn và trạng thái thuê bao đổi giữa chừng thì cả batch hỏng với `studio_stale` rồi tính lại. Không thêm lệnh đổi `fulfillment` nằm ngoài các điều kiện này.
- **Hoàn tiền hoặc tranh chấp được ghi cùng lúc với hậu quả của nó.** `planReversal` tính phần thu hồi và đóng băng, rồi ghép vào cùng `db.batch` với đơn hay lần hoàn đó. Không ghi `billing_adjustments` hoặc `refundedCents` riêng: Worker chết ở giữa thì credit đã hoàn vẫn dùng được.
- **Thuê bao bị ngừng ngay được ghi cùng lúc với việc cắt kỳ.** `planEnd` cắt mọi kỳ còn dở và kỳ tương lai trong cùng `db.batch` với trạng thái thuê bao. Kỳ vừa được cấp ở giữa thì cả batch tính lại.
- **Webhook chưa áp vẫn chặn được đúng lô của nó.** Lúc lưu vào `billing_events`, sự kiện hoàn tiền, tranh chấp hoặc ngừng thuê bao còn hiệu lực khóa tạm lô liên quan (`services/billing/pending.ts`). Chưa trừ credit, chưa đổi quyền, và không khóa lô khác. Áp xong thì khóa được tính lại trong cùng batch. Sự kiện đã hỏng vẫn giữ khóa cho tới khi được chạy lại, hoặc nhân sự bỏ qua lời nhắc và lượt quét kế tiếp mở ra. Vì vậy `lotFrozen` không chỉ có nghĩa là đang tranh chấp.
- **Mỗi đơn có nhiều nhất một lời nhắc `credits_unrecovered` đang mở.** Chỉ `owedNotice` ghi lời nhắc này, trong batch đổi số đã thu hồi, đã dùng hoặc đang giữ, nên con số luôn khớp với lô. Lời nhắc nhân sự đã bỏ qua chỉ được báo lại khi số tiền hoàn đổi.
- **Đơn đổi khách hàng, thuê bao, sản phẩm hoặc phiên mua thì bị khóa.** Việc `identity_conflict` còn mở thì đơn không được cấp và không mở được trang quản lý thuê bao.
- **Không cấp Pro khi chưa biết trạng thái thuê bao.** Đơn chờ, API hỏi Polar đúng thuê bao đó. Thuê bao đã ngừng thì lô bị cắt ngay trong giao dịch cấp.
- **Chỉ cổng đã mở phiên mới mở khóa được phiên mua Pro.** Phiên đang xác nhận hoặc có vẻ quá hạn được hỏi lại đúng cổng đó trước khi tạo phiên mới; không hỏi được thì vẫn khóa, để không ai trả tiền hai lần.
- **Bản giá đã công bố không sửa được.** Thuê bao cũ gia hạn theo bản lúc đăng ký.
- **Không ghi địa chỉ thanh toán, nội dung sự kiện hay lỗi thô của SDK ra log.** Các chỗ đó có email và mã phiên của khách.
- `services/billing/ledger.ts` là chỗ nối với ví. Chưa gọi `bindLedger` thì không bán được, và đơn đã thu nằm chờ chứ không mất.

### Kiểm thử thanh toán với Polar Sandbox

#### Chạy từ desktop trên macOS

Chạy `pnpm install --frozen-lockfile` trong repo service. Đăng nhập Polar Sandbox một lần bằng `npx --yes @polar-sh/cli@3.8.1 auth login --sandbox`. Worker cần token Sandbox cho tổ chức trong `config/environments.ts`, với các quyền nêu trong `apps/api/.dev.vars.example`. Bộ chạy ưu tiên `EMOTION_POLAR_SANDBOX_TOKEN`, sau đó đến đường dẫn `EMOTION_POLAR_SANDBOX_TOKEN_FILE` (tệp riêng của bạn, quyền 600), cuối cùng là `POLAR_ACCESS_TOKEN` trong `apps/api/.dev.vars`. Không đưa token vào Git.

Trong repo `emotion-studio` cùng thư mục cha, chạy `cargo xtask dev-sandbox --check` để kiểm tra kết nối, listener, đăng nhập thiết bị, ví Free và quyền mua bằng USD trên D1 tạm. Bộ chạy gửi một sự kiện `sandbox.ping` có chữ ký thẳng đến Worker local để kiểm tra khóa webhook. Lệnh này không tạo checkout.

Chạy `cargo xtask dev-sandbox` để mở editor với D1 riêng được giữ qua các lần chạy. Bộ chạy chỉ mở bán ở CMS local sau khi đối chiếu hai sản phẩm Sandbox và bảng giá mặc định. Khi có xung đột, kiểm tra [Thanh toán](http://localhost:5473/apps/emotion-studio/billing) trong phiên local với cùng D1 trước khi thử lại.

Giữ các cổng 9087, 5473, 4621, 9529 và 9530 trên localhost. Không chia sẻ các cổng ra mạng vì mã đăng nhập cố định là `000000` và khóa webhook của CLI chỉ dành cho thử nghiệm. Worker nhận token và khóa webhook qua FIFO riêng, tránh tạo bản sao chứa khóa trên đĩa. Thoát app hoặc nhấn `Ctrl+C` để dừng cả listener. Dùng thẻ thử ở bước 5 dưới đây.

#### Chạy thủ công từng dịch vụ

Các test tự động dùng dữ liệu từ `apps/api/test/fixtures/polar-events.ts`. Để kiểm tra một lần thanh toán qua Checkout và webhook thực sự, dùng **Polar Sandbox** với Worker local, tài khoản thử và D1 riêng. Giữ nguyên cấu hình staging và production.

1. Đặt `POLAR_ENVIRONMENT=sandbox` cho Polar CLI. Dùng `polar auth whoami --json` để kiểm tra môi trường và tổ chức so với `config/environments.ts`. Nếu cần, đăng nhập bằng `polar auth login --sandbox`. Với máy chưa cài CLI có thể dùng `npx --yes @polar-sh/cli@3.8.1` thay cho lệnh `polar`.
2. Worker đọc `POLAR_ACCESS_TOKEN` và `POLAR_WEBHOOK_SECRET` trong `apps/api/.dev.vars`. Giữ nguyên các biến sẵn có, giới hạn quyền đọc tệp và không đưa vào Git. Nếu chưa có token, dùng `polar auth token` với các quyền trong `.dev.vars.example` và duyệt trên trình duyệt. Khóa ký của CLI lấy bằng `polar webhook listen --print-secret`. Chuyển thẳng đầu ra hai lệnh này vào nơi lưu bí mật, không in ra terminal. Listener dùng phiên đăng nhập CLI riêng. Đừng xuất token của Worker sang shell chạy listener.
3. Dùng chung `DEV_STATE_DIR` mới và `DEV_PORT_OFFSET` cho `pnpm db:migrate`, `pnpm dev:api`, `pnpm dev:cms` và `pnpm dev:landing`. Tạo ứng dụng trong CMS trước khi mở landing. Không dùng `pnpm db:seed` cho người mua vì lệnh đó cấp sẵn Pro và credit. Với cổng mặc định và offset 300, API ở 9087, CMS ở 5473 và landing ở 4621. Chạy listener ở terminal riêng với cổng API tương ứng.

```sh
POLAR_ENVIRONMENT=sandbox polar webhook listen 9087/v1/webhooks/polar --org emotion-studio
```

4. Trong **Thanh toán** của CMS local, gắn hai sản phẩm sandbox, đối chiếu, công bố và mở bán. Dùng địa chỉ thử thuộc tên miền nhận được thư do nhóm kiểm soát. Polar từ chối `localhost.test` và `example.com`. Tạo phiên mua từ app hoặc trang tài khoản. Quay về trước khi trả phải giữ nguyên số dư. Gửi lại cùng mã yêu cầu phải trả về cùng phiên.
5. Dùng thẻ thử `4242 4242 4242 4242` trên trang sandbox. Với bảng giá khởi tạo, Pro 9,99 USD cấp 2.800.000 credit. Thẻ thử `4000 0000 0000 0002` bị từ chối và số dư không đổi. Nạp thành công 5 USD đưa số dư lên 3.800.000. Đối chiếu đơn, kỳ, lô và sổ theo từng người mua. Thuế không tăng số credit. Kiểm tra portal đúng khách hàng. Webhook trả 202 nghĩa là đã lưu sự kiện, cần kiểm tra thêm trạng thái xử lý và số dư.
6. Tắt listener rồi mua hoặc hoàn tiền để thử webhook bị bỏ lỡ. Dùng **Đối soát** hoặc gọi cron local bằng `POST {API}/cdn-cgi/local/explorer/api/local/scheduled?worker=app-hub-api` với thân `{"cron":"*/10 * * * *"}`. Chạy hai lần, lần sau không được ghi thêm cho cùng giao dịch. `polar webhook trigger` tạo sự kiện mẫu nên không chứng minh đã nhận thanh toán.
7. Hoàn tiền và thu hồi thuê bao thử, đối chiếu sổ, tắt listener và dev server. D1 mới có thể gặp đơn sandbox cũ qua cron và ghi `unknown_checkout`. Kiểm tra riêng các đơn không gắn ứng dụng, không cấp credit cho các đơn này. Chỉ xóa dữ liệu thử sau khi đã xác nhận không còn thuê bao tự gia hạn hoặc sự kiện chờ.

`@polar-sh/sdk` ghim ở 1.0.2 vì các bản sau cần Node 24. Webhook endpoint phải chọn phiên bản API `2026-10`.

### Kiểm thử với Dodo ở chế độ test

Chạy trên máy local. Staging chưa được tạo trên Cloudflare. Không mở cổng local ra mạng, vì mã đăng nhập cố định là `000000`.

1. `pnpm bootstrap` tự sinh `AI_MASTER_KEY` trong `apps/api/.dev.vars`. Chạy `pnpm dev`.
2. Đăng nhập Dodo CLI ở Test Mode bằng `npx dodopayments-cli@latest login`, rồi chạy `npx dodopayments-cli@latest wh listen http://localhost:8787/v1/webhooks/dodo` (cộng thêm `DEV_PORT_OFFSET` vào cổng). Lần đầu CLI tạo một webhook chuyển tiếp trong Dodo > Developer > Webhooks.
3. Trong CMS > Thanh toán > Cổng thanh toán, dán khóa `dodo_test_…` và khóa `whsec_…` của webhook đó. Chọn hai sản phẩm có sẵn ở tài khoản test: Pro `pdt_0NvLDNCOjLpCjcYI1MWAX` và nạp thêm `pdt_0NvLDNEMMfJAtzH8WHsll`. Kiểm tra kết nối rồi chọn Dodo để bán.
4. Mua Pro và nạp thêm bằng thẻ thử trong tài liệu của Dodo. Đối chiếu đơn, kỳ, lô credit và phí. Hoàn một phần, hủy thuê bao, tắt webhook rồi chạy **Đối soát**; chạy hai lần không được ghi thêm.

### Trước khi mở bán

Bán bằng Dodo:

- Dodo duyệt tài khoản thật. Website lúc xét duyệt phải có giá, điều khoản, chính sách riêng tư, hoàn tiền và liên hệ.
- Migration 0013, API, CMS và landing đã lên production ngày 01/01/2027, từ nhánh `feature/payment-providers`. Worker production đã có `AI_MASTER_KEY` và `AI_ADMIN_GRANTS`; kiểm tra người nhập khóa có quyền `secrets` và `publish`.
- Trong CMS: dán khóa `dodo_live_…`, tạo webhook, tạo sản phẩm, kiểm tra kết nối, chọn Dodo để bán rồi mới bật bán. Trong trang quản trị Dodo: tắt Adaptive Currency, xem giới hạn mỗi lượt ở Pricing (bảng giá cho nạp tới 1.000 USD) và chọn có cho khách hủy ngay hay không.
- Mua thật một đơn nhỏ rồi hoàn lại. Đơn, credit, phí và tiền hoàn phải khớp trang quản trị Dodo.
- Phát hành bản desktop mở được Dodo trước khi chuyển cổng, vì bản cũ sẽ báo tạm ngừng bán.
- Build lại landing sau khi chuyển cổng. Trang giá tự đổi, nhưng điều khoản, riêng tư và hoàn tiền giữ tên cổng lúc build.

Bán bằng Polar:

- Polar duyệt tài khoản thật.
- Đã có hai sản phẩm ở tổ chức thật, tính thuế ngoài giá: Pro 9,99 USD mỗi tháng (`bb5775c7-f6bd-4204-b86f-c901f6bc6de2`) và nạp thêm 1 USD một đơn vị (`dd918b96-4b6f-4547-9ff7-12b81856b73a`).
- Đã tạo webhook endpoint tới `/v1/webhooks/polar` và bật production trong `config/environments.ts`. Trước khi deploy phải đặt `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET` và `AI_ADMIN_GRANTS` trên Worker.

Cho mọi cổng:

- Giá trên landing lấy từ `GET /v1/apps/{app}/billing/plans`, không còn chép tay. Ba trang chính sách dùng chung tên, email, ngày hiệu lực, tuổi mua hàng và thời hạn yêu cầu xét hoàn tiền ở `legal`. Khi thay đổi chính sách, cập nhật ngày hiệu lực, kiểm tra nội dung với bên vận hành rồi build lại landing. Thời hạn xét đơn chưa sử dụng không áp dụng cho lỗi thanh toán, thiếu quyền lợi hoặc quyền theo luật.
- Trong CMS: soạn bản giá, đối chiếu, công bố, rồi mới bật công tắc bán. Tắt công tắc chỉ chặn phiên mới; đơn đã thu vẫn được xử lý.

## Tải file lên

CMS chia file thành các phần 16 MB và gửi qua Worker vào R2 multipart, vì Workers giới hạn dung lượng mỗi yêu cầu. Cách này không cần khóa S3 hay CORS cho bucket, và chạy được ở máy local. SHA-256 do trình duyệt tính, server chỉ so dung lượng, nên hash bảo vệ khỏi file hỏng chứ không khỏi nhân sự cố ý gửi sai.

## Môi trường

`config/environments.ts` là nơi duy nhất khai báo môi trường. Cả ba app chọn bằng `--mode`; không có mode thì coi là production. Staging và production có Worker, D1 và R2 riêng.

`cf d1` chỉ nhận ID database. Ở máy local ID là hằng số trong file trên; với môi trường thật, `apps/api/scripts/migrate.ts` tra ID theo tên.

## Chưa làm

- Tự build lại landing khi công bố nội dung trong CMS.
- Mở bán thật. Phần thanh toán đã thử trên Polar sandbox và Dodo test mode; webhook có chữ ký thật của Dodo thì chưa. Ở production đang đóng bán cho tới khi một cổng duyệt tài khoản. Staging chưa được tạo; xem "Trước khi mở bán".
- Nhà cung cấp AI thật. Bảng giá trong `src/ai/pricing.ts` là giá tạm.
- Trần chi tiêu AI mỗi ngày và nút tắt AI khẩn cấp. Cần có trước khi dùng key thật.
- Tự xóa kết quả AI cũ trong R2 (tiền tố `ai-results/`).
- Tác vụ AI cần tải âm thanh lên: chép lời và căn lời.
- Phía app desktop: tự kiểm tra bản mới, tải catalog mẫu, đọc quyền dùng. API cho ba việc này đã có.
- Dọn các lần tải file lên bị bỏ dở.

Thẻ **Emotion** trong CMS dùng cùng luồng phiên bản với danh mục. Đường quản trị `/studio/agent` tách chạy thử, tính giá mẫu và xem tin nhắn khỏi tác vụ media. Chạy thử và trò chuyện dùng chung máy khách, bộ đọc luồng và ngân sách ngày. Xem [thiết lập và hoàn credit](agent.md) và [cách gộp chi phí vào báo cáo](ai-reports.md).
