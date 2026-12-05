# BÁO CÁO KẾT QUẢ KIỂM THỬ PHẦN MỀM GIAO HÀNG & SỔ THU KẾ TOÁN

- **Hệ thống kiểm thử:** Phần mềm Giao Hàng & Đối Soát Tikovia
- **Đường dẫn vận hành chính thức:** https://delivery.bonix.site
- **Người thực hiện kiểm thử:** Mẫn
- **Ngày hoàn thành kiểm thử:** 05/12/2026
- **Trạng thái đánh giá:** **ĐẠT YÊU CẦU — SẴN SÀNG TRIỂN KHAI CHO NHÂN VIÊN SỬ DỤNG**

---

## 1. Kết luận tổng quan sau khi kiểm thử

Em đã thực hiện rà soát toàn diện, giả lập đầy đủ các tình huống vận hành thực tế hàng ngày giữa **Quản lý điều phối – Tài xế giao hàng – Kế toán thu ngân** (tổng cộng **152 kịch bản kiểm thử chuyên sâu** trên cả máy tính và điện thoại Android / iPhone).

> [!IMPORTANT]
> **Kết luận nghiệm thu:**
> Hiện tại cả **luồng giao nhận của Tài xế**, **luồng điều phối của Quản lý** và đặc biệt là **luồng Sổ thu – Chốt ca – Tồn quỹ của Kế toán** đều đã hoạt động ổn định, tính toán khớp số liệu 100%, phân quyền chặt chẽ và sẵn sàng đưa vào vận hành chính thức.

---

## 2. Các điểm bất cập đã phát hiện khi test kỹ & Đã xử lý triệt để

Trong quá trình test kỹ theo thói quen thao tác thực tế của nhân viên, em đã phát hiện và khắc phục dứt điểm **6 vấn đề quan trọng** có thể gây lệch tiền hoặc rối vận hành:

| STT | Vấn đề phát hiện khi kiểm thử | Đã khắc phục & Cơ chế hiện tại |
|:---:|---|---|
| **1** | **Lẫn lộn tiền Chuyển khoản / Quét QR vào tiền mặt:** Trước đây khi khách chuyển khoản về công ty, hệ thống vẫn cộng khoản đó vào tiền mặt bắt tài xế nộp và cộng nhầm vào két tiền mặt của Kế toán. | **Đã tách riêng hoàn toàn:** Tiền khách trả bằng **Chuyển khoản / Mã QR** được tách sang dòng riêng để Kế toán đối chiếu sao kê ngân hàng. Tài xế chỉ phải nộp đúng phần **Tiền mặt thực cầm** (sau khi trừ phí xăng/gửi xe đã ứng). |
| **2** | **Sổ quỹ Kế toán cộng sớm khi chưa cầm tiền mặt:** Trước đây tài xế vừa bấm gửi báo cáo trên điện thoại (chưa về tới văn phòng nộp tiền) là sổ quỹ đã tự cộng tiền. | **Chỉ cộng khi Kế toán thực nhận:** Báo cáo tài xế mới gửi sẽ nằm ở ô **Chờ thu** (màu cam). Chỉ khi Kế toán đếm đủ tiền mặt và bấm **Xác nhận đã nhận**, tiền mới được cộng vào **Tồn quỹ tiền mặt**. |
| **3** | **Lệch tồn quỹ đầu ngày khi nghỉ Chủ nhật / quên chốt sổ:** Nếu hôm trước nghỉ lễ hoặc Kế toán quên bấm lưu chốt sổ, hôm sau số dư đầu kỳ bị hụt mất thu/chi của ngày đó. | **Tự động nối sổ liên tục:** Hệ thống tự lấy tồn cuối của lần chốt sổ gần nhất cộng bù toàn bộ thu/chi phát sinh ở các ngày giữa, đảm bảo tiền trong két luôn khớp liên tục. |
| **4** | **Tranh chấp đơn mới & Nộp trùng báo cáo ca:** Hai tài xế cùng bấm nhận 1 đơn trên kho mới, hoặc mạng yếu tài xế bấm nút *Gửi báo cáo nộp ca* 2 lần liên tiếp làm cộng tiền 2 lần. | **Khóa chống trùng tự động:** Đơn ai bấm trước người đó nhận (người sau hiện thông báo tên người đã nhận). Đơn đã gửi nộp ca bị khóa ngay lập tức, bấm gửi lại sẽ tự chặn không cho cộng trùng. |
| **5** | **Đơn tạo hôm trước nhưng giao hôm sau bị tính sai ngày:** Đơn lên chiều hôm qua nhưng sáng nay mới giao xong bị rơi vào doanh thu hôm qua, lệch với tiền thu hôm nay. | **Ghi nhận đúng ngày thu tiền thực tế:** Đơn giao thành công ngày nào thì doanh thu tính vào ngày đó; đồng thời các đơn tồn chưa giao từ hôm trước luôn được giữ lại trên màn hình hôm nay để không sót đơn. |
| **6** | **Bảo mật & Cách ly đơn hàng giữa các nhân viên:** Tài xế có thể nhìn thấy đơn của người khác hoặc tài khoản nhân viên nghỉ việc chưa bị ngắt phiên ngay. | **Phân quyền kín kẽ:** Tài xế nào chỉ thấy đơn của mình và đơn chưa gán trên kho chung. Khi Quản lý bấm **Khóa tài khoản**, điện thoại nhân viên đó tự động đăng xuất ngay lập tức. |
| **7** | **Đặc thù hóa đơn thực tế từ KiotViet đổ sang:** Thu ngân KiotViet thường để địa chỉ mặc định *"Tại cửa hàng"* (tọa độ mặc định nhảy vào TP.HCM) và ghi địa chỉ + SĐT thật của quán ngay trong dòng *Tên khách hàng* (VD: *"121 Ngô Gia Tự, Hải Châu 0834590979"*). | **Tự động đồng bộ & Nhận diện thông minh:** Máy chủ tự kéo hóa đơn KiotViet mới mỗi 20 giây; tự bóc tách SĐT trong tên khách để bật nút **Gọi khách**; nút **Chỉ đường Google Maps** tự lọc địa chỉ tại Đà Nẵng thay vì chỉ nhầm vào TP.HCM; thêm nút một chạm **0đ (Công nợ / Đã TT)** cho các mối sỉ ký sổ. |

