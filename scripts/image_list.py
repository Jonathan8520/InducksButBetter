"""Liste des images d'Inducks utilisées par le site, pour la copie de secours (mirror/).

Une valeur de la colonne `img` par ligne (« 2021/12/x.jpg » ou « site|chemin »), sans
doublon, des plus vues aux moins vues : derniers numéros, couvertures de publications,
couvertures de numéros (récents d'abord), histoires (les plus publiées d'abord), séries,
puis les pages des sommaires. La copie avance dans cet ordre et ne refait pas ce qu'elle a.

    python scripts/image_list.py data/inducks.sqlite dist/images.txt.gz
"""

import argparse
import gzip
import os
import sqlite3

QUERIES = [
    "SELECT img FROM issue_latest WHERE img IS NOT NULL ORDER BY date DESC",
    "SELECT img FROM publication WHERE img IS NOT NULL ORDER BY issues DESC",
    "SELECT img FROM issue WHERE img IS NOT NULL ORDER BY date DESC",
    "SELECT img FROM story WHERE img IS NOT NULL ORDER BY pubs DESC",
    "SELECT img FROM subseries WHERE img IS NOT NULL ORDER BY stories DESC",
    """SELECT t.img FROM toc t LEFT JOIN issue i ON i.issuecode = t.issuecode
       WHERE t.img IS NOT NULL ORDER BY i.date DESC""",
]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("db")
    ap.add_argument("out")
    args = ap.parse_args()

    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    seen: set[str] = set()
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    tmp = args.out + ".tmp"
    with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=9) as out:
        for sql in QUERIES:
            for (img,) in con.execute(sql):
                # Une valeur avec saut de ligne casserait le format : on l'écarte.
                if not img or img in seen or "\n" in img or "\r" in img:
                    continue
                seen.add(img)
                out.write(img + "\n")
    os.replace(tmp, args.out)
    print(f"[images] {len(seen)} images -> {args.out} ({os.path.getsize(args.out) // 1024} Kio)")


if __name__ == "__main__":
    main()
