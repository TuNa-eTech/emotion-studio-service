# Emotion

Một tin nhắn ở Chat dự án, DNA hoặc Brand mở một lượt. Trong lượt đó ứng dụng có thể hỏi model nhiều lần, tự chạy công cụ rồi gửi kết quả ở lần kế tiếp. API giữ khóa kết nối và tính tiền. Người dùng chỉ thấy tên model trong danh sách công bố. Máy chủ không ghi hội thoại, ảnh, mô tả công cụ hay câu trả lời vào D1 hoặc nhật ký.

## Từ lúc mở đến lúc thu credit

Các đường dẫn dưới đây nằm sau `/v1/me/apps/emotion-studio/agent`. Dùng cùng Bearer với `/v1/me`. Mọi phản hồi đều có `Cache-Control: no-store`.

1. `GET /models` trả về `ready`, `plan_required`, `trial_disabled` hoặc `paused`. Cần Pro, Trial đang mở hoặc [credit cấp tay](manual-sales.md), ví khớp sổ, thuộc nhóm được dùng và có model khả dụng. Có thể tắt tạo ảnh, âm thanh và video mà vẫn mở Emotion. Nếu không có hạn mức chat Trial và không có credit cấp tay, Trial nhận `trial_disabled`. Khi chỉ dùng phần cấp tay, `quota` là `null`.
2. `POST /turns` với `requestKey` là UUID mới, `model` là mã công khai, `effort` là mức suy nghĩ hoặc null, `feature` là chat, dna hoặc brand. Cùng khóa và cùng lựa chọn trả lại lượt hiện có. Khóa dùng chung với job media. Giữ số nhỏ hơn giữa trần và số dư khả dụng, từ chối nếu chưa đủ một phần năm trần. Chỉ giữ thêm một tin nhắn khi dùng quà Trial. Mặc định mỗi người mở được ba lượt.
3. `POST /turns/{id}/calls/{key}` gửi `messages`, tùy chọn `tools` và `toolChoice`. Chọn UUID mới cho mỗi lần gọi. Tối đa 8 MiB, 600 tin, 32 công cụ và 24 ảnh PNG, JPEG hoặc WebP nhúng bằng data URL, mỗi ảnh tối đa 2 MiB sau giải mã. Mỗi lệnh của assistant phải có kết quả tool đúng mã. Không gửi model hay giới hạn đầu ra ở bước này.
4. Đọc SSE. Dùng `text`, `thinking`, `tool` để hiển thị tiến độ. Giữ nguyên `done.message` kể cả chữ ký và các trường lạ cho lần tiếp theo. Nếu gặp `error`, kiểm tra `billed`. Thời gian chờ thử lại tối đa 60 giây. Khi mất kết nối, tra `GET /turns/{id}/calls/{key}`. Chỉ khi nhận 404 mới có thể gửi lại cùng khóa. API không lưu câu trả lời để phát lại và không gọi lại nhà cung cấp.
5. Luôn gửi `POST /turns/{id}/finish` với `outcome` là completed, stopped hoặc failed. Lượt chuyển sang closing, chặn lần gọi mới. Cả bên kết thúc lượt và bên ghi kết quả lần gọi đều kiểm tra xem còn lần gọi nào đang chạy. Bên thấy đã xong quyết toán bằng `settle`. Gửi lại finish an toàn. Trong lượt settled, `heldCredits` là khoản giữ ban đầu, `chargedCredits` là số thực thu, ví đã bỏ giữ.

## Cấu hình và tiền

Lưu nháp rồi công bố trong phạm vi `agent` của bộ phiên bản AI. Chọn đúng một model mặc định đang bật. Kết nối ViLao hoặc custom phải có khóa đọc được và được duyệt cho `agent.chat.v1` theo `callingKey(calling)`. Khi duyệt gửi `calling` giống trong model. Mặc định dùng `max_tokens`, yêu cầu usage, bỏ reasoning khi gửi lịch sử và không gửi reasoning_effort. Simulated chỉ chạy ở development và test.

