# Báo cáo AI

Mở **Báo cáo AI** trong ứng dụng cần kiểm tra. Quyền quản trị được kiểm tra theo mã ứng dụng trong `AI_ADMIN_GRANTS`. Mọi thao tác cần `view`. Xuất CSV và nhập chi phí cần thêm `review`, đặt hoặc tắt ngưỡng cần thêm `edit`. Các API chỉ nằm trên service binding Admin, dùng POST dưới `/api/apps/{app}/reports`. Xem kiểu yêu cầu và phản hồi ở `packages/contracts/src/reports.ts`.

## Tổng quan kinh doanh

Ba thẻ đầu là báo cáo quản trị hợp nhất. Dùng thời gian UTC, gồm cả ngày đầu và ngày cuối. Tất cả con số tiền trong API đều theo phần triệu USD, trừ số gốc ghi rõ đồng hoặc cent. Giao diện dùng dấu phẩy thập phân. Mở đúng ứng dụng, chọn kỳ, sau đó chọn biểu đồ hoặc thẻ cần tra.

- **Tổng quan kinh doanh** gộp số của người dùng, chi phí chạy thử nội bộ và tiền chưa gán chủ. Khi đối chiếu với bảng người dùng, cộng hai khoản ngoài bảng đúng một lần. Biểu đồ hiển thị các ngày phát sinh. Một người có thể thuộc nhiều gói trong kỳ.
- **Theo người dùng** mặc định đưa người lỗ nhiều nhất lên đầu, kết quả thiếu dữ liệu ở cuối. Tìm email hoặc mã, mở một dòng để xem ví hiện tại, lịch sử đơn, lô và chi tiết từng tác vụ, từng lần gọi chat. Có thể mở từ License và credit. Mỗi trang 25 dòng. Tổng và CSV tính toàn kỳ sau lọc. Chỉ hiển thị tài khoản có phát sinh, kể cả chỉ có đơn hoặc chi phí.
- **Nguồn thu và chi phí** cho biết số tiền gốc từng kênh, phân tích giá vốn theo gói, nguồn credit, dịch vụ, tài khoản dịch vụ, model và loại tác vụ. Chọn tên nhóm để lọc. Đối soát phí và tỷ giá tại cuối thẻ theo [hướng dẫn bán ngoài Polar](manual-sales.md).

### Đọc lãi và tiền thu

**Lãi đóng góp** bằng doanh thu của credit thực tiêu sau hoàn, trừ phí phân bổ và giá vốn AI. Tỷ suất bằng lãi đóng góp chia doanh thu phân bổ khi doanh thu dương. **Thu ròng** bằng tiền bán trong kỳ trừ hoàn và phí đơn. **Tiền còn lại sau giá vốn AI** bằng thu ròng trừ giá vốn AI phát sinh trong kỳ. Các số này chưa trừ chi phí vận hành chung. Bộ lọc kỹ thuật, gói hoặc nguồn credit chỉ cho biết phần sử dụng nên ẩn dòng tiền.

- Đơn Polar dùng ngày thu, quy tắc ghép chủ và hoàn như bên dưới. Đơn ngoài dùng ngày lập biên nhận, ghép đúng ứng dụng, người đã nhận và mã lô. Đơn chờ chưa gán cho user, đơn hủy bị loại. Gói có credit phân bổ toàn bộ tiền cho credit. License bán riêng chỉ tính vào tiền thu. Phí cùng nguyên tệ, tỷ giá chốt cho từng đơn VND. Quy đổi đến µUSD gần nhất trước khi phân bổ. Khi điều chỉnh phí hoặc vốn, số liệu kỳ gốc thay đổi.
- **Giá vốn Free** xét gói lúc mở tác vụ. **Chi phí tài trợ** chỉ gồm lô Trial và tặng hoặc bù có bằng chứng. Hai số có thể trùng nhau. Người có gói Free vẫn có thể mua credit ngoài Polar. Lô cũ không đủ bằng chứng ở nhóm chưa rõ nguồn.
- Ví dụ bán 1.000 credit giá 250.000 đồng, phí 5.000 đồng, tỷ giá 25.000 đồng/USD. Một tác vụ Free dùng 40 credit mua và 60 credit tặng, vốn 0,300 USD. Ghi một yêu cầu, vốn tài trợ 0,180 USD, vốn phần mua 0,120 USD, doanh thu phân bổ 0,400 USD, phí phân bổ 0,008 USD và lãi 0,092 USD. Thu ròng của cả đơn là 9,800 USD. Khi lọc nguồn, tiền và vốn chỉ tính phần thuộc nguồn đó. Số lượt theo nguồn không cộng chéo.
- Mỗi tin nhắn hoặc tác vụ media tính một yêu cầu. Lượt gọi tính theo bản ghi lần gọi chat và lần gửi media, loại thao tác chưa gửi, hỏi trạng thái, tải lại và bản gửi trùng. Token cache đã nằm trong token đầu vào. Giá vốn vẫn tính khi không thu credit. Khi chưa chốt, tạm chia dự phòng theo credit giữ và để trống lãi. Sau quyết toán chia giá vốn theo tỷ lệ thực tiêu. Lượt không thu có nhóm riêng.
- Chi phí chat dùng giá và số token được ghi nhận, có thể là ước tính. Lượt thử media mới lấy giá vốn nhà cung cấp báo về hoặc ước tính theo cấu hình công bố khớp duy nhất. Không có số đáng tin cậy thì báo thiếu. Không suy ra chi phí từ nhật ký thử media cũ. Không tạo lại yêu cầu có thể bị tính tiền để tìm giá.

