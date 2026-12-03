# Servant sprites

One full-body battle sprite per servant, named as listed below (set by the `card` and `sprite` fields in `data/servants.json`). These stand on the Singularity cards (on a base in their class color), appear in battles, summon results, the MVP pop-up and the home page.

Recommended: transparent background, feet at the bottom edge of the image. Sprites face left; the game flips them to face right for servants on the left side of a battle.

| File name | Servant |
| --- | --- |
| artoria.png | Artoria Pendragon |
| emiya.png | EMIYA |
| cu.png | Cú Chulainn |
| medusa.png | Medusa |
| kojiro.png | Sasaki Kojirō |
| medea.png | Medea |
| heracles.png | Heracles |

Use lowercase `.png` file names exactly as listed: the server is case-sensitive, so `EMIYA.PNG` won't be found. Anything without an image falls back to the text design.
