#!/usr/bin/env python3
"""
og_index.py — Petits fichiers JSON pour les aperçus de liens (Open Graph).

Quand une fiche est partagée (messagerie, réseau social), le robot qui fabrique l'aperçu ne
lance pas le JavaScript : il lit seulement le HTML. Une fonction Cloudflare
(functions/_lib/og.ts) insère alors le titre, l'auteur et l'image de la fiche dans le HTML, en
lisant ces fichiers.

Chaque famille (histoires, numéros, publications, auteurs, personnages) est répartie en
paquets par empreinte du code, pour que la fonction n'ait qu'un petit fichier à lire.

Le même passage écrit aussi sitemap.xml à côté (histoires les plus publiées, auteurs,
personnages, publications), pour que les moteurs de recherche trouvent les fiches.

Usage :
    python scripts/og_index.py data/inducks.sqlite dist/og
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
from urllib.parse import quote
from xml.sax.saxutils import escape

#: Nombre de paquets par famille (≈ 10 à 20 Ko chacun).
SHARDS = {"s": 2048, "i": 1024, "p": 64, "a": 64, "h": 64}


def shard(key: str, n: int) -> int:
    """FNV-1a 32 bits sur l'UTF-8 du code, identique à functions/_lib/og.ts."""
    h = 0x811C9DC5
    for b in key.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h % n


def write(out: str, kind: str, rows: dict[str, list]) -> int:
    n = SHARDS[kind]
    buckets: list[dict[str, list]] = [{} for _ in range(n)]
    for key, value in rows.items():
        buckets[shard(key, n)][key] = value
    os.makedirs(os.path.join(out, kind), exist_ok=True)
    size = 0
    for i, bucket in enumerate(buckets):
        data = json.dumps(bucket, ensure_ascii=False, separators=(",", ":"))
        size += len(data.encode())
        with open(os.path.join(out, kind, f"{i}.json"), "w", encoding="utf-8") as f:
            f.write(data)
    return size


SITE = os.environ.get("SITE_URL", "https://inducksbutbetter-demo.pages.dev").rstrip("/")


def enc(code: str) -> str:
    """Comme enc() de src/lib/routes.ts : encodeURIComponent, espaces en « + »."""
    return quote(code, safe="-_.!~*'()").replace("%20", "+")


def sitemap(db: sqlite3.Connection, path: str) -> int:
    """Les fiches dont la fonction Cloudflare écrit un vrai début de page (functions/_lib/og.ts)."""
    urls = [f"{SITE}/"]
    urls += [f"{SITE}/stories/{enc(c)}" for (c,) in db.execute(
        "SELECT storycode FROM story WHERE kind = 'n' AND pubs >= 10 ORDER BY pubs DESC")]
    urls += [f"{SITE}/creators/{enc(c)}" for (c,) in db.execute(
        "SELECT code FROM person WHERE stories >= 5 AND code NOT IN ('?', '-') ORDER BY prints DESC")]
    urls += [f"{SITE}/characters/{enc(c)}" for (c,) in db.execute(
        "SELECT code FROM character WHERE stories >= 20 AND code <> '--' ORDER BY stories DESC")]
    for (code,) in db.execute("SELECT code FROM publication ORDER BY issues DESC"):
        country, _, pub = code.partition("/")
        urls.append(f"{SITE}/publications/{enc(country)}/{enc(pub)}")
    urls = urls[:50_000]
    with open(path, "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n')
        f.write('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n')
        for u in urls:
            f.write(f"<url><loc>{escape(u)}</loc></url>\n")
        f.write("</urlset>\n")
    return len(urls)


MONTHS = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre",
          "octobre", "novembre", "décembre")


def when(date: str | None) -> str:
    """« janvier 1997 », ou l'année seule."""
    if not date or not date[:4].isdigit():
        return ""
    month = date[5:7]
    return f"{MONTHS[int(month) - 1]} {date[:4]}" if month.isdigit() and 1 <= int(month) <= 12 else date[:4]


def photo_url(path: str) -> str:
    """Vignette Wikimedia Commons, comme photoUrl() dans src/lib/photos.ts."""
    folder, _, name = path.rpartition("/")
    name = quote(name, safe="-_.!~*'()")
    return f"https://upload.wikimedia.org/wikipedia/commons/thumb/{folder}/{name}/250px-{name}"


