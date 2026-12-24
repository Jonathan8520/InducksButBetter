import { describe, expect, it } from "vitest";
import { ftsTrigram, ftsWords, highlight, norm, packCode, nameKey } from "../text";
import { decodeSegment, routes, splitIssue } from "../routes";
import { parseCollection } from "../collection";
import { extractJson, extractSql, isReadOnly, repairSql } from "../ai";
import { closestInQuestion, plotWords, readPlan } from "../plan";
import { buildMessages } from "../../../functions/_lib/askPrompt";
import { bestKind, groupKindCounts, isKindFilter, kindSql } from "../kinds";
import { htmlToText, photoCredit, photoPage, photoUrl } from "../photos";
import {
  duckDatabaseUrl,
  imageSources,
  inducksDownVersion,
  isInducksUrl,
  isSourceDown,
  mediumUrl,
  MIRROR,
  mirrorStatus,
  mirrorUrl,
  probeMirror,
  reportImage,
  subscribeInducksDown,
  thumbUrl,
} from "../images";

describe("text", () => {
  it("normalise casse et accents comme le script de construction", () => {
    expect(norm("Super Picsou Géant")).toBe("super picsou geant");
    expect(norm("Größe")).toBe("grosse");
  });
  it("compacte les codes d'histoire", () => {
    expect(packCode("W OS  386-02")).toBe("wos386-02");
  });
  it("produit des requêtes FTS sans opérateur injectable", () => {
    expect(ftsWords('Only a "poor" OR man*')).toBe('"only" "a" "poor" "or" "man"*');
    expect(ftsWords("  ")).toBeNull();
    expect(ftsTrigram("ro")).toBeNull();
    expect(ftsTrigram('Don "Rosa"')).toBe('"don  rosa"'.replace("  ", " "));
  });
  it("surligne sans tenir compte des accents", () => {
    const parts = highlight("Le Trésor de Picsou", "tresor");
    expect(parts.find((p) => p.hit)?.text).toBe("Trésor");
  });
});

describe("routes", () => {
  it("garde les espaces significatifs des codes", () => {
    const url = routes.story("W OS  386-02");
    expect(url).toBe("/stories/W+OS++386-02");
    expect(decodeSegment(url.split("/")[2])).toBe("W OS  386-02");
  });
  it("découpe un code de numéro", () => {
    expect(splitIssue("fr/PM  272", "fr/PM")).toEqual({ pub: "fr/PM", number: "272" });
    expect(routes.issue("fr/PM  272", "fr/PM")).toBe("/issues/fr/PM/272");
    expect(routes.publication("it/TL")).toBe("/publications/it/TL");
  });
});

describe("collection", () => {
  it("lit l'export Inducks en conservant le remplissage intérieur", () => {
    const text = "country^entrycode^type^comment\nfr^PM  272^^\nbe^MMN   8^digital^\nfr^PM  272^digital^\nfr/JM 3000\n";
    expect(parseCollection(text)).toEqual(["fr/PM  272", "be/MMN   8", "fr/JM 3000"]);
  });
});

describe("assistant", () => {
  it("extrait une requête d'une réponse en Markdown", () => {
    expect(extractSql("Voici :\n```sql\nSELECT 1;\n```")).toBe("SELECT 1");
    expect(extractSql("pas de requête")).toBeNull();
    // Un point-virgule entre guillemets n'arrête pas la requête ; un bloc coupé n'en est pas une.
    expect(extractSql("```sql\nSELECT GROUP_CONCAT(name, '; ') FROM person; SELECT 2\n```")).toBe("SELECT GROUP_CONCAT(name, '; ') FROM person");
    expect(extractSql("```sql\nSELECT name FROM per")).toBeNull();
  });
  it("refuse toute écriture", () => {
    expect(isReadOnly("SELECT * FROM story")).toBe(true);
    expect(isReadOnly("WITH a AS (SELECT 1) SELECT * FROM a")).toBe(true);
    expect(isReadOnly("DROP TABLE story")).toBe(false);
    expect(isReadOnly("SELECT 1; DELETE FROM story")).toBe(false);
    expect(isReadOnly("SELECT 'drop table' AS x")).toBe(true);
    expect(isReadOnly("SELECT REPLACE(title, 'a', 'b') FROM story")).toBe(true);
    expect(repairSql("SELECT * FROM character_top WHERE code='CB' AND kind = 'character'")).toBe("SELECT * FROM person_top WHERE code='CB' AND kind = 'character'");
    expect(repairSql("SELECT * FROM character_top WHERE code='GY' AND kind = 'artist'")).toContain("character_top");
    expect(isReadOnly("REPLACE INTO story VALUES (1)")).toBe(false);
    expect(isReadOnly("WITH a AS (SELECT 1) REPLACE INTO story SELECT * FROM a")).toBe(false);
  });
});

