# Bán ngoài Polar và cấp credit

Mở **Emotion Studio → License và credit** trong CMS. Có thể tra cứu bất kỳ email đầy đủ nào bằng nút cấp, kể cả khi tài khoản nằm ngoài 200 license gần nhất. CMS hiển thị gói hiệu lực và license cấp tay riêng vì một người có thể đồng thời đang trả tiền qua Polar.

| Nhu cầu | Thao tác |
| --- | --- |
| Khách đã trả tiền qua chuyển khoản, đại lý hoặc kênh khác | Chọn **Ghi đơn ngoài Polar**. Nhập email, kênh, mã đơn duy nhất trong ứng dụng, số tiền đã thu theo VND hoặc USD. Chọn Pro, Dùng thử hoặc Chỉ cấp credit. Có thể cấp cả gói và credit trong một đơn. |
| Tặng hoặc bù credit | Chọn **Cấp credit**. Nhập số nguyên dương tối đa 10.000.000 và ghi lý do. Không thay đổi gói của khách. |
| Cấp mới, sửa hoặc gia hạn | Chọn **Cấp license** rồi tra email hoặc **Sửa / Gia hạn** ở dòng hiện có. Chọn gói và ngày hết hạn hoặc **Không thời hạn**. Nút cộng ngày tính từ ngày trên form nếu còn hạn, nếu không thì từ hôm nay. |
| Ngừng cấp Pro hoặc Dùng thử | Chọn **Thu hồi** ở dòng license hoặc trong form tra cứu. Chọn **Mở lại** để khôi phục và đặt hạn mới nếu cần. Thu hồi giữ nguyên credit cấp tay và thuê bao Polar. |
| Kiểm tra giao dịch | Mở **Lịch sử cấp và đơn chờ**, lọc theo email đầy đủ hoặc mã đơn, mở từng dòng xem nhân sự, số tiền, quyền lợi và thời điểm nhận. Có thể vào từ **Thanh toán → Lịch sử cấp**. |

## Khi xác nhận

- **Kiểm tra trước khi cấp** cho xem người nhận và toàn bộ quyền lợi. Chỉ sau **Xác nhận cấp** mới ghi đơn. Nếu mất phản hồi, bấm **Thử lại cùng mã** hoặc tra lịch sử trước khi tạo yêu cầu khác. Mã đơn đã hủy vẫn được lưu và không dùng lại.
- Với đơn bán tiếp cùng gói còn hiệu lực, hãy tăng hạn hoặc cộng thêm credit. Đơn bán không được rút ngắn thời hạn của gói đó. Nếu khách chỉ mua credit, chọn **Chỉ cấp credit**.
- Tài khoản đã xác minh nhận ngay. Khách chưa đăng nhập hoặc chưa xác minh được giữ đơn theo email. Khách xác minh đúng email và mở app hoặc trang hồ sơ để nhận. App đang mở có thể chọn **Settings → Plans & credits → Refresh**. Không tạo tài khoản hộ khách và không gửi thư tự động.
- Hạn license là ngày cố định theo giờ địa phương của người cấp, kể cả khi khách xác minh muộn. Đơn chờ không kéo dài ngày hết hạn. Mỗi email chỉ có một license chờ trong một ứng dụng. Có thể cấp thêm credit riêng.
- Khi nhập sai, chọn **Hủy đơn chờ** trước khi khách nhận. Không hủy được đơn đã nhận. Ghi và hủy đơn đều không chuyển tiền, hoàn tiền hoặc sửa thuê bao Polar. Số tiền trong đơn chỉ phục vụ đối chiếu nội bộ và không được cộng vào báo cáo doanh thu Polar.

## Credit dùng được

Pro cấp tay không tự gia hạn hoặc cấp credit hàng tháng. Nhập số credit riêng khi bán gói có kèm credit. Credit cấp tay được cộng một lần, không hết hạn theo license và dùng được trên Free, Dùng thử và Pro. Credit nạp thêm qua Polar vẫn cần Pro.

Khi còn lượt và credit dùng thử cho loại tác vụ đó, hệ thống dùng quà trước rồi lấy phần còn thiếu từ credit cấp tay. Khi hết lượt hoặc tắt dùng thử, chỉ dùng phần cấp tay. Giá và số dư có thể dùng cho từng yêu cầu nằm trong báo giá. Các giới hạn về nhóm người dùng, model, ngân sách và trạng thái dịch vụ vẫn áp dụng.

## Vận hành

- Nhân sự cần đăng nhập CMS qua Cloudflare Access. License riêng dùng quyền hiện có. Trong `AI_ADMIN_GRANTS`, cấp `view` để xem ví và lịch sử, `review` để cộng credit, ghi đơn hoặc hủy đơn chờ. Nhân sự bán hàng cần cả hai quyền cho đúng ứng dụng.
- Áp dụng migration `0010_manual_grants.sql` trước khi đưa API mới lên. Sau API mới đến CMS, trang hồ sơ và desktop. Desktop cũ có thể còn chặn tạo nội dung trên Free.
- API quản trị dùng `POST /api/apps/{app}/manual-grants` và các đường dẫn con `/lookup`, `/history`, `/{id}/cancel`. Mã yêu cầu cố định cho mỗi lần xác nhận. Mã đơn, kênh, số tiền và ghi chú nội bộ không đi vào sổ công khai.
- Khi có nhiều đơn chờ, mỗi lần truy cập API của app nhận tối đa 10 đơn theo thứ tự tạo. Hai thiết bị cùng truy cập không cộng hai lần. Nếu có xung đột với license phát sinh từ API cũ, đơn vẫn chờ để nhân sự kiểm tra.
