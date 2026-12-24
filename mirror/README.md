# Copie de secours des vignettes

Toutes les images du site viennent d'Inducks (`inducks.org/hr.php`). Quand Inducks tombe, le site
passe à Duck Database, un autre site de fans qui garde sa propre copie. Ce dossier ajoute une
troisième source qui ne dépend de personne : une copie de **toutes les images en WebP de 240 px**
(couvertures, histoires, sommaires : environ 810 000 images, 14 Go), sur une VM Oracle gratuite.

## Fonctionnement

- À chaque construction, `scripts/image_list.py` publie `/images.txt.gz` : toutes les images de
  la base, les plus utiles d'abord (derniers numéros, puis publications, numéros, histoires,
  sommaires).
- Sur la VM, `mirror.py` (service `ibb-mirror`) relit cette liste chaque jour et copie ce qui
  manque, **0,7 image par seconde au plus** (~60 000 par jour, deux semaines pour tout), avec un
  User-Agent qui renvoie vers la page « À propos ». Si Inducks ne répond pas, il attend ; une
  image introuvable est redemandée une semaine plus tard ; sous 8 Go libres, il s'arrête.
- Caddy sert les fichiers en lecture seule : `/i/<site>/<chemin>.webp` et `/status.json`.
- Le site ne lit `/status.json` que si Inducks ne sert pas une image, ou reste muet quelques secondes.
  Tant que la copie n'a pas parcouru toute la liste une fois (`"complete": true`), elle n'est qu'un
  dernier recours ; ensuite, elle passe avant Duck Database pour les vignettes. Injoignable, elle ne
  ralentit rien (4 s au plus, une fois par visite).

## Installer ou mettre à jour

Sur une VM Ubuntu qui a déjà Caddy (ports 80 et 443 ouverts) :

```sh
sudo bash mirror/install.sh ibb.<ip-avec-tirets>.sslip.io
```

Le script installe Pillow si besoin, crée l'utilisateur système `ibb-mirror`, le dossier
`/srv/ibb-images` et le service (CPU 40 %, mémoire 200 Mo, priorité basse, écriture dans ce seul
dossier), puis ajoute un bloc au Caddyfile entre `# ibb-images debut` et `# ibb-images fin`
(sauvegarde, `caddy validate`, puis `systemctl reload caddy`). Il peut être relancé.

L'adresse de la copie est la constante `MIRROR` de `src/lib/images.ts`.

## Suivre

```sh
journalctl -u ibb-mirror -n 30        # avancement toutes les 500 images
curl -s https://ibb.<ip>.sslip.io/status.json
du -sh /srv/ibb-images
```

## Essai local

`python3 mirror/test_mirror.py` lance `mirror.py` contre un faux Inducks (Pillow requis).
