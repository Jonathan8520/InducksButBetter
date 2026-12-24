# InducksButBetter

Retrouver une BD Disney par un titre, un auteur, un numéro ou un simple souvenir, puis voir dans quel
magazine la lire. Les données viennent d'[Inducks](https://inducks.org), la base tenue par des bénévoles du
monde entier.

**En ligne : https://inducksbutbetter-demo.pages.dev**

## Ce qu'on y trouve

- **Une seule barre de recherche.** Pendant la frappe, elle propose les fiches qui correspondent. Entrée pose la
  question : « Picsou Magazine 300 », « Cavazzano jamais publié en France », « un lemming avale la clé du coffre ».
  Un nom, un titre ou un numéro se lit sur place ; une IA ne lit que le reste.
- **Des fiches d'histoires** : première page et titre dans la langue du visiteur, résumé, « Où la lire » dans son
  pays avec les couvertures, puis toutes les parutions.
- **Les magazines** de chaque pays, leurs numéros et leurs sommaires, avec les histoires inédites signalées.
- **Les auteurs, les personnages et les sagas**, leurs histoires les plus publiées d'abord.
- **Des chiffres justes** : « qui a le plus dessiné Géo Trouvetou ? » est compté par le site, jamais par l'IA.
- À l'accueil : l'histoire du jour, ce qui vient de paraître, et ce qu'on trouvait en kiosque le même mois il y a
  vingt, trente, quarante et cinquante ans.
- Une **recherche par critères** pour les collectionneurs, en sept langues, au téléphone comme sur ordinateur.
- Un lien d'Inducks marche aussi ici : il suffit de remplacer `inducks.org` par l'adresse du site.

Du même auteur : [Duckdle](https://jonathan8520.github.io/duckdle/), quatre petits jeux par jour avec de vraies planches.

## Ce que veulent dire les mots

Une règle, appliquée partout (`scripts/build_db.py`) :

- **Histoire** : une BD ou un strip de journal. Les couvertures, jeux, articles et illustrations se comptent à part.
- **Titre** : celui sous lequel l'histoire a le plus souvent paru dans la langue du visiteur, donc celui qu'il connaît.
- **Inédite** : jamais parue dans le pays dont on parle ; « inédite jusque-là », dans un sommaire, si ce numéro est le premier à l'y publier.
- **Première apparition** : la plus ancienne histoire ou le plus ancien strip, daté au mois près et paru deux fois.

## Architecture

```
inducks.org/isv.tgz ──► scripts/build_db.py ──► inducks.sqlite (~1 Go)
   (export quotidien)    tables regroupées,        │
                         FTS5, index ciblés         ▼
                                            scripts/split_db.py
                                            tranches de 256 Kio compressées (~280 Mo)
                                                    │
                                                    ▼
              scripts/og_index.py ──► aperçus de liens, début de page pour les moteurs, sitemap.xml
                                                    │
                                                    ▼
          Cloudflare Pages (site + tranches + /api/ask + fonctions d'aperçu)
                                                    │
navigateur : React ─► pool de Web Workers SQLite (WASM) ─► VFS HTTP ─► tranches utiles seulement
```

- **Une base pensée pour être lue à distance.** Chaque écran lit des tables regroupées sur sa clé
  d'accès (`WITHOUT ROWID`) : les histoires d'un auteur, le sommaire d'un numéro ou les parutions
  d'une histoire sont contiguës, donc lues en une ou deux requêtes réseau. Les histoires ont un
  identifiant entier ; l'index plein texte des titres est numéroté par popularité, si bien que les
  premiers résultats d'une recherche sont lus sans parcourir les autres.
- **Des tranches immuables.** Chaque reconstruction publie un nouveau dossier de tranches
  (`/db/<empreinte>/`), mises en cache un an par le navigateur. Seul `manifest.json` est revalidé.
- **Plusieurs workers.** SQLite est synchrone : les requêtes indépendantes d'une page (une fiche
  lance une dizaine de requêtes) avancent en parallèle sur 2 à 4 workers (2 sur téléphone, avec
  des caches plus petits).
