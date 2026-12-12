# Data sources, licence rules and how a game gets in

Built 12 December 2026. This file explains where every fact on Playloop comes from, how a game
gets in, and why most candidates do not.

**The rule: every game is listed, and every card says where it plays.** At this build there are
**1,362 games: 476 play in place on our page, and 886 play off site** on the author's own site in a
new tab. A game is never dropped just because its host blocks framing. A game is only dropped when
it has no licence, no author, no working page, or is not a game at all.

Every one of the 476 in-place games was loaded in a real iframe and seen to render before it
shipped. The 886 off-site games are marked as such on every card, page and filter. Of the 1,362
games, **1,144 came from the games-hunt catalogue** (287 of them play here) and **218 are from the
original Playloop search** (189 still play here; LibreMines no longer does, see below).

## 1. Where the data comes from

The main catalogue starts from the **public GitHub REST API**, endpoint `GET /search/repositories`
(<https://docs.github.com/en/rest/search/search>). The second source is the **games-hunt
catalogue** supplied as `data/hunt-candidates.json`: 1,342 games with an author, an SPDX licence, a
source repository and, for 584 of them, a claimed play URL. Its shape is different from ours, so
`tools/hunt_merge.py` maps it into this catalogue, and `tools/fetch_games.py` calls the same merge
on every rebuild. Three of the hunt rows live on GitLab; the rest on GitHub. No other game site,
store, wiki or directory is read, copied or scraped. No screenshots are taken from anywhere.

42 search queries cover the topics `game`, `html5-game`, `javascript-game`, `phaser`, `pixi`,
`threejs-game`, `godot-web`, `love2d-web`, `pygame-web`, `canvas-game`, `webgl-game`, `wasm-game`,
`game-jam`, `gameoff`, `ludum-dare`, `js13kgames` and `gamedev`, plus jam years, and keep:
repositories with a push date, sorted by stars and by update date.

Fields kept for each repository: full name, display name, HTML URL, homepage, description (used
only for filtering and for our own genre guess, never republished), topics, licence SPDX, stars,
forks, language, size, created and pushed dates, archived flag, default branch.

**Result:** 3,761 unique repositories. 228 survived the licence and shape rules and were reviewed
as games. 218 are on the site: 190 with a proven in-place build, 28 with a working page that cannot
be framed.

The responses are cached in `data/cache/search2/`. `data/games.json` is the only file the site
reads. The browser never talks to GitHub, so there is no API key, no rate limit and no runtime
dependency.

## 2. The licence gate

The API gives each repository a licence `spdx_id`. That is the only licence signal used: a licence
mentioned in a readme but missing from the repository licence file is treated as **no licence**, and
the game is dropped.

Allowed (the full list is in `tools/fetch_games.py`): MIT, Apache-2.0, GPL-2.0, GPL-3.0,
LGPL-2.1, LGPL-3.0, MPL-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Unlicense, CC0-1.0, Zlib, BSL-1.0,
0BSD, EPL-2.0, AGPL-3.0 and CC-BY-4.0. `NOASSERTION`, `NONE` and anything else are rejected.

In the shipped catalogue: 136 MIT, 29 GPL-3.0, 11 AGPL-3.0, 6 Apache-2.0, 3 CC0-1.0, 2 GPL-2.0,
and a few BSD, ISC, MPL and Unlicense.

## 3. What "a game" means here

A candidate is rejected when any of these is true (all rules live in `tools/fetch_games.py`):

- no recognised licence file
- archived, or a fork
- under 10 stars, or a repository under 120 KB
- name, description or topics read like an engine, framework, library, toolkit, tutorial, template,
  boilerplate, asset pack, editor, launcher, emulator, visualiser or list
- it is one of the famous engines themselves (Phaser, Godot, pygame, three.js and friends)
- it uses a commercial franchise, because those remakes usually ship the original assets
- it is a phone-only app with no browser build
- adult content, or a gambling machine

On top of the automatic rules there is a review list in `data/keep-repos.json`: 222 repositories a
person looked at. Anything not on that list is rejected as "not a game after review". That keeps the
filter auditable and stops a bad query from filling the catalogue with documentation pages.

Genre and platform are **inferred** from topics and description words. 40 games end up in
"Everything else", which is honest: the guess is only a filter, not a claim.

## 4. How an in-place build is found and proven

Finding the build:

1. GitHub Pages: `<owner>.github.io/<repo>` (and the `docs/` variant).
2. The repository `homepage` field.
3. Links in the README that point at a playable page.
4. Obvious paths when a build is missing: `/`, `/play`, `/demo`, `/web`, `/dist`, `/build`, `/docs`.

Every candidate URL is probed. A build must return 200 and HTML. Then the framing rules:

- no `X-Frame-Options: DENY` or `SAMEORIGIN`
- no `Content-Security-Policy: frame-ancestors` unless it allows `*`

That gave 353 header-passing builds. Header checks are cached in `data/embed-cache.json`.

Then the real test: each game page's iframe is loaded in a browser and inspected. Something must
render: a canvas, real page text, or a full DOM. An error page, a refused connection or a blank
frame is a failure. Results are stored per URL in `data/render-proof.json` with the signal, the
boolean, and the checked date. `tools/verify_playable.py` plans the batches, merges the results and
reports the count.

A page that frames a repository, a readme, a documentation page, a game portal or a landing page
is a failure even when it renders text. The hunt claims were re-tested one by one in a real iframe
with `tools/frame_check.js`, which records the frame's title, text, canvas count and controls in
`data/hunt-frame.json`. A page passes when it has a canvas, or when it has game controls in its own
text and no readme, download-list, solver, emulator or storefront markers. 482 hunt claims were
left after removing entries we already had. **287 passed and play here. 195 failed** and are listed
as off-site links to their own pages, not as in-place games. A further **51 pages that rendered but
are not games** (portals, a terminal emulator, solvers, tutorials, franchise remakes) are recorded
with reasons in `data/hunt-rejected.json` and `data/hunt-blocklist.json`.

A build that fails the render test is not thrown away. It stays in the catalogue as an off-site
entry: `playable: false`, `play.mode: "offsite"`, the game's own URL, a "Plays off site" badge and
a **Play at source** button that opens in a new tab. Its page has no iframe. This is how games that
block framing, such as play2048.co, stay available without pretending they play here.

A game with no working page at all is dropped. Rejection reasons are recorded in
`data/rejected.json`, including **"no working in-place build"** for the 28 off-site games (they have
no in-place build) and "no working off-site URL" for dead links.

When another pipeline adds games, it only has to set `playable: false` and give a working URL. The
build, the badge, the filter, the ordering and the checker all follow that flag with no other change.

Nothing is hosted, mirrored, copied or re-zipped. The iframe loads the author's own files from the
author's own host. If a host starts blocking framing, the game leaves the catalogue on the next run.

## 5. What we write ourselves

- Descriptions are generated from facts (name, genre, platform, licence, stars, dates). The author's
  repository description is not republished.
- Cover art is generated in the page from the game's name: a monogram and a dot grid. No third-party
  image is copied or hotlinked.
- The layout, the copy and the licence explanations are written for this site. No competitor's
  listings, wording or design was used.

## 6. Counts at this build

| Measure | Count |
| --- | --- |
| Games in the catalogue | 1,362 |
| Play in place (iframe, proven) | 476 |
| Play off site (new tab, marked) | 886 |
| Came from the games-hunt catalogue | 1,144 |
| Of those, play in place | 287 |
| Hunt playable claims re-tested | 482 |
| Hunt claims that failed the frame test | 195 |
| Pages removed as not games | 51 |
| Games rejected by the original pipeline | 3,571 |

## 7. Known limits

- **Licence data can be wrong.** A repository can change its licence, or the API can report an old
  one. Re-run the build to refresh. A removal request is honoured.
- **Star counts and dates are a snapshot** from 12 December 2026.
- **An embed can break** without us changing anything. The catalogue is rebuilt and re-checked to
  catch that; until then a broken frame is possible.
- **Genre inference is rough.** It is a browsing aid, not a review.
- **Sources are GitHub and GitLab.** Three hunt rows are GitLab repositories; Codeberg is not wired
  in.
- **No human has played all 1,362 games start to finish.** All 476 in-place games rendered in an
  iframe and all 886 off-site links return a working page; the fun is the reader's call. That is why
  the author and the repository link are shown.
- **The hunt's own "playable" flag was not trusted.** Every claim was re-checked; the 287 in-place
  hunt games are the ones whose frame showed a game.
- **Some off-site games block framing by choice.** That is allowed here, and the badge says so.
- **Not a shop.** No ads, payments, accounts or tracking.

## 8. Rebuild

```
python3 tools/fetch_games.py                 # uses the disk cache, keeps proven games only
python3 tools/fetch_games.py --skip-search   # skip the search step, keep the candidates
python3 tools/build_site.py                  # writes all pages, sitemap and the JSON copy
python3 tools/check_arcade.py                # proof, licences, authors, links, tags, sitemap
python3 tools/check_arcade.py --outbound     # also fetches every external link
python3 tools/verify_playable.py --report    # how many games have render proof

python3 tools/hunt_merge.py --http           # probe every hunt playable claim
python3 tools/hunt_merge.py --plan           # write the frame-check windows
node tools/frame_check.js list.json out.json # real iframe check (headless Chromium)
python3 tools/hunt_merge.py --merge          # merge the hunt into data/games.json
```

## 9. Sources

- GitHub REST API, search repositories: <https://docs.github.com/en/rest/search/search>
- GitHub API rate limits: <https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api>
- SPDX licence list, the identifiers used above: <https://spdx.org/licenses/>
- MDN, `X-Frame-Options`: <https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/X-Frame-Options>
- MDN, `Content-Security-Policy: frame-ancestors`:
  <https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Security-Policy/frame-ancestors>
- GitHub Pages custom 404 behaviour:
  <https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-custom-404-page-for-your-github-pages-site>
