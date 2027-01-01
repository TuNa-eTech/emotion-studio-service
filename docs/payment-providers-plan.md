# Kế hoạch: nhiều cổng thanh toán, chuyển bán mới sang Dodo Payments

Trạng thái ngày 01/01/2027: bước 1 tới 5 đã xong và đã thử ở Dodo test mode. Bước 6 đã deploy, còn nối key live và mua thật; việc cần làm nằm ở [Trước khi mở bán](architecture.md#trước-khi-mở-bán).

## 1. Kết quả cần đạt

- CMS có mục **Cổng thanh toán**. Chủ app dán một API key của Dodo, bấm tạo sản phẩm và webhook, rồi chọn cổng dùng để bán mới. Không phải sửa code hay deploy để đổi cổng.
- Giá và số credit chỉ nhập một lần ở **Bảng giá**, dùng chung cho mọi cổng.
- Landing và app desktop tự lấy giá, tên cổng và trạng thái bán từ API.
- Khách đã mua ở cổng nào thì gia hạn, hoàn tiền, khiếu nại và quản lý thẻ ở cổng đó.

## 2. Các quy tắc cố định

1. **Cổng đang chọn chỉ quyết định lượt thanh toán mới.** Webhook, cron, đối soát, hoàn tiền và trang quản lý thuê bao luôn theo cổng ghi trên đơn hoặc thuê bao, kể cả khi cổng đó đã thôi bán.
2. **Một người chỉ có một gói Pro còn hiệu lực, tính trên mọi cổng.** Hiện `createCheckout` chỉ xét tổ chức Polar hiện tại nên phải mở rộng.
3. **Lượt thanh toán Pro còn mở ở cổng cũ** được hỏi lại đúng cổng cũ. Còn hạn thì mở lại trang cũ; cổng cũ xác nhận đã hết hạn hoặc thất bại thì mới tạo ở cổng mới. Không tự mở khóa khi cổng cũ không trả lời.
4. **Logic tiền chỉ có một bản.** Cấp credit, thu hồi, giữ credit khi khiếu nại, sổ ví vẫn nằm ở phần lõi hiện có. Module cổng chỉ gọi API của cổng và đổi dữ liệu về dạng chung.
5. **Chỉ cấp credit từ webhook đã xác minh chữ ký hoặc từ dữ liệu đọc lại qua API**, không bao giờ từ tham số trên URL quay về.
6. Production chỉ nhận key live, môi trường khác chỉ nhận key test. Khóa sai loại bị từ chối ngay lúc lưu.

## 3. CMS

Thêm tab **Cổng thanh toán** trong màn Thanh toán, mỗi cổng một thẻ.

| Trạng thái thẻ | Ý nghĩa |
| --- | --- |
| Chưa kết nối | Chưa có key |
| Thiếu bước | Có key nhưng danh sách kiểm tra chưa xanh hết |
| Sẵn sàng | Đủ điều kiện để chọn bán |
| Đang bán | Mọi lượt thanh toán mới đi qua cổng này |
| Phục vụ khách cũ | Không bán mới, vẫn còn đơn hoặc thuê bao cần theo dõi |

**Kết nối Dodo**

1. Dán API key. CMS gọi thử, hiện tài khoản và chế độ test/live. Key chỉ ghi vào, không đọc ra lại; CMS chỉ hiện dấu nhận dạng.
2. Bấm **Tạo webhook**. Máy chủ tạo endpoint `/v1/webhooks/dodo` và tự lấy khóa ký qua API, không phải chép tay.
3. Bấm **Tạo sản phẩm theo bảng giá**. Máy chủ tạo Pro theo tháng và gói nạp 1 USD với đúng các tùy chọn ở mục 5. Cũng có thể chọn sản phẩm đã có.
4. Danh sách kiểm tra: key, webhook (lần nhận gần nhất), sản phẩm khớp giá, trang quản lý thuê bao mở được.

**Đổi cổng bán**

- Nút **Dùng để bán** chỉ hoạt động khi thẻ ở trạng thái Sẵn sàng; nếu chưa, CMS nêu bước còn thiếu.
- Hộp xác nhận ghi rõ: số thuê bao đang ở cổng cũ, bao nhiêu lượt thanh toán còn mở, phí ước tính và phần còn lại sau phí ở cổng mới, landing và app sẽ đổi gì. Cần nhập lý do, ghi vào nhật ký.
- Quyền: `secrets` để nhập key, `publish` để đổi cổng, đúng các vai trò đang có.
- **Tạm dừng bán** vẫn là công tắc riêng, tách khỏi việc chọn cổng.

**Các màn khác**

- Bảng giá: một bộ giá chung, bên dưới là sản phẩm và phí ước tính theo từng cổng. Không phát hành được nếu cổng đang bán chưa có sản phẩm khớp giá mới.
- Đơn hàng, Thuê bao, Cần xem xét, Đối soát: thêm cột và bộ lọc Cổng; mỗi thẻ cổng có link tới trang quản trị.
- Báo cáo: doanh thu gộp, tách được theo cổng. Nhãn "Ngoài Polar" đổi thành "Ngoài hệ thống".

## 4. Máy chủ và dữ liệu

Mỗi cổng có một module trong `apps/api/src/services/billing/providers/` (`polar/`, `dodo/`), theo kiểu chung ở `types.ts`. `secrets.ts` giữ khóa đã mã hóa, `providers-admin.ts` phục vụ màn Cổng thanh toán. Phần lõi (`apply`, `pending`, `owed`, `offers`, `checkouts`, `reconcile`, `inbox`) không gọi SDK của cổng nào.

Migration chỉ thêm, không đổi tên cột `polar*` (bản API cũ vẫn chạy trong lúc migrate):

- Cột `provider` mặc định `'polar'` ở checkouts, events, orders, subscriptions. Kỳ, điều chỉnh và việc cần xem xét lấy cổng qua đơn.
- `billing_settings.activeProvider` mặc định `'polar'`.
- Bảng `billing_connections`: cổng, môi trường, mã tài khoản, key và khóa webhook đã mã hóa, lần kiểm tra gần nhất.
- Bảng `billing_offer_products`: sản phẩm và phí ước tính của từng cổng cho từng phiên bản giá. Sản phẩm Polar vẫn nằm trong bản giá.
- `organization_id` lưu `business_id` của Dodo. Khóa sổ cũ giữ `polar:…`, đơn mới dùng `dodo:…`. Các báo cáo đang ghép cứng `'polar:'` phải đọc theo cột `provider`.

Key Dodo mã hóa AES-GCM bằng `AI_MASTER_KEY`, theo cách kết nối AI đang làm, nhưng dùng ngữ cảnh mã hóa riêng để không hoán đổi được hai loại khóa. Polar tiếp tục dùng Worker secret như hiện nay.

Production và máy local đã bật `AI_MASTER_KEY`; còn staging chưa được tạo trên Cloudflare, nên phần thử Dodo chạy trên máy local.

API cho client:

- `GET /v1/apps/{app}/billing/plans` mới, công khai, cache 60 giây: giá, đang bán hay không, cổng đang bán và các cổng cũ đã có đơn.
- `billing/offers`, `checkouts`, `portal` trả thêm `provider` và tên hiển thị.
- Client mới gửi kèm danh sách cổng nó mở được. Client cũ không gửi, nên khi cổng bán không phải Polar thì máy chủ trả `enabled: false` cho client đó, thay vì tạo một lượt thanh toán không mở được.

## 5. Điểm riêng của Dodo phải xử lý

| Điểm | Cách làm |
| --- | --- |
| Không có mã khách ngoài | Ghép bằng `checkout_ref` trong metadata, lưu `customer_id` từ giao dịch đã xác minh |
| Kỳ được trả | Cấp credit theo `payment.succeeded` và `service_periods`, không theo `subscription.renewed` |
| Webhook không theo thứ tự, thuê bao/hoàn tiền/khiếu nại không có ngày sửa | Đọc lại tài nguyên qua API rồi mới áp dụng; thời gian sự kiện đã ký chỉ dùng để chống ghi lùi |
| `settlement_fee` có thể rỗng nhiều giờ hoặc nhiều ngày | Lưu là "chưa biết", cron đọc lại sau |
| Sản phẩm thuê bao có ngày kết thúc | Đặt `subscription_period` 20 năm, chu kỳ trả 1 tháng |
| Giá chưa gồm thuế như hiện nay | `tax_inclusive: false`, tắt giá theo sức mua, không giảm giá |
| Thu bằng tiền địa phương | Bản đầu cố định `billing_currency: USD`, tắt Adaptive Currency |
| Giới hạn giá trị mỗi lượt ở chế độ live | Hiện lỗi dễ hiểu và đặt mức nạp tối đa không vượt giới hạn của tài khoản |
| Số tiền khiếu nại là chuỗi | Đổi sang cent bằng hàm riêng có test |

## 6. Landing

- `pricing.astro`: lấy giá và trạng thái từ API lúc build, trình duyệt làm mới khi mở trang. Bỏ câu viết cứng "Pro isn't on sale yet."; có nút mua dẫn tới `/profile/`; tạm dừng thì báo tạm dừng.
- `billing.ts`, `payment.ts`: câu chữ theo tên cổng; danh sách tên miền được phép theo từng cổng, chỉ nhận HTTPS.
- `legal.ts`: bỏ giá chép tay, thêm bảng cổng (tên, điều khoản người mua, chính sách riêng tư).
- `privacy`, `terms`, `refunds`: liệt kê cổng đang bán và cổng còn phục vụ khách cũ, cập nhật ngày hiệu lực. Trang pháp lý là HTML tĩnh nên **đổi cổng thì phải build lại landing**; CMS nhắc việc này trong hộp xác nhận.

## 7. App desktop

Bản đã phát hành (tới 0.1.9) chỉ mở link `polar.sh`. Cần một bản mới: nhận tên miền của Dodo, dùng tên cổng do API trả về, gửi danh sách cổng hỗ trợ. Người dùng bản cũ thấy "Purchases are currently unavailable" trong app và vẫn mua được ở trang `/profile/`.

## 8. Thứ tự làm

| Bước | Nội dung | Xong khi |
| --- | --- | --- |
| 1 | Tách Polar thành module, migration thêm cột | Toàn bộ test thanh toán hiện có qua, hành vi không đổi |
| 2 | Module Dodo ở chế độ test | Mua Pro, gia hạn, nạp thêm, hoàn một phần, khiếu nại, mất webhook rồi đối soát đều cho đúng số credit |
| 3 | CMS: Cổng thanh toán, bảng giá theo cổng, bộ lọc | Nối Dodo test và đổi cổng chỉ bằng CMS; nhật ký có đủ |
| 4 | Landing | Mua thử từ `/profile/` bằng thẻ test; đổi giá trong CMS thì trang giá đổi theo |
| 5 | App desktop | Bản mới mở được cả hai cổng; bản cũ không tạo lượt thanh toán hỏng |
| 6 | Lên production: migrate, nối key live, mua thật một đơn nhỏ rồi hoàn, đổi cổng | Đơn, credit, phí và hoàn tiền khớp với trang quản trị Dodo |

Bước 1 tách thành PR riêng. Bước 2 tới 5 có thể phát hành dần vì Polar vẫn là cổng mặc định cho tới bước 6. Nếu có sự cố sau khi đổi: chọn **Tạm dừng bán**, hoặc chọn lại cổng cũ nếu cổng đó đã được duyệt; đơn đã thu vẫn được xử lý.

## 9. Việc chủ app cần làm với Dodo

Nên bắt đầu ngay, song song với bước 1.

1. Tạo tài khoản và hoàn tất xác minh danh tính, ngân hàng. Việt Nam có trong danh sách nước được hỗ trợ.
2. **Hỏi duyệt sản phẩm trước** qua compliance@dodopayments.com. Dodo xếp công cụ AI tạo ảnh, video, giọng nói vào nhóm phải xét duyệt và không bảo đảm được nhận. Mô tả credit là lượng sử dụng của sản phẩm, không phải ví tiền.
3. Website lúc xét duyệt phải có sản phẩm, giá, chu kỳ trả, điều khoản, riêng tư, hoàn tiền và liên hệ. Dodo không nhận sản phẩm "sắp ra mắt", nên trang giá hiện tại là rủi ro; cần làm xong phần trang giá của bước 4 trước khi gửi.
4. Xem giới hạn giá trị mỗi lượt ở Settings → Pricing. Mức nạp tối đa hiện là 1.000 USD.
5. Trong cài đặt trang khách hàng, chọn có cho hủy ngay hay chỉ hủy cuối kỳ. Mặc định Dodo bật cả hai.

## 10. Chưa kiểm chứng

- Tài khoản Dodo đã được duyệt hay chưa.
- Production đã có đơn hoặc thuê bao Polar nào chưa (ảnh hưởng nội dung trang pháp lý, không ảnh hưởng thiết kế).
- Nội dung sự kiện thật của Dodo: gia hạn có giữ metadata không, hoàn một phần ghi số tiền ra sao.
- Phụ phí thuê bao của Dodo. Trang giá công khai ghi 4% + 0,40 USD cho thẻ Mỹ, thẻ quốc tế thêm 1,5%; mỗi lần hoàn 1 USD, mỗi khiếu nại 30 USD.
