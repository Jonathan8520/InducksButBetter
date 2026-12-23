/** Requêtes d'exemple du labo SQL. Le schéma décrit à l'assistant : functions/_lib/schemaDoc.ts. */
export const SQL_EXAMPLES: { label: string; sql: string }[] = [
  {
    label: "ex.mostPrinted",
    sql: `SELECT s.storycode, s.title, s.date, s.pubs
FROM story_rank r JOIN story s ON s.sid = r.sid
WHERE s.kind = 'n'
ORDER BY r.rank
LIMIT 20`,
  },
  {
    label: "ex.barksNotInFrance",
    sql: `SELECT s.storycode, s.title, s.date, s.pubs
FROM person_story ps JOIN story s ON s.sid = ps.sid
WHERE ps.code = 'CB' AND s.kind = 'n'
  AND NOT EXISTS (SELECT 1 FROM story_country c WHERE c.countrycode = 'fr' AND c.sid = ps.sid)
ORDER BY s.pubs DESC
LIMIT 50`,
  },
  {
    label: "ex.titleSearch",
    sql: `SELECT s.storycode, s.title, s.date
FROM fts_story f
JOIN story_rank r ON r.rank = f.rowid
JOIN story s ON s.sid = r.sid
WHERE fts_story MATCH '"trésor" OR "treasure"'
ORDER BY f.rowid
LIMIT 30`,
  },
  {
    label: "ex.picsouMagazine",
    sql: `SELECT number, date, title, stories
FROM issue
WHERE publicationcode = 'fr/PM'
ORDER BY date DESC
LIMIT 25`,
  },
  {
    label: "ex.creatorsByCountry",
    sql: `SELECT nationality, COUNT(*) AS creators, SUM(stories) AS stories
FROM person
WHERE stories > 0 AND nationality IS NOT NULL
GROUP BY nationality
ORDER BY stories DESC
LIMIT 20`,
  },
  {
    label: "ex.thisWeek",
    sql: `SELECT l.date, l.issuecode, l.ptitle AS publication, l.number, c.name AS country
FROM issue_latest l JOIN country c ON c.code = l.countrycode
WHERE l.date >= date('now', '-7 days')
ORDER BY l.date DESC, l.countrycode
LIMIT 100`,
  },
  {
    label: "ex.debuts1950",
    sql: `SELECT c.code AS charactercode, c.name, c.first, c.stories
FROM character c
WHERE c.first >= '1950' AND c.first < '1951'
ORDER BY c.stories DESC
LIMIT 25`,
  },
  {
    label: "ex.gyroDebut",
    sql: `SELECT cs.date, s.storycode, s.title
FROM character_story cs JOIN story s ON s.sid = cs.sid
WHERE cs.code = 'GY'
ORDER BY cs.date
LIMIT 10`,
  },
];