describe("graphique par année", () => {
  it("comble les années vides et ignore les valeurs absurdes", async () => {
    const { parseYears } = await import("../years");
    expect(parseYears("1950:2,1952:5,0:9,1951:x")).toEqual([
      { year: 1950, n: 2 },
      { year: 1951, n: 0 },
      { year: 1952, n: 5 },
    ]);
    expect(parseYears(null)).toEqual([]);
  });
});

describe("liste de manques", () => {
  it("regroupe les numéros qui se suivent", async () => {
    const { compactNumbers } = await import("../collection");
    expect(compactNumbers(["1", "2", "3", "5", "7", "8", "HS 1", "9"])).toBe("1-3, 5, 7-8, HS 1, 9");
    expect(compactNumbers([])).toBe("");
  });
});

describe("images", () => {
  const img = "2026/03/us_cbdl_31a_001.jpg";
  const original = encodeURIComponent("https://outducks.org/webusers/webusers/2026/03/us_cbdl_31a_001.jpg");

  it("demande l'image d'origine à Duck Database, jamais la vignette d'Inducks", () => {
    expect(duckDatabaseUrl(img, "thumb")).toBe(`https://duckdatabase.org/api/catalog-image?image=${original}&width=320`);
    expect(duckDatabaseUrl(img, "medium")).toBe(`https://duckdatabase.org/api/catalog-image?image=${original}&width=640`);
    expect(duckDatabaseUrl(img, "full")).toBe(`https://duckdatabase.org/api/catalog-image?image=${original}`);
    expect(duckDatabaseUrl("it|tg/0209/it_tg_0209a_001.jpg", "thumb")).toContain(
      encodeURIComponent("https://outducks.org/it/tg/0209/it_tg_0209a_001.jpg"),
    );
    expect(duckDatabaseUrl(null, "thumb")).toBeNull();
  });

  it("essaie Inducks d'abord, puis Duck Database ; l'inverse après plusieurs échecs d'Inducks", () => {
    const now = 1_000_000;
    const [first, second] = imageSources(img, "thumb", now);
    expect(first).toBe(thumbUrl(img));
    expect(second).toBe(duckDatabaseUrl(img, "thumb"));
    expect(imageSources("", "thumb", now)).toEqual([]);

    // Un échec isolé ne change rien ; trois d'affilée, si.
    reportImage(first, false, now);
    expect(imageSources(img, "thumb", now)[0]).toBe(first);
    reportImage(first, true, now);
    reportImage(first, false, now);
    reportImage(first, false, now);
    expect(imageSources(img, "thumb", now)[0]).toBe(first);
    reportImage(first, false, now);
    expect(imageSources(img, "thumb", now)[0]).toBe(second);
    // Les échecs de Duck Database ne comptent pas pour Inducks.
    reportImage(second, false, now);
    expect(imageSources(img, "thumb", now)[0]).toBe(second);
    // Quelques minutes plus tard, Inducks repasse en premier.
    expect(imageSources(img, "thumb", now + 6 * 60_000)[0]).toBe(first);
    // Une image servie par Inducks remet l'ordre normal tout de suite.
    reportImage(first, true, now);
    expect(imageSources(img, "thumb", now)[0]).toBe(first);
  });
});

describe("images : passage en panne", () => {
  it("prévient une seule fois les images en attente quand Inducks passe en panne", () => {
    const img = "2020/01/x.jpg";
    const now = 50_000_000;
    const inducks = imageSources(img, "thumb", now + DAY)[0];
    reportImage(inducks, true, now); // état propre
    let calls = 0;
    const stop = subscribeInducksDown(() => calls++);
    const before = inducksDownVersion();
    for (let i = 0; i < 5; i++) reportImage(inducks, false, now);
    expect(calls).toBe(1);
    expect(inducksDownVersion()).toBe(before + 1);
    expect(isInducksUrl(inducks)).toBe(true);
    expect(isInducksUrl(duckDatabaseUrl(img, "thumb"))).toBe(false);
    stop();
    reportImage(inducks, true, now);
  });
});
const DAY = 86_400_000;

