# KiDrive cho Android

App xem và tìm ảnh, chạy AI ngay trên điện thoại (Android 7 trở lên).

- `app/java`: phần native: đọc thư viện ảnh, quyền, thùng rác, tải model, mở máy chủ KiDrive
- `web`: giao diện và AI. `worker.js` chạy model, `lib.js` lập chỉ mục và tìm, `query.js` hiểu câu tiếng Việt
- `web/glossary.js`: từ điển Việt-Anh cho tìm bằng mô tả. Thêm từ mới vào đây
- `stubs`: chữ ký vài lớp Android mới hơn SDK dùng để biên dịch, không đóng gói vào APK

Build trên Ubuntu, Debian hoặc WSL: `./build.sh` (gói cần cài ghi ở đầu file).
Cài: `./install.sh`, hoặc `install.bat` khi có KiDrive.apk cùng thư mục.

`build.sh` tự tạo khoá ký `keys/kidrive.keystore` ở lần chạy đầu. Khoá này không được đưa lên Git. Hãy giữ lại nó:
đổi khoá thì phải gỡ app rồi cài lại. Muốn phát hành công khai thì dùng khoá và mật khẩu riêng.

| Thành phần | Giấy phép |
| --- | --- |
| CLIP ViT-B/32, face-api, ONNX Runtime | MIT |
| Tesseract, tesseract.js, TensorFlow.js | Apache-2.0 |
| Lucide | ISC |