### Phạm vi thống kê

Báo cáo sử dụng chỉ ghi nhận yêu cầu qua dịch vụ Emotion Studio, kể cả khi tài khoản Free được dùng miễn phí. Tác vụ chạy trên máy hoặc qua khóa API và agent cá nhân không gửi số liệu sử dụng về Emotion Studio. Nếu người dùng chủ động chọn dịch vụ Emotion Studio cho một tác vụ, chỉ tác vụ đó được tính vào báo cáo.

### Giao diện lập trình và kiểm thử

- Cài migration `0011` và `0012` trước API, sau đó CMS. Báo cáo dùng lịch sử ví hiện có và chạy độc lập với phiên bản desktop. Hai báo cáo cũ **Lãi theo lượt** và **Đơn thanh toán** giữ quy tắc Polar riêng.
- POST dưới `/api/apps/{app}/reports` với `overview`, `users`, `users/detail` (cần `userId`) và `users/export`. Hợp đồng ở `packages/contracts/src/insights.ts`.
- Chạy `pnpm --filter @app-hub/api exec vitest run test/insights.test.ts test/manual-sales.test.ts test/model-mapping.test.ts`. Để thử các thẻ mới, dùng D1 riêng theo quy trình bên dưới. Thêm `import { insightFixture } from "./apps/api/test/fixtures/insights.ts"` và nối `...insightFixture()` sau `...reviewTraceFixture` trong mảng câu lệnh, rồi chạy `node apps/cms/test/insights.cjs` cùng biến môi trường. Bộ mẫu có 206 user. Chạy kịch bản cũ trên D1 riêng không thêm bộ mẫu này.

## Đọc báo cáo Polar và lãi theo lượt

- `query` nhận ngày đầu và ngày cuối theo UTC, gồm cả hai ngày. Trang bắt đầu từ 1, mỗi trang 25 tác vụ và 25 đơn. Tổng và `export` tính toàn kỳ. Bộ lọc mã người dùng áp dụng cả ba báo cáo. Các bộ lọc tác vụ chỉ áp dụng cho lãi theo lượt. Khi chọn nguồn credit, tính trọn tác vụ có lô nguồn đó. Không cộng các nhóm nguồn chồng lấn.
- Tác vụ thuộc kỳ tạo, lấy model và dịch vụ thực chạy. Chỉ xét tác vụ có bản chụp cấu hình quản lý của Emotion. Mở từng dòng để xem mã ngoài, đơn vị, dự toán, ước tính, số xác nhận, lịch sử đối soát và từng lô. Tham số tìm kiếm `filter` là JSON mã hóa URL. Để mở một tác vụ, truyền `{jobId,from:"1970-01-01",to:"9999-12-31"}`.
- Tiền bán USD thuộc kỳ ghi nhận thanh toán. Trừ hoàn và tranh chấp theo đơn gốc, tính khoản hoàn liên quan tranh chấp một lần. Phí gốc giữ nguyên khi hoàn. Phí chưa về được ước tính theo phiên bản gói, dùng thông số mặc định của dịch vụ bán nếu không có gói. Thiếu phí tranh chấp sẽ để trống lãi. Phí và giá vốn thực bằng 0 được giữ nguyên.
- Đơn đã thu thuộc ứng dụng nhưng đang chờ xử lý, đang rà soát hoặc có xung đột danh tính còn mở vẫn nằm trong tổng thu. `cash.unattributed` là phần tiền của các đơn này sau hoàn, trước phí, đã nằm trong `cash.net`. Chi tiết trả về `userId: null`, CSV để trống người mua. Không ghép lô, không tính vào báo cáo riêng của người dùng, lần mua đầu, nạp hay gia hạn. Chỉ gán chủ khi đơn đã qua kiểm tra và được cấp (`granted`) hoặc hoàn hết trước khi cấp (`not_granted`), không còn xung đột danh tính đang mở. Đơn chưa biết ứng dụng vẫn chỉ đối soát ở cấp tổ chức.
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

