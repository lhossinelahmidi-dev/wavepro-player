"""
WavePro Admin — Standalone Desktop Admin Console Launcher
"""
import os
import subprocess
import webbrowser

ADMIN_URL = "https://wavepro-player.vercel.app/admin.html"

def main():
    edge_paths = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    chrome_paths = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    browser_bin = next((p for p in (edge_paths + chrome_paths) if os.path.exists(p)), None)
    if not browser_bin:
        webbrowser.open(ADMIN_URL)
        return

    local_app = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")
    profile_dir = os.path.join(local_app, "WaveProAdmin_Data")
    try:
        os.makedirs(profile_dir, exist_ok=True)
    except Exception:
        profile_dir = os.path.join(os.environ.get("TEMP", "."), "WaveProAdmin_Data")
        os.makedirs(profile_dir, exist_ok=True)

    cmd = [
        browser_bin,
        f"--app={ADMIN_URL}",
        f"--user-data-dir={profile_dir}",
        "--window-size=1320,820",
        "--no-default-browser-check",
    ]
    try:
        subprocess.Popen(cmd)
    except Exception:
        webbrowser.open(ADMIN_URL)

if __name__ == "__main__":
    main()