Mỗi lượt là một dòng `ai_jobs` để tổng giữ của các lô khớp tổng giữ của job mở. `request` chỉ có capability và ba lựa chọn model, effort, feature. `snapshot.agent` chốt model, kết nối và giá. Dùng công thức của Emotion hoặc lấy từ danh mục khi `formula` là null. Lấy credit/USD từ danh mục ngay cả khi đang tắt. Chưa có danh mục thì dùng mặc định 200.000 credit/USD và biên 20%. Thay giá không đổi lượt đang mở. Tắt dịch vụ, đổi đích gọi hoặc thu hồi duyệt sẽ chặn lần gọi kế tiếp.

`agent_turns` giữ trần, tính năng, hạn, thời điểm yêu cầu đóng và kết quả. `agent_calls` giữ thứ tự, khóa, trạng thái, số token, nguồn ước lượng, chi phí, dự phòng, mã lỗi, mã HTTP nếu nhận được phản hồi, mã yêu cầu phía nhà cung cấp và thời gian. Khóa chính ghép chặn gọi lại, chỉ mục duy nhất có điều kiện chỉ cho phép một dòng running mỗi lượt. Tối đa 60 lần. Ngân sách ngày UTC của ứng dụng tính theo lúc bắt đầu gọi, gồm chi phí đã ghi và dự phòng đang chạy. Giá thật có thể khác ước lượng.

Ước lượng đầu vào theo ba byte mỗi token và 1.600 token mỗi ảnh. Chỉ áp giá cache cho phần đầu vào trước nếu lần trước có báo dùng cache. Giảm đầu ra đến mức phần giữ còn lại đủ trả, dưới 1.024 token thì trả `turn_budget_exhausted`. Câu trả lời hoàn chỉnh dùng usage khi số token đầu vào dương. Khi ứng dụng dừng hoặc nhà cung cấp ngắt sau khi đã trả một phần, tính đầu vào và phần đã nhận theo ước lượng. Lỗi trước khi có câu trả lời không trừ người dùng. Khi nhận HTTP 4xx, cả lượt thử và tin nhắn ghi giá vốn bằng 0. Với HTTP 5xx, quá thời gian chờ hoặc mất kết nối sau khi gửi, vẫn ước tính giá vốn vì có thể đã phát sinh phí.

Cộng số token tính tiền của cả lượt theo ba mức giá micro-USD trên một triệu token. Ví dụ 202 token vào gồm 50 cache, 40 token ra, giá lần lượt 1.000.000, 500.000 và 2.000.000. Giá vốn là 152 + 25 + 80 = 257 micro-USD. Với tỷ lệ mặc định, thu tròn lên 257 × 0,2 / 0,8 = **65 credit**, tối đa bằng khoản giữ. Không có lần nào tính tiền thì trả cả lượt Trial. Có lần tính tiền dù giá bằng 0 vẫn dùng một lượt Trial. Chính sách cũ thiếu chat được coi là 0. Chỉ tạo bộ đếm khi hạn mức dương để có thể mở giữa tháng.

## Khi bị gián đoạn

Giới hạn 2 MiB áp dụng cho tổng văn bản, suy nghĩ và đối số công cụ. Mỗi sự kiện đang đọc có giới hạn riêng 2 MiB và toàn bộ luồng thô tối đa 64 MiB. Khi gửi lại lịch sử, API thay đối số không phải đối tượng JSON bằng `{}` trên bản gửi cho model. Nội dung ứng dụng đã nhận vẫn giữ nguyên.