## Nhu cầu Pro sau kỳ đầu

Chọn nhóm bằng ngày bắt đầu và kết thúc, tính cả hai ngày theo UTC. Ngày quan sát (`observeThrough`) mặc định bằng ngày kết thúc và có thể muộn hơn để đợi đối soát. Mốc loại trừ là 00:00 UTC hôm sau, tối đa đến mili giây hiện tại. So sánh các nhóm với cùng ngày chốt. Tỷ lệ trả về tử, mẫu và thương, mẫu bằng 0 cho kết quả `null`. Thay ngày chốt chỉ thay phần hành trình và hiệu quả, không dời khoảng chọn nhóm hoặc thay số tiền và các số đếm cũ.

Các chỉ số này lọc theo ứng dụng và người dùng, độc lập với bộ lọc kỹ thuật của bảng lãi. Xét đúng môi trường và tổ chức Polar cấu hình cho ứng dụng. Chỉ tính đơn USD đã thu, có người dùng và `netCents > 0` trước hoàn. Hoàn sau đó không xóa sự kiện mua. Mốc thu dùng `paidAt` ghi tại hệ thống. Kỳ trả phí cần đơn Pro gắn đúng đăng ký, đã cấp và có bản ghi kỳ trước khi chốt. Quyền sử dụng bắt đầu tại mốc muộn nhất giữa đầu kỳ, thu tiền và cấp quyền, dừng trước cuối kỳ hoặc thời điểm chấm dứt sớm. Sandbox luôn được ghi là dữ liệu thử.

- **Mua Pro** lấy mỗi tài khoản có lần mở thanh toán Pro đầu tiên trong khoảng chọn, có mã Checkout từ Polar. Tử số cần đơn Pro đã thu đầu tiên thuộc loại khởi tạo đăng ký từ lúc mở đến trước khi chốt. Xét toàn bộ lịch sử khi tìm lần đầu, kể cả khi thử lại. Checkout không có trường tiền tệ riêng, mẫu số là lượt bắt đầu theo tài khoản, chỉ đơn USD được tính vào tử số.
- **Kích hoạt** lấy người có đơn khởi tạo Pro đầu tiên đã thu trong khoảng chọn, kỳ đầu đã đến ngày kết thúc theo lịch khi chốt. Tử số cần ít nhất một tác vụ Pro trả tiền được tạo và thành công trong thời gian có quyền của kỳ đầu. Tách khách chưa đủ thời gian và khách thiếu bản ghi kỳ hoặc bằng chứng cấp quyền.
- **Nạp sau khi thiếu** lấy mỗi người có ý định bị từ chối do thiếu credit trong khoảng chọn khi đang có quyền trả phí. Sổ ý định đã khử trùng theo tài khoản và mã yêu cầu, không có lượt xem giá. Sổ không cho biết kênh thao tác. Tử số cần đơn nạp đã thu trong lúc có quyền trả phí, sau lần thiếu đầu tiên trong khoảng chọn đến trước khi chốt. Số người nạp trong kỳ hiển thị riêng, không yêu cầu từng thiếu.
- **Gia hạn** lấy kỳ trả phí có ngày cuối theo lịch trong khoảng chọn đã đến hạn trước khi chốt. Ưu tiên đơn chu kỳ đã thu và cấp cho cùng đăng ký, kỳ mới bắt đầu đúng lúc kỳ cũ kết thúc. Nếu chưa có, cần trạng thái đăng ký đúng kỳ được cập nhật hoặc kiểm tra từ lúc đến hạn đến trước khi chốt. Tách lỗi `past_due` hoặc `unpaid` và cờ hủy cuối kỳ. Không suy đoán ai hủy. Mẫu số gồm ba nhóm có bằng chứng trên. Các kỳ khác còn chờ, không tự đặt thời hạn coi như thất bại.

