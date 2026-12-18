"""
WavePro Player — Native Desktop Engine & Streaming Proxy
Standalone IPTV Server running on localhost with zero external dependencies.
Bypasses CORS, parses M3U playlists, connects to Xtream Codes API, and launches borderless app window.
"""

import http.server
import socketserver
import urllib.request
import urllib.parse
import json
import os
import sys
import subprocess
import threading
import time
import shutil
import ssl

if getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS'):
    BUNDLE_DIR = sys._MEIPASS
    BASE_DIR = os.path.dirname(os.path.abspath(sys.executable))
else:
    BUNDLE_DIR = os.path.dirname(os.path.abspath(__file__))
    BASE_DIR = BUNDLE_DIR

# Redirect output for pythonw.exe / windowed .exe mode
log_file = os.path.join(BASE_DIR, 'wavepro_engine.log')
try:
    log_fp = open(log_file, 'a', encoding='utf-8', buffering=1)
    sys.stdout = log_fp
    sys.stderr = log_fp
except Exception:
    pass

# SSL context that allows all IPTV streams (handles self-signed, expired, and non-standard IPTV certs)
ssl_context = ssl.create_default_context()
ssl_context.check_hostname = False
ssl_context.verify_mode = ssl.CERT_NONE

PORT = 5888
UI_DIR = os.path.join(BUNDLE_DIR, 'ui')
if not os.path.isdir(UI_DIR):
    UI_DIR = os.path.abspath(os.path.join(BUNDLE_DIR, '..'))

USER_AGENT = 'IPTVSmartersPro/3.0.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)'

# Global active upstream stream lock & tracker (prevents HTTP 458 connection limit on channel change)
active_stream_lock = threading.Lock()
active_stream_resp = None

class WaveProRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=UI_DIR, **kwargs)

    def log_message(self, format, *args):
        try:
            sys.stderr.write(f"[{time.strftime('%H:%M:%S')}] {format % args}\n")
        except Exception:
            pass

    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, HEAD')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        if self.path == '/' or self.path == '':
            self.path = '/index.html'
        parsed = urllib.parse.urlparse(self.path)

        # 1. CORS-Bypassing Streaming Proxy
        if parsed.path == '/proxy':
            query = urllib.parse.parse_qs(parsed.query)
            target_url = query.get('url', [None])[0]
            if not target_url:
                self.send_error(400, "Missing 'url' parameter")
                return

            # Auto-append .ts for Xtream channels without container extension (e.g. http://host/user/pass/12345)
            # This fixes Xtream panel database errors and enables immediate MPEG-TS live video playback
            if not any(target_url.lower().endswith(ext) for ext in ['.ts', '.m3u8', '.mp4', '.mkv', '.avi', '.php', '.json', '.html', '.m3u']):
                clean_url = target_url.split('?')[0].rstrip('/')
                last_seg = clean_url.split('/')[-1]
                if last_seg.isdigit():
                    if '?' in target_url:
                        target_url = target_url.replace('?', '.ts?')
                    else:
                        target_url = target_url + '.ts'

            # For continuous live .ts streams only (not HLS segments, not Range VOD requests):
            # terminate any existing upstream connection immediately so max_connections: 1 never throws HTTP 458.
            import re as _re
            clean_path = target_url.split('?')[0].lower()
            is_hls_segment = bool(_re.search(r'(?:hls|seg|chunk|fragment)|[_-]\d+\.ts$', clean_path))
            is_potential_stream = (
                'Range' not in self.headers and
                not is_hls_segment and
                (clean_path.endswith('.ts') or '/live/' in clean_path) and
                not clean_path.endswith('.m3u8')
            )
            if is_potential_stream:
                global active_stream_resp
                with active_stream_lock:
                    if active_stream_resp is not None:
                        try:
                            active_stream_resp.close()
                        except Exception:
                            pass
                        active_stream_resp = None

            try:
                headers = {'User-Agent': USER_AGENT, 'Accept': '*/*'}
                if 'Range' in self.headers:
                    headers['Range'] = self.headers['Range']

                req = urllib.request.Request(target_url, headers=headers)
                try:
                    resp = urllib.request.urlopen(req, timeout=15, context=ssl_context)
                except urllib.error.HTTPError as ue:
                    if ue.code in (401, 403, 406):
                        fallback_headers = dict(headers)
                        fallback_headers['User-Agent'] = 'VLC/3.0.18 LibVLC/3.0.18'
                        resp = urllib.request.urlopen(urllib.request.Request(target_url, headers=fallback_headers), timeout=15, context=ssl_context)
                    else:
                        raise
                status = resp.status
                final_url = resp.geturl() or target_url
                content_type = resp.headers.get('Content-Type', 'application/octet-stream')

                # Rewrite relative URLs in M3U8 playlists against final post-redirect URL
                final_clean = final_url.split('?')[0].lower()
                is_m3u8 = 'mpegurl' in content_type.lower() or final_clean.endswith('.m3u8') or final_clean.endswith('.m3u') or clean_path.endswith('.m3u8')

                if is_m3u8:
                    content = resp.read()
                    base_target = final_url.rsplit('/', 1)[0] + '/'
                    try:
                        text = content.decode('utf-8', errors='ignore')
                        lines = text.splitlines()
                        rewritten = []
                        for line in lines:
                            stripped = line.strip()
                            if stripped and not stripped.startswith('#'):
                                if stripped.startswith('http://') or stripped.startswith('https://'):
                                    chunk_url = stripped
                                else:
                                    chunk_url = urllib.parse.urljoin(base_target, stripped)
                                rewritten.append(f"/proxy?url={urllib.parse.quote(chunk_url, safe='')}")
                            elif (stripped.startswith('#EXT-X-KEY:') or stripped.startswith('#EXT-X-MAP:')) and 'URI="' in stripped:
                                def replace_key(m):
                                    k_u = m.group(1)
                                    if not (k_u.startswith('http://') or k_u.startswith('https://')):
                                        k_u = urllib.parse.urljoin(base_target, k_u)
                                    return f'URI="/proxy?url={urllib.parse.quote(k_u, safe="")}"'
                                rewritten.append(_re.sub(r'URI="([^"]+)"', replace_key, stripped))
                            else:
                                rewritten.append(line)
                        content = '\n'.join(rewritten).encode('utf-8')
                        content_type = 'application/vnd.apple.mpegurl'
                    except Exception:
                        pass

                    self.send_response(status)
                    self.send_header('Content-Type', content_type)
                    self.send_header('Content-Length', str(len(content)))
                    self.end_headers()
                    self.wfile.write(content)
                    resp.close()
                    return

                # For video streams (MPEG-TS, MP4, MKV, live streams):
                # Track active upstream connection
                if is_potential_stream:
                    with active_stream_lock:
                        active_stream_resp = resp

                # REAL-TIME CONTINUOUS CHUNKED STREAMING (DO NOT BLOCK ON resp.read()!)
                # Universal Media MIME type normalization for HTML5 / Edge playback
                clean_ct = content_type.lower()
                if 'matroska' in clean_ct or target_url.lower().endswith('.mkv'):
                    content_type = 'video/webm'
                elif 'mp4' in clean_ct or target_url.lower().endswith('.mp4'):
                    content_type = 'video/mp4'
                elif 'mp2t' in clean_ct or target_url.lower().endswith('.ts'):
                    content_type = 'video/mp2t'

                self.send_response(status)
                self.send_header('Content-Type', content_type)
                self.send_header('Accept-Ranges', 'bytes')
                if resp.headers.get('Content-Length'):
                    self.send_header('Content-Length', resp.headers.get('Content-Length'))
                if resp.headers.get('Content-Range'):
                    self.send_header('Content-Range', resp.headers.get('Content-Range'))
                self.end_headers()

                # Stream data live to client in 64KB chunks
                try:
                    while True:
                        try:
                            chunk = resp.read(64 * 1024)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            self.wfile.flush()
                        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                            break
                        except Exception:
                            break
                finally:
                    if is_potential_stream:
                        with active_stream_lock:
                            if active_stream_resp == resp:
                                active_stream_resp = None
                    try:
                        resp.close()
                    except Exception:
                        pass
                return

            except urllib.error.HTTPError as e:
                err_msg = f"HTTP Error {e.code}"
                if e.code == 407:
                    err_msg = "Stream offline on IPTV server (HTTP 407)"
                elif e.code == 458:
                    err_msg = "Connection limit reached - max 1 screen (HTTP 458)"
                elif e.code == 403:
                    err_msg = "Access forbidden by IPTV server (HTTP 403)"
                self.send_response(502)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({
                    'error': True,
                    'code': e.code,
                    'message': err_msg
                }).encode('utf-8'))
                return
            except Exception as e:
                self.send_response(502)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({
                    'error': True,
                    'code': 502,
                    'message': f"Proxy Fetch Error: {str(e)}"
                }).encode('utf-8'))
                return

        # 4. Standard Static File Serving
        return super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/api/parse_m3u_raw':
            content_length = int(self.headers.get('Content-Length', 0))
            raw_body = self.rfile.read(content_length).decode('utf-8', errors='ignore')
            channels = parse_m3u_text(raw_body)
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'success': True, 'count': len(channels), 'channels': channels}).encode('utf-8'))
            return
        self.send_error(404)


