#!/usr/bin/env python3
"""
check_db.py — Contrôles de la base construite, avant publication.

Deux familles de contrôles :
  1. Contenu : des entités connues existent et sont complètes (une base tronquée ne doit
     jamais remplacer la base en ligne).
  2. Plans : les requêtes chaudes de l'application passent par un index ou une clé. Un
     parcours complet d'une grande table coûterait des centaines de requêtes réseau au
     visiteur ; il fait échouer la construction.

Usage :
    python scripts/check_db.py data/inducks.sqlite
"""
from __future__ import annotations

import re
import sqlite3
import sys

FAILURES: list[str] = []


def check(label: str, ok: bool, detail: str = "") -> None:
    print(f"  {'ok' if ok else 'ÉCHEC'}  {label}{(' — ' + detail) if detail else ''}")
    if not ok:
        FAILURES.append(label)


#: Tables assez grosses pour qu'un parcours complet soit inacceptable.
BIG = {
    "story", "story_title", "story_search", "story_pub", "story_country", "story_job",
    "story_char", "toc", "issue", "character_story",
    "person_story", "story_code", "story_memory", "name_index",
}

#: Requêtes chaudes (forme identique à celles de src/data/*.ts).
HOT = {
    "fiche histoire": ("SELECT doc FROM story_doc WHERE storycode = ?", ["W OS  386-02"]),
    "fiches compactes": ("SELECT * FROM story WHERE sid IN (1, 2, 3)", []),
    "parutions d'une histoire": ("SELECT * FROM story_pub WHERE sid = ?", [1]),
    "sommaire d'un numéro": ("SELECT * FROM toc WHERE issuecode = ? ORDER BY pos, entry", ["fr/PM  272"]),
    "numéro par publication et numéro": (
        "SELECT * FROM issue WHERE publicationcode = ? AND number = ?", ["fr/PM", "272"]),
    "numéros d'une publication": (
        "SELECT * FROM issue WHERE issuecode >= ? AND issuecode < ? AND publicationcode = ?",
        ["fr/PM ", "fr/PM!", "fr/PM"]),
    "histoires d'un auteur": (
        "SELECT sid FROM person_story WHERE code = ? ORDER BY date LIMIT 30", ["CB"]),
    "histoires d'un personnage": (
        "SELECT sid FROM character_story WHERE code = ? ORDER BY date LIMIT 30", ["US"]),
    "titres (FTS, par popularité)": (
        "SELECT r.sid FROM (SELECT rowid FROM fts_story WHERE fts_story MATCH ? ORDER BY rowid "
        "LIMIT 6) t JOIN story_rank r ON r.rank = t.rowid", ['"picsou"*']),
    "résumés (FTS, par popularité)": (
        "SELECT rowid FROM fts_desc WHERE fts_desc MATCH ? LIMIT 6000", ['"lemming"*']),
    "souvenir : candidates": ("SELECT * FROM story_memory WHERE rank IN (1, 2, 3)", []),
    "nom exact": (
        "SELECT code, name, weight FROM name_index WHERE norm = ? AND kind = 'c' ORDER BY weight DESC LIMIT 1",
        ["picsou"]),
    "code d'histoire": (
        "SELECT sid FROM story_code WHERE code >= ? AND code < ? LIMIT 6", ["wos386", "wos386￿"]),
    "parutions récentes d'un pays": (
        "SELECT * FROM issue_latest WHERE countrycode = ? AND date <= ? ORDER BY date DESC LIMIT 36",
        ["fr", "2100"]),
    "parues tel mois, les plus publiées": (
        "SELECT sid FROM story_search WHERE date >= ? AND date < ? AND kind IN ('n', 'k') "
        "ORDER BY pubs DESC LIMIT 10", ["1950-10", "1950-10~"]),
    "histoire du jour": ("SELECT storycode FROM story_pick WHERE lang = ? AND n = ?", ["fr", 42]),
    "recherche sans critère": (
        "SELECT s.sid FROM story_search s WHERE s.kind = 'n' ORDER BY s.pubs DESC, s.sid LIMIT 30", []),
    "filtres, les plus récentes": (
        "SELECT s.sid FROM story_search s WHERE s.kind = 'n' AND s.date < ':' "
        "ORDER BY s.date DESC, s.sid LIMIT 30", []),
    "inédits d'un pays": (
        "SELECT s.sid FROM story_search s WHERE s.sid IN (SELECT sid FROM person_story WHERE code = 'CB') "
        "AND NOT EXISTS (SELECT 1 FROM story_country x WHERE x.countrycode = 'fr' AND x.sid = s.sid) "
        "ORDER BY s.pubs DESC LIMIT 30", []),
    "noms d'auteurs": ("SELECT code, name FROM person_label WHERE code IN ('CB', 'DR')", []),
    "noms de personnages": (
        "SELECT code, lang, name FROM character_label WHERE code IN ('US', 'DD') AND lang IN ('fr', '')", []),
    "titres de publications": ("SELECT code, title FROM publication_label WHERE code IN ('fr/PM', 'it/TL')", []),
    "auteurs d'un pays": (
        "SELECT code FROM person WHERE nationality = ? AND prints > 0 ORDER BY prints DESC LIMIT 60", ["fr"]),
}


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    one = lambda sql, *a: db.execute(sql, a).fetchone()

    print("[check] contenu")
    stats = one("SELECT value FROM meta WHERE key = 'stats'")
    check("métadonnées présentes", bool(stats))
    n = one("SELECT COUNT(*) FROM story")[0]
    check("histoires", n > 300_000, f"{n:,}")
    n = one("SELECT COUNT(*) FROM issue")[0]
    check("numéros", n > 200_000, f"{n:,}")
    n = one("SELECT COUNT(*) FROM toc")[0]
    check("entrées de sommaire", n > 1_500_000, f"{n:,}")
    row = one("SELECT title, pubs, creators FROM story WHERE storycode = 'W OS  386-02'")
    check("Only A Poor Old Man", bool(row) and row[1] > 100 and "CB" in (row[2] or ""), str(row))
    doc = one("SELECT doc FROM story_doc WHERE storycode = 'W OS  386-02'")
    import json
    d = json.loads(doc[0]) if doc else {}
    check("document de fiche", len(d.get("titles") or {}) > 10 and len(d.get("chars") or []) >= 3,
          f"{len(d.get('titles') or {})} titres, {len(d.get('chars') or [])} personnages")
    row = one("SELECT name, stories FROM person WHERE code = 'CB'")
    # Des histoires, pas ses couvertures ni les articles sur lui : le nombre affiché partout.
    check("Carl Barks", bool(row) and 850 < row[1] < 950, str(row))
    row = one("SELECT name FROM person WHERE prints > 0 AND code <> '?' ORDER BY prints DESC LIMIT 1")
    check("auteur le plus publié", bool(row) and row[0] == "Carl Barks", str(row))
    for lang in ("fr", "en", "de", "it", "es", "pt-br", "nl"):
        n = one(f"SELECT COUNT(*) FROM story_pick WHERE lang = '{lang}'")[0]
        check(f"histoires du jour, {lang}", n >= 365, str(n))
    n = one("SELECT COUNT(*) FROM saga WHERE lang = 'fr'")[0]
    check("sagas en français", n > 50, str(n))
    n = one("SELECT COUNT(*) FROM newsstand WHERE countrycode = 'fr'")[0]
    check("en kiosque autrefois", n >= 8, str(n))
    row = one("SELECT t.title FROM story s JOIN story_title t ON t.sid = s.sid AND t.lang = 'fr' WHERE s.storycode = 'AR 102'")
    check("titre le plus connu, pas le plus vieux", bool(row) and row[0].lower().startswith("le fils du soleil"), str(row))
    row = one("SELECT s.date FROM character c JOIN story s ON s.sid = c.first_sid WHERE c.code = 'DD'")
    check("première apparition de Donald", bool(row) and row[0].startswith("1934"), str(row))
    row = one("SELECT COUNT(*) FROM toc WHERE issuecode = 'fr/PM  272'")
    check("sommaire de Picsou Magazine 272", row[0] > 3, str(row[0]))
    hits = db.execute(
        "SELECT COUNT(*) FROM fts_story WHERE fts_story MATCH '\"poor\" \"old\" \"man\"'").fetchone()[0]
    check("recherche plein texte", hits > 0, f"{hits} résultats")
    hits = db.execute("SELECT COUNT(*) FROM fts_person WHERE fts_person MATCH '\"rosa\"'").fetchone()[0]
    check("recherche d'auteur (trigrammes)", hits > 0, f"{hits} résultats")
    for name, code in (("geo trouvetou", "GY"), ("prof pardal", "GY"), ("riri", "HDL"), ("fifi", "HDL"),
                       ("june", "AMJ"), ("tic et tac", "CD"), ("horace", "HH"), ("blanche neige", "SW")):
        row = one(f"SELECT code FROM name_index WHERE norm = '{name}' AND kind = 'c' ORDER BY weight DESC")
        check(f"nom d'un personnage : {name}", bool(row) and row[0] == code, str(row))
    row = one("SELECT code FROM name_index WHERE norm = 'barks' AND kind = 'p' ORDER BY weight DESC")
    check("nom de famille d'un auteur", bool(row) and row[0] == "CB", str(row))
    row = one("SELECT code FROM name_index WHERE norm = 'van horn' AND kind = 'p' ORDER BY weight DESC")
    check("nom de famille à particule", bool(row) and row[0] == "WVH", str(row))
    row = one("SELECT name FROM character_label WHERE code = 'US' AND lang = 'pt-br'")
    check("noms en portugais", bool(row) and "Patinhas" in row[0], str(row))
    n = one("SELECT COUNT(*) FROM character_label WHERE name LIKE '%\\,%'")[0]
    check("noms sans échappement", n == 0, str(n))
    for word in ("oeufs", "strasse"):
        n = one(f"SELECT COUNT(*) FROM fts_story WHERE fts_story MATCH '{word}'")[0]
        check(f"mot tapé sans lettre spéciale : {word}", n >= 10, str(n))
    # Classements, comparés au même compte refait à la main.
    for label, key, ref in (
        ("premier dessinateur de Géo Trouvetou", ("character", "GY", "stories", "artist"),
         "SELECT j.personcode, COUNT(DISTINCT x.sid) AS n FROM story_char c JOIN story x ON x.sid = c.sid "
         "JOIN story_job j ON j.sid = c.sid AND j.role = 'a' "
         "WHERE c.charactercode = 'GY' AND x.kind IN ('n', 'k') GROUP BY 1 ORDER BY n DESC LIMIT 1"),
        ("premier pays de Dingo", ("character", "GO", "stories", "country"),
         "SELECT p.countrycode, COUNT(*) AS n FROM story_country p JOIN story x ON x.sid = p.sid "
         "WHERE x.kind IN ('n', 'k') AND p.sid IN (SELECT sid FROM story_char WHERE charactercode = 'GO') "
         "GROUP BY 1 ORDER BY n DESC LIMIT 1"),
    ):
        row = one("SELECT other, total FROM ranking WHERE scope = '%s' AND code = '%s' AND what = '%s' "
                  "AND \"by\" = '%s' AND rank = 1" % key)
        want = one(ref)
        check(label, bool(row) and tuple(row) == tuple(want), str(tuple(row or ())))
    row = one("SELECT m.title, m.chars, m.text FROM fts_desc f JOIN story_memory m ON m.rank = f.rowid "
              "WHERE fts_desc MATCH '\"flipism\"' ORDER BY m.rank LIMIT 1")
    check("histoire retrouvée par son résumé", bool(row) and row[0] == "Flip Decision" and "|DD|" in row[1] and bool(row[2]), str(row)[:80])
    n = one("SELECT COUNT(*) FROM toc WHERE first = 1")[0]
    check("premières parutions", n > 100_000, f"{n:,}")
    row = one("SELECT years FROM person WHERE code = 'CB'")
    check("histogramme par année", bool(row and row[0] and row[0].startswith("19")), (row[0] or "")[:40] if row else "")
    row = one("SELECT pubs FROM story WHERE storycode = 'W OS  386-02'")
    n_issues = one("SELECT COUNT(DISTINCT issuecode) FROM story_pub WHERE sid = "
                   "(SELECT sid FROM story WHERE storycode = 'W OS  386-02')")[0]
    check("parutions = numéros distincts", bool(row) and row[0] == n_issues, f"{row[0] if row else None} / {n_issues}")
    n = one("SELECT COUNT(*) FROM issue_latest WHERE countrycode = 'fr'")[0]
    check("derniers numéros précalculés", n >= 40, str(n))
    imgs = one("SELECT COUNT(*) FROM issue WHERE img IS NOT NULL")[0]
    check("couvertures", imgs > 100_000, f"{imgs:,}")

    print("\n[check] plans des requêtes chaudes")
    for label, (sql, params) in HOT.items():
        plan = db.execute("EXPLAIN QUERY PLAN " + sql, params).fetchall()
        text = " | ".join(r[3] for r in plan)
        scans = [t for t in re.findall(r"SCAN (\w+)", text) if t in BIG]
        # Un parcours d'index couvrant est un parcours d'intervalle, pas de table.
        bad = [s for s in scans if f"SCAN {s} USING COVERING INDEX" not in text]
        check(label, not bad, text[:160] if bad else "")

    db.close()
    if FAILURES:
        print(f"\n[check] {len(FAILURES)} échec(s) : {', '.join(FAILURES)}")
        return 1
    print("\n[check] tout est bon")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