Hiệu quả chỉ xét tác vụ Emotion có bản chụp cấu hình, tạo trong khoảng chọn trước khi chốt. Tách mô phỏng, Trial và cấp tay. Nhóm Pro cần quyền trả phí khi tạo, cấu hình Pro, nhà cung cấp thật được hỗ trợ và mọi lô đều khớp đơn đã thu và cấp. Nguồn lẫn hoặc thiếu bằng chứng vào nhóm chưa rõ. Thành công chia cho số đã thành công hoặc thất bại có mốc kết thúc hợp lệ trước khi chốt. P50 và P95 lấy thời gian từ tạo đến thành công ở hạng làm tròn lên của 50% và 95% số mẫu, thiếu mẫu trả về `null`. Hoàn credit tính một lần cho mỗi tác vụ thất bại có trả lại phần giữ hoặc tác vụ có bút toán điều chỉnh dương trước khi chốt, trên số đã kết thúc có giữ credit và đã ghi số thu. Không tính tiền Polar hoàn hoặc phần giữ thừa khi thành công.

Với thuê bao, `checkedAt` chỉ phục vụ lịch thử lại. Để kết luận hủy hay lỗi thanh toán, `updatedAt` phải nằm từ lúc đến hạn đến trước khi chốt. Mốc này ghi lúc áp dụng trạng thái hoặc xác nhận lại cùng phiên bản khớp thuê bao, chủ, phiên mua, sản phẩm, trạng thái và kỳ. Nếu API lỗi hoặc phản hồi không khớp thì vẫn chuyển lượt hỏi cho thuê bao khác và giữ nguyên bằng chứng. Bản cũ từng tự động thay `updatedAt` khi ghi lịch hỏi. Không thể suy ra kết quả từng lần hỏi cũ chỉ từ hai mốc đó, cần xác nhận lại trước khi dùng dữ liệu lịch sử từ bản cũ.

Đây là phép đọc trên dữ liệu hiện có. Trạng thái chờ kiểm tra là hiện tại. Khi trạng thái đăng ký bị ghi đè sau mốc chốt, kỳ cũ có thể thiếu bằng chứng và chuyển sang chờ. Dữ liệu đồng bộ trễ có thể thay kết quả khi chạy lại. Xem bảng lãi theo model để kiểm tra độ bao phủ giá vốn.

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

## Tin nhắn Emotion

Doanh thu, phí và credit phân bổ theo lô của tin nhắn mở trong kỳ, trừ phần hoàn sau thu. Số tin, người dùng và trung vị số lần gọi tính theo tin mở trong kỳ, kể cả tin chưa gọi. Chi phí và tỷ lệ lỗi tính theo lần gọi bắt đầu trong kỳ UTC, kể cả lần không thu credit. Vì vậy một tin mở cuối tháng có thể phát sinh chi phí trong tháng sau. Tỷ lệ thu theo ước tính lấy số lần gọi có tính phí bằng ước lượng chia cho số lần gọi tính phí.

Lượt thử của quản trị viên tính theo ngày bắt đầu thử, có số lượt và chi phí riêng. Khi thiếu số token ở bất kỳ bước nào, vốn của lượt thử được xếp vào phần ước tính. Lọc theo người, lô hoặc mã tin loại các lượt thử. Tổng vốn AI và cảnh báo cộng cả tin nhắn lẫn lượt thử. Dự phòng đang chạy được tách riêng. Thống kê số lượng, kết quả, thời gian, nhóm so sánh và bảng tác vụ media chỉ gồm ảnh, video và âm thanh. CSV có thêm dòng tổng Emotion.

Đối chiếu trên toàn bộ lịch sử ví có tin nhắn của ứng dụng hoặc người được lọc. So tổng giữ các lô với tất cả việc đang mở, so tiền giữ hoặc thực thu từng tin với các dòng giữ, quyết toán và hoàn trong sổ. Tổng chi phí trên tin phải bằng tổng chi phí mọi lần gọi của tin. Nếu lệch, kiểm tra chi tiết từng lần gọi và sổ ví trước khi điều chỉnh.
