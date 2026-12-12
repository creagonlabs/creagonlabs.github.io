# Playloop

**218 open-source games. 190 play in the page, 28 open on the author's own site.**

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

There are no accounts, no ads, no trackers and no API calls from the browser. The site is static.
The only runtime data is `data/games.json`.

## How the catalogue is built

The tools live in `tools/` in the source project, not in this repository. They use the public
GitHub API, keep only repositories with a recognised open licence, find the real playable build,
check the framing headers, and load every game in a real iframe before it is listed.

```
python3 tools/fetch_games.py --skip-search   # rebuild data/games.json from the cached searches
python3 tools/build_site.py                  # write the site into arcade/
python3 tools/check_arcade.py                # proof, licences, authors, links, tags, sitemap
```

`arcade/` is published as-is to this repository root. `SOURCES.md` explains the rules, the
rejection reasons and the current counts.

## Licence and credit

Each game belongs to its author and keeps its own licence, shown on its card and page. If your game
is listed and you do not want it here, a removal request will be honoured. The site's own text and
covers are part of this project.
