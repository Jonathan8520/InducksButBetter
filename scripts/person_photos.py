#!/usr/bin/env python3
"""
person_photos.py — Photos des auteurs, prises sur Wikimedia Commons.

Wikidata relie de nombreux auteurs à leur code Inducks (propriété P4481) et à une photo libre
de droits hébergée sur Commons (P18). Une seule requête SPARQL suffit à toutes les relever. La
table `person_photo` (code → fichier Commons) est ajoutée à la base juste avant son découpage ;
le site en tire les vignettes (largeurs standard de Wikimedia) et demande le crédit de la photo
(auteur, licence) à Commons sur la fiche de l'auteur.

Une copie de la dernière relève est gardée dans le dépôt (scripts/person_photos.json) : si
Wikidata ne répond pas, c'est elle qui sert.

Usage :
    python scripts/person_photos.py data/inducks.sqlite            # copie du dépôt seulement
    python scripts/person_photos.py data/inducks.sqlite --refresh  # relève Wikidata d'abord
    python scripts/person_photos.py --refresh-only                 # met à jour la copie du dépôt
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SNAPSHOT = os.path.join(HERE, "person_photos.json")
SPARQL = "https://query.wikidata.org/sparql"
USER_AGENT = "InducksButBetter/1.0 (photos d'auteurs ; +https://inducksbutbetter-demo.pages.dev/about)"
QUERY = "SELECT ?id ?img WHERE { ?item wdt:P4481 ?id ; wdt:P18 ?img . }"

# Vignettes prévisibles seulement pour ces formats (les autres changent d'extension).
EXTENSIONS = (".jpg", ".jpeg", ".png", ".gif", ".webp")
# Images souvent liées à une personne sans la montrer : on les évite quand il y a le choix.
NOT_A_PORTRAIT = re.compile(
    r"signature|autograph|firma|unterschrift|grave|tomb|tombe|grab|plaque|statue|house|maison|"
    r"logo|cover|poster|affiche",
    re.I,
)


def fetch() -> dict[str, list[str]]:
    """Code Inducks → fichiers Commons proposés par Wikidata (meilleur rang seulement)."""
    url = SPARQL + "?" + urllib.parse.urlencode({"query": QUERY, "format": "json"})
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/sparql-results+json"})
    last: Exception | None = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=90) as res:
                bindings = json.load(res)["results"]["bindings"]
            break
        except Exception as e:  # réseau, quota, réponse illisible : on réessaie, puis on abandonne
            last = e
            time.sleep(20 * (attempt + 1))
    else:
        raise RuntimeError(f"Wikidata injoignable : {last}")
    found: dict[str, set[str]] = {}
    for b in bindings:
        # Wikidata écrit parfois les codes comme dans une adresse : « Bret+Blevins ».
        code = urllib.parse.unquote_plus(b["id"]["value"]).strip()
        name = urllib.parse.unquote(b["img"]["value"].rsplit("/", 1)[-1])
        if code and name:
            found.setdefault(code, set()).add(name)
    if len(found) < 100:  # garde-fou : une réponse anormalement maigre ne remplace pas la copie
        raise RuntimeError(f"réponse suspecte de Wikidata ({len(found)} auteurs)")
    return {code: sorted(names) for code, names in sorted(found.items())}


def title(name: str) -> str:
    """Nom de fichier tel que MediaWiki le range : espaces → « _ », première lettre en capitale."""
    name = name.replace(" ", "_")
    return name[:1].upper() + name[1:]


def commons_path(name: str) -> str:
    """« e/e8/Carl_barks.jpg » : dossier de Commons, d'après l'empreinte MD5 du nom."""
    t = title(name)
    h = hashlib.md5(t.encode("utf-8")).hexdigest()
    return f"{h[0]}/{h[:2]}/{t}"


def choose(names: list[str]) -> str | None:
    usable = [n for n in names if n.lower().endswith(EXTENSIONS)]
    portraits = [n for n in usable if not NOT_A_PORTRAIT.search(n)]
    pool = portraits or usable
    return min(pool) if pool else None


def load_snapshot() -> dict[str, list[str]]:
    try:
        with open(SNAPSHOT, encoding="utf-8") as fh:
            return json.load(fh)["photos"]
    except (OSError, ValueError, KeyError):
        return {}


def save_snapshot(photos: dict[str, list[str]]) -> None:
    data = {"source": "Wikidata (P4481 code Inducks, P18 image)", "photos": photos}
    tmp = SNAPSHOT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=0, sort_keys=True)
        fh.write("\n")
    os.replace(tmp, SNAPSHOT)


def apply(db_path: str, photos: dict[str, list[str]]) -> int:
    rows = []
    for code, names in photos.items():
        name = choose(names)
        if name:
            rows.append((code, commons_path(name)))
    con = sqlite3.connect(db_path)
    try:
        with con:  # une seule transaction : la table est remplacée entière, ou pas du tout
            con.execute("DROP TABLE IF EXISTS person_photo")
            con.execute("CREATE TABLE person_photo (code TEXT PRIMARY KEY, path TEXT NOT NULL) WITHOUT ROWID")
            con.executemany(
                "INSERT INTO person_photo SELECT ?, ? WHERE EXISTS (SELECT 1 FROM person WHERE code = ?)",
                [(code, path, code) for code, path in rows],
            )
        return con.execute("SELECT COUNT(*) FROM person_photo").fetchone()[0]
    finally:
        con.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("db", nargs="?")
    ap.add_argument("--refresh", action="store_true", help="relever Wikidata avant d'appliquer")
    ap.add_argument("--refresh-only", action="store_true", help="mettre à jour la copie du dépôt et s'arrêter")
    args = ap.parse_args()

    photos = load_snapshot()
    if args.refresh or args.refresh_only:
        try:
            photos = fetch()
            save_snapshot(photos)
            print(f"Wikidata : {len(photos)} auteurs avec une photo")
        except RuntimeError as e:
            if args.refresh_only:
                print(e, file=sys.stderr)
                return 1
            print(f"::warning::{e} ; copie du dépôt utilisée ({len(photos)} auteurs)")
    if args.refresh_only:
        return 0
    if not args.db:
        ap.error("base attendue")
    n = apply(args.db, photos)
    print(f"person_photo : {n} auteurs")
    return 0


if __name__ == "__main__":
    sys.exit(main())