def plural(n: int, word: str) -> str:
    return f"{n:,} {word}{'s' if n > 1 else ''}".replace(",", " ")


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    out = sys.argv[2]
    people = {code: name for code, name in db.execute("SELECT code, name FROM person_label")}
    countries = {code: name for code, name in db.execute("SELECT code, name FROM country")}
    countries |= {code: name for code, name in db.execute("SELECT code, name FROM country_name WHERE lang = 'fr'")}

    # Chaque fiche : titre, description, image. Les aperçus sont en français, comme index.html.
    stories: dict[str, list] = {}
    for code, title, date, creators, img, fr, frimg, pubs in db.execute(
        """SELECT s.storycode, s.title, s.date, s.creators, s.img, t.title, t.img, s.pubs
           FROM story s LEFT JOIN story_title t ON t.sid = s.sid AND t.lang = 'fr'"""
    ):
        names: list[str] = []
        for part in (creators or "").split(";"):
            pc = part.split(":", 1)[-1]
            if pc and pc not in ("?", "-") and people.get(pc) and people[pc] not in names:
                names.append(people[pc])
        shown = f"{fr} ({title})" if fr and title and fr != title else fr or title or code
        text = [", ".join(names[:2]), when(date), plural(pubs, "parution") if pubs else ""]
        stories[code] = [shown, ", ".join(x for x in text if x), frimg or img or ""]

    issues: dict[str, list] = {}
    for pub, number, title, date, img, n in db.execute(
        """SELECT i.publicationcode, i.number, p.title, i.date, i.img, i.stories
           FROM issue i JOIN publication_label p ON p.code = i.publicationcode WHERE i.img IS NOT NULL"""
    ):
        text = [when(date), plural(n, "histoire") if n else ""]
        issues[f"{pub} {number}"] = [f"{title} {number}", ", ".join(x for x in text if x), img]

    pubs = {}
    for code, title, cc, n, first, last, img in db.execute(
            "SELECT code, title, countrycode, issues, first, last, img FROM publication"):
        years = "-".join(dict.fromkeys(y[:4] for y in (first, last) if y and y[:4].isdigit()))
        pubs[code] = [title or code, ", ".join(x for x in (countries.get(cc, ""), years, plural(n, "numéro")) if x), img or ""]

    photos = {}
    if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'person_photo'").fetchone():
        photos = {code: photo_url(path) for code, path in db.execute("SELECT code, path FROM person_photo")}
    creators = {}
    for code, name, cc, born, died, roles, n in db.execute(
            "SELECT code, name, nationality, born, died, roles, stories FROM person"):
        did = {x.split(":")[0] for x in (roles or "").split(";") if x}
        job = " et ".join(x for x in ("scénario" if did & {"p", "w"} else "", "dessin" if did & {"a", "i"} else "") if x)
        life = "-".join(x[:4] for x in (born, died) if x and x[:4].isdigit())
        text = [job.capitalize(), countries.get(cc or "", ""), life, plural(n, "histoire") if n else ""]
        creators[code] = [name or code, ", ".join(x for x in text if x), photos.get(code, "")]

    names = {code: name for code, name in db.execute("SELECT code, name FROM character_label WHERE lang = 'fr'")}
    chars = {}
    for code, name, n, first in db.execute(
            "SELECT c.code, c.name, c.stories, s.date FROM character c LEFT JOIN story s ON s.sid = c.first_sid"):
        text = ["Personnage de BD Disney", f"apparu en {first[:4]}" if first and first[:4].isdigit() else "", plural(n, "histoire") if n else ""]
        chars[code] = [names.get(code) or name or code, ", ".join(x for x in text if x), ""]

    total = sum(write(out, kind, rows) for kind, rows in
                (("s", stories), ("i", issues), ("p", pubs), ("a", creators), ("h", chars)))
    n = sitemap(db, os.path.join(os.path.dirname(os.path.abspath(out)), "sitemap.xml"))
    print(f"[og] sitemap.xml : {n:,} adresses")
    print(f"[og] {len(stories):,} histoires, {len(issues):,} numéros, {len(pubs):,} publications, "
          f"{len(creators):,} auteurs, {len(chars):,} personnages, {total / 1e6:.1f} Mo en {sum(SHARDS.values())} fichiers")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
