# Servant sprites

One full-body battle sprite per servant, named as listed below (set by the `card` and `sprite` fields in `data/servants.json`). These are only used on the field: a servant standing on a Singularity, and both servants in a battle. Everywhere else uses the card art.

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
| gilgamesh.png | Gilgamesh |
| diarmuid.png | Diarmuid Ua Duibhne |
| iskandar.png | Iskandar |
| gilles-de-rais.png | Gilles de Rais |
| hundred-faces.png | Hassan of the Hundred Personas |
| cursed-arm.png | Hassan of the Cursed Arm |
| lancelot.png | Lancelot |
| mordred.png | Mordred |
| siegfried.png | Siegfried |
| vlad-iii.png | Vlad III |
| karna.png | Karna |
| atalanta.png | Atalanta |
| chiron.png | Chiron |
| achilles.png | Achilles |
| astolfo.png | Astolfo |
| shakespeare.png | William Shakespeare |
| avicebron.png | Avicebron |
| jack.png | Jack the Ripper |
| semiramis.png | Semiramis |
| spartacus.png | Spartacus |
| frankenstein.png | Frankenstein |
| jeanne.png | Jeanne d'Arc |
| amakusa.png | Amakusa Shirō |
| angra.png | Angra Mainyu |
| nero.webp | Nero Claudius |
| tamamo.webp | Tamamo-no-Mae |
| lu-bu.webp | Lu Bu Fengxian |
| drake.webp | Francis Drake |
| gawain.webp | Gawain |
| robin.webp | Robin Hood |
| nursery-rhyme.webp | Nursery Rhyme |
| li.webp | Li Shuwen |
| vlad-extra.webp | Vlad III (EXTRA) |
| melt.webp | Meltryllis |
| lip.webp | Passionlip |
| bb.webp | BB |

Use lowercase `.png` file names exactly as listed: the server is case-sensitive, so `EMIYA.PNG` won't be found. Anything without an image falls back to the text design.