describe("types de contenu", () => {
  it("traduit chaque type en condition SQL sur les codes Inducks", () => {
    expect(kindSql(undefined)).toBe("kind IN ('n', 'k')");
    expect(kindSql("stories")).toBe("kind IN ('n', 'k')");
    expect(kindSql("covers")).toBe("kind IN ('c')");
    expect(kindSql("paintings")).toBe("kind IN ('P', 'L')");
    expect(kindSql("all")).toBe("");
  });
  it("regroupe les nombres par type et choisit le plus fourni", () => {
    const counts = groupKindCounts([
      { kind: "c", n: 1213 },
      { kind: "n", n: 881 },
      { kind: "k", n: 13 },
      { kind: "P", n: 183 },
      { kind: "L", n: 120 },
      { kind: "x", n: 2 },
      { kind: null, n: 1 },
    ]);
    expect(counts.covers).toBe(1213);
    expect(counts.stories).toBe(894);
    expect(counts.paintings).toBe(303);
    expect(counts.all).toBe(1213 + 881 + 13 + 183 + 120 + 2 + 1);
    expect(bestKind(counts)).toBe("covers");
    expect(bestKind(groupKindCounts([]))).toBe("all");
    expect(isKindFilter("covers")).toBe(true);
    expect(isKindFilter("everything")).toBe(false);
  });
});

describe("images : notre copie", () => {
  const img = "it|tg/0209/it_tg_0209a_001.jpg";
  const reply = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  const complete = reply('{"complete": true, "position": 809561, "present": 790000}');
  const filling = reply('{"complete": false, "position": 1500, "present": 1200}');
  const ko = (async () => {
    throw new Error("injoignable");
  }) as unknown as typeof fetch;

  it("range les vignettes sous /i/<site>/<chemin>.webp, sans chemin piégé", () => {
    expect(mirrorUrl(img)).toBe(`${MIRROR}/i/it/tg/0209/it_tg_0209a_001.jpg.webp`);
    expect(mirrorUrl("2026/12/a b.jpg")).toBe(`${MIRROR}/i/webusers/2026/12/a%20b.jpg.webp`);
    expect(mirrorUrl("webusers|../x.jpg")).toBeNull();
  });

  it("ne passe en premier qu'une fois vérifiée et complète, et seulement pour les vignettes", async () => {
    const now = 90_000_000;
    const lastResort = [thumbUrl(img), duckDatabaseUrl(img, "thumb"), mirrorUrl(img)];
    // Pas encore vérifiée : en dernier.
    expect(imageSources(img, "thumb", now)).toEqual(lastResort);
    // Joignable mais vide (pas encore d'état) ou en train de se remplir : dernier recours.
    await probeMirror(reply("", 404));
    expect(mirrorStatus()).toBe("up");
    expect(imageSources(img, "thumb", now)).toEqual(lastResort);
    await probeMirror(filling);
    expect(imageSources(img, "thumb", now)).toEqual(lastResort);
    await probeMirror(complete);
    expect(mirrorStatus()).toBe("up");
    expect(imageSources(img, "thumb", now)).toEqual([mirrorUrl(img), thumbUrl(img), duckDatabaseUrl(img, "thumb")]);
    expect(imageSources(img, "medium", now)[0]).toBe(mediumUrl(img));
    expect(imageSources(img, "medium", now).at(-1)).toBe(mirrorUrl(img));
    expect(isSourceDown(mirrorUrl(img))).toBe(false);
    // Injoignable : de nouveau en dernier, et les images qui l'attendaient sont prévenues.
    let calls = 0;
    const stop = subscribeInducksDown(() => calls++);
    await probeMirror(ko);
    stop();
    expect(mirrorStatus()).toBe("down");
    expect(calls).toBe(1);
    expect(isSourceDown(mirrorUrl(img))).toBe(true);
    expect(imageSources(img, "thumb", now)[0]).toBe(thumbUrl(img));
  });
});

describe("photos d'auteurs", () => {
  it("construit les adresses Commons, en largeur standard, sans chemin piégé", () => {
    expect(photoUrl("e/e8/Carl_barks.jpg", 120)).toBe(
      "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e8/Carl_barks.jpg/120px-Carl_barks.jpg",
    );
    expect(photoUrl("8/8f/Andrea_Freccero,_2013.jpg", 250)).toBe(
      "https://upload.wikimedia.org/wikipedia/commons/thumb/8/8f/Andrea_Freccero%2C_2013.jpg/250px-Andrea_Freccero%2C_2013.jpg",
    );
    expect(photoPage("e/e8/Carl_barks.jpg")).toBe("https://commons.wikimedia.org/wiki/File:Carl_barks.jpg");
    expect(photoUrl("e/f9/x.jpg", 120)).toBeNull(); // le dossier doit prolonger la première lettre
    expect(photoUrl("../e8/x.jpg", 120)).toBeNull();
    expect(photoUrl(null, 120)).toBeNull();
  });

  it("réduit le crédit de Commons à un texte court", () => {
    expect(htmlToText('<a href="//commons.wikimedia.org/wiki/User:X">Claude Truong-Ngoc</a> &amp; co')).toBe(
      "Claude Truong-Ngoc & co",
    );
    expect(htmlToText("<span>  </span>")).toBeNull();
    expect(htmlToText("x".repeat(100), 10)).toBe("xxxxxxxxx…");
  });

  it("lit auteur et licence dans la réponse de l'API", async () => {
    let asked = "";
    const fetcher = (async (url: string) => {
      asked = url;
      return new Response(
        JSON.stringify({
          query: {
            pages: [
              {
                imageinfo: [
                  {
                    extmetadata: {
                      Artist: { value: '<a href="x">Jean Dupont</a>' },
                      LicenseShortName: { value: "CC BY-SA 4.0" },
                      LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
                    },
                  },
                ],
              },
            ],
          },
        }),
      );
    }) as unknown as typeof fetch;
    expect(await photoCredit("e/e8/Carl_barks.jpg", fetcher)).toEqual({
      artist: "Jean Dupont",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    });
    expect(asked).toContain("titles=File%3ACarl_barks.jpg");
    expect(asked).toContain("origin=*");
  });
});

