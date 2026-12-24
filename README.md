# Yearworm

A music timeline game for one shared screen, made for an iPad on the table.
Play a 30-second clip, tap where the song belongs on your timeline, check it.
Guess as many songs as you like in a turn, but a wrong guess loses every card you haven't locked in.
First to 5, 7 or 10 cards wins.

It is a static site. Clips stream from Deezer during play, so it needs internet but no login.

## Put it online

1. Create a GitHub repo and push these files to `main`.
2. In the repo, open Settings → Pages and set Source to **GitHub Actions**.
3. Run the "Build deck and deploy" workflow again if the first run failed before step 2.

The first build takes about five minutes. MusicBrainz is slow and often busy, so each run spends at
most four minutes on it and the next run continues where it stopped.

## Rules

- Place the song on your timeline. Right: go for another, or lock your cards in. Wrong: you lose
  every card you haven't locked in.
- Every team starts with two tokens. Naming the artist and the title earns one, up to five.
- A token skips a song. It also pays for a steal: once a team has picked a spot, another team can
  pick a different one. If the first team is wrong and the thief is right, the thief gets the card.
- Teams can have their own number of cards to win, so kids can start ahead.
- Songs you haven't heard come first. That memory is kept in the browser.

## Car mode

Tick "Car mode" before starting. The game reads out whose turn it is, the years on their
timeline and the answer, and starts each song by itself. A passenger does the tapping, and
the driver only listens. The page reopens without a signal, but songs need a connection.

The voice is recorded in advance with [Kokoro](https://github.com/hexgrad/kokoro), an open voice
model, so it needs no service or key. The workflow records the lines for new songs, but doesn't
commit them. To keep them, run `pip install kokoro-onnx soundfile` and `python3 tools/voice.py`, then
commit `site/voice`. Change the voice or fix a pronunciation at the top of `tools/voice.py`.
Teams are in `site/js/teams.js`.

**Voice answers** (experimental) lets players answer by voice. The music stops every ten seconds to
listen: answer after the beep, or stay quiet and it plays on. Say the artist and title for a token, and "1985", "before 1970" or "between 1970 and 1980", then "yes". After a right answer, say
"another" or "lock in". It needs a browser with speech recognition and a connection. On an iPad,
use Safari itself, because recognition is unreliable from the Home Screen.

## Playlists

Each `.txt` file in `playlists/` becomes a playlist in the game. To add one, add a file with
at least 10 songs and push:

    name: Swedish hits

    1974 | ABBA | Waterloo
         | Roxette | The Look

Each line is `year | artist | title`. Your year always wins. Leave it empty to use MusicBrainz.
Players can mix several playlists in one game. The workflow run lists warnings for songs it
couldn't find and for years where MusicBrainz knows an earlier release.

## Run it locally

    go run ./cmd/builddeck -offline    # or without -offline to look songs up
    python3 -m http.server -d site 8000

Tests: `go test ./...` and `node --test test/*.test.mjs`

## Good to know

- `site/js/game.js` holds the rules as a pure `(state, action) → state` function.
- Songs Deezer can't play in your country are swapped automatically.
- This is meant for private play. Check Deezer's API terms before a public or paid launch.
- Fonts: Alfa Slab One and Zilla Slab, under the SIL Open Font License (see `site/fonts`).