---

## 3. Kết quả kiểm thử chi tiết theo từng bộ phận

### 3.1. Kiểm thử luồng Quản lý / Điều phối
| Hạng mục kiểm thử | Tình huống test thực tế | Kết quả |
|---|---|:---:|
| Lên đơn lẻ & Tạo tuyến nhiều đơn | Nhập nhiều đơn vào hàng chờ theo *Tuyến 1, Tuyến Sáng...*, tự gợi ý khách hàng cũ trong danh bạ, bắt buộc đính kèm ảnh đơn hàng. | **Đạt** |
| Phân công & Đổi tài xế nhanh | Gán thẳng cho tài xế, để trống trên kho đơn mới, hoặc chuyển đơn sang tài xế khác khi đang chờ giao. | **Đạt** |
| Chỉnh sửa đơn hàng & Cảnh báo | Sửa giá trị đơn, thực thu COD, hình thức thanh toán; hiện cảnh báo rõ nếu sửa vào đơn tài xế đã nộp ca cho Kế toán. | **Đạt** |
| Theo dõi Bản đồ Live & Xuất Excel | Hiển thị đúng vị trí điểm giao theo màu trạng thái, vị trí tài xế đang chạy và xuất file Excel tiếng Việt đầy đủ cột. | **Đạt** |
| Quản lý tài khoản nhân sự | Tạo mới Tài xế / Kế toán / Quản lý, đổi mật khẩu, khóa và mở khóa tài khoản nhân viên tức thì. | **Đạt** |

### 3.2. Kiểm thử luồng Tài xế giao hàng (trên điện thoại Android & iPhone)
| Hạng mục kiểm thử | Tình huống test thực tế | Kết quả |
|---|---|:---:|
| Nhận đơn trên kho chung | Tài xế A bấm nhận đơn → đơn chuyển về nhiệm vụ của A và biến mất ngay trên máy Tài xế B. | **Đạt** |
| Giao hàng & Đóng dấu ảnh POD | Bắt đầu giao (giữ sáng màn hình, mở chỉ đường Google Maps) → Xác nhận đã đến → Chụp ảnh hàng hóa tự in ngày giờ, tọa độ & địa chỉ lên ảnh. | **Đạt** |
| Thu đủ / Thu thiếu (khách nợ lại) | Đơn `1,000,000đ` khách trả `800,000đ`: máy tài xế cảnh báo *Thu thiếu 200,000đ* trước khi chốt; bảng Kế toán & Quản lý tự gắn nhãn đỏ **`Thiếu 200,000đ`**. | **Đạt** |
| Báo sự cố ngoài hiện trường | Khách không nghe máy / hẹn ca chiều → bấm *Hẹn giao lại* (đơn giữ lại kèm nhãn cam); khách hủy → bấm *Báo hủy đơn* (tự loại khỏi tiền phải thu). | **Đạt** |
| Kê khai phí dọc đường & Nộp ca | Nhập phí gửi xe/đổ xăng (bắt buộc kèm ảnh biên lai), chụp ảnh nộp tiền theo tuyến; nộp nhiều ca trong ngày (ca sáng + ca chiều) tách biệt rõ ràng. | **Đạt** |

