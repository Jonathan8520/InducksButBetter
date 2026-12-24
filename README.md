# InducksButBetter

Toutes les bandes dessinées Disney indexées par [I.N.D.U.C.K.S.](https://inducks.org), consultables
dans le navigateur **sans rien télécharger ni importer** : histoires, numéros, publications,
auteurs, personnages, univers et séries. **Une seule barre** accepte un titre, un nom, un numéro ou une
question entière : « Don Rosa jamais publié en France », « un lemming avale la clé du coffre de Picsou ».

**En ligne : https://inducksbutbetter-demo.pages.dev**

## Ce qui change par rapport à la version d'origine

| | Avant | Maintenant |
|---|---|---|
| Données | l'utilisateur télécharge une base de ~320 Mo, ou importe lui-même les fichiers ISV | rien à faire : le navigateur lit à distance les seules pages utiles (quelques centaines de Ko par fiche) |
| Fraîcheur | base figée, reconstruite à la main | reconstruite **chaque nuit** depuis l'export public d'Inducks |
| Assistant | modèle IA téléchargé dans le navigateur (WebGPU, plusieurs centaines de Mo) qui écrit du SQL | modèle hébergé (Workers AI), sans clé, qui comprend la question ; clé personnelle optionnelle (Groq, OpenRouter, Mistral, Gemini) |
| Interface | thème par défaut de la bibliothèque de composants | identité propre, responsive, animations, palette de recherche (Ctrl K) |

## Ce qu'on y trouve

- **Demander** (`/ask`) : une question en langage courant, des histoires en réponse. Les critères compris
  sont affichés et modifiables ; une histoire racontée de mémoire est retrouvée dans les résumés ; une
  question chiffrée donne un tableau. Voir [Assistant](#assistant).
- **Où la lire** : sur chaque fiche, les numéros de votre pays qui contiennent l'histoire, les plus
  récents d'abord, avec leur couverture ; ou les pays où la chercher si elle y est inédite.
- **Recherche détaillée** par titre (toutes langues), code, personnage, auteur et rôle, période, pages,
  pays de parution ou d'absence (« jamais publiée en France »), avec export CSV.
- **Palette** (Ctrl K ou `/`) : histoires, numéros (« Picsou Magazine 272 »), auteurs,
  personnages, publications et séries en une seule saisie.
- **Fiche histoire** : titres dans chaque langue, résumés, personnages, numéro de première
  parution, toutes les parutions par pays ou par date, versions, références.
- **Numéros** : sommaire illustré, premières parutions signalées, feuilletage au clavier (← →).
- **Auteurs et personnages** : graphique des histoires par année (un clic ouvre l'année dans la
  recherche), personnages et collaborateurs les plus fréquents.
- **Ma collection** : import de l'export Inducks, avancement par publication, numéros manquants
  copiables en liste (« 1-249, 300-569 »), histoires possédées signalées dans toutes les listes,
  raccourcis « ce qui me manque » chez Barks, Rosa, Scarpa…
- **Labo SQL** : éditeur avec autocomplétion du schéma, exemples, et assistant qui écrit la
  requête à partir d'une question en français.
- **[Duckdle](https://jonathan8520.github.io/duckdle/)**, le site frère : quatre petits jeux par jour avec
  les planches de cette base. Chaque site renvoie vers l'autre.
- **Histoire du jour** à l'accueil, et les liens d'Inducks fonctionnent tels quels : remplacer
  `inducks.org` par l'adresse du site dans `…/story.php?c=…` mène à la même fiche.
- **Liens partagés** avec titre, auteurs et image de la fiche (aperçus des messageries et
  réseaux sociaux), et un `sitemap.xml` des fiches principales pour les moteurs de recherche.
- Interface en 7 langues, thème clair ou sombre, utilisable au téléphone, raccourcis clavier
  (touche `?`).

## Architecture

```
inducks.org/isv.tgz ──► scripts/build_db.py ──► inducks.sqlite (~1 Go)
   (export quotidien)    tables regroupées,        │
                         FTS5, index ciblés         ▼
                                            scripts/split_db.py
                                            tranches de 256 Kio compressées (~280 Mo)
                                                    │
                                                    ▼
              scripts/og_index.py ──► aperçus de liens + sitemap.xml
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
  dernière base valide reçoit les tables que le code attend (`build_db.py --upgrade`) et repart en ligne.
- **Images de secours.** Les images viennent d'Inducks (`hr.php`). S'il ne répond plus, le site
  passe à Duck Database, puis à notre propre copie des vignettes (`mirror/`, sur une VM), qui
  sert en premier une fois remplie. Voir [mirror/README.md](mirror/README.md).
- **Photos d'auteurs.** `scripts/person_photos.py` relève sur Wikidata les auteurs reliés à leur
  code Inducks qui ont une photo libre sur Wikimedia Commons (une requête par publication ; copie
  de secours dans `scripts/person_photos.json`). Le site affiche la vignette Commons et, sur la
  fiche, le crédit de la photo lu sur Commons. Sans photo : les initiales.

## Assistant

Le modèle n'écrit ni codes ni histoires : il range la question dans une petite fiche de critères
(personnages, auteurs, période, pays, mots d'un résumé probable). Tout le reste se fait sur la vraie base,
dans le navigateur (`src/data/ask.ts`), donc une histoire affichée existe toujours.

| Tâche (`functions/_lib/askPrompt.ts`) | Modèle, puis secours | Pour |
|---|---|---|
| `plan` | Gemma 4 26B, GLM 4.7 Flash, Llama 3.3 70B | la fiche de critères |
| `recall` | Llama 3.3 70B, Gemma 4 | proposer des titres pour un souvenir, vérifiés dans la base |
| `pick` | Gemma 4, GLM 4.7 Flash, Llama 3.3 70B | relire les résumés trouvés et désigner le bon |
| `sql` | Gemma 4, Llama 3.3 70B | les questions chiffrées seulement |

Deux tables servent ces questions : `name_index` (un nom, un surnom ou un prénom des neveux, dans toutes les
langues, en une lecture) et `story_memory` (de quoi départager des candidates, rangées par popularité). Retrouver
une histoire racontée de mémoire reste la recherche la plus lourde : une centaine de tranches, 12 Mo environ.

Ce que la recherche ne sait pas suivre (nom inconnu, magazine, pays en trop) est écrit au-dessus de la réponse,
jamais oublié en silence. Quand un modèle tarde, le suivant part aussi et la première réponse
lisible gagne ; une réponse coupée n'est ni rendue ni gardée en cache ; sans aucun modèle, le site reconnaît encore les noms et les numéros de la question.

**Mesurer avant de changer** : `scripts/ask_bench.ts` pose 68 questions dont la réponse est connue, avec les
vraies fonctions du site et le vrai service.

```bash
IBB_DB=data/inducks.sqlite pnpm exec vitest run --config scripts/ask_bench.config.ts
ASK_MODEL=plan:@cf/zai-org/glm-4.7-flash IBB_DB=… pnpm exec vitest run --config scripts/ask_bench.config.ts
```

Relevé du 24 décembre 2026 : 27 sur 30 pour les questions qui ont servi au réglage, 22 sur 24 pour celles du
contrôle (relues en cours de route, donc plus tout à fait neutres), et 12 sur 14 pour des questions neuves posées une
seule fois. Une question jamais posée prend 2,8 s en temps médian. L'ancien assistant, qui écrivait tout en SQL,
réussissait 9 des 24 premières questions, avec un corrigé un peu différent. Le point faible reste l'histoire racontée de
mémoire, quand son résumé est très court. Cloudflare retire
des modèles plusieurs fois par an : si l'assistant ne répond plus, vérifier d'abord la liste de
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

La liaison Workers AI (`wrangler.toml`) alimente `functions/api/ask.ts`. Sur le plan gratuit,
l'allocation quotidienne est plafonnée sans facturation possible ; une fois épuisée, la question se
cherche mot à mot, sans assistant.

## Crédits

- Données : le projet [I.N.D.U.C.K.S.](https://inducks.org) et ses bénévoles.
- Images : servies par Inducks ; quand inducks.org ne répond pas, le site les demande à
  [Duck Database](https://duckdatabase.org), un autre site de fans qui en garde une copie.
- Photos d'auteurs : [Wikimedia Commons](https://commons.wikimedia.org), trouvées grâce à
  [Wikidata](https://www.wikidata.org) ; auteur et licence de chaque photo sur la fiche.
- Projet d'origine : [WizyxGH/InducksButBetter](https://github.com/WizyxGH/InducksButBetter).

Site de fans non officiel, sans lien avec The Walt Disney Company.
