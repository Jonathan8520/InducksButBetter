#!/usr/bin/env python3
"""Copie de secours des vignettes d'Inducks pour InducksButBetter.

Tourne en service sur une petite VM (voir README.md). Chaque jour, lit la liste des images
utilisées par le site (scripts/image_list.py, publiée avec le site), puis télécharge une à
une celles qui manquent, sans se presser, depuis hr.php (le service d'images d'Inducks), et
les range en WebP de 240 px de large :

    <racine>/i/<site>/<chemin d'origine>.webp     (site « webusers » si la valeur n'en a pas)

Caddy sert ce dossier tel quel. Le site essaie cette copie en premier pour les vignettes,
puis Inducks, puis Duck Database.

Prudence :
  - une requête à la fois, au plus IBB_RATE par seconde ;
  - Inducks injoignable ou en erreur : pause de 15 minutes, puis on reprend où on en était ;
  - réponse qui n'est pas une image (contrôle anti-robot…) : pause d'une heure, on n'insiste
    pas et on ne contourne rien ;
  - image introuvable : notée, on ne la redemande pas avant 7 jours ;
  - moins de IBB_MIN_FREE_GB de disque libre : on s'arrête (pause de 6 heures) ;
  - aucun chemin ne sort de la racine (pas de « .. », pas de chemin absolu).

Bibliothèque standard + Pillow (paquet python3-pil).
"""

from __future__ import annotations

import gzip
import http.client
import io
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from PIL import Image

LIST_URL = os.environ.get("IBB_LIST_URL", "https://inducksbutbetter-demo.pages.dev/images.txt.gz")
ROOT = os.environ.get("IBB_ROOT", "/srv/ibb-images")
RATE = float(os.environ.get("IBB_RATE", "0.7"))  # requêtes par seconde, au plus
WIDTH = int(os.environ.get("IBB_WIDTH", "240"))
QUALITY = int(os.environ.get("IBB_QUALITY", "70"))
MIN_FREE_GB = float(os.environ.get("IBB_MIN_FREE_GB", "8"))
USER_AGENT = os.environ.get(
    "IBB_USER_AGENT",
    "InducksButBetter-mirror/1.0 (vignettes de secours; +https://inducksbutbetter-demo.pages.dev/about)",
)

IMAGES = os.path.join(ROOT, "i")
STATE = os.path.join(ROOT, "state")
MISSING_FILE = os.path.join(STATE, "missing.json")
STATUS_FILE = os.path.join(ROOT, "status.json")
LIST_CACHE = os.path.join(STATE, "images.txt.gz")

# Remplaçable pour les essais locaux (mirror/test_mirror.py).
INDUCKS_HR = os.environ.get("IBB_SOURCE", "https://inducks.org/hr.php")
OUTDUCKS = "https://outducks.org"
MAX_BYTES = 15 * 1024 * 1024
LIST_EVERY = 24 * 3600
MISSING_RETRY = 7 * 24 * 3600
SAFE = re.compile(r"^[A-Za-z0-9 _.,()~+&'-]+$")


class InducksDown(Exception):
    """Inducks ne répond pas, ou en erreur : il faut attendre."""


class ServerError(Exception):
    """Inducks répond en erreur (5xx, 429) : peut-être passager, peut-être cette image."""


class NotAnImage(Exception):
    """Inducks répond, mais pas avec une image (contrôle anti-robot, page d'erreur…)."""


class Missing(Exception):
    """L'image n'existe pas chez Inducks."""


def log(msg: str) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S"), msg, flush=True)


def split(img: str) -> tuple[str, str]:
    """« 2021/12/x.jpg » ou « site|chemin » -> (site, chemin), comme src/lib/images.ts."""
    if "|" in img:
        site, path = img.split("|", 1)
        return site, path
    return "webusers", img


def local_path(img: str) -> str | None:
    """Fichier de la copie, ou None si la valeur n'est pas un chemin sûr."""
    site, path = split(img)
    parts = [site, *path.split("/")]
    if any(not p or p in (".", "..") or not SAFE.match(p) for p in parts):
        return None
    return os.path.join(IMAGES, *parts) + ".webp"


def source_url(img: str) -> str:
    """Même adresse que mediumUrl côté site : image normale servie par hr.php."""
    site, path = split(img)
    original = f"{OUTDUCKS}/webusers/webusers/{path}" if site == "webusers" else f"{OUTDUCKS}/{site}/{path}"
    return f"{INDUCKS_HR}?image={urllib.parse.quote(original, safe='')}&normalsize=1"


def http_get(url: str, timeout: int = 60) -> tuple[int, str, bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "image/*,*/*;q=0.5"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            data = res.read(MAX_BYTES + 1)
            return res.status, res.headers.get("Content-Type", ""), data
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("Content-Type", "") if e.headers else "", b""


def fetch(img: str) -> bytes:
    try:
        status, ctype, data = http_get(source_url(img))
    except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as e:
        raise InducksDown(str(e) or type(e).__name__) from e
    if status == 404:
        raise Missing(str(status))
    if status in (401, 403):
        # Refus d'accès : on ne force pas, on traite comme un contrôle anti-robot.
        raise NotAnImage(f"HTTP {status}, accès refusé")
    if status >= 500 or status == 429:
        raise ServerError(f"HTTP {status}")
    if status != 200 or len(data) > MAX_BYTES:
        raise Missing(f"HTTP {status}, {len(data)} octets")
    if not ctype.startswith("image/"):
        raise NotAnImage(ctype or "type inconnu")
    return data


def to_webp(data: bytes) -> bytes:
    with Image.open(io.BytesIO(data)) as im:
        im.seek(0)  # première image d'un GIF animé
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.getchannel("A"))
            im = bg
        elif im.mode != "RGB":
            im = im.convert("RGB")
        if im.width > WIDTH:
            im = im.resize((WIDTH, max(1, round(im.height * WIDTH / im.width))), Image.LANCZOS)
        out = io.BytesIO()
        im.save(out, "WEBP", quality=QUALITY, method=4)
        return out.getvalue()