API gửi ping mỗi 4 giây, kiểm tra trạng thái đóng mỗi 10 giây, dừng khi ứng dụng ngắt, khi im lặng 150 giây hoặc sau 10 phút. Lượt hết hạn sau 60 phút kể từ lúc mở, bắt đầu hoặc kết thúc lần gọi. Khi D1 lỗi, API thử ghi kết quả tối đa ba lần. Cứ 10 phút, `sweepAgent` xử lý tối đa 100 lần gọi quá 15 phút (thất bại, không thu), rồi tối đa 100 lượt đang đóng hoặc hết hạn không còn lần gọi chạy. Ưu tiên bản ghi cũ nhất và ngừng nhận việc sau 20 giây. Một lỗi không chặn các lượt còn lại.

## Thử tại máy

Chạy `pnpm bootstrap`, `pnpm db:seed`, rồi `pnpm dev`. Seed tạo model `emotion-1` trên kết nối mô phỏng khi chưa có cấu hình Emotion, giữ nguyên bản nháp và bản công bố có sẵn. Dùng Bearer của seed ở máy local. Không đưa khóa vào mã nguồn. Ví dụ mở lượt với biến môi trường TOKEN và API trỏ đến máy local.

```sh
curl "$API/v1/me/apps/emotion-studio/agent/turns" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"requestKey":"7f075185-d080-4664-a520-43d1dbdf7ab8","model":"emotion-1","effort":null,"feature":"chat"}'
```

Mặc định model yêu cầu read_project một lần nếu được phép, sau đó trả lời ngắn. Để điều khiển, đặt dòng sau trong tin nhắn mới nhất của người dùng. Model bỏ qua chuỗi tin user ngay sau kết quả công cụ (ảnh, lời nhắc) và không dùng lại kịch bản của lượt trước.

```text
simulate:[{"toolCalls":[{"function":{"name":"read_project","arguments":"{}"}}]},{"text":"Đã đọc.","delayMs":200,"usage":{"prompt_tokens":150,"completion_tokens":12,"prompt_cache_hit_tokens":80}}]
```

Số tin assistant sau tin user chọn phần tử, bắt đầu từ 0. `delayMs` trì hoãn kết thúc sau phần đầu. `failure` nhận busy (429), broken (ngắt sau text), silence (im lặng), no_usage (không báo token). Ví dụ `simulate:[{"text":"Đang đọc","failure":"broken"}]`. Có thể trả mã HTTP để kiểm tra cách ghi chi phí, ví dụ `simulate:[{"httpStatus":402}]`. Dữ liệu mô phỏng đi qua cùng bộ đọc SSE với kết nối thật.

## Đưa một model vào sử dụng

