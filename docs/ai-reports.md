# Báo cáo AI

Mở **Báo cáo AI** trong ứng dụng cần kiểm tra. Quyền quản trị được kiểm tra theo mã ứng dụng trong `AI_ADMIN_GRANTS`. Mọi thao tác cần `view`. Xuất CSV và nhập chi phí cần thêm `review`, đặt hoặc tắt ngưỡng cần thêm `edit`. Các API chỉ nằm trên service binding Admin, dùng POST dưới `/api/apps/{app}/reports`. Xem kiểu yêu cầu và phản hồi ở `packages/contracts/src/reports.ts`.

## Đọc số

- `query` nhận ngày đầu và ngày cuối theo UTC, gồm cả hai ngày. Trang bắt đầu từ 1, mỗi trang 25 tác vụ và 25 đơn. Tổng và `export` tính toàn kỳ. Bộ lọc mã người dùng áp dụng cả ba báo cáo. Các bộ lọc tác vụ chỉ áp dụng cho lãi theo lượt. Khi chọn nguồn credit, tính trọn tác vụ có lô nguồn đó. Không cộng các nhóm nguồn chồng lấn.
- Tác vụ thuộc kỳ tạo, lấy model và dịch vụ thực chạy. Chỉ xét tác vụ có bản chụp cấu hình quản lý của Emotion. Mở từng dòng để xem mã ngoài, đơn vị, dự toán, ước tính, số xác nhận, lịch sử đối soát và từng lô. Tham số tìm kiếm `filter` là JSON mã hóa URL. Để mở một tác vụ, truyền `{jobId,from:"1970-01-01",to:"9999-12-31"}`.
- Tiền bán USD thuộc kỳ ghi nhận thanh toán. Trừ hoàn và tranh chấp theo đơn gốc, tính khoản hoàn liên quan tranh chấp một lần. Phí gốc giữ nguyên khi hoàn. Phí chưa về được ước tính theo phiên bản gói, dùng thông số mặc định của dịch vụ bán nếu không có gói. Thiếu phí tranh chấp sẽ để trống lãi. Phí và giá vốn thực bằng 0 được giữ nguyên.
- Mỗi lô dùng giá trị sau hoàn và phí mới nhất. Phần tác vụ là hiệu hai mốc giá trị tích lũy trước và sau thu, theo thứ tự thời gian rồi mã tác vụ, chia nguyên bằng BigInt đến một phần triệu USD. Điều chỉnh sau thu làm giảm credit phân bổ, giá vốn giữ nguyên. Phần chưa dùng và hết hạn của các đơn bán trong kỳ tính đến cuối kỳ theo sổ hiện tại, gồm các điều chỉnh về muộn. Lãi đóng góp chưa trừ chi phí chung.
- Tài khoản Trial tính từ kỳ cấp lô. Pro cấp tay theo ngày tạo bản ghi license Pro hiện có, không suy ra lịch sử thay đổi license. Đơn đầu và lần thành công đầu xét toàn lịch sử. Nhu cầu thiếu credit dựa vào sổ từ chối đã chống trùng theo tài khoản và mã yêu cầu.

## Phân bổ khi hoàn tiền

Doanh thu ròng của đơn bằng giá bán trừ tiền hoàn và phần tranh chấp đã mất, loại trùng khoản hoàn liên quan. Chia doanh thu này cho lượng credit ban đầu trừ lượng **đã thu hồi thực tế** trên lô. Số cần thu hồi nhưng đã tiêu hoặc đang giữ vẫn nằm trong mẫu số. Khi thu hồi thêm, báo cáo tính lại kỳ gốc. Điều này không tạo bút toán ví.

Ví dụ đơn 5 USD cấp 1.000.000 credit, hoàn 2 USD và thu hồi 400.000 credit. Với 200.000 credit đã tiêu, tác vụ nhận 1 USD trên 3 USD ròng. Còn 400.000 credit mang giá trị 2 USD. Phí 0,83 USD vẫn chia theo 1.000.000 credit gốc, gồm 0,166 USD đã dùng, 0,332 USD chưa dùng và 0,332 USD còn tại đơn do thu hồi.

