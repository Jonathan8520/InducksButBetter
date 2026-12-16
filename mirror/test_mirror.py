"""Essai local de mirror.py contre un faux Inducks (aucun accès réseau extérieur).

    python3 mirror/test_mirror.py
"""

import gzip
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

LIST = [
    "2026/12/fr_jm_1a_001.jpg",  # webusers
    "us|wdc/us_wdc_1a_001.png",  # autre site, PNG transparent
    "2026/12/absente.jpg",  # 404
    "webusers|../../etc/passwd",  # chemin piégé : ignoré sans requête
]


def jpeg(w: int, h: int) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), (200, 40, 40)).save(out, "JPEG")
    return out.getvalue()


def png_rgba() -> bytes:
    out = io.BytesIO()
    Image.new("RGBA", (300, 420), (0, 0, 255, 128)).save(out, "PNG")
    return out.getvalue()


class Fake(BaseHTTPRequestHandler):
    requested: list[str] = []

    def log_message(self, *args):  # silencieux
        pass

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if url.path == "/images.txt.gz":
            body = gzip.compress("\n".join(LIST).encode() + b"\n")
            self.send_response(200)
            self.send_header("Content-Type", "application/gzip")
            self.end_headers()
            self.wfile.write(body)
            return
        image = urllib.parse.parse_qs(url.query).get("image", [""])[0]
        Fake.requested.append(image)
        if image.endswith("fr_jm_1a_001.jpg"):
            body, ctype = jpeg(600, 800), "image/jpeg"
        elif image.endswith("us_wdc_1a_001.png"):
            body, ctype = png_rgba(), "image/png"
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.end_headers()
        self.wfile.write(body)


def main() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"
    root = tempfile.mkdtemp()
    env = dict(os.environ, IBB_ROOT=root, IBB_LIST_URL=f"{base}/images.txt.gz", IBB_SOURCE=f"{base}/hr.php",
               IBB_RATE="50", IBB_MIN_FREE_GB="0")
    proc = subprocess.Popen([sys.executable, os.path.join(os.path.dirname(__file__), "mirror.py")], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    time.sleep(4)
    proc.terminate()
    output = proc.communicate(timeout=10)[0]

    a = os.path.join(root, "i", "webusers", "2026", "12", "fr_jm_1a_001.jpg.webp")
    b = os.path.join(root, "i", "us", "wdc", "us_wdc_1a_001.png.webp")
    assert os.path.exists(a), output
    assert os.path.exists(b), output
    with Image.open(a) as im:
        assert im.format == "WEBP" and im.width == 240 and im.height == 320, (im.format, im.size)
    with Image.open(b) as im:
        assert im.mode == "RGB" and im.width == 240, (im.mode, im.size)
    assert not any("passwd" in r for r in Fake.requested), Fake.requested
    assert "https://outducks.org/webusers/webusers/2026/12/fr_jm_1a_001.jpg" in Fake.requested
    assert "https://outducks.org/us/wdc/us_wdc_1a_001.png" in Fake.requested
    with open(os.path.join(root, "state", "missing.json")) as fh:
        assert list(json.load(fh)) == ["2026/12/absente.jpg"]
    with open(os.path.join(root, "status.json")) as fh:
        status = json.load(fh)
        assert status["present"] == 2 and status["position"] == 4 and status["complete"] is True, status
    files = [os.path.join(d, f) for d, _, fs in os.walk(root) for f in fs]
    assert all(os.path.realpath(f).startswith(os.path.realpath(root)) for f in files), files
    print("ok :", len(Fake.requested), "requêtes,", status)
    print(output.strip())


if __name__ == "__main__":
    main()