- **Des tables précalculées pour les écrans fréquents.** Document complet de chaque histoire
  (`story_doc`), étiquettes de noms compactes, derniers numéros de chaque pays, histoires par
  année : une fiche d'histoire se lit en une vingtaine de tranches, l'accueil aussi.
- **Mise à jour sans casse.** Une page restée ouverte pendant la publication nocturne détecte
  que sa version de base a disparu, relit le manifeste et rejoue la requête ; un ancien fichier de
  code introuvable provoque un rechargement unique.
- **Garde-fous de construction.** `scripts/check_db.py` vérifie le contenu (entités connues) et
  que les requêtes chaudes passent par un index. Une base qui échoue n'est jamais publiée. Si
  inducks.org ne répond pas, la base est refaite avec le dernier export gardé en cache ; à défaut, la
  dernière base valide repart en ligne, à condition d'être au format que le code attend (`SCHEMA`).
- **Images de secours.** Les images viennent d'Inducks (`hr.php`). S'il ne répond plus, le site
  passe à Duck Database, puis à notre propre copie des vignettes (`mirror/`, sur une VM), interrogée
  seulement quand Inducks échoue ou reste muet. Voir [mirror/README.md](mirror/README.md).
- **Photos d'auteurs.** `scripts/person_photos.py` relève sur Wikidata les auteurs reliés à leur
  code Inducks qui ont une photo libre sur Wikimedia Commons (une requête par publication ; copie
  de secours dans `scripts/person_photos.json`). Le site affiche la vignette Commons et, sur la
  fiche, le crédit de la photo lu sur Commons. Sans photo : les initiales.

## Lire une question

Le site essaie d'abord tout seul (`answerAlone` dans `src/data/ask.ts`) : numéro, nom, titre exact, pays, années,
« jamais publié ». Il ne répond que si **chaque mot** a été compris ; « sans », « avant » ou « les plus longues »
passent la main à l'IA.

L'IA n'écrit ni codes, ni histoires, ni requêtes : elle range la question dans une petite fiche de critères. Tout le
reste se fait sur la vraie base, dans le navigateur, donc une histoire affichée existe toujours et un chiffre
affiché est compté (`src/data/figures.ts`, table `ranking`).

| Tâche (`functions/_lib/askPrompt.ts`) | Modèle, puis secours | Pour |
|---|---|---|
| `plan` | Gemma 4 26B, GLM 4.7 Flash, Llama 3.3 70B | la fiche de critères |
| `recall` | Llama 3.3 70B, Gemma 4 | proposer des titres pour un souvenir, vérifiés dans la base |
| `pick` | Gemma 4, GLM 4.7 Flash, Llama 3.3 70B | relire les résumés trouvés et désigner le bon |

Ce qui n'a pas été compris (nom inconnu, critère impossible) est écrit au-dessus de la réponse. Quand un modèle tarde,
le suivant part aussi et la première réponse lisible gagne. Sans aucun modèle, le site répond avec les mots reconnus.

**Mesurer avant de changer** : `scripts/ask_bench.ts` pose 68 questions dont la réponse est connue, avec les vraies
fonctions du site et le vrai service.

```bash
IBB_DB=data/inducks.sqlite pnpm exec vitest run --config scripts/ask_bench.config.ts
ASK_OFF=1 IBB_DB=… pnpm exec vitest run --config scripts/ask_bench.config.ts    # ce que le site lit seul
ASK_MODEL=plan:@cf/zai-org/glm-4.7-flash IBB_DB=… pnpm exec vitest run --config scripts/ask_bench.config.ts
```

Relevé du 24 décembre 2026 : 28 sur 30 pour les questions qui ont servi au réglage, 23 sur 24 pour celles du contrôle et
13 sur 14 pour les dernières ajoutées. Ces deux séries ont déjà servi à trouver des défauts : elles ne sont plus neutres.
Toutes les questions chiffrées passent. Les quatre ratés sont des histoires racontées de mémoire dont le résumé tient en
une phrase ; c'est là que les modèles varient le plus, d'une heure à l'autre. Une question lue sur place répond en
quelques dixièmes de seconde, une question lue par l'IA pour la première fois en deux secondes environ.
Cloudflare retire des modèles plusieurs fois par an : si l'assistant ne répond plus, vérifier d'abord la liste de
`functions/api/ask.ts`.

