"""Windows 无黑框一键启动器：自动检测是否已在运行，不重复报错。"""

from pathlib import Path
import subprocess
import sys
import time
from urllib.request import ProxyHandler, build_opener
import webbrowser

ROOT = Path(__file__).resolve().parent
PROGRAM_DIR = ROOT / "核心程序"
URL = "http://127.0.0.1:8766"


def is_running():
    try:
        opener = build_opener(ProxyHandler({}))
        with opener.open(f"{URL}/api/health", timeout=0.8) as resp:
            return resp.status == 200
    except Exception:
        return False


def main():
    if is_running():
        webbrowser.open(URL)
        return
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    subprocess.Popen(
        [sys.executable, "-B", str(PROGRAM_DIR / "app.py"), "--port", "8766"],
        cwd=str(PROGRAM_DIR),
        creationflags=flags,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(25):
        if is_running():
            break
        time.sleep(0.15)
    webbrowser.open(URL)


if __name__ == "__main__":
    main()