1. Vào **Dịch vụ AI → Kết nối**. Chọn ViLao hoặc API tương thích OpenAI, nhập tên gợi nhớ, khóa và lý do rồi chọn **Tạo kết nối**. Với máy local, chọn **Mô phỏng cục bộ** để thử miễn phí.
2. Trên dòng kết nối, chọn **Thêm model → Dùng để làm gì → AI viết code / Chat → Tiếp tục với Emotion**. Cũng có thể bắt đầu ở **Model và giá → Thêm model**, hoặc vào thẳng **Emotion → Thêm model Emotion**. Xác nhận đúng tài khoản rồi chọn **Thêm vào bản nháp**. Nếu có thay đổi chưa lưu, chọn ở lại, lưu nháp kèm lý do hoặc bỏ thay đổi. Khi gặp xung đột phiên bản, so sánh trước khi nạp bản mới.
3. Trong **Emotion**, nhập **Ngân sách mỗi ngày UTC (USD)**. Nên chọn **Chỉ nhóm thử**, tra email đã xác minh rồi thêm người dùng vào nhóm. Nhóm trống sẽ chặn mọi người. Mỗi người được mở đồng thời ba tin theo mặc định. Nhập tên hiển thị và mã duy nhất, giữ mã ổn định khi đổi tên. Bấm **Lấy danh sách model** nếu có quyền quản lý khóa hoặc nhập tên tại nhà cung cấp. Việc có tên trong danh sách chưa chứng minh model hỗ trợ công cụ. Kiểm tra số token ngữ cảnh, đầu ra (từ 1.024 token và nhỏ hơn ngữ cảnh), khả năng xem ảnh và các mức suy nghĩ. Chọn một model đang bật làm mặc định.
4. Nhập ba giá cho **một triệu token**. Nếu báo giá theo nghìn, nhân 1.000 trước khi nhập. Với giá VND, nhập tỷ giá trước rồi chọn **Nhập giá bằng VND**. Xem ví dụ cạnh trần credit. Ví dụ dùng tám lần gọi với tổng 150.000 token vào, trong đó 105.000 dùng lại, và 6.000 token ra. Giới hạn Trial còn phụ thuộc cả quà credit và số **Tin nhắn Emotion** trong thẻ **Trial**. Để 0 nếu chưa tặng tin cho Trial. Credit cấp tay vẫn dùng được trên Free và Trial. Ví dụ, trần 50.000 credit đòi hỏi tối thiểu 10.000 credit khả dụng để mở lượt. Đây là mức bắt đầu, chi phí tin dài có thể cao hơn.
5. Mở **Nâng cao** nếu cần đổi trường giới hạn đầu ra, cách gửi mức suy nghĩ, yêu cầu số token hoặc gửi lại suy nghĩ. Chọn **Chạy thử** rồi xác nhận chi phí. Lượt thử dùng ngay thông số trên màn hình. Không ghi nội dung kiểm tra vào sổ.
6. Đọc kết quả, sửa chỗ chưa đạt và xác nhận các lưu ý. CMS chỉ mở duyệt mới khi nhận đủ các bước yêu cầu cho đích đang xem. Nếu luồng bị ngắt, xem **Nhật ký** trước khi cân nhắc chạy lại. Nhập lý do và chọn **Duyệt model**. Duyệt gắn với kết nối, tên thật, khả năng trò chuyện và cách gọi. Đổi cách gọi cần duyệt lại. Ghi cách đã kiểm chứng, bật Emotion, xem **So với bản đang chạy**, nhập lý do và chọn **Lưu nháp**. Nhập lý do công bố và xác nhận **Công bố bản…**. Muốn quay lại, mở **Lịch sử phiên bản**, chọn bản đã công bố, nhập lý do rồi **Khôi phục bản…**.

7. Trong **Kết nối → Dùng cho**, kiểm tra bản đã công bố và thay đổi trong nháp của cả media và Emotion. Mở app với tài khoản trong và ngoài nhóm, kiểm tra **Tác vụ → Tin nhắn Emotion** và ví trước khi mở rộng. Nếu cần dừng, tắt riêng Emotion rồi lưu và công bố. Thay đổi cấu hình trong CMS độc lập với việc deploy Worker.

### Kiểm tra trước phát hành

Dùng dữ liệu cục bộ riêng, cùng `DEV_STATE_DIR` và `DEV_PORT_OFFSET=700` cho API, CMS, DB và các lệnh dưới đây. Sau `pnpm db:migrate`, `pnpm db:seed` và khi hai Worker đang chạy, dùng Playwright với Chrome như các bài kiểm tra giao diện còn lại.

```sh
pnpm --filter @app-hub/cms test
node apps/cms/test/agent-model.cjs
node apps/cms/test/agent-access.cjs
```

Bài đầu dùng mô phỏng, tạo app tạm, thử quyền nhóm bằng hai tài khoản và đối chiếu khoản thu. Bài thứ hai dùng phản hồi mẫu cho danh sách của nhà cung cấp, kiểm tra sáu mục đích media, quyền và giới hạn. Không dùng khóa thật trong các bài này.

### Đọc kết quả thử

