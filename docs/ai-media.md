# Tư liệu riêng và công việc AI do Emotion quản lý

Đối chiếu tài liệu ngày 26/12/2026. Các trường hợp dưới đây mới chạy với mẫu cục bộ. Chưa gửi lệnh trả phí, chưa xác nhận khả năng của tài khoản thật, thời gian lưu tại dịch vụ, điều khoản sử dụng, chất lượng hay hóa đơn. Giữ danh sách cho phép chạy thật trống cho tới khi có quyết định mở đúng ứng dụng, môi trường, nhà cung cấp, model và thao tác.

## Ma trận adapter

[ViLao API Reference](https://vilao.ai/docs/api-reference) mô tả các trường khi mở từng mục. Endpoint phụ thuộc tài khoản. Kết nối loại ViLao chỉ dùng `https://api.vilao.ai/v1`. Model ngoài bảng này và kết nối `custom` dùng quy tắc chung của API tương thích OpenAI: tạo và sửa ảnh, tạo video từ chữ, lời đọc. Kết nối tùy chỉnh cần kiểm tra riêng trên đúng khóa. Chất lượng chỉ gửi đi khi là Low, Medium, High, Standard hoặc HD. Cần đối chiếu endpoint và đăng ký model của tài khoản trước khi mở. Giới hạn của Worker dưới đây có thể hẹp hơn khả năng nhà cung cấp.

### Giọng đọc qua ViLao

Tên nhóm `tts` có thể xuất hiện trong danh sách dù khóa chỉ gọi được model con. Ưu tiên tên trực tiếp đã đăng ký. Dùng mục Chạy thử trong CMS để kiểm tra WAV thực tế với giọng của desktop. Cấu hình sản xuất đã xác minh tiếng Việt qua `eleven_v4`.

- Chỉ coi phản hồi 403 của Speech API là từ chối trước khi tổng hợp khi cả mã, loại và nội dung lỗi đăng ký khớp đúng model đã gửi.
- Nếu mất phản hồi, không có mã tra lại và chính sách của job hoàn 100%, hệ thống chốt `undelivered` và nhả credit. Giá vốn thực tế vẫn chưa biết. Không gửi lại yêu cầu tới nhà cung cấp. Lịch quét xử lý các job cũ cùng điều kiện.
- Với chính sách khác hoặc có bằng chứng cần kiểm tra, giữ bước đối soát. Chốt ví và nhả suất trong một giao dịch, kể cả khi kết luận từ CMS.

### Cách gọi từng model

ViLao là chợ có nhiều người bán, nên hai model cùng mục đích có thể nhận hai dạng yêu cầu khác nhau. Mỗi model trong danh mục có thể ghi `mapping` (`packages/contracts/src/mapping.ts`). App vẫn chỉ gửi mục đích và chất lượng.

| Trường | Giá trị | Ảnh hưởng |
|---|---|---|
| `style` | `images`, `chat_image`, `videos`, `speech` | Endpoint và cách đọc kết quả. `chat_image` gọi `/chat/completions`, tìm ảnh trong `message.images`, `content` hoặc liên kết trong chữ, và chỉ nhận một ảnh mỗi lần. |
| `size` | `pixels`, `ratio`, `none` | Gửi `1024x1024`, `1:1` hoặc không gửi. Với video, `pixels` so đúng kích thước tệp, `ratio` chỉ so chiều ngang hay dọc, `none` không so. Ảnh không bị từ chối vì kích thước. |
| `sendQuality` | có, không | Có gửi mức chất lượng cho nhà cung cấp hay không. |
| `fixedDuration` | có, không | Không gửi `seconds` và không so thời lượng tệp. Danh mục phải ghi đúng một thời lượng thật để tính giá và hiện cho người dùng. |

Không có `mapping` thì ba model ViLao trong bảng dưới dùng bộ xử lý riêng, model khác dùng dạng chuẩn của OpenAI. Tên model chỉ dùng để gợi ý trong CMS, không dùng để chọn cách gọi lúc chạy. Job chụp lại `mapping` khi nhận, nên đổi danh mục không ảnh hưởng việc tra cứu video đang chạy. Thêm dạng API mới cần viết bộ xử lý trong Worker.

| Dịch vụ và thao tác | Yêu cầu từ Worker | Kết quả, đơn vị và mức kiểm chứng |
| --- | --- | --- |
| ViLao `gpt-image-2` tạo ảnh | `POST /images/generations` JSON có model, prompt, n, size, quality, response_format=b64_json | Tài liệu có ví dụ. Thử giả 1–2 ảnh, `1:1`, `2:3`, `3:2` tương ứng 1024×1024, 1024×1536, 1536×1024. Mức Low, Medium, High. Báo giá theo ảnh hoặc yêu cầu. Số token phản hồi chưa đủ để tính USD. |
| ViLao `gpt-image-2` chỉnh ảnh | `POST /images/edits` multipart. Gửi một trường `image` hoặc nhiều `image[]` theo thứ tự. Vai trò `reference`, tối đa 4 ảnh và 16 MiB tổng. | Đã thử giả với 1 và 2 ảnh. Kiểm đủ số ảnh và kích thước đầu ra như trên. Không hỗ trợ mask. |
| ViLao `sora-2` tạo video từ chữ | `POST /videos` với model, prompt, seconds dạng chuỗi và size. Chỉ 720p, 16:9 hoặc 9:16. | Mẫu tài liệu 8 giây. 4/8/12 giây là tập ứng viên, chưa kiểm chứng thật. Tra `GET /videos/{id}?model=…`, lấy MP4 qua `GET /videos/{id}/content?model=…`. Không nhận tệp hay yêu cầu tạo âm thanh qua đường này. Chưa có phí USD theo job. |
| ViLao Kling, tham chiếu, chỉnh và nối | [Kling 2.6 Pro](https://vilao.ai/model/dwsd/kling-2.6-pro-720p-10s) và [Kling 4.0 Start & End](https://vilao.ai/model/dwsd/kling-4.0-start-end-720p-4s) là ứng viên khung đầu và cặp khung. [Danh mục video](https://vilao.ai/models?modelType=video) có thể thay đổi. | Trang model niêm yết lần lượt 0,118 và 0,098 USD/lệnh lúc tra. Chưa xác minh trường API nhận tệp, clip tự tải so với mã job cũ, cách tính phí khi lỗi hay API riêng. Giữ tắt. |
| ViLao `tts-1` | `POST /audio/speech` gửi input, voice, model và response_format=wav. Chỉ `speech.generate.v1` với alloy, echo hoặc nova, tối đa 4096 ký tự trong adapter. | Thử giả WAV PCM 16-bit. Có thể báo giá theo ký tự hoặc yêu cầu. Đơn giá và quyền sử dụng giọng thật cần đối chiếu. Hội thoại, hiệu ứng và nhạc chưa mở. Kết nối cá nhân không qua Worker. |
| Runway `happywan` tạo và tham chiếu | `POST /text_to_video` gửi promptText, duration, ratio, audio, references và referenceVideos. `POST /image_to_video` dùng promptImage theo vị trí first rồi last. | Thử giả văn bản, khung đầu, cặp khung, ảnh kèm video mẫu. API riêng, cần cấu hình Runway độc lập. Tối đa 4 tư liệu. Tập hỗ trợ là 2–45 giây nguyên, 720p/1080p, 16:9/9:16. Không trộn khung với tham chiếu. |
| Runway `happywan` chỉnh và nối | `POST /video_to_video` với một promptVideo trực tiếp từ clip có vai trò source. Chế độ edit bỏ duration, extend truyền số giây thêm. Dùng auto_720p hoặc auto_1080p theo tỷ lệ nguồn. | Thử giả clip nguồn MP4 2 và 5 giây. Trả sourceDurationMs, durationMs, hasAudio. Nếu độ dài khớp phần thêm thì extensionMode=tail, khớp tổng thì full, sai số tối đa 100 ms. Chưa chứng minh tính liên tục nội dung hay dạng trả thật. |

Runway có [quy định đầu vào](https://docs.dev.runwayml.com/assets/inputs/), [hợp đồng API](https://docs.dev.runwayml.com/api/), [danh mục model](https://docs.dev.runwayml.com/guides/models/) và [quy định đầu ra](https://docs.dev.runwayml.com/assets/outputs/). Adapter gọi `https://api.dev.runwayml.com/v1`, phiên bản `2024-11-06`. Chỉ dùng data URI do server tạo, tối đa 3.800.000 byte thô/tệp và 6 MiB tổng. Video đầu vào dài 2–45 giây. Đọc `GET /tasks/{id}` để tra trạng thái và lấy lại liên kết tải đúng lần đó. Chỉ tải MP4 trên `dnznrvs05pmza.cloudfront.net` theo ví dụ tài liệu. Với ảnh ViLao, ưu tiên base64, giới hạn JSON 12 MiB. Nhánh URL chỉ chấp nhận ảnh trên `api.vilao.ai/v1/images/` có đuôi nằm trong danh sách. Chưa chứng minh dịch vụ thật trả URL đúng các phạm vi này. Không theo chuyển hướng, chuyển tiếp khóa tới URL trả về, ghi URL ký vào D1 hay trả liên kết ngoài cho app.

## Tệp và quyền

- `packages/contracts/src/assets.ts` là hợp đồng. Tất cả đường dẫn người dùng sau đây có tiền tố `/v1/me/apps/{app}/ai` và cần đăng nhập. Mỗi thao tác kiểm tra đúng người, ứng dụng, ID và hạn dùng.
- `POST /uploads` nhận `{"fileName":"scene.mp4","mimeType":"video/mp4","sizeBytes":3037}`, trả `{id,partSize,expiresAt}`. Mỗi phần 5 MiB, phần cuối theo số byte còn lại. `PUT /uploads/{id}/parts/{part}` bắt đầu từ 1, gửi byte và Content-Length chính xác. `DELETE /uploads/{id}` hủy phiên dở. `POST /uploads/{id}/complete` đọc danh sách ETag đã ghi trên server, trả assetId, mimeType, sizeBytes, width, height, durationMs, codec, hasAudio và expiresAt. Có thể gọi complete lại.
- Không lưu tên gốc. Bucket FILES chỉ có khóa riêng `ai-private/inputs/{id}` và `ai-private/outputs/{jobId}/{index}`, không đăng ký trong bảng files của CMS. Giới hạn mỗi người trong mỗi ứng dụng là 16 tệp hoặc phiên, 128 MiB tổng. Phiên dở hết hạn sau 1 giờ, tư liệu đã kiểm tra sau 24 giờ. Không nhận thêm job từ tệp hết hạn. Tệp đang gắn với job chưa kết luận được giữ đến khi xử lý xong, kể cả khi cần đối soát.
- Ảnh JPEG hoặc PNG tĩnh 8 bit không xen kẽ tối đa 8 MiB, 4096 px mỗi cạnh và 4.194.304 pixel. Kiểm tra JPEG bằng jpeg-js có trần bộ nhớ, PNG bằng chữ ký, CRC và giải nén giới hạn. Video tối đa 64 MiB, đầu vào 60 giây, đầu ra 90 giây. Chấp nhận MP4 không phân mảnh, một luồng H.264, tối đa một luồng AAC, bảng 32 bit, một mdat, moov tối đa 1 MiB, khung đầu IDR, không xoay. Đọc theo khoảng, đối chiếu bảng mẫu, kích thước, thời lượng từng luồng và băm SHA-256 theo luồng. Không giải mã toàn bộ video. Nếu nguồn có tiếng phải có includeAudio. WAV trả về tối đa 16 MiB.
- `GET /jobs/{id}/result?index=0` kiểm tra trạng thái thành công, chủ, chỉ số từ 0 và hạn tải. Cả danh sách kết quả và đường tải dùng hạn **7 ngày tính từ lúc ví chốt thành công** (`ai_jobs.finishedAt`). Tải lại, phát lại Queue hay trì hoãn xóa R2 đều giữ nguyên hạn này và không ghi thêm chi phí.

## Nối với core và Worker

1. Migration `0004_studio_media.sql` thêm tám bảng sau `0002_studio_core.sql` và `0003_polar_billing.sql`. Schema và hợp đồng assets được xuất qua index dùng chung. Bảng media không sửa job cũ. Chỉ mở ngân sách khi Worker đã có đủ bộ tiêu thụ Queue và cổng quyết toán.
2. Ở `apps/api/src/index.ts`, trước khi tạo router, gọi `connectMedia(media, mediaRuntime)` từ `services/core-runtime.ts`, với `import * as media from "./services/media.ts"` và `mediaRuntime` từ `services/media-runtime.ts`. Cổng hai chiều cung cấp requireAiAccess, requireStudioRole, canSubmit, loadCredential và settleManagedJob. Khi thiếu liên kết, không gửi tạo hoặc tự quyết toán. Giữ API job có snapshot và kiểm tra snapshot rỗng ở đường quét, xử lý và đối soát cũ. Mount router media công khai ở `/v1`, router quản trị ở `/api`.
3. Core gọi `supportsMedia({provider,model,request})` bằng mức đã chọn và `validateMediaAssets(db,{appId,userId,request,provider})` trước báo giá cuối và khi nhận việc. Sau INSERT ai_jobs, ghép `...reserveMediaStatements(db,reservation)` vào chính db.batch giữ lô và lượt. Reservation có jobId, appId, userId, request, provider, providerAccountId, credentialVersion, model, estimatedMicros (có thể null), unit và units. Ràng buộc media_asset_required và media_budget_required hủy cả giao dịch. Core ánh xạ sang invalid_asset và service_paused. Dùng requestKey cũ để khôi phục khi mất phản hồi.
4. `processMediaJob` chạy trước processJob cũ, nhận đúng `{jobId}`. `media_steps` đồng thời là lệnh chờ phát. Worker giành lease 8 phút. Trước khi đọc khóa, `dispatchGuard` kiểm tra model, mức chất lượng và tùy chọn đã chọn còn được bật trong bản công bố gần nhất. Giá mới đã công bố trước bước này không thay đổi giá đã giữ. Giao dịch D1 cấp quyền gửi kiểm tra lại ID bản công bố, mã ứng dụng, môi trường, dịch vụ, trạng thái và revision kết nối, phiên bản khóa đã giữ, trần và epoch an toàn. Bất kỳ lần công bố nào xảy ra giữa lúc đọc và giao dịch, kể cả chỉ đổi giá, đều chặn lượt này theo hướng an toàn. Xoay khóa khi còn trong hàng chờ cũng chặn tạo, hoàn giữ và ghi `unsubmitted`.
5. Không dựa vào idempotency của dịch vụ ngoài. POST mất phản hồi, hết lease trong submitting, mã không hợp lệ hoặc lỗi HTTP không chắc chắn đều sang needs_review. Không gửi lại. Trường hợp bị chặn trước gửi và ViLao 402 giải phóng toàn bộ. Chỉ tra cứu hoặc lấy tệp được thử lại, giãn 5–300 giây, tối đa 100 lần chờ và hạn 6 giờ. `sweepMediaJobs` đọc chỉ mục nextAt khi Queue gián đoạn. Không áp ngưỡng cũ 20 phút cho job có snapshot.
6. `media_outputs` cấp trước các khóa R2. Sau gián đoạn, xác minh lại tệp ở khóa cũ. Kiểm tra đủ mọi đầu ra trước gọi settleManagedJob với success và khóa thứ nhất. Nếu phản hồi đồng bộ mất trước khi ghi R2 và dịch vụ không có API lấy lại, chuyển đối soát. Lỗi đã xác nhận miễn phí dùng unbilled. Lỗi có phí dùng billed_failure để core áp tỷ lệ hoàn đã lưu. Chỉ chốt một lần theo trạng thái job. `listMediaOutputs` và `serveMediaResult` luôn truy vấn qua tài khoản của job.

Mốc chặn cuối cùng là lúc D1 ghi `submittedAt`, `running` và `submitting` trong cùng giao dịch. Sau mốc này không thể thu hồi một POST đã được cấp phép. D1 và dịch vụ ngoài không có giao dịch chung. Khi đã gửi, tra cứu và tải tiếp tục trên đúng tài khoản, mã ngoài và model, kể cả khi tắt danh mục hoặc tạm dừng. Sau xoay khóa, core chỉ cấp khóa hiện hành của cùng tài khoản. Vô hiệu hóa toàn bộ kết nối có thể làm gián đoạn đọc cho đến khi có lại khóa hợp lệ hoặc chuyển sang đối soát.

Nếu ví chưa chốt trước khi Worker dừng, bước `settling/success` kiểm lại đủ số tệp, thứ tự, định dạng và dấu vân tay, kể cả sau hạn lưu tạm. Thiếu tệp mà không thể lấy lại an toàn hoặc không khớp bằng chứng thì giữ tiền chờ kiểm tra. Nếu ví đã chốt mà Worker mất phản hồi, hạn tải có hiệu lực ngay theo `finishedAt`. Worker chỉ đóng bước còn dở. Cần duy trì bucket riêng và tránh quy tắc xóa theo tuổi đối tượng trên tiền tố này vì R2 không cùng giao dịch với D1.

## Dọn tệp và xử lý đối soát tồn đọng

Worker quét mỗi 10 phút, tối đa 16 tư liệu và 32 kết quả theo thứ tự đến hạn rồi đến mã. Hai lô chạy độc lập. Mỗi dòng được thử một lần trong lượt. Trước khi gọi R2, D1 dời lần thử kế tiếp một giờ để lỗi kéo dài hoặc Worker bị ngắt không chặn các dòng sau. Tư liệu ở trạng thái `deleting` không thể dùng lại. Với đầu ra, `media_outputs.expiresAt` là mốc quét sớm nhất. Worker chỉ dọn job đã kết thúc. Với job thành công, phải hết cả hạn tải theo ví. Lỗi từng dòng chỉ ghi số lượng ở cảnh báo `Chưa dọn được một số tệp AI`. Nếu lỗi lặp qua các lượt đủ điều kiện, chuyển vận hành kiểm tra quyền và tình trạng D1, R2, phiên multipart và khóa nội bộ. Đối chiếu lại sau lượt quét thành công. Không ghi nội dung tệp, khóa dịch vụ hay URL ký vào log.

**Rủi ro lưu quá lâu.** Job `needs_review` giữ tệp, khoản giữ và suất đồng thời cho tới khi có kết luận. Một vụ việc bị bỏ quên có thể giữ dữ liệu riêng vô thời hạn. Hết hạn nhận job mới không bảo đảm đã xóa vật lý. Quy trình cho người vận hành như sau.

1. Kiểm tra đúng ứng dụng trong CMS, lọc `needs_review`. API danh sách trả tối đa 200 job mới nhất. Dùng [báo cáo AI](ai-reports.md) theo kỳ và mã job để soát cả các vụ cũ. Giao người chịu trách nhiệm, ghi thời điểm nhận, tuổi vụ việc, bằng chứng còn thiếu và lần kiểm tra tiếp theo. Chuyển vụ không xác định được cho đầu mối vận hành, tài chính và phụ trách dữ liệu riêng. Chỉ dùng mã nội bộ và mã chứng từ khi chuyển giao.
2. Với quyền `view` và `review`, dùng `POST /api/apps/{app}/ai/jobs/{id}/recheck` kèm `{reason}` khi có biên nhận video hợp lệ. Chỉ tiếp tục tra cứu, tải, xác minh và quyết toán. Mã HTTP đơn thuần không đủ. Không nhập URL hay mã thay thế, không gửi tạo lại. Nếu còn chờ, giữ nguyên khoản chưa rõ và tiếp tục xác minh với nhà cung cấp.
3. Khi đã có chứng cứ không thể giao, dùng `POST /api/apps/{app}/ai/jobs/{id}/resolve` với `reason` và `outcome` là `unbilled` hoặc `billed_failure` đúng chứng từ. Xác nhận riêng giá vốn trong báo cáo. Kiểm tra kết luận, số dư, lịch sử, việc đóng bước và lượt dọn kế tiếp sau hạn lưu. Tư liệu dùng chung chỉ được dọn sau khi mọi job liên quan đều kết thúc.
4. Nếu có yêu cầu xóa trước hạn hoặc chưa thể kết luận, chuyển cho người có thẩm quyền quyết định phạm vi và cách bảo toàn chứng từ. Chưa có chính sách tự động xóa theo tuổi đối soát, tự hoàn, tự thu hoặc xóa nội dung yêu cầu đã lưu trong D1. Không xóa thủ công cả tiền tố R2, dòng ví, chi phí, nhật ký hay liên kết bằng chứng để giải phóng chỗ.

## Ngân sách và chi phí

`GET` và `PUT /api/apps/{app}/ai/safety` chỉ qua Admin, lần lượt cần quyền view và publish. Ví dụ cấu hình tắt cho môi trường thử

```json
{"revision":0,"paused":true,"dailyMicros":1000000,"maxConcurrent":3,"maxPerMinute":5,"unknownCostLimitMicros":null,"reason":"Chưa mở thử"}
```

PUT gửi lại `revision` vừa đọc bằng GET, chỉ dùng 0 khi chưa cấu hình. Nếu gặp 409, đọc lại trước khi sửa. Giữ nguyên nhật ký `media_safety_audit` vì số bản ghi theo ứng dụng là phiên bản cấu hình. Thiếu cấu hình hoặc dailyMicros bằng 0 chặn nhận. Giá vốn theo phần triệu USD nguyên. Mỗi lần tắt tăng epoch của media_safety và ghi media_safety_audit. Lệnh cũ chưa gửi được giải phóng kể cả sau khi bật lại. Lệnh đã gửi vẫn có thể tra, tải và quyết toán. Áp dụng cho từng ứng dụng. Trần dự toán không thể bảo đảm hóa đơn thực luôn dưới trần khi nhà cung cấp tính cao hơn.

- `media_assets`, `media_parts`, `media_job_assets` lưu phiên, mã phần, chủ, dấu vân tay, thời hạn, vai trò và thứ tự. Đầu vào nhị phân không đi qua Queue.
- `provider_calls` có ID nội bộ, jobId duy nhất cho một lệnh tạo, mã ngoài duy nhất theo ứng dụng và tài khoản dịch vụ. Liên kết người dùng theo ai_jobs.accountId → credit_accounts. Dùng submittedAt để tính lượt đã gửi theo ngày UTC. Lượt chưa gửi có closedAt rỗng vẫn giữ ngân sách, kể cả qua nửa đêm. Không tính lượt chưa gửi vào báo cáo chi phí. GET tra cứu và tải không sinh thêm lệnh tạo.
- `effectiveCost` ưu tiên actualMicros (kể cả 0), kế đến estimatedMicros, cuối cùng là chưa biết. budgetMicros chỉ dự phòng rủi ro khi chưa có dự toán. Thiếu cả dự toán lẫn unknownCostLimitMicros thì không nhận. Giữ giá vốn riêng kể cả Trial, job lỗi và hoàn toàn bộ. Đối soát theo callId, appId, providerAccountId, externalId qua `verifyCallCost` chỉ bổ sung khi chưa có thực tế, job đã xong hoặc chờ đối soát. Không ghép hóa đơn tổng hoặc tự sửa ví. Kết luận hoàn credit trong core độc lập với bước ghi nhận chứng từ phí. Khi xác nhận miễn phí bằng tay, bên đối soát cần ghi cả actualMicros bằng 0 với mã gọi khớp.
- [ViLao API Explorer](https://vilao.ai/docs/api-explorer) có lịch sử sử dụng riêng. Chưa chứng minh liên kết mỗi lệnh với phí bằng USD, nên không suy ra từ token, HTTP thành công hay số dư toàn tài khoản. Với Runway, [SDK chính thức](https://github.com/runwayml/sdk-node/blob/main/src/resources/tasks.ts) định nghĩa cost.credits ở trạng thái cuối. Chỉ khi đúng mã task, adapter quy đổi theo [giá chuẩn Runway Dev trước thuế](https://docs.dev.runwayml.com/guides/pricing/) 0,01 USD/credit, tối đa bốn chữ số thập phân. Xác minh điều kiện tài khoản và tỷ lệ này trước khi bật. Không dùng estimatedCost làm thực tế. Đơn giá HappyWan còn phụ thuộc thời lượng video đầu vào và đầu ra, cần dự toán đủ cả hai trước mở. Chi phí về muộn có thể nhập bằng chứng từ trong [báo cáo AI](ai-reports.md). Chưa có tác vụ tự động nhập hóa đơn định kỳ.

## Thử lại

Chạy `DEV_PORT_OFFSET=200 pnpm check`, `DEV_PORT_OFFSET=200 pnpm smoke` và `pnpm --filter @app-hub/api exec vitest run test/media-`. Smoke tự cô lập cổng và dữ liệu. `test/fixtures/media.json` là yêu cầu và ảnh PNG dùng lại ở desktop. Các mẫu MP4 gồm nền màu tĩnh, với hoặc không có luồng AAC im lặng. Tệp thử 64 MiB dùng khối free để đo đường truyền trong Miniflare, không đại diện video 64 MiB có tốc độ bit cao.

| Nhóm | Bằng chứng cục bộ |
| --- | --- |
| P0-04, P1-07, P6-01..06 | media-provider và media-matrix kiểm tra payload, MIME, giới hạn, vai trò, hình dọc, lời đọc, khung, clip, chỉnh và cả hai dạng nối. Dùng transport giả. |
| P5-01/02, A09 | media-assets kiểm tra sai tài khoản và ứng dụng, tệp giả, clip bị cắt, hủy, hết hạn, 13 phần và 64 MiB. media-matrix kiểm tra giữ tệp đang dùng và quyền gửi tiếng. |
| P5-04/06/07/08, P8-01, A07/08/12 | media-worker kiểm tra giữ đồng thời, khóa trước gửi, giao lại, gián đoạn giữa R2 và D1, tắt rồi bật lại, giữ tiền khi không rõ, phí lỗi và phí 0. Dùng cổng ví thử. |
| P5-09, P6-05/06, A01/02/06/07/08/12 | media-core và media-flow luôn chạy với Worker đã nối ví. Kiểm tra lô Pro, khóa yêu cầu, Trial, xoay khóa giữa video, 10 tổ hợp thành công (gồm ViLao 8 giây), 3 ca thất bại rõ phí và 1 ca HTTP 503 chờ đối soát qua API quản trị, API desktop, D1, R2 và kiểm tra sổ. Dùng Queue cục bộ, giả lập HTTP bên ngoài. |
| Phục hồi, quyền gửi và dọn tệp | media-core kiểm tra gián đoạn cả trước và sau ghi ví. media-worker thử mất một trong hai tệp, lỗi hủy multipart, 16 phiên và 32 kết quả lỗi xóa liên tiếp. media-flow đổi danh mục, mức, kết nối, khóa hoặc tạm dừng ngay sau khi kiểm tra và trước khi cấp quyền gửi, đồng thời thử tra video cũ khi danh mục đã tắt. |

Kiểm thử `studio-integration` nhận đơn Pro qua webhook ký cục bộ, đi qua Worker, sổ, giới hạn ứng dụng và Queue. Chỉ giả lập đích HTTP bên ngoài. Các ca gồm giao lại, Trial riêng, chặn tệp của người khác, thay đổi quyền model trước khi gọi và xử lý một lần việc cần đối soát.

Chưa thử desktop nhập Media và Timeline, hóa đơn thật, các mã API riêng khác, cảnh báo toàn kỳ hay hạ tầng Cloudflare thật. Tất cả model thật đều chờ xác minh độc lập trước khi bật.