- Trên từng đơn, giá trị đã dùng, hết hạn, chưa dùng và còn tại đơn cộng lại bằng doanh thu ròng. Các phần được tính lần lượt trên trục credit tích lũy để không mất phần lẻ. Khi chưa ghép được lô hoặc mẫu số bằng 0, toàn bộ giá trị ròng còn tại đơn.
- Phí dùng mẫu số gốc kể cả khi hoàn hết tiền. Phí còn tại đơn bằng tổng phí trừ phí đã dùng, hết hạn và chưa dùng. Không quy phần này cho model hoặc dịch vụ. Nếu không ghép được lô, toàn bộ phí đã biết ở lại đơn. Phí chưa biết để trống.
- Lô trả tiền không tìm thấy đơn phù hợp có doanh thu chưa xác định. Trial và lô cấp tay có doanh thu bằng 0. Khi thiếu giá trị lô, thiếu phí, thiếu vốn hoặc còn dự toán, lãi nhóm để trống và chỉ cộng các phần đã biết. Một tác vụ có nhiều lô chỉ tính một lượt và một khoản vốn.

## So sánh theo nhóm

`totals` và `groups` dùng toàn kỳ sau lọc. `pageTotals` chỉ tính các tác vụ trang hiện tại. Chọn người dùng, model hoặc dịch vụ để so sánh rồi chọn tên nhóm để lọc. CSV chứa tác vụ, đơn và nhóm toàn kỳ. Không cộng chéo các chiều nhóm.

Số lượt thành công, lỗi và chờ kiểm tra theo trạng thái hiện tại của tác vụ tạo trong kỳ. Đang giữ là lượng giữ của tác vụ chưa quyết toán. Đã trả gồm chênh lệch giữ trừ thu ban đầu của tác vụ đã quyết toán cộng credit điều chỉnh sau thu. Độ phủ là số lượt gửi có chi phí xác nhận chia cho số lượt đã gửi. Lượt chưa gửi vẫn xuất hiện trong thống kê tác vụ nhưng không làm thay đổi độ phủ. Chi phí 0 của lượt đã gửi có xác nhận vẫn được tính.

## Đối soát và cảnh báo

Dán bảng không tiêu đề, tối đa 50 dòng, mỗi dòng sáu cột phân cách bằng tab theo thứ tự dịch vụ, mã tài khoản dịch vụ, mã ngoài, mã tác vụ, USD và mã chứng từ. Nhập tối đa sáu chữ số sau dấu thập phân. Chỉ dùng chứng từ đã kiểm tra, không dán khóa hay nội dung yêu cầu. Xem trước để tách dòng không khớp. Cặp mã chứng từ và tác vụ là duy nhất trong ứng dụng. Chứng từ sửa đổi cần mã phiên bản mới. Khi xác nhận, máy chủ kiểm tra lại bằng chứng, ghi điều chỉnh và giá vốn trong một giao dịch. Không sửa ví.

Cron đánh giá lại ngưỡng theo kỳ gốc. Cảnh báo mềm bao gồm dự toán đang chạy, khi đóng thay bằng chi phí xác nhận hoặc ước tính. Thiếu cả hai sinh cảnh báo riêng. Quy tắc hoạt động từ lúc lưu và đánh giá cả lịch sử. Các adapter hiện tại chưa có API đọc lại hóa đơn theo mã đáng tin cậy. Không gọi lại thao tác tạo để tìm giá vốn. Trần chặn riêng của dịch vụ vẫn áp dụng.

## Kiểm thử

Chạy `pnpm --filter @app-hub/api exec vitest run test/reports`. Để kiểm tra trình duyệt, dùng D1 local riêng trống và dừng server trước khi tạo bộ số thử. Từ thư mục gốc chạy các lệnh sau rồi chạy API và CMS với cùng hai biến môi trường.

```sh
export DEV_PORT_OFFSET=600 DEV_STATE_DIR="$(mktemp -d /tmp/p8.XXXXXXXX)"
pnpm db:migrate
node --input-type=module <<'JS'
import { reportFixture, reviewTraceFixture } from "./apps/api/test/fixtures/report.ts"
import { environmentFor } from "./config/environments.ts"
import { globSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
const files = globSync(process.env.DEV_STATE_DIR + "/v3/d1/*/*.sqlite").filter(p => !p.endsWith("metadata.sqlite"))
if (files.length !== 1) throw Error("Kiểm tra D1 local")
const db = new DatabaseSync(files[0])
const { environment, organizationId } = environmentFor("development").polar
for (const statement of [...reportFixture(environment, organizationId), ...reviewTraceFixture]) db.exec(statement)
db.close()
JS
```

Chạy `node apps/cms/test/reports.cjs` với Chrome, Playwright trong NODE_PATH và CMS_SHOTS trỏ đến thư mục ảnh ngoài Git. Kịch bản ghi ba điều chỉnh nên cần bộ số mới mỗi lần. Các trạng thái tải chậm, lỗi và thiếu quyền được mô phỏng ở lớp mạng. Các thao tác còn lại gọi Worker local.