### 3.3. Kiểm thử luồng Sổ thu & Tồn quỹ Kế toán (Trọng tâm)

Em đã chạy đối chiếu trực tiếp bộ số liệu hỗn hợp gồm nhiều tài xế, nhiều ca, vừa có tiền mặt, vừa có chuyển khoản/QR, thu thiếu và chi phí phát sinh:

- **Đối chiếu Ví tiền Tài xế → Màn hình Chốt ca Kế toán:**
  - Tài xế hoàn tất 3 đơn với tổng thực thu **`1,300,000đ`** (gồm `850,000đ` Tiền mặt + `450,000đ` Mã QR) và kê khai phí gửi xe **`30,000đ`**.
  - App tài xế và màn hình Kế toán hiển thị khớp tuyệt đối:
    - Tổng thu hộ: **`1,300,000đ`**
    - CK / QR (đã vào tài khoản công ty): **`450,000đ`** *(tách riêng để đối chiếu ngân hàng)*
    - Tiền mặt tài xế giữ: **`850,000đ`** − Phí ứng **`30,000đ`** = **Tiền mặt phải nộp: `820,000đ`**.
- **Đối chiếu trường hợp nộp nhiều đợt trong ngày:**
  - Ca sáng Kế toán đã xác nhận thu `1,250,000đ`; chiều tài xế nộp tiếp đợt mới `1,020,000đ` → Hệ thống tách rõ khung màu cam **`Cần thu thêm đợt này: 1,020,000đ`** *(Đã thu trước đó: 1,250,000đ)* để Kế toán không bao giờ thu nhầm hoặc thu thiếu.
- **Đối chiếu trường hợp phí ứng lớn hơn tiền mặt (tuyến toàn đơn chuyển khoản):**
  - Đơn `500,000đ` khách chuyển khoản toàn bộ (`Tiền mặt = 0đ`), tài xế ứng phí bến bãi `30,000đ` → Hệ thống hiện rõ **`Công ty hoàn cho tài xế: 30,000đ`** và tự giảm quỹ tiền mặt tương ứng `30,000đ`.
- **Đối chiếu Cân đối dòng tiền & Chốt sổ tồn quỹ cuối ngày:**
  - Tồn quỹ kỳ trước: **`1,000,000đ`**
  - Cộng thu tiền mặt nộp ca (đã xác nhận): **`+2,270,000đ`**
  - Trừ tổng khoản chi trong ngày (xăng xe, cầu đường): **`-175,000đ`**
  - **Tồn quỹ tiền mặt hiện tại:** **`3,095,000đ`** *(khớp chính xác 100%, các báo cáo chưa xác nhận và tiền CK/QR được hiển thị ở 2 ô ghi chú riêng bên dưới, không làm nhiễu số tiền mặt trong két)*.

---

## 4. Đề xuất các bước triển khai tiếp theo cho nhân viên

Để đưa hệ thống vào vận hành trơn tru ngay trong tuần này, em đề xuất triển khai theo 4 bước ngắn gọn:

1. **Cấp tài khoản & Đổi mật khẩu riêng:** Tạo đủ tài khoản cho từng Tài xế, Kế toán, Quản lý tại mục *Nhân sự* và đặt mật khẩu riêng cho từng người (không dùng mật khẩu mẫu).
2. **Cài ứng dụng ra màn hình chính điện thoại cho Tài xế:** Gửi kèm file **Hướng dẫn sử dụng cho nhân viên** để các anh em tài xế cài biểu tượng ứng dụng ra màn hình chính điện thoại (Android dùng Chrome, iPhone dùng Safari) và bật sẵn quyền Vị trí + Máy ảnh.
3. **Thống nhất 2 thao tác bắt buộc với Tài xế & Kế toán:**
   - *Với Tài xế:* Đơn nào khách chuyển khoản / quét QR công ty thì lúc hoàn tất **phải chọn đúng nút `Chuyển khoản` hoặc `Mã QR`** để cuối ngày không bị tính vào tiền mặt phải nộp.
   - *Với Kế toán:* Cuối mỗi ca khi đếm đủ tiền mặt từ tài xế thì bấm **`Xác nhận đã nhận ...đ tiền mặt`**, và cuối ngày kiểm tra két rồi bấm **`Lưu / Cập nhật chốt sổ hôm nay`**.
4. **Chạy thực tế ngày đầu tiên:** Ngày đầu đưa vào chạy thật, em sẽ theo sát cùng Kế toán ở bước chốt ca cuối ngày để hỗ trợ ngay nếu nhân viên còn bỡ ngỡ thao tác.
