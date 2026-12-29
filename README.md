# Student World Vietnam — Scholarship Finder

Trang public thu lead redesign phương án C: tìm kiếm tất cả học bổng các nước, lọc quốc gia/bậc học/giá trị/kỳ nhập học, tìm theo tên trường.

## Chạy local
Mở thư mục bằng static server, ví dụ `python3 -m http.server 8080`, rồi vào `http://localhost:8080`.

## Dữ liệu học bổng
- Nguồn chủ: Google Sheet học bổng do team Student World quản lý.
- Trang đọc `data/scholarships.json` tĩnh trên GitHub Pages; khách không truy vấn Sheet trực tiếp.
- Sửa/thêm học bổng: thêm một dòng trong Sheet, đồng bộ sang JSON, trang tự cập nhật, không cần sửa code.
- Chỉ `active=true` và `verification_status=verified` mới hiển thị. Qua `deadline` trang tự ẩn.
- Chưa chắc số liệu: ghi `Đang cập nhật`, không bịa.

## Form lead
`CONFIG.leadEndpoint` trong `index.html` để trống ở bản duyệt github.io. Trước khi gửi khách thật, gắn endpoint Apps Script đã duyệt; endpoint phải ghi lead numeric id, false booleans, giờ Việt Nam vào `_Leads` và gửi email team. Mẫu tại `docs/apps-script-endpoint.gs`.

## Guardrails
Không ảnh người AI, không bản đồ, không May 2027, palette Student World, chữ/link `#00749e`, liên hệ thật +84 775 479 647 / studentworld.com.au.
