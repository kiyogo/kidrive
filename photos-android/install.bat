@echo off
chcp 65001 >nul
cd /d "%~dp0"
where adb >nul 2>nul
if errorlevel 1 (
  echo Chưa có adb. Tải Android SDK Platform-Tools từ developer.android.com, giải nén rồi chép adb.exe và các file .dll vào thư mục này.
  pause
  exit /b 1
)
adb devices | findstr /r /c:"device$" >nul
if not errorlevel 1 goto install
echo Trên điện thoại: Tùy chọn nhà phát triển - Gỡ lỗi không dây - Ghép nối thiết bị bằng mã ghép nối
set "P="
set /p "P=IP:cổng trong hộp thoại ghép nối (Enter nếu đã ghép nối trước đó): "
if not defined P goto connect
set /p "C=Mã 6 số: "
adb pair %P% %C%
if errorlevel 1 goto failed
:connect
set /p "A=IP:cổng ở màn hình Gỡ lỗi không dây (khác cổng ghép nối): "
adb connect %A%
:install
adb install -r KiDrive.apk
if errorlevel 1 goto failed
adb shell am start -n vn.kidrive.app/.MainActivity
echo Xong.
pause
exit /b 0
:failed
echo Chưa cài được. Kiểm tra điện thoại và máy tính có cùng mạng Wi-Fi không rồi chạy lại.
pause
exit /b 1
