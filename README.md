# Playloop

**2,458 open-source games. 487 are proven to play in the page, 888 open on the author's own site, and every in-place game carries a gate verdict.**

Live site: <https://creagonlabs.github.io>

Playloop by [Creagon Labs](https://github.com/creagonlabs).

## What this is

Playloop is a directory of browser games whose source code is public. Every game has a clear
licence, a named author and a link to its repository. Cards say where a game plays:

- **Play here** means the build loads inside the page, in an iframe.
- **Plays off site** means the host does not allow framing. The Play at source button opens the
  game on the author's own site in a new tab.

We write our own descriptions, generate our own covers and do not copy listings, text, screenshots
or design from other game sites. Nothing is mirrored or re-hosted: an in-place game is loaded from
the author's own files.

An account is optional: sign in to keep saves and ratings on every device. There are no ads and no
trackers. The site is static. The runtime data is `data/games.json`, `data/home.json` and the
quality proof in `data/quality-proof.json`.

## How the catalogue is built

The tools are in `tools/`. They use the public GitHub API, keep only repositories with a recognised
open licence, find the real playable build, and load every in-place game in a real iframe at
1280x720 before it can reach the home page.

```
node tools/quality_check.js --commit         # prove 25 in-place games per batch
python3 tools/build_site.py                  # home rows, catalogue and the proof-backed counts
python3 tools/check_arcade.py                # fails if an unproven game reaches a home row
```

The proof is appended to `data/quality-proof.json` after every batch. A game with no proof is held
out of the home rows until it passes. A game that fails the check stays in the full A–Z catalogue,
marked “may not load in the box”, with a link to its source.

This repository is the published site. `SOURCES.md` explains the rules and the rejection reasons.

## Licence and credit

Each game belongs to its author and keeps its own licence, shown on its card and page. If your game
is listed and you do not want it here, a removal request will be honoured. The site's own text and
covers are part of this project.