Dịch vụ yêu cầu đếm đến 60 và so thời điểm nhận phần đầu với lúc kết thúc. Bước **Dùng kết quả công cụ** dùng dự án mẫu, với chế độ tự chọn công cụ như Chat dự án. Model phải gọi đúng một lần `read_scene` với `{"name":"intro"}`. Máy chủ mới tạo tiêu đề ngẫu nhiên sau khi nhận lệnh hợp lệ và trả về theo đúng mã lệnh. Model phải chép lại tiêu đề và dừng. Bước **Hai công cụ** yêu cầu đọc thêm bố cục bằng `read_project` với `{"part":"outline"}`. Chỉ gọi một trong hai lệnh hợp lệ thì có lưu ý về việc gọi lần lượt. Lệnh trùng, sai tên hoặc sai đối số đều không đạt.

CMS và nhật ký phân biệt thiếu lệnh có cấu trúc, sai tên, sai số lượng, JSON hỏng, sai đối số và bỏ qua kết quả. Không lưu câu trả lời hay đối số. Nếu phần mở lệnh riêng mang đối tượng rỗng và các phần tiếp theo mới mang đối số thật, dịch vụ ghép các phần của cùng lệnh và ghi chú khi nhận ra trường hợp này ở bước đọc tiêu đề. Văn bản mô tả lệnh không được thực thi.

Khi bật xem ảnh, model phải nhận ra ảnh đỏ. Lần lặp lại đoạn dài cho biết có bao nhiêu token dùng lại và có giảm giá không. Nếu thiếu số liệu, phí được ước tính. Khi gửi mức suy nghĩ, mỗi mức có thêm một lần thử ngắn. Không nhận được câu trả lời hoặc không dùng được công cụ thì dừng các bước phụ thuộc.

Mỗi lượt thử có tối đa 10 yêu cầu, mỗi yêu cầu 2.048 token đầu ra và 60 giây, cả lượt 4 phút. Khi bật gửi mức suy nghĩ, các bước thông thường dùng mức thấp nhất đã chọn. Nếu model hết token trước khi trả lời, thử giảm mức suy nghĩ. Hộp xác nhận hiển thị số USD dự phòng do máy chủ tính từ 12.000 token đầu vào theo giá cao hơn giữa giá mới và giá dùng lại, cùng 20.480 token đầu ra. Lượt thử dùng ngân sách ngày, không trừ ví người dùng. Xem **Nhật ký** để tra ai đã thử và kết luận từng bước. Trên kết nối mô phỏng, nhập tên thật `fixture` để thử thành công. Thay bằng `wrong-key` (401), `no-balance` (402), `missing-model` (404), `seller-error` (503), `refuse-effort` (422 khi gửi mức suy nghĩ), `short-answer` (hết token), `refuse-limit` (từ chối max_tokens), `no-stream`, `ignore-tools`, `wrong-result`, `serial`, `blind`, `no-usage` hoặc `no-effort` để xem cách xử lý từng lỗi và cảnh báo.

Khi gặp lỗi 401, kiểm tra khóa trong **Kết nối**. Với 402 hoặc 403, kiểm tra số dư và quyền tại nhà cung cấp. Với 404, kiểm tra địa chỉ và tên model. Với 400 hoặc 422, làm theo gợi ý ngay dưới bước lỗi. Chỉ tên trường đã gửi được dùng để chọn gợi ý. CMS không nhận nội dung phản hồi lỗi của nhà cung cấp.

### Hoàn credit

Vào **Tác vụ → Tin nhắn Emotion**, lọc theo email, trạng thái, model, tính năng hoặc khoản thu ước tính. Mở **Chi tiết và hoàn credit** để xem thời gian, số token, mã lỗi và mã yêu cầu. Chờ quyết toán, nhập số credit không vượt phần còn thu, ghi lý do và xác nhận **Hoàn sau thu**. Kiểm tra số đã hoàn ngay trong danh sách. Credit về lô gốc theo hạn của lô. Hoàn không cấp lại tin nhắn Trial và không xóa chi phí nhà cung cấp.
