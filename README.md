# FGO-Brawl

An online 2-player game that uses the Bakugan Battle Brawlers gameplay loop with Fate/Grand Order servants. It plays like SSBU Brawlers: summon servants onto face-down Singularities, battle when two opposing servants meet on the same one, and collect 3 Holy Grails (or defeat the enemy's whole team) to win.

This is a fan project. Images go in `public/images` (see the README in each folder); anything without an image falls back to the text design.

## Run it

```bash
npm install
npm start        # http://localhost:3000
npm test         # rules engine tests, CPU games and a full match over sockets
```

Open two browser tabs, create a room in one and join with the code in the other. Or press **Play vs CPU** (Easy, Normal or Hard) to play the computer.

## How it's built

| Path | What it is |
| --- | --- |
| `src/engine.js` | The rules engine: a server-side state machine for loadouts, setup, summoning, battles, Craft Essences, Singularity effects, refills and win checks. Every action is validated here. |
| `server.js` | Express + Socket.IO. Rooms with 4-letter codes, per-player views that hide the opponent's hand and face-down Singularities, server-side summon timing, rejoin after refresh, forfeit after 60 seconds disconnected. |
| `src/cpu.js` | The CPU opponent. It sees only what a human would, picks a legal loadout, chooses attacks by Power and class affinity, plays CEs when it's behind, and manifests at a rate set by difficulty. |
| `public/` | The client (lobby, loadout builder, field, summoning meter, battle CE window, battle breakdown, log, how-to-play page). |
| `data/` | Servants, Singularities, CEs, Bond CEs and settings. Change numbers here to rebalance. |

## Image folders

| Folder | What goes in it |
| --- | --- |
| `public/images/class-icons` | One full-color icon per class in lowercase (`saber.png` … `berserker.png`), plus `holy-grail.png` for the Holy Grails |
| `public/images/servant-cards` | Card portraits for the servant select screen, hand and team bar |
| `public/images/servant-sprites` | Full-body sprites that stand on the Singularities and fight in battles |
| `public/images/ces` | Craft Essence art, including Bond CEs |
| `public/images/singularities` | Art for every Singularity, Pseudo-Singularity and Lostbelt (also the battle background) |

## Image Studio

Open `/studio.html` (the **Image Studio** link at the top of the game) to line up each servant's battle sprite on its disk and set the crop of their card art. The full images are shown, so nothing is pre-cropped. Changes show up in your own games right away (they're kept in that browser). To make them permanent for everyone, press **Download image-layout.json** and upload it to the `data` folder, replacing `data/image-layout.json`.

## Rules in short

- Loadout: 3 different servants with 1500 Power or less in total, 1 Lostbelt (gold), 1 Singularity (silver) and 1 Pseudo-Singularity (bronze), and up to 5 Craft Essences with a total cost of 35 or less.
- Power: `300 + 30 × rarity + (max ATK + max HP) ÷ 250`, rounded to the nearest 10, using FGO's stats.
- CE costs follow FGO: 1★ 1, 2★ 3, 3★ 5, 4★ 9, 5★ 12.
- Battle CEs: 1 per battle. Instant CEs (⚡): played whenever their condition is met, on top of the Battle CE limit, so you can play more than one in a turn. Before-summoning CEs: Meditation and Preemption.
- Bond CEs: each servant has one, which only works for them. A team can bring at most 1, only for a servant on the team.
- Summoning: stop the marker inside the zone (30% of the bar for an empty Singularity, 20% for an occupied one, 12% for a Double Stand). The center 6% is a Perfect summon, worth +30 in the battle it starts. A missed summon "fails to manifest" and the servant rests until your hand is empty. After 2 failures in a row, your next summon manifests automatically, at −30 in the battle it starts. A lobby option replaces the meter with a roll.
- Battle total: printed Power + class affinity (+100) + Perfect summon + Singularity bonus + CEs. Higher total wins; ties go to the servant that was there first.
- Class affinity: Saber > Lancer > Archer > Saber, Rider > Caster > Assassin > Rider. Berserker (Mad Enhancement): whenever a Berserker is in the battle, the servant that was summoned in gets the +100.
- The winner of a battle takes that Singularity's Holy Grail; the loser is defeated. First to 3 Holy Grails wins, or defeat all 3 enemy servants.
- Recall rule and Double Stand work as in SSBU Brawlers.
