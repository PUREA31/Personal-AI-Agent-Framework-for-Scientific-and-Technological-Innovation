@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
    echo [提示] 当前电脑未检测到 Python 3.9+。
    echo 你可以安装 Python 后勾选 "Add Python to PATH"，
    echo 或者直接用浏览器打开同目录下的「02_免安装单文件版.html」。
    pause
    exit /b 1
)
echo 正在启动通用科研智能体工作台 (http://127.0.0.1:8766)...
echo 保持此窗口打开即可使用；如果想无黑框启动，请改点「01_双击启动工作台.pyw」。
python -B "核心程序\app.py" --port 8766 --open-browser
if errorlevel 1 pause
