from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def python_executable() -> str:
    if os.name == "nt":
        venv_python = ROOT / ".venv" / "Scripts" / "python.exe"
    else:
        venv_python = ROOT / ".venv" / "bin" / "python"
    return str(venv_python) if venv_python.exists() else sys.executable


def main() -> None:
    processes: list[subprocess.Popen] = []
    try:
        processes.append(
            subprocess.Popen(
                [
                    python_executable(),
                    "-m",
                    "uvicorn",
                    "server.app:app",
                    "--reload",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "8000",
                ],
                cwd=ROOT,
            )
        )
        processes.append(
            subprocess.Popen(
                ["npm", "run", "dev"],
                cwd=ROOT,
                shell=os.name == "nt",
            )
        )
        print("OST 视频工坊已启动：http://127.0.0.1:5173")
        print("按 Ctrl+C 停止服务。")
        for process in processes:
            process.wait()
    except KeyboardInterrupt:
        print("\n正在停止服务...")
    finally:
        for process in processes:
            if process.poll() is None:
                process.terminate()


if __name__ == "__main__":
    main()