describe("fiche de critères de l'assistant", () => {
  it("lit une réponse entourée de texte", () => {
    expect(extractJson('Voici :\n```json\n{"characters":["Picsou"]}\n```')).toEqual({ characters: ["Picsou"] });
    expect(extractJson("désolé")).toBeNull();
    expect(extractJson("{cassé}")).toBeNull();
  });

  it("garde ce qui est juste et ignore le reste", () => {
    const plan = readPlan({
      kind: "poème",
      characters: ["Picsou", 12, ""],
      creators: ["Don Rosa", { name: "Vicar", role: "draw" }, { role: "write" }],
      types: ["story", "cover", "vaisselle"],
      from: 1999,
      to: "1950",
      in: "UK",
      not_in: "France",
      min_pages: -3,
      sort: "longest",
      number: 300,
    });
    expect(plan.kind).toBe("stories");
    expect(plan.characters).toEqual(["Picsou"]);
    expect(plan.creators).toEqual([
      { name: "Don Rosa", role: "any" },
      { name: "Vicar", role: "draw" },
    ]);
    expect(plan.types).toEqual(["n", "k", "c"]);
    expect([plan.from, plan.to]).toEqual([1950, 1999]);
    // La base écrit « uk » ; un nom de pays en toutes lettres n'est pas un code, et ça se dit.
    expect([plan.in, plan.notIn]).toEqual([["uk"], []]);
    expect(plan.dropped).toEqual(["France"]);
    expect(plan.pagesMin).toBeNull();
    expect(plan.sort).toBe("pages");
    expect(plan.number).toBe("300");
  });

  it("prend plusieurs pays et signale ce qui dépasse", () => {
    const plan = readPlan({ in: "fr, it", not_in: ["GB", "uk", "de"], characters: Array.from({ length: 10 }, (_, i) => `P${i}`) });
    expect([plan.in, plan.notIn]).toEqual([["fr", "it"], ["uk", "de"]]);
    expect(plan.characters).toHaveLength(8);
    expect(plan.dropped).toEqual(["P8", "P9"]);
  });

  it("compare les noms sans ponctuation, comme la base", () => {
    expect(["Prof. Pardal", "Blanche-Neige", "Chip 'n' Dale", "Tic & Tac", " Géo  Trouvetou"].map(nameKey)).toEqual(["prof pardal", "blanche neige", "chip n dale", "tic tac", "geo trouvetou"]);
  });

  it("retrouve dans la question un nom mal recopié par le modèle", () => {
    // Le modèle a déjà rendu « Vicar » avec deux lettres arabes.
    expect(closestInQuestion("Geschichten mit Donald von Vicar", "Vic\u0627\u0631")).toBe("Vicar");
    expect(closestInQuestion("les histoires de Romano Scarpa", "Romano Scarppa")).toBe("Romano Scarpa");
    expect(closestInQuestion("les histoires longues", "Romano Scarpa")).toBeNull();
  });

  it("cherche les mots de l'assistant et ceux du lecteur, sans les noms ni les mots vides", () => {
    const plan = readPlan({ plot: ["lemming", "vault key"], characters: ["Picsou"] });
    expect(plotWords(plan, "un lemming avale la clé du coffre de Picsou")).toEqual(["lemming", "vault", "key", "avale", "coffre"]);
  });

  it("n'envoie que des questions bornées", () => {
    expect(buildMessages({ task: "plan", q: "   " })).toBeNull();
    expect(buildMessages({ task: "plan", q: "x".repeat(5000) })?.[1].content).toHaveLength(400);
    expect(buildMessages({ task: "autre" as "plan", q: "bonjour" })).toBeNull();
  });
});
