#!/usr/bin/env python3
"""
build_db.py — Construit la base SQLite publiée par InducksButBetter, à partir du dump ISV.

La base n'est jamais téléchargée en entier par le visiteur : elle est découpée en tranches
statiques et le navigateur ne lit que les pages SQLite dont une requête a besoin. Le coût
d'une page du site n'est donc pas le CPU mais le nombre d'allers-retours réseau, et le
schéma ci-dessous est entièrement dessiné pour le réduire :

  1. Chaque écran lit des tables REGROUPÉES sur sa clé d'accès (WITHOUT ROWID) : la liste des
     histoires d'un auteur, le sommaire d'un numéro, les parutions d'une histoire sont des
     lignes contiguës, lues en une ou deux requêtes au lieu d'une par ligne.
  2. Les histoires ont un identifiant entier `sid` (ordre des codes). Les listes stockent ce
     `sid` (1 à 3 octets) plutôt que le code texte, et les fiches compactes se lisent par
     rowid.
  3. Les textes longs (commentaires, résumés, descriptions) vivent dans des tables à part,
     pour que les fiches compactes restent denses (plus de lignes par page lue).
  4. Les recherches plein texte sont des tables FTS5 SANS CONTENU (rowid = sid) : l'index
     sans le texte dupliqué.

Deux étapes :
  - staging : chargement brut des ISV utiles dans une base de travail (texte, sans clé),
  - final   : construction des tables publiées par requêtes sur la base de travail.

Usage :
    python scripts/build_db.py data/isv data/inducks.sqlite
    python scripts/build_db.py data/isv data/inducks.sqlite --staging /tmp/staging.sqlite
    python scripts/build_db.py --upgrade data/inducks.sqlite
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sqlite3
import sys
import time
import unicodedata

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# --------------------------------------------------------------------------------------
# Tables ISV chargées en staging. Tout le reste du dump est ignoré.
# --------------------------------------------------------------------------------------
ISV_TABLES = [
    "inducks_story", "inducks_storyversion", "inducks_entry", "inducks_issue",
    "inducks_publication", "inducks_publicationname", "inducks_person",
    "inducks_personalias", "inducks_personurl", "inducks_character",
    "inducks_charactername", "inducks_characteralias", "inducks_appearance",
    "inducks_storyjob", "inducks_storydescription", "inducks_storyheader",
    "inducks_storysubseries", "inducks_subseries", "inducks_subseriesname",
    "inducks_universe", "inducks_universename", "inducks_ucrelation", "inducks_country",
    "inducks_countryname", "inducks_publisher", "inducks_publishingjob",
    "inducks_issuejob", "inducks_issuecollecting", "inducks_entryurl",
    "inducks_storycodes", "inducks_substory", "inducks_storyreference",
    "inducks_referencereason", "inducks_referencereasonname",
    "inducks_herocharacter", "inducks_storyurl", "inducks_site",
]

#: Index de travail sur la base de staging (accélèrent la construction, non publiés).
STAGING_INDEXES = [
    ("inducks_story", ["storycode"]),
    ("inducks_storyversion", ["storyversioncode"]),
    ("inducks_storyversion", ["storycode"]),
    ("inducks_entry", ["storyversioncode"]),
    ("inducks_entry", ["issuecode"]),
    ("inducks_entry", ["entrycode"]),
    ("inducks_issue", ["issuecode"]),
    ("inducks_publication", ["publicationcode"]),
    ("inducks_person", ["personcode"]),
    ("inducks_character", ["charactercode"]),
    ("inducks_appearance", ["storyversioncode"]),
    ("inducks_storyjob", ["storyversioncode"]),
    ("inducks_entryurl", ["entrycode"]),
    ("inducks_storydescription", ["storyversioncode"]),
    ("inducks_publishingjob", ["issuecode"]),
    ("inducks_herocharacter", ["storycode"]),
]

BATCH = 50_000


def human(n: float) -> str:
    for unit in ("o", "Ko", "Mo", "Go"):
        if n < 1024:
            return f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} To"


def norm(text):
    """Minuscules sans accents — la même transformation que src/lib/text.ts côté client."""
    if text is None:
        return None
    plain = "".join(
        c for c in unicodedata.normalize("NFD", str(text).casefold())
        if not unicodedata.combining(c)
    )
    # « œufs » se tape « oeufs » : le clavier français n'a pas de œ.
    return plain.replace("œ", "oe").replace("æ", "ae")


def spell(text):
    """Les lettres que FTS5 ne ramène pas à leur forme tapée (il s'occupe des accents) : comme norm()."""
    if text is None:
        return None
    for letter, typed in (("œ", "oe"), ("Œ", "OE"), ("æ", "ae"), ("Æ", "AE"), ("ß", "ss")):
        text = text.replace(letter, typed)
    return text


def namekey(text):
    """Clé d'un nom : sans accents ni ponctuation (« Prof. Pardal », « Tic & Tac »).
    La même transformation que nameKey() dans src/lib/text.ts."""
    return " ".join("".join(c if c.isalnum() else " " for c in norm(text or "")).split())


def lastword(text):
    """Dernier mot d'un nom normalisé : « carl barks » -> « barks »."""
    return (text or "").split(" ")[-1]


PARTICLES = {"van", "von", "de", "del", "della", "dalla", "di", "da", "den", "der", "ten", "ter", "le", "la", "du", "des", "mac", "san"}


def longname(text):
    """Nom de famille à particule : « william van horn » -> « van horn » ; None s'il n'y en a pas."""
    words = (text or "").split(" ")
    at = len(words) - 1
    while at > 1 and words[at - 1] in PARTICLES:
        at -= 1
    return " ".join(words[at:]) if at < len(words) - 1 else None


def pack(code):
    """Code d'histoire compacté pour la recherche : minuscules, sans espaces."""
    if code is None:
        return None
    return "".join(str(code).lower().split())


# --------------------------------------------------------------------------------------
# Étape 1 : staging
# --------------------------------------------------------------------------------------

def read_header(path: str) -> list[str]:
    with open(path, encoding="utf-8", errors="replace") as fh:
        header = fh.readline().rstrip("\r\n").split("^")
    if header and header[-1] == "":
        header.pop()
    return header


def iter_rows(path: str, ncols: int):
    """Le format ISV termine chaque ligne par `^` et tronque les colonnes finales vides."""
    with open(path, encoding="utf-8", errors="replace", newline="") as fh:
        fh.readline()
        for line in fh:
            row = line.rstrip("\r\n").split("^")
            if row and row[-1] == "":
                row.pop()
            if len(row) < ncols:
                row += [""] * (ncols - len(row))
            elif len(row) > ncols:
                row = row[:ncols]
            # « Huey\\, Dewey and Louie » : l'export échappe parfois une ponctuation.
            yield [(v.replace("\\,", ",").replace("\\!", "!") if "\\" in v else v) if v != "" else None for v in row]


def build_staging(isv_dir: str, path: str) -> None:
    if os.path.exists(path):
        os.remove(path)
    db = sqlite3.connect(path)
    db.execute("PRAGMA journal_mode=OFF")
    db.execute("PRAGMA synchronous=OFF")
    db.execute("PRAGMA cache_size=-600000")
    t0 = time.time()
    for table in ISV_TABLES:
        fpath = os.path.join(isv_dir, table + ".isv")
        if not os.path.exists(fpath):
            print(f"  [!] {table}.isv absent — table vide")
            continue
        header = read_header(fpath)
        cols = ", ".join(f'"{c}"' for c in header)
        db.execute(f'CREATE TABLE "{table}" ({cols})')
        stmt = f'INSERT INTO "{table}" VALUES ({", ".join("?" * len(header))})'
        batch, n = [], 0
        for row in iter_rows(fpath, len(header)):
            batch.append(row)
            if len(batch) >= BATCH:
                db.executemany(stmt, batch)
                n += len(batch)
                batch.clear()
        if batch:
            db.executemany(stmt, batch)
            n += len(batch)
        print(f"  ok {table:<34} {n:>10,} lignes")
    db.commit()
    for table, cols in STAGING_INDEXES:
        name = "sx_" + table.replace("inducks_", "") + "_" + "_".join(cols)
        db.execute(f'CREATE INDEX "{name}" ON "{table}" ({", ".join(cols)})')
    db.commit()
    db.execute("ANALYZE")
    db.close()
    print(f"[staging] {human(os.path.getsize(path))} en {time.time() - t0:.0f}s\n")


# --------------------------------------------------------------------------------------
# Étape 2 : base publiée
# --------------------------------------------------------------------------------------
# Chaque entrée : (nom, DDL, [requêtes de remplissage]). Les requêtes lisent la base de
# staging attachée sous le nom `s`. L'ordre compte : une table peut dépendre des précédentes.

STEPS: list[tuple[str, str, list[str]]] = []


def step(name: str, ddl: str, *fill: str) -> None:
    STEPS.append((name, ddl, list(fill)))


# --- Tables de travail temporaires (dans la base finale, supprimées à la fin) -----------

step("_ver", """
    CREATE TABLE _ver (
        svc TEXT PRIMARY KEY, storycode TEXT, kind TEXT, entirepages INTEGER,
        num INTEGER, den INTEGER, rows INTEGER, cols INTEGER, what TEXT, plot TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO _ver
    SELECT storyversioncode, storycode, kind, CAST(entirepages AS INTEGER),
           CAST(brokenpagenumerator AS INTEGER), CAST(brokenpagedenominator AS INTEGER),
           CAST(rowsperpage AS INTEGER), CAST(columnsperpage AS INTEGER), what, plotsummary
    FROM s.inducks_storyversion WHERE storyversioncode IS NOT NULL""",
    "CREATE INDEX _ver_story ON _ver(storycode)")

# Version de référence : celle désignée par l'histoire, sinon la plus petite.
step("_ref", """
    CREATE TABLE _ref (storycode TEXT PRIMARY KEY, svc TEXT) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO _ref
    SELECT st.storycode, COALESCE(
        (SELECT v.svc FROM _ver v WHERE v.svc = st.originalstoryversioncode),
        (SELECT MIN(v.svc) FROM _ver v WHERE v.storycode = st.storycode))
    FROM s.inducks_story st WHERE st.storycode IS NOT NULL""")

# Toutes les entrées, avec la date et la langue de leur numéro. Base de presque tout.
step("_entry", """
    CREATE TABLE _entry (
        entrycode TEXT PRIMARY KEY, issuecode TEXT, storycode TEXT, svc TEXT,
        position TEXT, title TEXT, lang TEXT, date TEXT, countrycode TEXT,
        publicationcode TEXT, part TEXT, printedcode TEXT, changes TEXT, cut TEXT,
        minorchanges TEXT, missingpanels TEXT, mirrored TEXT, sideways TEXT,
        uncertain TEXT, comment TEXT, includedin TEXT, printedhero TEXT, reallytitle TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO _entry
    SELECT e.entrycode, e.issuecode, v.storycode, e.storyversioncode, e.position,
           NULLIF(TRIM(e.title), ''), COALESCE(e.languagecode, p.languagecode),
           i.oldestdate, p.countrycode, i.publicationcode, e.part, e.printedcode,
           e.changes, e.cut, e.minorchanges, e.missingpanels, e.mirrored, e.sideways,
           e.identificationuncertain, e.entrycomment, e.includedinentrycode, e.printedhero,
           e.reallytitle
    FROM s.inducks_entry e
    LEFT JOIN _ver v ON v.svc = e.storyversioncode
    LEFT JOIN s.inducks_issue i ON i.issuecode = e.issuecode
    LEFT JOIN s.inducks_publication p ON p.publicationcode = i.publicationcode
    WHERE e.entrycode IS NOT NULL AND e.issuecode IS NOT NULL""",
    "CREATE INDEX _entry_story ON _entry(storycode, date)",
    "CREATE INDEX _entry_issue ON _entry(issuecode, position)")

# Première image de chaque entrée (vignette) : priorité au site webusers, puis page 1.
step("_thumb", """
    CREATE TABLE _thumb (entrycode TEXT PRIMARY KEY, img TEXT) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO _thumb
    SELECT entrycode, CASE WHEN sitecode = 'webusers' THEN url ELSE sitecode || '|' || url END
    FROM (
        SELECT entrycode, sitecode, url, ROW_NUMBER() OVER (
            PARTITION BY entrycode
            ORDER BY CASE WHEN sitecode = 'webusers' THEN 0
                          WHEN sitecode LIKE 'thumbnails%' THEN 2 ELSE 1 END,
                     CAST(pagenumber AS INTEGER)) AS rn
        FROM s.inducks_entryurl
        WHERE entrycode IS NOT NULL AND url IS NOT NULL AND sitecode IS NOT NULL
    ) WHERE rn = 1""")

# Crédits par version, au format compact « rôle:code » séparés par « ; ».
step("_cred", """
    CREATE TABLE _cred (svc TEXT PRIMARY KEY, creators TEXT) WITHOUT ROWID""", """
    INSERT INTO _cred
    SELECT svc, GROUP_CONCAT(role || ':' || personcode, ';') FROM (
        SELECT DISTINCT sj.storyversioncode AS svc, sj.plotwritartink AS role, sj.personcode
        FROM s.inducks_storyjob sj
        WHERE sj.storyversioncode IS NOT NULL AND sj.personcode IS NOT NULL
          AND sj.plotwritartink IS NOT NULL
        ORDER BY 1, CASE sj.plotwritartink WHEN 'p' THEN 0 WHEN 'w' THEN 1 WHEN 'a' THEN 2
                     WHEN 'i' THEN 3 ELSE 4 END
    ) GROUP BY svc""")

# --- Histoires --------------------------------------------------------------------------

step("story", """
    CREATE TABLE story (
        sid        INTEGER PRIMARY KEY,
        storycode  TEXT NOT NULL,
        title      TEXT,     -- titre de l'histoire, ou à défaut le premier titre publié
        date       TEXT,     -- première publication (AAAA, AAAA-MM ou AAAA-MM-JJ)
        kind       TEXT,     -- n histoire, g gag, c couverture, i illustration, a article…
        pages      INTEGER,
        num        INTEGER,  -- fraction de page : num/den
        den        INTEGER,
        rows       INTEGER,  -- strips par page
        hero       TEXT,     -- code du héros principal
        creators   TEXT,     -- « rôle:code;… » de la version de référence
        img        TEXT,     -- vignette de la première page
        pubs       INTEGER,  -- nombre de parutions
        countries  INTEGER,  -- nombre de pays
        header     TEXT,     -- code d'en-tête de série (storyheader)
        parts      INTEGER   -- nombre de parties si histoire à épisodes
    )""", """
    INSERT INTO story (storycode, title, date, kind, pages, num, den, rows, hero)
    SELECT st.storycode,
           COALESCE(NULLIF(NULLIF(TRIM(st.title), ''), 'Untitled'),
                    (SELECT e.title FROM _entry e
                     WHERE e.storycode = st.storycode AND e.title IS NOT NULL
                     ORDER BY e.date, e.entrycode LIMIT 1)),
           st.firstpublicationdate, v.kind, v.entirepages, v.num, v.den, v.rows,
           (SELECT h.charactercode FROM s.inducks_herocharacter h
            WHERE h.storycode = st.storycode
            ORDER BY CAST(h.number AS INTEGER) LIMIT 1)
    FROM s.inducks_story st
    LEFT JOIN _ref r ON r.storycode = st.storycode
    LEFT JOIN _ver v ON v.svc = r.svc
    WHERE st.storycode IS NOT NULL
    ORDER BY st.storycode""",
    "CREATE UNIQUE INDEX story_by_code ON story(storycode)",
    "UPDATE story SET header = (SELECT NULLIF(storyheadercode, '') FROM s.inducks_story st "
    "WHERE st.storycode = story.storycode)",
    "UPDATE story SET creators = (SELECT c.creators FROM _ref r JOIN _cred c ON c.svc = r.svc "
    "WHERE r.storycode = story.storycode)",
    # Une histoire sans crédit sur sa version de référence (cas des couvertures redessinées)
    # reprend ceux de n'importe quelle autre version.
    "UPDATE story SET creators = (SELECT c.creators FROM _ver v JOIN _cred c ON c.svc = v.svc "
    "WHERE v.storycode = story.storycode LIMIT 1) WHERE creators IS NULL",
)

# Parutions = numéros distincts : une histoire publiée en douze morceaux dans un même
# album n'y compte qu'une fois.
step("_pubcount", """
    CREATE TABLE _pubcount (storycode TEXT PRIMARY KEY, pubs INTEGER, countries INTEGER)
    WITHOUT ROWID""", """
    INSERT INTO _pubcount
    SELECT storycode, COUNT(DISTINCT issuecode), COUNT(DISTINCT countrycode) FROM _entry
    WHERE storycode IS NOT NULL GROUP BY storycode""",
    """UPDATE story SET pubs = COALESCE((SELECT pubs FROM _pubcount p
       WHERE p.storycode = story.storycode), 0),
       countries = COALESCE((SELECT countries FROM _pubcount p
       WHERE p.storycode = story.storycode), 0)""")

# Vignette : image rattachée à l'histoire elle-même, sinon première page de sa plus ancienne
# parution illustrée.
step("_simg", """
    CREATE TABLE _simg (storycode TEXT PRIMARY KEY, img TEXT) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO _simg
    SELECT storycode, CASE WHEN sitecode = 'webusers' THEN url ELSE sitecode || '|' || url END
    FROM (
        SELECT storycode, sitecode, url, ROW_NUMBER() OVER (
            PARTITION BY storycode
            ORDER BY CASE WHEN sitecode = 'webusers' THEN 0
                          WHEN sitecode LIKE 'thumbnails%' THEN 2 ELSE 1 END,
                     CAST(pagenumber AS INTEGER)) AS rn
        FROM s.inducks_entryurl
        WHERE storycode IS NOT NULL AND url IS NOT NULL AND sitecode IS NOT NULL
    ) WHERE rn = 1""", """
    INSERT OR IGNORE INTO _simg
    SELECT storycode, img FROM (
        SELECT e.storycode, t.img, ROW_NUMBER() OVER (
            PARTITION BY e.storycode ORDER BY e.date, e.entrycode) AS rn
        FROM _entry e JOIN _thumb t ON t.entrycode = e.entrycode
        WHERE e.storycode IS NOT NULL
    ) WHERE rn = 1""",
    "UPDATE story SET img = (SELECT img FROM _simg i WHERE i.storycode = story.storycode)")

# Textes longs, à part pour que `story` reste dense.
step("story_text", """
    CREATE TABLE story_text (
        sid INTEGER PRIMARY KEY, comment TEXT, plot TEXT, appsummary TEXT
    )""", """
    INSERT INTO story_text
    SELECT s2.sid, NULLIF(st.storycomment, ''), NULLIF(v.plot, ''), NULL
    FROM story s2
    JOIN s.inducks_story st ON st.storycode = s2.storycode
    LEFT JOIN _ref r ON r.storycode = s2.storycode
    LEFT JOIN _ver v ON v.svc = r.svc
    WHERE NULLIF(st.storycomment, '') IS NOT NULL OR NULLIF(v.plot, '') IS NOT NULL""")

# Titre par langue : celui sous lequel l'histoire a le plus souvent paru, donc celui qu'on
# connaît (« Le Fils du soleil », pas « Trésor de Témèmpacap »). Majuscules et ponctuation ne
# font pas deux titres ; à égalité, le plus récent. Duckdle suit la même règle (build_data.py).
# Un recueil de vieux numéros recompte leurs vieux titres : il ne vaut presque rien (n = 1/1000).
step("_title", """
    CREATE TABLE _title (sid INTEGER, lang TEXT, key TEXT, title TEXT, date TEXT, n REAL)""", """
    INSERT INTO _title
    SELECT st.sid, e.lang, namekey(e.title), e.title, CASE WHEN e.date GLOB '[0-9]*' THEN e.date ELSE '' END,
           CASE WHEN e.date GLOB '[0-9]*' AND c.a IS NULL THEN 1 ELSE 0.001 END
    FROM _entry e JOIN story st ON st.storycode = e.storycode
    LEFT JOIN (SELECT DISTINCT collectingissuecode AS a FROM s.inducks_issuecollecting) c ON c.a = e.issuecode
    WHERE namekey(e.title) <> '' AND e.title IS NOT NULL AND e.lang IS NOT NULL AND e.reallytitle IS NOT 'N'""",
    "CREATE INDEX _title_key ON _title(sid, lang, key, title, date, n)")

step("story_title", """
    CREATE TABLE story_title (
        sid INTEGER, lang TEXT, title TEXT,
        img TEXT,  -- première page parue dans cette langue, si ce n'est pas déjà celle de story
        PRIMARY KEY (sid, lang)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_title (sid, lang, title)
    SELECT sid, lang, title FROM (
        SELECT sid, lang, title, ROW_NUMBER() OVER (
            PARTITION BY sid, lang ORDER BY alike DESC, latest DESC, n DESC, last DESC, title) AS rn
        FROM (SELECT sid, lang, title, n, last,
                     SUM(n) OVER (PARTITION BY sid, lang, key) AS alike,
                     MAX(last) OVER (PARTITION BY sid, lang, key) AS latest
              FROM (SELECT sid, lang, key, title, SUM(n) AS n, MAX(date) AS last
                    FROM _title GROUP BY sid, lang, key, title))
    ) WHERE rn = 1""",
    # La planche la plus récente : mieux scannée, et c'est l'édition qu'on trouve encore.
    """UPDATE story_title SET img = (
         SELECT t.img FROM story st JOIN _entry e ON e.storycode = st.storycode JOIN _thumb t ON t.entrycode = e.entrycode
         WHERE st.sid = story_title.sid AND st.kind IN ('n', 'k') AND e.lang = story_title.lang
           AND COALESCE(e.part, '') IN ('', '1')
         ORDER BY e.date DESC, e.entrycode LIMIT 1)""",
    "UPDATE story_title SET img = NULL WHERE img = (SELECT s2.img FROM story s2 WHERE s2.sid = story_title.sid)")

# Filtrage et tri de la recherche : une table étroite, lisible en balayage si besoin.
step("story_search", """
    CREATE TABLE story_search (
        sid   INTEGER PRIMARY KEY,
        date  TEXT,
        kind  TEXT,
        pages REAL,
        pubs  INTEGER,
        hero  TEXT
    )""", """
    INSERT INTO story_search
    SELECT sid, date, kind,
           COALESCE(pages, 0) + CASE WHEN den > 0 THEN 1.0 * num / den ELSE 0 END,
           pubs, hero
    FROM story""",
    # Index couvrant (sid est la clé) : « parues tel mois, les plus publiées » sans lire la table.
    "CREATE INDEX story_search_date ON story_search(date, kind, pubs)",
    # (pubs, kind) : « les plus publiées » sans critère se lit dans l'index seul.
    "CREATE INDEX story_search_pubs ON story_search(pubs, kind)")

# Rang de popularité : l'index plein texte des titres est numéroté dans cet ordre, si bien
# que les N premiers résultats d'une recherche sont les N histoires les plus publiées, lus
# sans parcourir tous les résultats (FTS5 rend ses rowid dans l'ordre croissant).
step("story_rank", """
    CREATE TABLE story_rank (rank INTEGER PRIMARY KEY, sid INTEGER NOT NULL)""", """
    INSERT INTO story_rank (sid)
    SELECT sid FROM story ORDER BY pubs DESC, countries DESC, sid""")

# Codes alternatifs et compactés : « wos386-02 », « idmr3-1 »… pour l'autocomplétion.
step("story_code", """
    CREATE TABLE story_code (code TEXT, sid INTEGER, PRIMARY KEY (code, sid)) WITHOUT ROWID""",
    "INSERT OR IGNORE INTO story_code SELECT pack(storycode), sid FROM story",
    """INSERT OR IGNORE INTO story_code
       SELECT pack(c.alternativecode), st.sid FROM s.inducks_storycodes c
       JOIN story st ON st.storycode = c.storycode
       WHERE c.alternativecode IS NOT NULL""")

step("story_pub", """
    CREATE TABLE story_pub (
        sid INTEGER, date TEXT, issuecode TEXT, pos TEXT, pub TEXT, title TEXT, lang TEXT,
        part TEXT, PRIMARY KEY (sid, date, issuecode, pos)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_pub
    SELECT st.sid, COALESCE(e.date, ''), e.issuecode, COALESCE(e.position, ''),
           e.publicationcode, e.title, e.lang, e.part
    FROM _entry e JOIN story st ON st.storycode = e.storycode""",
    )

# Pays de parution (pour « publiée / jamais publiée en … »).
step("story_country", """
    CREATE TABLE story_country (
        countrycode TEXT, sid INTEGER, first TEXT, PRIMARY KEY (countrycode, sid)
    ) WITHOUT ROWID""", """
    INSERT INTO story_country
    SELECT e.countrycode, st.sid, MIN(e.date) FROM _entry e
    JOIN story st ON st.storycode = e.storycode
    WHERE e.countrycode IS NOT NULL GROUP BY e.countrycode, st.sid""")

# Crédits complets (toutes versions confondues).
step("story_job", """
    CREATE TABLE story_job (
        sid INTEGER, personcode TEXT, role TEXT, PRIMARY KEY (sid, personcode, role)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_job
    SELECT st.sid, sj.personcode, sj.plotwritartink
    FROM s.inducks_storyjob sj
    JOIN _ver v ON v.svc = sj.storyversioncode
    JOIN story st ON st.storycode = v.storycode
    WHERE sj.personcode IS NOT NULL AND sj.plotwritartink IS NOT NULL""")

# Personnages d'une histoire.
step("story_char", """
    CREATE TABLE story_char (
        sid INTEGER, charactercode TEXT, n INTEGER, comment TEXT,
        PRIMARY KEY (sid, charactercode)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_char
    SELECT st.sid, a.charactercode, MIN(CAST(a.number AS INTEGER)),
           MAX(NULLIF(a.appearancecomment, ''))
    FROM s.inducks_appearance a
    JOIN _ver v ON v.svc = a.storyversioncode
    JOIN story st ON st.storycode = v.storycode
    WHERE a.charactercode IS NOT NULL
    GROUP BY st.sid, a.charactercode""")

# Descriptions par langue (toutes versions confondues, la référence d'abord).
step("story_desc", """
    CREATE TABLE story_desc (
        sid INTEGER, lang TEXT, text TEXT, PRIMARY KEY (sid, lang)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_desc
    SELECT st.sid, d.languagecode, d.desctext
    FROM s.inducks_storydescription d
    JOIN _ver v ON v.svc = d.storyversioncode
    JOIN story st ON st.storycode = v.storycode
    LEFT JOIN _ref r ON r.storycode = v.storycode
    WHERE d.languagecode IS NOT NULL AND NULLIF(d.desctext, '') IS NOT NULL
    ORDER BY CASE WHEN r.svc = v.svc THEN 0 ELSE 1 END""")

# Histoires à épisodes : partie -> tout, et tout -> parties.
step("story_part", """
    CREATE TABLE story_part (
        super INTEGER, part TEXT, sid INTEGER, title TEXT, date TEXT,
        PRIMARY KEY (super, sid)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_part
    SELECT sup.sid, ss.part, sub.sid, NULLIF(ss.title, ''), ss.firstpublicationdate
    FROM s.inducks_substory ss
    JOIN story sup ON sup.storycode = ss.superstorycode
    JOIN story sub ON sub.storycode = ss.storycode""",
    "CREATE INDEX story_part_sid ON story_part(sid)",
    """UPDATE story SET parts = (SELECT COUNT(*) FROM story_part p WHERE p.super = story.sid)
       WHERE sid IN (SELECT super FROM story_part)""")

# Références croisées entre histoires, dans les deux sens.
step("story_ref", """
    CREATE TABLE story_ref (
        sid INTEGER, other INTEGER, dir TEXT, reason INTEGER,
        PRIMARY KEY (sid, dir, other, reason)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_ref
    SELECT a.sid, b.sid, 'out', CAST(r.referencereasonid AS INTEGER)
    FROM s.inducks_storyreference r
    JOIN story a ON a.storycode = r.fromstorycode
    JOIN story b ON b.storycode = r.tostorycode""", """
    INSERT OR IGNORE INTO story_ref
    SELECT b.sid, a.sid, 'in', CAST(r.referencereasonid AS INTEGER)
    FROM s.inducks_storyreference r
    JOIN story a ON a.storycode = r.fromstorycode
    JOIN story b ON b.storycode = r.tostorycode""")

step("ref_reason", """
    CREATE TABLE ref_reason (
        id INTEGER, lang TEXT, text TEXT, PRIMARY KEY (id, lang)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO ref_reason
    SELECT CAST(referencereasonid AS INTEGER), 'en', referencereasontext
    FROM s.inducks_referencereason WHERE referencereasontext IS NOT NULL""", """
    INSERT OR IGNORE INTO ref_reason
    SELECT CAST(referencereasonid AS INTEGER), languagecode, referencereasontranslation
    FROM s.inducks_referencereasonname
    WHERE languagecode IS NOT NULL AND referencereasontranslation IS NOT NULL""")

# Liens externes d'une histoire (guides, sites spécialisés).
step("story_url", """
    CREATE TABLE story_url (
        sid INTEGER, site TEXT, url TEXT, PRIMARY KEY (sid, site, url)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO story_url
    SELECT st.sid, u.sitecode, COALESCE(si.urlbase, '') || u.url
    FROM s.inducks_storyurl u
    JOIN story st ON st.storycode = u.storycode
    LEFT JOIN s.inducks_site si ON si.sitecode = u.sitecode
    WHERE u.url IS NOT NULL""")

step("site", """
    CREATE TABLE site (sitecode TEXT PRIMARY KEY, name TEXT, urlbase TEXT) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO site SELECT sitecode, sitename, urlbase FROM s.inducks_site
    WHERE sitecode IS NOT NULL""")

# --- Séries ------------------------------------------------------------------------------

step("storyheader", """
    CREATE TABLE storyheader (
        code TEXT PRIMARY KEY, title TEXT, countrycode TEXT, comment TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO storyheader
    SELECT storyheadercode, title, countrycode, NULLIF(storyheadercomment, '')
    FROM s.inducks_storyheader WHERE storyheadercode IS NOT NULL""")

# « Histoires », partout sur le site : histoires et strips de journaux. Une couverture, un jeu ou
# un article n'en est pas une ; `entries` les compte tous, pour savoir qu'une fiche n'est pas vide.
REAL = "x.kind IN ('n', 'k')"
DATED = "x.date GLOB '[0-9][0-9][0-9][0-9]*'"


def counts_sql(table: str, rel: str, extra: str = "") -> str:
    """Nombre d'histoires, d'entrées, et première et dernière année d'une fiche."""
    of = f"FROM {rel} x WHERE x.code = {table}.code {extra}"
    return f"""UPDATE {table} SET
        stories = (SELECT COUNT(*) {of} AND {REAL}),
        entries = (SELECT COUNT(*) {of}),
        first = COALESCE((SELECT MIN(x.date) {of} AND {REAL} AND {DATED}), (SELECT MIN(x.date) {of} AND {DATED})),
        last = COALESCE((SELECT MAX(x.date) {of} AND {REAL} AND {DATED}), (SELECT MAX(x.date) {of} AND {DATED}))"""


YEARS_SQL = """UPDATE {table} SET years = (
    SELECT GROUP_CONCAT(y || ':' || n, ',') FROM (
        SELECT substr(x.date, 1, 4) AS y, COUNT(*) AS n FROM {rel} x
        WHERE x.code = {table}.code AND x.kind IN ('n', 'k') AND x.date GLOB '[0-9][0-9][0-9][0-9]*' {extra}
        GROUP BY y ORDER BY y))"""


step("subseries", """
    CREATE TABLE subseries (
        code TEXT PRIMARY KEY, name TEXT, official INTEGER, comment TEXT, category TEXT,
        stories INTEGER, entries INTEGER, first TEXT, last TEXT, img TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO subseries (code, name, official, comment, category)
    SELECT subseriescode, subseriesname, official = 'Y', NULLIF(subseriescomment, ''),
           NULLIF(subseriescategory, '')
    FROM s.inducks_subseries WHERE subseriescode IS NOT NULL""")

step("subseries_name", """
    CREATE TABLE subseries_name (
        code TEXT, lang TEXT, name TEXT, preferred INTEGER, PRIMARY KEY (code, lang, name)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO subseries_name
    SELECT subseriescode, languagecode, subseriesname, preferred = 'Y'
    FROM s.inducks_subseriesname
    WHERE subseriescode IS NOT NULL AND languagecode IS NOT NULL AND subseriesname IS NOT NULL""")

step("subseries_story", """
    CREATE TABLE subseries_story (
        code TEXT, date TEXT, sid INTEGER, kind TEXT, PRIMARY KEY (code, date, sid)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO subseries_story
    SELECT ss.subseriescode, COALESCE(st.date, ''), st.sid, st.kind
    FROM s.inducks_storysubseries ss JOIN story st ON st.storycode = ss.storycode
    WHERE ss.subseriescode IS NOT NULL""",
    "CREATE INDEX subseries_story_sid ON subseries_story(sid)",
    counts_sql("subseries", "subseries_story"),
    """UPDATE subseries SET
         img = (SELECT st.img FROM subseries_story x JOIN story st ON st.sid = x.sid
                WHERE x.code = subseries.code AND st.img IS NOT NULL
                ORDER BY st.pubs DESC LIMIT 1)""")

# --- Fiche histoire en un seul document --------------------------------------------------
# La page d'une histoire lisait une vingtaine de tables (titres, résumés, crédits,
# personnages, versions, épisodes, références, liens…), chacune au prix d'une descente de
# B-arbre, soit 70 requêtes réseau à froid. Tout est ici réuni en un document JSON par
# histoire, regroupé par code : une seule descente (3 ou 4 requêtes) pour toute la fiche.
# Seuls les noms (auteurs, personnages, séries) restent résolus à part, sur de petites
# tables vite en cache.
step("story_doc", """
    CREATE TABLE story_doc (storycode TEXT PRIMARY KEY, sid INTEGER, doc TEXT) WITHOUT ROWID""", """
    INSERT INTO story_doc
    SELECT s.storycode, s.sid, json_patch('{}', json_object(
      'sid', s.sid, 'code', s.storycode, 'title', s.title, 'date', s.date, 'kind', s.kind,
      'pages', s.pages, 'num', s.num, 'den', s.den, 'hero', s.hero,
      'creators', s.creators, 'img', s.img, 'pubs', s.pubs, 'countries', s.countries,
      -- Numéro de première parution (le plus petit code parmi ceux de la même date).
      'first', json((SELECT json_array(e.issuecode, e.publicationcode) FROM _entry e
                     WHERE e.storycode = s.storycode AND e.date = s.date
                     ORDER BY e.issuecode LIMIT 1)),
      'comment', t.comment,
      'titles', json((SELECT json_group_object(lang, title) FROM story_title x WHERE x.sid = s.sid)),
      'desc', json((SELECT json_group_object(lang, text) FROM story_desc x WHERE x.sid = s.sid)),
      'jobs', json((SELECT json_group_array(json_array(personcode, role)) FROM story_job x
                    WHERE x.sid = s.sid)),
      'chars', json((SELECT json_group_array(json_array(charactercode, n, comment)) FROM (
                       SELECT * FROM story_char x WHERE x.sid = s.sid ORDER BY n, charactercode))),
      'parts', json((SELECT json_group_array(json_array(st.storycode, p.part,
                                                          COALESCE(p.title, st.title), p.date))
                     FROM (SELECT * FROM story_part p WHERE p.super = s.sid
                           ORDER BY CAST(p.part AS INTEGER), p.part) p
                     JOIN story st ON st.sid = p.sid)),
      'partOf', json((SELECT json_array(st.storycode, st.title, p.part) FROM story_part p
                      JOIN story st ON st.sid = p.super WHERE p.sid = s.sid LIMIT 1)),
      'series', json((SELECT json_group_array(code) FROM subseries_story x WHERE x.sid = s.sid)),
      'refs', json((SELECT json_group_array(json_array(st.storycode, st.title, st.kind, r.dir, r.reason))
                    FROM (SELECT * FROM story_ref r WHERE r.sid = s.sid) r
                    JOIN story st ON st.sid = r.other)),
      'links', json((SELECT json_group_array(json_array(u.site, si.name, u.url)) FROM story_url u
                     LEFT JOIN site si ON si.sitecode = u.site WHERE u.sid = s.sid))
    ))
    FROM story s LEFT JOIN story_text t ON t.sid = s.sid""")

# --- Personnages et univers -----------------------------------------------------------

step("character", """
    CREATE TABLE character (
        code TEXT PRIMARY KEY, name TEXT, official INTEGER, onetime INTEGER,
        heroonly INTEGER, comment TEXT, stories INTEGER, entries INTEGER, first TEXT, last TEXT,
        first_sid INTEGER, img TEXT, years TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO character (code, name, official, onetime, heroonly, comment)
    SELECT charactercode, charactername, official = 'Y', onetime = 'Y', heroonly = 'Y',
           NULLIF(charactercomment, '')
    FROM s.inducks_character WHERE charactercode IS NOT NULL""")

step("character_story", """
    CREATE TABLE character_story (
        code TEXT, date TEXT, sid INTEGER, kind TEXT, pubs INTEGER, PRIMARY KEY (code, date, sid)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO character_story
    SELECT sc.charactercode, COALESCE(st.date, ''), st.sid, st.kind, st.pubs
    FROM story_char sc JOIN story st ON st.sid = sc.sid""",
    counts_sql("character", "character_story"),
    YEARS_SQL.format(table="character", rel="character_story", extra=""),
    # Première apparition : la plus ancienne histoire ou le plus ancien strip (Donald, Dingo et
    # les neveux sont nés dans les journaux), datée au mois près et publiée au moins deux fois :
    # « Musse Pigg fyller 100 », datée « 1930 », n'est pas la naissance de Mickey.
    f"""UPDATE character SET first_sid = COALESCE(
         (SELECT x.sid FROM character_story x WHERE x.code = character.code AND {REAL}
            AND x.date GLOB '[0-9][0-9][0-9][0-9]-*' AND x.pubs >= 2
          ORDER BY substr(x.date || '-99', 1, 10) LIMIT 1),
         (SELECT x.sid FROM character_story x WHERE x.code = character.code AND {REAL} AND {DATED}
          ORDER BY x.date LIMIT 1))""")

step("character_name", """
    CREATE TABLE character_name (
        code TEXT, lang TEXT, name TEXT, preferred INTEGER, comment TEXT,
        PRIMARY KEY (code, lang, name)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO character_name
    SELECT charactercode, languagecode, charactername, preferred = 'Y',
           NULLIF(characternamecomment, '')
    FROM s.inducks_charactername
    WHERE charactercode IS NOT NULL AND languagecode IS NOT NULL AND charactername IS NOT NULL""")

step("character_alias", """
    CREATE TABLE character_alias (code TEXT, name TEXT, PRIMARY KEY (code, name)) WITHOUT ROWID""",
    """INSERT OR IGNORE INTO character_alias SELECT charactercode, charactername
       FROM s.inducks_characteralias WHERE charactercode IS NOT NULL AND charactername IS NOT NULL""")

step("universe", """
    CREATE TABLE universe (code TEXT PRIMARY KEY, comment TEXT, characters INTEGER) WITHOUT ROWID""",
    """INSERT OR IGNORE INTO universe SELECT universecode, NULLIF(universecomment, ''), 0
       FROM s.inducks_universe WHERE universecode IS NOT NULL""")

step("universe_name", """
    CREATE TABLE universe_name (code TEXT, lang TEXT, name TEXT, PRIMARY KEY (code, lang))
    WITHOUT ROWID""", """
    INSERT OR IGNORE INTO universe_name SELECT universecode, languagecode, universename
    FROM s.inducks_universename
    WHERE universecode IS NOT NULL AND languagecode IS NOT NULL AND universename IS NOT NULL""")

step("universe_character", """
    CREATE TABLE universe_character (
        universe TEXT, stories INTEGER, code TEXT, PRIMARY KEY (universe, stories, code)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO universe_character
    SELECT r.universecode, COALESCE(c.stories, 0), r.charactercode
    FROM s.inducks_ucrelation r LEFT JOIN character c ON c.code = r.charactercode
    WHERE r.universecode IS NOT NULL AND r.charactercode IS NOT NULL""",
    "CREATE INDEX universe_character_code ON universe_character(code)",
    """UPDATE universe SET characters = (SELECT COUNT(*) FROM universe_character u
       WHERE u.universe = universe.code)""")

# --- Auteurs ------------------------------------------------------------------------------

step("person", """
    CREATE TABLE person (
        code TEXT PRIMARY KEY, name TEXT, nationality TEXT, official INTEGER,
        birthname TEXT, born TEXT, bornplace TEXT, died TEXT, diedplace TEXT,
        comment TEXT, fake INTEGER, stories INTEGER, entries INTEGER, prints INTEGER, first TEXT,
        last TEXT, roles TEXT, img TEXT, years TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO person (code, name, nationality, official, birthname, born,
        bornplace, died, diedplace, comment, fake)
    SELECT personcode, fullname, NULLIF(nationalitycountrycode, ''), official = 'Y',
           NULLIF(birthname, ''), NULLIF(borndate, ''), NULLIF(bornplace, ''),
           NULLIF(deceaseddate, ''), NULLIF(deceasedplace, ''), NULLIF(personcomment, ''),
           isfake = 'Y'
    FROM s.inducks_person WHERE personcode IS NOT NULL""",
    "CREATE INDEX person_nationality ON person(nationality, prints)")

step("person_story", """
    CREATE TABLE person_story (
        code TEXT, date TEXT, sid INTEGER, roles TEXT, kind TEXT, pubs INTEGER,
        PRIMARY KEY (code, date, sid)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO person_story
    SELECT j.personcode, COALESCE(st.date, ''), j.sid, GROUP_CONCAT(j.role, ''), st.kind, st.pubs
    FROM (SELECT sid, personcode, role FROM story_job
          ORDER BY sid, personcode, CASE role WHEN 'p' THEN 0 WHEN 'w' THEN 1 WHEN 'a' THEN 2
                                     WHEN 'i' THEN 3 ELSE 4 END) j
    JOIN story st ON st.sid = j.sid
    GROUP BY j.personcode, j.sid""",
    # Le rôle « r » signale une histoire qui cite l'auteur sans qu'il y ait travaillé : il
    # ne compte ni dans le nombre d'histoires, ni dans les années d'activité.
    counts_sql("person", "person_story", "AND x.roles GLOB '*[pwai]*'"),
    # Parutions dans le monde de ses histoires d'au moins trois pages : l'ordre de la liste des
    # auteurs. Compter les histoires y mettait en tête ceux des strips quotidiens, loin devant Barks.
    f"""UPDATE person SET prints = (SELECT COALESCE(SUM(x.pubs), 0)
          FROM person_story x JOIN story_search st ON st.sid = x.sid
          WHERE x.code = person.code AND x.roles GLOB '*[pwai]*' AND {REAL} AND st.pages >= 3)""",
    # Histogramme compact « année:nombre,… » pour le graphique de la fiche auteur.
    YEARS_SQL.format(table="person", rel="person_story", extra="AND x.roles GLOB '*[pwai]*'"))

step("_roles", """
    CREATE TABLE _roles (code TEXT PRIMARY KEY, roles TEXT) WITHOUT ROWID""", """
    INSERT INTO _roles
    SELECT personcode, GROUP_CONCAT(role || ':' || n, ';') FROM (
        SELECT personcode, role, COUNT(*) AS n FROM story_job GROUP BY personcode, role
        ORDER BY personcode, n DESC
    ) GROUP BY personcode""",
    "UPDATE person SET roles = (SELECT roles FROM _roles r WHERE r.code = person.code)")

step("person_alias", """
    CREATE TABLE person_alias (code TEXT, name TEXT, official INTEGER, PRIMARY KEY (code, name))
    WITHOUT ROWID""", """
    INSERT OR IGNORE INTO person_alias
    SELECT personcode, TRIM(COALESCE(givenname, '') || ' ' || COALESCE(surname, '')),
           official = 'Y'
    FROM s.inducks_personalias
    WHERE personcode IS NOT NULL AND TRIM(COALESCE(givenname, '') || COALESCE(surname, '')) <> ''""")

step("person_url", """
    CREATE TABLE person_url (code TEXT, site TEXT, url TEXT, PRIMARY KEY (code, site, url))
    WITHOUT ROWID""", """
    INSERT OR IGNORE INTO person_url
    SELECT u.personcode, u.sitecode, COALESCE(si.urlbase, '') || u.url
    FROM s.inducks_personurl u LEFT JOIN s.inducks_site si ON si.sitecode = u.sitecode
    WHERE u.personcode IS NOT NULL AND u.url IS NOT NULL""")

step("country", """
    CREATE TABLE country (
        code TEXT PRIMARY KEY, name TEXT, lang TEXT, publications INTEGER, issues INTEGER,
        stories INTEGER
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO country (code, name, lang)
    SELECT countrycode, countryname, defaultlanguage FROM s.inducks_country
    WHERE countrycode IS NOT NULL""")

step("country_name", """
    CREATE TABLE country_name (code TEXT, lang TEXT, name TEXT, PRIMARY KEY (code, lang))
    WITHOUT ROWID""", """
    INSERT OR IGNORE INTO country_name SELECT countrycode, languagecode, countryname
    FROM s.inducks_countryname
    WHERE countrycode IS NOT NULL AND languagecode IS NOT NULL AND countryname IS NOT NULL""")

step("_issuepub", """
    CREATE TABLE _issuepub (issuecode TEXT PRIMARY KEY, publisherid TEXT) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO _issuepub SELECT issuecode, publisherid FROM s.inducks_publishingjob
    WHERE issuecode IS NOT NULL AND publisherid IS NOT NULL""")

step("_toccount", """
    CREATE TABLE _toccount (issuecode TEXT PRIMARY KEY, entries INTEGER, stories INTEGER)
    WITHOUT ROWID""", """
    INSERT INTO _toccount
    SELECT e.issuecode, COUNT(*), COUNT(DISTINCT CASE WHEN v.kind IN ('n', 'k') THEN e.storycode END)
    FROM _entry e LEFT JOIN _ver v ON v.svc = e.svc GROUP BY e.issuecode""")

step("_cover", """
    CREATE TABLE _cover (issuecode TEXT PRIMARY KEY, img TEXT) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO _cover
    SELECT issuecode, img FROM (
        SELECT e.issuecode, t.img, ROW_NUMBER() OVER (
            PARTITION BY e.issuecode ORDER BY e.position, e.entrycode) AS rn
        FROM _entry e JOIN _thumb t ON t.entrycode = e.entrycode
    ) WHERE rn = 1""")

step("issue", """
    CREATE TABLE issue (
        issuecode TEXT PRIMARY KEY, publicationcode TEXT, countrycode TEXT, number TEXT,
        title TEXT, size TEXT, pages INTEGER, price TEXT, printrun TEXT, attached TEXT,
        date TEXT, indexed INTEGER, comment TEXT, entries INTEGER, stories INTEGER,
        publisherid TEXT, img TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO issue
    SELECT i.issuecode, i.publicationcode, p.countrycode, i.issuenumber, NULLIF(i.title, ''),
           NULLIF(i.size, ''), CAST(NULLIF(i.pages, '') AS INTEGER), NULLIF(i.price, ''),
           NULLIF(i.printrun, ''), NULLIF(i.attached, ''), NULLIF(i.oldestdate, ''),
           i.fullyindexed = 'Y', NULLIF(i.issuecomment, ''), COALESCE(tc.entries, 0),
           COALESCE(tc.stories, 0), ip.publisherid, cv.img
    FROM s.inducks_issue i
    LEFT JOIN s.inducks_publication p ON p.publicationcode = i.publicationcode
    LEFT JOIN _toccount tc ON tc.issuecode = i.issuecode
    LEFT JOIN _issuepub ip ON ip.issuecode = i.issuecode
    LEFT JOIN _cover cv ON cv.issuecode = i.issuecode
    WHERE i.issuecode IS NOT NULL""",
    "CREATE INDEX issue_pubnum ON issue(publicationcode, number)",
    "CREATE INDEX issue_country_date ON issue(countrycode, date)",
    "CREATE INDEX issue_date ON issue(date)")

step("publication", """
    CREATE TABLE publication (
        code TEXT PRIMARY KEY, countrycode TEXT, lang TEXT, title TEXT, size TEXT,
        comment TEXT, circulation TEXT, fake INTEGER, issues INTEGER, first TEXT,
        last TEXT, img TEXT, title_norm TEXT
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO publication
    SELECT p.publicationcode, p.countrycode, p.languagecode, p.title, NULLIF(p.size, ''),
           NULLIF(p.publicationcomment, ''), NULLIF(p.circulation, ''),
           p.numbersarefake = 'Y', 0, NULL, NULL, NULL, norm(p.title)
    FROM s.inducks_publication p WHERE p.publicationcode IS NOT NULL""",
    """UPDATE publication SET
         issues = (SELECT COUNT(*) FROM issue i WHERE i.publicationcode = publication.code),
         first = (SELECT MIN(date) FROM issue i WHERE i.publicationcode = publication.code),
         last = (SELECT MAX(date) FROM issue i WHERE i.publicationcode = publication.code
                 AND date <= strftime('%Y-%m-%d', 'now', '+1 year'))""",
    """UPDATE publication SET img = (SELECT i.img FROM issue i
       WHERE i.publicationcode = publication.code AND i.img IS NOT NULL
       ORDER BY i.date DESC LIMIT 1)""",
    "CREATE INDEX publication_country ON publication(countrycode, issues)",
    """UPDATE country SET
         publications = (SELECT COUNT(*) FROM publication p WHERE p.countrycode = country.code),
         issues = (SELECT COUNT(*) FROM issue i WHERE i.countrycode = country.code),
         stories = (SELECT COUNT(*) FROM story_country s JOIN story_search x ON x.sid = s.sid
                    WHERE s.countrycode = country.code AND x.kind IN ('n', 'k'))""")

step("publication_name", """
    CREATE TABLE publication_name (code TEXT, name TEXT, PRIMARY KEY (code, name)) WITHOUT ROWID""",
    """INSERT OR IGNORE INTO publication_name SELECT publicationcode, publicationname
       FROM s.inducks_publicationname
       WHERE publicationcode IS NOT NULL AND publicationname IS NOT NULL""")

step("publisher", """
    CREATE TABLE publisher (id TEXT PRIMARY KEY, name TEXT, issues INTEGER, publications INTEGER)
    WITHOUT ROWID""", """
    INSERT OR IGNORE INTO publisher (id, name) SELECT publisherid, publishername
    FROM s.inducks_publisher WHERE publisherid IS NOT NULL""")

step("publisher_publication", """
    CREATE TABLE publisher_publication (
        publisherid TEXT, code TEXT, issues INTEGER, first TEXT, last TEXT,
        PRIMARY KEY (publisherid, code)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO publisher_publication
    SELECT pj.publisherid, i.publicationcode, COUNT(*), MIN(i.date), MAX(i.date)
    FROM s.inducks_publishingjob pj JOIN issue i ON i.issuecode = pj.issuecode
    WHERE pj.publisherid IS NOT NULL AND i.publicationcode IS NOT NULL
    GROUP BY pj.publisherid, i.publicationcode""",
    "CREATE INDEX publisher_publication_code ON publisher_publication(code)",
    """UPDATE publisher SET
         issues = (SELECT SUM(issues) FROM publisher_publication x WHERE x.publisherid = publisher.id),
         publications = (SELECT COUNT(*) FROM publisher_publication x WHERE x.publisherid = publisher.id)""")

# Sommaire d'un numéro, regroupé par numéro puis position.
step("toc", """
    CREATE TABLE toc (
        issuecode TEXT, pos TEXT, entry TEXT, sid INTEGER, storycode TEXT, title TEXT,
        otitle TEXT, kind TEXT, pages INTEGER, num INTEGER, den INTEGER, part TEXT,
        creators TEXT, img TEXT, notes TEXT, first INTEGER, PRIMARY KEY (issuecode, pos, entry)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO toc
    SELECT e.issuecode, COALESCE(e.position, ''),
           CASE WHEN substr(e.entrycode, 1, length(e.issuecode)) = e.issuecode
                THEN substr(e.entrycode, length(e.issuecode) + 1) ELSE e.entrycode END,
           st.sid, st.storycode, e.title,
           CASE WHEN st.title IS NOT e.title THEN st.title END,
           v.kind, v.entirepages, v.num, v.den, e.part, c.creators, COALESCE(t.img, st.img),
           NULLIF(json_patch('{}', json_object(
               'changes', e.changes, 'cut', e.cut, 'minor', e.minorchanges,
               'missing', e.missingpanels,
               'mirrored', CASE WHEN e.mirrored = 'Y' THEN 1 END,
               'sideways', CASE WHEN e.sideways = 'Y' THEN 1 END,
               'uncertain', CASE WHEN e.uncertain = 'Y' THEN 1 END,
               'printedcode', e.printedcode, 'comment', e.comment,
               'hero', e.printedhero, 'in', e.includedin)), '{}'),
           -- 1 : première mondiale ; 2 : inédite dans ce pays jusque-là. Les histoires seulement.
           CASE WHEN v.kind IN ('n', 'k') AND e.date GLOB '[0-9][0-9][0-9][0-9]*' THEN
                CASE WHEN e.date = st.date THEN 1
                     WHEN e.date = (SELECT c.first FROM story_country c
                                    WHERE c.countrycode = e.countrycode AND c.sid = st.sid) THEN 2 END END
    FROM _entry e
    LEFT JOIN story st ON st.storycode = e.storycode
    LEFT JOIN _ver v ON v.svc = e.svc
    LEFT JOIN _cred c ON c.svc = e.svc
    LEFT JOIN _thumb t ON t.entrycode = e.entrycode""")

# Travaux sur un numéro : indexation, traduction, lettrage, couleur.
step("issue_job", """
    CREATE TABLE issue_job (
        issuecode TEXT, personcode TEXT, job TEXT, PRIMARY KEY (issuecode, personcode, job)
    ) WITHOUT ROWID""", """
    INSERT OR IGNORE INTO issue_job SELECT issuecode, personcode, inxtransletcol
    FROM s.inducks_issuejob
    WHERE issuecode IS NOT NULL AND personcode IS NOT NULL AND inxtransletcol IS NOT NULL""")

step("issue_collecting", """
    CREATE TABLE issue_collecting (a TEXT, b TEXT, dir TEXT, PRIMARY KEY (a, dir, b)) WITHOUT ROWID""",
    """INSERT OR IGNORE INTO issue_collecting SELECT collectingissuecode, collectedissuecode, 'collects'
       FROM s.inducks_issuecollecting
       WHERE collectingissuecode IS NOT NULL AND collectedissuecode IS NOT NULL""",
    """INSERT OR IGNORE INTO issue_collecting SELECT collectedissuecode, collectingissuecode, 'collected'
       FROM s.inducks_issuecollecting
       WHERE collectingissuecode IS NOT NULL AND collectedissuecode IS NOT NULL""")


# --- Étiquettes ---------------------------------------------------------------------------
# Noms seuls, sans commentaires ni compteurs : quelques centaines de Ko en tout, vite mis en
# cache par le navigateur. Chaque page qui affiche des auteurs, des personnages ou des
# publications y résout ses noms au lieu de descendre dans les grosses tables.

# L'histoire du jour, et « une autre au hasard » : une vraie BD, parue dans le pays de la langue du
# visiteur et résumée dans sa langue. Une langue trop peu résumée prend les plus publiées du monde.
#: Langue du site → langue et pays des données.
SITE_LANGS = [("fr", "fr"), ("en", "us"), ("de", "de"), ("it", "it"), ("es", "es"), ("pt-br", "br"), ("nl", "nl")]
_langs = ", ".join(f"('{lang}', '{country}')" for lang, country in SITE_LANGS)

step("_pick", """
    CREATE TABLE _pick (lang TEXT, sid INTEGER, storycode TEXT, pubs INTEGER)""", f"""
    INSERT INTO _pick
    SELECT l.column1, st.sid, st.storycode, st.pubs FROM (VALUES {_langs}) l
    JOIN story_country c ON c.countrycode = l.column2
    JOIN story st ON st.sid = c.sid JOIN story_desc d ON d.sid = st.sid AND d.lang = l.column1
    WHERE st.kind = 'n' AND st.img IS NOT NULL AND st.pages >= 4 AND st.pubs >= 8""", f"""
    INSERT INTO _pick
    SELECT l.column1, st.sid, st.storycode, st.pubs FROM (VALUES {_langs}) l
    JOIN (SELECT * FROM story WHERE kind = 'n' AND img IS NOT NULL AND pages >= 4 ORDER BY pubs DESC LIMIT 1000) st
    WHERE (SELECT COUNT(*) FROM _pick p WHERE p.lang = l.column1) < 365
      AND st.sid NOT IN (SELECT sid FROM _pick p WHERE p.lang = l.column1)""")

step("story_pick", """
    CREATE TABLE story_pick (lang TEXT, n INTEGER, storycode TEXT, PRIMARY KEY (lang, n)) WITHOUT ROWID""", """
    INSERT INTO story_pick
    SELECT lang, ROW_NUMBER() OVER (PARTITION BY lang ORDER BY pubs DESC, sid), storycode FROM _pick""")

# Les sagas qu'un lecteur peut suivre : nommées dans sa langue, et parues chez lui. Les autres
# « sous-séries » d'Inducks sont des rubriques de jeux ou des étiquettes de classement.
step("saga", """
    CREATE TABLE saga (lang TEXT, code TEXT, name TEXT, total INTEGER, img TEXT, PRIMARY KEY (lang, code))
    WITHOUT ROWID""", f"""
    INSERT INTO saga
    SELECT lang, code, name, stories, (
        SELECT COALESCE(t.img, st.img) FROM subseries_story x JOIN story st ON st.sid = x.sid
        LEFT JOIN story_title t ON t.sid = st.sid AND t.lang = g.lang
        WHERE x.code = g.code AND x.kind = 'n' AND COALESCE(t.img, st.img) IS NOT NULL
        ORDER BY t.sid IS NULL, st.pubs DESC LIMIT 1)
    FROM (
        SELECT l.column1 AS lang, s.code, s.stories,
               COALESCE((SELECT n.name FROM subseries_name n WHERE n.code = s.code AND n.lang = l.column1
                         ORDER BY n.preferred DESC, n.name LIMIT 1), CASE WHEN l.column1 = 'en' THEN s.name END) AS name,
               COUNT(DISTINCT x.sid) AS printed
        FROM (VALUES {_langs}) l JOIN subseries s JOIN subseries_story x ON x.code = s.code AND x.kind = 'n'
        JOIN story_country c ON c.countrycode = l.column2 AND c.sid = x.sid
        WHERE COALESCE(s.category, '') <> 'Games' AND s.name NOT LIKE '%Riddle%'
        GROUP BY l.column1, s.code
    ) g WHERE name IS NOT NULL AND printed >= 3""")

# « En kiosque ce mois-ci, il y a vingt, trente, quarante, cinquante ans » : deux couvertures de
# deux grands titres du pays. Refaite chaque nuit, pour le mois en cours et le suivant.
step("newsstand", """
    CREATE TABLE newsstand (
        countrycode TEXT, month TEXT, age INTEGER, n INTEGER, issuecode TEXT, publicationcode TEXT,
        number TEXT, title TEXT, date TEXT, img TEXT, ptitle TEXT, PRIMARY KEY (countrycode, month, age, n)
    ) WITHOUT ROWID""", """
    INSERT INTO newsstand
    SELECT countrycode, month, age, n, issuecode, publicationcode, number, title, date, img, ptitle FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY countrycode, month, age ORDER BY size DESC, issuecode) AS n FROM (
            SELECT i.countrycode, m.month, a.column1 AS age, i.issuecode, i.publicationcode, i.number, i.title,
                   i.date, i.img, p.title AS ptitle, p.issues AS size,
                   ROW_NUMBER() OVER (PARTITION BY i.publicationcode, m.month, a.column1 ORDER BY i.date, i.issuecode) AS rn
            FROM (SELECT strftime('%Y-%m', 'now') AS month UNION
                  SELECT strftime('%Y-%m', 'now', 'start of month', '+1 month')) m
            JOIN (VALUES (20), (30), (40), (50)) a
            JOIN issue i ON i.date >= (CAST(substr(m.month, 1, 4) AS INTEGER) - a.column1) || substr(m.month, 5)
                        AND i.date < (CAST(substr(m.month, 1, 4) AS INTEGER) - a.column1) || substr(m.month, 5) || '~'
            JOIN publication p ON p.code = i.publicationcode
            WHERE i.img IS NOT NULL AND i.stories > 0
        ) WHERE rn = 1
    ) WHERE n <= 2""")

# Derniers numéros parus de chaque pays (accueil, page pays) : 80 par pays, prêts à
# afficher, au lieu de piocher dans la grande table des numéros.
step("issue_latest", """
    CREATE TABLE issue_latest (
        countrycode TEXT, date TEXT, issuecode TEXT, publicationcode TEXT, number TEXT,
        title TEXT, img TEXT, stories INTEGER, ptitle TEXT,
        PRIMARY KEY (countrycode, date, issuecode)
    ) WITHOUT ROWID""", """
    INSERT INTO issue_latest
    SELECT countrycode, date, issuecode, publicationcode, number, title, img, stories, ptitle FROM (
        SELECT i.countrycode, i.date, i.issuecode, i.publicationcode, i.number, i.title, i.img,
               i.stories, p.title AS ptitle,
               ROW_NUMBER() OVER (PARTITION BY i.countrycode ORDER BY i.date DESC, i.issuecode) AS rn
        FROM issue i LEFT JOIN publication p ON p.code = i.publicationcode
        WHERE i.countrycode IS NOT NULL AND i.date GLOB '[12][0-9][0-9][0-9]*'
          AND i.date <= date('now'))
    WHERE rn <= 80""")

UI_LANGS = "('fr', 'en', 'de', 'it', 'es', 'pt-br', 'nl')"

step("person_label", """
    CREATE TABLE person_label (code TEXT PRIMARY KEY, name TEXT) WITHOUT ROWID""",
    "INSERT INTO person_label SELECT code, COALESCE(name, code) FROM person")

step("character_label", """
    CREATE TABLE character_label (code TEXT, lang TEXT, name TEXT, PRIMARY KEY (code, lang))
    WITHOUT ROWID""",
    # Langue vide : le nom de base, utilisé quand la langue demandée n'a pas de nom propre.
    "INSERT INTO character_label SELECT code, '', COALESCE(name, code) FROM character",
    f"""INSERT OR IGNORE INTO character_label
    SELECT code, lang, name FROM (
        SELECT code, lang, name, ROW_NUMBER() OVER (PARTITION BY code, lang
                                                    ORDER BY preferred DESC, name) AS rn
        FROM character_name WHERE lang IN {UI_LANGS})
    WHERE rn = 1""")

step("publication_label", """
    CREATE TABLE publication_label (
        code TEXT PRIMARY KEY, title TEXT, countrycode TEXT, issues INTEGER
    ) WITHOUT ROWID""",
    """INSERT INTO publication_label
       SELECT code, COALESCE(title, code), countrycode, issues FROM publication""")


# --- « Demander » -------------------------------------------------------------------------
# Retrouver une histoire d'après un souvenir : ce qu'il faut pour départager des candidates, en
# une ligne, rangé par popularité. Les histoires dont on se souvient sont presque toujours
# parmi les plus publiées : leurs lignes sont voisines, donc lues en quelques tranches.
step("story_memory", """
    CREATE TABLE story_memory (
        rank INTEGER PRIMARY KEY, sid INTEGER, title TEXT, date TEXT, pubs INTEGER,
        creators TEXT, chars TEXT, text TEXT
    )""", """
    INSERT INTO story_memory
    SELECT rk.rank, s.sid, s.title, s.date, s.pubs, s.creators,
           (SELECT '|' || GROUP_CONCAT(charactercode, '|') || '|' FROM story_char c WHERE c.sid = s.sid),
           (SELECT substr(text, 1, 260) FROM story_desc d WHERE d.sid = s.sid
            ORDER BY CASE lang WHEN 'en' THEN 0 WHEN 'fr' THEN 1 WHEN 'de' THEN 2 WHEN 'it' THEN 3 ELSE 4 END LIMIT 1)
    FROM story_rank rk JOIN story s ON s.sid = rk.sid
    WHERE s.kind IN ('n', 'k')""")


# --- Recherche plein texte ---------------------------------------------------------------
# Index sans contenu : rowid = rang de popularité (story_rank), comme pour les titres. Le texte n'est pas
# dupliqué, seul l'index l'est. Le tokenizer unicode61 replie casse et accents.

FTS = [
    # Tous les titres connus d'une histoire, toutes langues, plus le code et l'en-tête.
    ("fts_story", "unicode61 remove_diacritics 2", """
        SELECT rk.rank, spell(st.storycode || ' ' || COALESCE(st.title, '') || ' ' ||
               COALESCE((SELECT GROUP_CONCAT(t, ' ') FROM (
                   SELECT DISTINCT title AS t FROM story_title x WHERE x.sid = st.sid)), '') ||
               ' ' || COALESCE((SELECT GROUP_CONCAT(t, ' ') FROM (
                   SELECT DISTINCT p.title AS t FROM story_pub p
                   WHERE p.sid = st.sid AND p.title IS NOT NULL)), '') || ' ' ||
               COALESCE((SELECT title FROM storyheader h WHERE h.code = st.header), ''))
        FROM story_rank rk JOIN story st ON st.sid = rk.sid"""),
    # Descriptions et résumés.
    ("fts_desc", "unicode61 remove_diacritics 2", """
        SELECT rk.rank, spell((SELECT GROUP_CONCAT(text, ' ') FROM story_desc d WHERE d.sid = rk.sid))
        FROM story_rank rk
        WHERE EXISTS (SELECT 1 FROM story_desc d WHERE d.sid = rk.sid)"""),
]

#: Petites tables de noms : FTS trigram AVEC une colonne clé (pas de rowid stable à exploiter).
NAME_FTS = [
    ("fts_person", """
        SELECT code, norm(code || ' ' || COALESCE(name, '') || ' ' ||
               COALESCE((SELECT GROUP_CONCAT(name, ' ') FROM person_alias a WHERE a.code = p.code), '')
               || ' ' || COALESCE(birthname, ''))
        FROM person p"""),
    ("fts_character", """
        SELECT code, norm(code || ' ' || COALESCE(name, '') || ' ' ||
               COALESCE((SELECT GROUP_CONCAT(name, ' ') FROM (
                   SELECT DISTINCT name FROM character_name n WHERE n.code = c.code
                   UNION SELECT name FROM character_alias a WHERE a.code = c.code)), ''))
        FROM character c"""),
    ("fts_publication", """
        SELECT code, norm(code || ' ' || COALESCE(title, '') || ' ' ||
               COALESCE((SELECT GROUP_CONCAT(name, ' ') FROM publication_name n
                         WHERE n.code = p.code), ''))
        FROM publication p"""),
    ("fts_subseries", """
        SELECT code, norm(code || ' ' || COALESCE(name, '') || ' ' ||
               COALESCE((SELECT GROUP_CONCAT(name, ' ') FROM subseries_name n
                         WHERE n.code = s.code), ''))
        FROM subseries s"""),
]


#: Supprimées une fois story_doc et les index plein texte construits.
DROP_AFTER_FTS = ["story_text", "story_ref", "story_url", "story_part", "story_desc", "storyheader"]


# --- Tables dérivées ---------------------------------------------------------------------
# Calculées à partir des seules tables publiées. Elles se refont donc aussi sur une base déjà
# construite (--upgrade) : quand inducks.org refuse la connexion, une nouvelle version du site
# peut sortir avec la dernière base connue.

#: Noms que les lecteurs emploient et qu'Inducks n'a pas, ou donne à un homonyme obscur.
USUAL_NAMES = {
    "US": ["Scrooge", "Balthazar Picsou", "Picsou McPicsou", "Dagobert", "Gilito", "Patinhas", "Paperone"],
    "GY": ["Gyro", "Professor Pardal", "Pardal", "Professeur Trouvetou", "Trouvetou", "Düsentrieb"],
    "GL": ["Gontran", "Gladstone", "Gastone Paperone"],
    "MDS": ["Gundel", "Maga Patalógika"],
    "BB": ["Rapetou", "Rapetous", "Beagle Boys", "Panzerknacker", "Zware Jongens", "Golfos Apandadores"],
    "FLG": ["Gripsou", "Famedoro"],
    "PE": ["Hibulaire", "Pietro Gambadilegno", "Pata Negra", "João Bafo de Onça", "Bafo de Onça"],
    "PB": ["Fantôme Noir", "Schwarzes Phantom"],
    "HH": ["Horace"],
    "HDL": ["Neveux de Donald", "Donald's nephews", "Donalds Neffen"],
    "GD": ["Mamie Donald"],
    "FE": ["Fethry"],
    "LVD": ["Professor Ludwig von Drake", "Professor von Drake"],
    "RKD": ["John Rockerduck", "Flairsou"],
    "OH": ["Commissario Basettoni"],
    "BW": ["Grand Méchant Loup", "Big Bad Wolf"],
    "LW": ["Petit Loup"],
    "CD": ["Chip and Dale", "A-Hörnchen und B-Hörnchen", "Tic Tac"],
}
#: Trios dont chaque prénom désigne le groupe (« Riri » : la fiche des trois neveux).
TRIOS = ("HDL", "AMJ")
TRIO_LANGS = ("fr", "en", "de", "it", "es", "es-mx", "nl", "pt", "da", "sv", "no", "fi")
AND = {"and", "et", "und", "e", "y", "en", "og", "och", "ja"}


def fill_name_index(db: sqlite3.Connection) -> None:
    """Un nom, dans n'importe quelle langue, en une lecture (« Géo Trouvetou », « Barks »).
    kind : c personnage, p auteur (nom entier, autres noms, et nom de famille seul). weight :
    toutes ses entrées, pour départager deux homonymes ; stories : ce qui s'affiche."""
    db.execute("DROP TABLE IF EXISTS name_index")
    db.execute("""CREATE TABLE name_index (
        norm TEXT, kind TEXT, code TEXT, name TEXT, stories INTEGER, weight INTEGER,
        PRIMARY KEY (norm, kind, code)) WITHOUT ROWID""")
    for kind, table, names in (
        ("c", "character", "SELECT code, name FROM character UNION SELECT code, name FROM character_name "
                           "UNION SELECT code, name FROM character_alias"),
        ("p", "person", "SELECT code, name FROM person UNION SELECT code, name FROM person_alias "
                        "UNION SELECT code, birthname FROM person"),
    ):
        db.execute(f"""INSERT OR IGNORE INTO name_index
            SELECT namekey(n.name), '{kind}', t.code, t.name, t.stories, t.entries FROM {table} t JOIN ({names}) n ON n.code = t.code
            WHERE t.entries > 0 AND namekey(n.name) <> ''""")
    db.execute("""INSERT OR IGNORE INTO name_index
        SELECT namekey(lastword(norm(name))), 'p', code, name, stories, entries FROM person
        WHERE entries >= 20 AND length(lastword(norm(name))) >= 4""")

    # « Van Horn », « De Vita » : un nom de famille à particule se tape en entier.
    db.execute("""INSERT OR IGNORE INTO name_index
        SELECT namekey(longname(norm(name))), 'p', code, name, stories, entries FROM person
        WHERE entries >= 20 AND longname(norm(name)) IS NOT NULL""")

    # La fiche du duo Tic et Tac compte 0 histoire : elles sont rangées sous Chip et sous Dale.
    count = {code: (n, w) for code, n, w in db.execute("SELECT code, stories, entries FROM character")}
    count["CD"] = min(count.get("Chip", (0, 0)), count.get("Dale", (0, 0)))
    label = {code: name for code, name in db.execute("SELECT code, name FROM character")}

    def add(code: str, text: str) -> None:
        key = namekey(text)
        if key and count.get(code, (0, 0))[1]:
            db.execute("INSERT OR REPLACE INTO name_index VALUES (?, 'c', ?, ?, ?, ?)", (key, code, label[code], *count[code]))

    for code, names in USUAL_NAMES.items():
        for name in names:
            add(code, name)
    for code in (*TRIOS, "CD", "MF"):
        for lang, name, preferred in db.execute(
                "SELECT lang, name, preferred FROM character_name WHERE code = ?", (code,)).fetchall():
            words = [w for w in namekey(name).split() if w not in AND]
            add(code, name)
            add(code, " ".join(words))
            if code in TRIOS and preferred and lang in TRIO_LANGS and len(words) == 3:
                for word in words:
                    if len(word) >= 3:
                        add(code, word)


def fill_rankings(db: sqlite3.Connection) -> None:
    """Les classements que la barre de recherche sait rendre (« qui a le plus dessiné Géo
    Trouvetou ? », « quel pays publie le plus Dingo ? »). Une ligne : pour cette entité
    (scope, code), compter ces histoires (what) par auteur, personnage, pays ou publication (by).

    Les totaux d'Inducks mêlent encreurs, scénaristes et couvertures : « qui a le plus dessiné
    Géo Trouvetou » y donnerait un studio d'encrage. Ici un rôle à la fois, et les histoires
    (strips compris) comptées à part des couvertures."""
    db.executescript("""
        DROP TABLE IF EXISTS ranking;
        CREATE TABLE ranking (
            scope TEXT, code TEXT, what TEXT, "by" TEXT, rank INTEGER, other TEXT, total INTEGER,
            PRIMARY KEY (scope, code, what, "by", rank)
        ) WITHOUT ROWID;
        CREATE TEMP TABLE _what AS
            SELECT sid, CASE kind WHEN 'c' THEN 'covers' ELSE 'stories' END AS what
            FROM story WHERE kind IN ('n', 'k', 'c');
        CREATE UNIQUE INDEX temp._what_sid ON _what(sid);
        CREATE TEMP TABLE _pub AS
            SELECT DISTINCT p.sid, i.publicationcode AS code FROM story_pub p JOIN issue i ON i.issuecode = p.issuecode;
        CREATE INDEX temp._pub_sid ON _pub(sid);
        CREATE TEMP TABLE _known AS
            SELECT code FROM person WHERE name NOT LIKE '(%' AND name NOT LIKE 'unknown%' AND code NOT IN ('?', '-', '');
        CREATE UNIQUE INDEX temp._known_code ON _known(code);
    """)
    job = "SELECT DISTINCT j.sid, j.personcode AS code FROM story_job j JOIN _known k ON k.code = j.personcode WHERE j.role IN ({})"
    artist, writer = job.format("'a'"), job.format("'p', 'w'")
    anyone = job.format("'p', 'w', 'a', 'i'")
    cast = "SELECT sid, charactercode AS code FROM story_char"
    land = "SELECT sid, countrycode AS code FROM story_country"
    pub = "SELECT sid, code FROM _pub"
    scopes = {
        "all": ("SELECT sid, '' AS code FROM _what", {"artist": artist, "writer": writer, "character": cast}),
        "character": (cast, {"artist": artist, "writer": writer, "character": cast, "country": land, "publication": pub}),
        "person": (anyone, {"creator": anyone, "character": cast, "country": land, "publication": pub}),
        "country": (land, {"artist": artist, "writer": writer, "character": cast}),
    }
    for scope, (own, others) in scopes.items():
        for by, other in others.items():
            same = "AND x.code <> o.code" if (scope, by) in (("character", "character"), ("person", "creator")) else ""
            db.execute(f"""
                INSERT INTO ranking
                SELECT '{scope}', code, what, '{by}', rn, other, total FROM (
                    SELECT x.code, w.what, o.code AS other, COUNT(*) AS total,
                           ROW_NUMBER() OVER (PARTITION BY x.code, w.what ORDER BY COUNT(*) DESC, o.code) AS rn,
                           MAX(COUNT(*)) OVER (PARTITION BY x.code, w.what) AS best
                    FROM ({own}) x JOIN _what w ON w.sid = x.sid JOIN ({other}) o ON o.sid = x.sid {same}
                    GROUP BY x.code, w.what, o.code
                ) WHERE rn <= 20 AND best >= 3""")
    # Par année : toutes les années, dans l'ordre. Dans un pays, celle où l'histoire y est arrivée.
    for scope, own in (("all", "SELECT sid, '' AS code, date AS day FROM story"),
                       ("country", "SELECT sid, countrycode AS code, first AS day FROM story_country")):
        db.execute(f"""
            INSERT INTO ranking
            SELECT '{scope}', x.code, w.what, 'year', CAST(substr(x.day, 1, 4) AS INTEGER), substr(x.day, 1, 4), COUNT(*)
            FROM ({own}) x JOIN _what w ON w.sid = x.sid
            WHERE x.day GLOB '[0-9][0-9][0-9][0-9]*' GROUP BY x.code, w.what, substr(x.day, 1, 4)""")
    db.executescript("DROP TABLE temp._what; DROP TABLE temp._pub; DROP TABLE temp._known;")


#: À changer dès qu'une table lue par le site change de forme : une base d'un autre format ne se
#: met pas à niveau, et l'ancien site reste en ligne tant que la nouvelle n'est pas construite.
SCHEMA = "4"

DERIVED = [("name_index", fill_name_index), ("ranking", fill_rankings)]


def prepare(db: sqlite3.Connection) -> None:
    """Réglages et fonctions communs à la construction et à la mise à niveau."""
    db.execute("PRAGMA journal_mode=OFF")
    db.execute("PRAGMA synchronous=OFF")
    db.execute("PRAGMA cache_size=-800000")
    db.execute("PRAGMA temp_store=MEMORY")
    for fn in (norm, pack, lastword, longname, namekey, spell):
        db.create_function(fn.__name__, 1, fn, deterministic=True)


def derive(db: sqlite3.Connection) -> None:
    for name, fill in DERIVED:
        t = time.time()
        fill(db)
        db.commit()
        n = db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
        print(f"  ok {name:<24} {n:>10,} lignes  {time.time() - t:6.1f}s")


def upgrade(path: str) -> None:
    """Refait les tables dérivées d'une base existante, sans l'export d'Inducks."""
    print(f"[upgrade] {path}")
    db = sqlite3.connect(path)
    (schema,) = db.execute("SELECT value FROM meta WHERE key = 'schema'").fetchone() or ("inconnu",)
    if schema != SCHEMA:
        raise SystemExit(f"Base au format {schema}, le site attend le {SCHEMA} : il faut l'export d'Inducks.")
    prepare(db)
    derive(db)
    db.execute("ANALYZE")
    db.commit()
    db.execute("VACUUM")
    db.close()


def build_final(staging: str, out: str) -> dict:
    if os.path.exists(out):
        os.remove(out)
    db = sqlite3.connect(out)
    db.execute("PRAGMA page_size=4096")
    prepare(db)
    db.execute(f"ATTACH DATABASE '{staging}' AS s")

    t0 = time.time()
    for name, ddl, fill in STEPS:
        t = time.time()
        db.execute(f'DROP TABLE IF EXISTS "{name}"')
        db.execute(ddl)
        for stmt in fill:
            db.execute(stmt)
        db.commit()
        n = db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
        print(f"  ok {name:<24} {n:>10,} lignes  {time.time() - t:6.1f}s")

    print("\n[final] recherche plein texte")
    for name, tok, select in FTS:
        t = time.time()
        db.execute(f"CREATE VIRTUAL TABLE {name} USING fts5(text, content='', "
                   f"tokenize=\"{tok}\", columnsize=0)")
        db.execute(f"INSERT INTO {name}(rowid, text) {select}")
        db.execute(f"INSERT INTO {name}({name}) VALUES('optimize')")
        db.commit()
        print(f"  ok {name:<24} {time.time() - t:6.1f}s")
    for name, select in NAME_FTS:
        t = time.time()
        db.execute(f"CREATE VIRTUAL TABLE {name} USING fts5(key UNINDEXED, text, "
                   f"tokenize='trigram')")
        db.execute(f"INSERT INTO {name}(key, text) {select}")
        db.execute(f"INSERT INTO {name}({name}) VALUES('optimize')")
        db.commit()
        n = db.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0]
        print(f"  ok {name:<24} {n:>10,} lignes  {time.time() - t:6.1f}s")

    # Tables dont le contenu vit désormais dans story_doc (et dans l'index fts_desc).
    for name in DROP_AFTER_FTS:
        db.execute(f'DROP TABLE IF EXISTS "{name}"')
    db.commit()

    # Nettoyage des tables de travail.
    for (name,) in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '\\_%' ESCAPE '\\'"
    ).fetchall():
        db.execute(f'DROP TABLE "{name}"')
    db.commit()
    db.execute("DETACH DATABASE s")

    print("\n[final] tables dérivées")
    derive(db)

    # Métadonnées : date du dump, comptes, utilisées par l'accueil.
    q = lambda sql: db.execute(sql).fetchone()[0]
    stats = {
        "stories": q("SELECT COUNT(*) FROM story WHERE kind = 'n'"),
        "strips": q("SELECT COUNT(*) FROM story WHERE kind = 'k'"),
        "covers": q("SELECT COUNT(*) FROM story WHERE kind = 'c'"),
        "issues": q("SELECT COUNT(*) FROM issue"),
        "publications": q("SELECT COUNT(*) FROM publication"),
        "creators": q("SELECT COUNT(*) FROM person WHERE entries > 0"),
        "characters": q("SELECT COUNT(*) FROM character WHERE entries > 0"),
        "countries": q("SELECT COUNT(*) FROM country WHERE publications > 0"),
        "entries": q("SELECT COUNT(*) FROM toc"),
        "maxsid": q("SELECT MAX(sid) FROM story"),
    }
    db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID")
    db.executemany("INSERT INTO meta VALUES (?, ?)", [
        ("built", dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")),
        ("stats", json.dumps(stats)),
        ("schema", SCHEMA),
    ])
    db.commit()

    print("\n[final] ANALYZE + VACUUM…")
    db.execute("ANALYZE")
    db.commit()
    db.execute("VACUUM")
    db.close()
    print(f"[final] {human(os.path.getsize(out))} en {time.time() - t0:.0f}s")
    return stats


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("isv_dir", nargs="?")
    ap.add_argument("out_db", nargs="?")
    ap.add_argument("--upgrade", metavar="BASE", default=None,
                    help="refaire seulement les tables dérivées d'une base existante")
    ap.add_argument("--staging", default=None, help="chemin de la base de travail")
    ap.add_argument("--reuse-staging", action="store_true",
                    help="réutiliser une base de travail existante")
    ap.add_argument("--dump-date", default=None, help="date du dump Inducks (AAAA-MM-JJ)")
    args = ap.parse_args()
    if args.upgrade:
        upgrade(args.upgrade)
        return 0
    if not (args.isv_dir and args.out_db):
        ap.error("isv_dir et out_db sont nécessaires (ou --upgrade)")

    staging = args.staging or os.path.join(os.path.dirname(os.path.abspath(args.out_db)),
                                           "staging.sqlite")
    t0 = time.time()
    if not (args.reuse_staging and os.path.exists(staging)):
        print("[staging] chargement des ISV")
        build_staging(args.isv_dir, staging)
    print("[final] construction des tables publiées")
    stats = build_final(staging, args.out_db)
    if args.dump_date:
        db = sqlite3.connect(args.out_db)
        db.execute("INSERT OR REPLACE INTO meta VALUES ('dump', ?)", (args.dump_date,))
        db.commit()
        db.execute("VACUUM")
        db.close()
    print(f"\n[build] {json.dumps(stats)}")
    print(f"[build] durée totale : {time.time() - t0:.0f}s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