def save(dest: str, data: bytes) -> None:
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".tmp"
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, dest)


def free_gb() -> float:
    return shutil.disk_usage(ROOT).free / 1e9


def refresh_list() -> bool:
    """Télécharge la liste du site ; si elle est injoignable, la dernière copie gardée sert."""
    try:
        status, _, data = http_get(LIST_URL, timeout=120)
        if status == 200 and data[:2] == b"\x1f\x8b":
            save(LIST_CACHE, data)
        else:
            log(f"liste : réponse inattendue (HTTP {status}), dernière copie utilisée")
    except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as e:
        log(f"liste injoignable ({e}), dernière copie utilisée")
    return os.path.exists(LIST_CACHE)


def listed_images():
    with gzip.open(LIST_CACHE, "rt", encoding="utf-8") as fh:
        for line in fh:
            img = line.rstrip("\n")
            if img:
                yield img


def load_missing() -> dict[str, float]:
    try:
        with open(MISSING_FILE, encoding="utf-8") as fh:
            return {k: float(v) for k, v in json.load(fh).items()}
    except (OSError, ValueError):
        return {}


def write_json(path: str, value: object) -> None:
    save(path, json.dumps(value, ensure_ascii=False).encode("utf-8"))


def copy_one(img: str, dest: str) -> bool:
    """Copie une image. Faux si elle est introuvable (notée, redemandée dans 7 jours).

    Inducks injoignable : on attend qu'il revienne, aussi longtemps qu'il faut. Erreur
    serveur ou réponse qui n'est pas une image : quelques essais espacés, puis on passe.
    """
    server_errors = not_image = 0
    while True:
        try:
            save(dest, to_webp(fetch(img)))
            return True
        except InducksDown as e:
            log(f"Inducks injoignable ({e}) : pause de 15 minutes")
            time.sleep(15 * 60)
        except ServerError as e:
            server_errors += 1
            if server_errors > 4:
                log(f"{img} : erreurs serveur répétées ({e}), image passée")
                return False
            log(f"Inducks en erreur ({e}) : pause de 15 minutes")
            time.sleep(15 * 60)
        except NotAnImage as e:
            not_image += 1
            if not_image > 3:
                log(f"{img} : toujours pas une image ({e}), image passée")
                return False
            log(f"Inducks ne renvoie pas d'image ({e}) : pause d'une heure")
            time.sleep(3600)
        except (Missing, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            return False


def was_complete() -> bool:
    """Vrai si une passe a déjà parcouru toute la liste (le site sert alors la copie en premier)."""
    try:
        with open(STATUS_FILE, encoding="utf-8") as fh:
            return json.load(fh).get("complete") is True
    except (OSError, ValueError, AttributeError):
        return False


def main() -> None:
    os.makedirs(IMAGES, exist_ok=True)
    os.makedirs(STATE, exist_ok=True)
    missing = load_missing()
    complete = was_complete()
    # Un état lisible dès le démarrage : le site sait que la copie répond.
    write_json(STATUS_FILE, {"updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "complete": complete})
    interval = 1.0 / RATE if RATE > 0 else 0
    copied_total = 0

    while True:
        listed_at = time.time()
        if not refresh_list():
            log("aucune liste disponible : nouvel essai dans une heure")
            time.sleep(3600)
            continue
        seen = have = copied = lost = 0
        finished = True
        for img in listed_images():
            if time.time() - listed_at > LIST_EVERY:
                log("liste du jour périmée : on la recharge")
                finished = False
                break
            seen += 1
            dest = local_path(img)
            if dest is None:
                continue
            if os.path.exists(dest):
                have += 1
                continue
            if missing.get(img, 0) > time.time() - MISSING_RETRY:
                continue
            while free_gb() < MIN_FREE_GB:
                log(f"moins de {MIN_FREE_GB} Go libres : pause de 6 heures")
                time.sleep(6 * 3600)
            started = time.time()
            if copy_one(img, dest):
                copied += 1
                copied_total += 1
                missing.pop(img, None)
            else:
                lost += 1
                missing[img] = time.time()
                if lost % 100 == 1:
                    log(f"introuvable chez Inducks : {img}")
            if (copied + lost) % 500 == 0:
                write_json(MISSING_FILE, missing)
                write_json(STATUS_FILE, {
                    "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "complete": complete,
                    "position": seen,
                    "present": have + copied,
                })
                log(f"position {seen} : {have + copied} images présentes, {copied_total} copiées depuis le démarrage, "
                    f"{lost} introuvables, {free_gb():.1f} Go libres")
            time.sleep(max(0.0, interval - (time.time() - started)))
        complete = complete or finished
        write_json(MISSING_FILE, missing)
        write_json(STATUS_FILE, {
            "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "complete": complete,
            "position": seen,
            "present": have + copied,
        })
        log(f"liste parcourue : {seen} images, {have + copied} présentes, {lost} introuvables")
        time.sleep(max(60.0, LIST_EVERY - (time.time() - listed_at)))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
