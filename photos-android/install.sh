#!/usr/bin/env bash
# Cài KiDrive.apk qua gỡ lỗi không dây (Linux, macOS). Cần có adb.
cd "$(dirname "$0")"
APK=KiDrive.apk; [ -f "$APK" ] || APK=build/KiDrive.apk
command -v adb >/dev/null || { echo "Chưa có adb. Tải Android SDK Platform-Tools từ developer.android.com rồi chạy lại."; exit 1; }
if ! adb devices | grep -qE '[[:space:]]device$'; then
  echo "Trên điện thoại: Tùy chọn nhà phát triển > Gỡ lỗi không dây > Ghép nối thiết bị bằng mã ghép nối"
  read -rp "IP:cổng trong hộp thoại ghép nối (Enter nếu đã ghép nối trước đó): " P
  if [ -n "$P" ]; then read -rp "Mã 6 số: " C; adb pair "$P" "$C" || exit 1; fi
  read -rp "IP:cổng ở màn hình Gỡ lỗi không dây (khác cổng ghép nối): " A
  adb connect "$A" || exit 1
fi
adb install -r "$APK" && adb shell am start -n vn.kidrive.app/.MainActivity