## Développer

Prérequis : Node 22, pnpm 10, Python 3.12.

```bash
pnpm install

# Construire la base localement (quelques minutes)
mkdir -p data/isv
curl -L -o data/isv.tgz https://inducks.org/inducks/isv.tgz
tar -xzf data/isv.tgz -C data/isv --strip-components=1
python scripts/build_db.py data/isv data/inducks.sqlite
python scripts/check_db.py data/inducks.sqlite
python scripts/split_db.py data/inducks.sqlite data/db
ln -s ../data/db public/db

pnpm dev        # http://localhost:5173
pnpm test       # tests unitaires
pnpm textes     # textes sans usage, ou absents d'une langue
pnpm build && pnpm exec vite preview --host 127.0.0.1 --port 4173 &
node scripts/smoke.mjs   # test de fumée dans Chromium
pnpm build      # site statique dans dist/
```

## Déploiement

`.github/workflows/deploy.yml` tourne chaque nuit et à chaque poussée sur `main` : vérification
des types et des tests, compilation, téléchargement de l'export Inducks, construction et contrôle
de la base, découpage, test de fumée dans Chromium (`scripts/smoke.mjs` ouvre les écrans
principaux sur le site compilé), puis publication sur Cloudflare Pages (secrets `CLOUDFLARE_API_TOKEN` et
`CLOUDFLARE_ACCOUNT_ID`). Le même workflow publie un miroir sur GitHub Pages dès que Pages est
activé dans les réglages du dépôt (source : GitHub Actions).

### « Une erreur, une idée ? »

Le lien au pied des pages envoie un message sans compte. `functions/api/report.ts` en fait une issue publique, sur le
dépôt du site d'où il vient : celui-ci ou [Duckdle](https://github.com/Jonathan8520/duckdle), qui n'a pas de serveur et
se sert du même service. Le texte est mis dans un bloc, donc sans mention ni lien ; un champ piège et une limite de
trente messages par jour et par site arrêtent les robots. Rien n'est gardé sur le visiteur.

Il faut un jeton GitHub, dans le secret `GITHUB_TOKEN` du projet Cloudflare Pages :

1. GitHub, *Settings > Developer settings > Fine-grained tokens* : accès aux seuls dépôts `InducksButBetter` et
   `duckdle`, permission *Issues : Read and write*, rien d'autre.
2. Cloudflare, *Workers & Pages > inducksbutbetter-demo > Settings > Variables and Secrets* : un secret nommé
   `GITHUB_TOKEN`. Il sert à partir de la publication suivante (elle a lieu chaque nuit).

Sans jeton, ou une fois qu'il a expiré, le formulaire garde le texte et propose de l'écrire directement sur GitHub.

La liaison Workers AI (`wrangler.toml`) alimente `functions/api/ask.ts`. Sur le plan gratuit,
l'allocation quotidienne est plafonnée sans facturation possible ; une fois épuisée, la question se
cherche avec les mots que le site reconnaît, sans assistant.

## Crédits

- Données : le projet [I.N.D.U.C.K.S.](https://inducks.org) et ses bénévoles.
- Images : servies par Inducks ; quand inducks.org ne répond pas, le site les demande à
  [Duck Database](https://duckdatabase.org), un autre site de fans qui en garde une copie.
- Photos d'auteurs : [Wikimedia Commons](https://commons.wikimedia.org), trouvées grâce à
  [Wikidata](https://www.wikidata.org) ; auteur et licence de chaque photo sur la fiche.
- Projet d'origine : [WizyxGH/InducksButBetter](https://github.com/WizyxGH/InducksButBetter).

Site de fans non officiel, sans lien avec The Walt Disney Company.