def parse_m3u_text(text):
    channels = []
    lines = text.splitlines()
    curr_channel = None

    for line in lines:
        line = line.strip()
        if line.startswith('#EXTINF:'):
            curr_channel = {
                'name': 'Unknown Channel',
                'group': 'General',
                'logo': '',
                'stream': ''
            }
            comma_idx = line.rfind(',')
            if comma_idx != -1:
                curr_channel['name'] = line[comma_idx + 1:].strip()
                attrs_str = line[:comma_idx]
            else:
                attrs_str = line

            if 'group-title="' in attrs_str:
                parts = attrs_str.split('group-title="', 1)
                curr_channel['group'] = parts[1].split('"', 1)[0].strip()
            elif 'group-title=' in attrs_str:
                parts = attrs_str.split('group-title=', 1)
                curr_channel['group'] = parts[1].split(' ', 1)[0].strip('"\'')

            if 'tvg-logo="' in attrs_str:
                parts = attrs_str.split('tvg-logo="', 1)
                curr_channel['logo'] = parts[1].split('"', 1)[0].strip()

        elif line and not line.startswith('#') and curr_channel:
            curr_channel['stream'] = line
            channels.append(curr_channel)
            curr_channel = None

    return channels


def clean_locks(user_data):
    if not os.path.exists(user_data):
        return
    for name in ['lockfile', 'LOCK']:
        p = os.path.join(user_data, name)
        if os.path.exists(p):
            try:
                os.remove(p)
            except Exception:
                pass
    for root, dirs, files in os.walk(user_data):
        for fl in files:
            if fl == 'LOCK':
                try:
                    os.remove(os.path.join(root, fl))
                except Exception:
                    pass
    for sub in ['Cache', 'Code Cache', 'GPUCache']:
        cdir = os.path.join(user_data, 'Default', sub)
        if os.path.exists(cdir):
            try:
                shutil.rmtree(cdir, ignore_errors=True)
            except Exception:
                pass


def launch_browser_app(port):
    time.sleep(0.5)
    app_url = f"http://127.0.0.1:{port}/index.html?v={int(time.time())}"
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
        import webbrowser
        webbrowser.open(app_url)
        return

    local_app = os.environ.get('LOCALAPPDATA') or os.path.join(os.path.expanduser('~'), 'AppData', 'Local')
    profile_dir = os.path.join(local_app, 'WaveProPlayer_Data')
    try:
        os.makedirs(profile_dir, exist_ok=True)
    except Exception:
        profile_dir = os.path.join(os.environ.get('TEMP', '.'), 'WaveProPlayer_Data')
        os.makedirs(profile_dir, exist_ok=True)
    clean_locks(profile_dir)

    cmd = [
        browser_bin,
        f"--app={app_url}",
        f"--user-data-dir={profile_dir}",
        "--autoplay-policy=no-user-gesture-required",
        "--window-size=1280,720",
        "--no-default-browser-check"
    ]

    try:
        proc = subprocess.Popen(cmd)
        proc.wait()
    except Exception as e:
        print("Browser error, falling back to default browser:", e)
        import webbrowser
        webbrowser.open(app_url)


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def is_port_in_use(port):
    import socket
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        return s.connect_ex(('127.0.0.1', port)) == 0


def main():
    actual_port = PORT
    if is_port_in_use(actual_port):
        # Server already running! Just launch the browser app!
        launch_browser_app(actual_port)
        return

    threading.Thread(target=launch_browser_app, args=(actual_port,), daemon=True).start()

    with ReusableTCPServer(('127.0.0.1', actual_port), WaveProRequestHandler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            httpd.server_close()
        except Exception:
            httpd.server_close()


if __name__ == '__main__':
    main()
