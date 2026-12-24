// Command builddeck turns the files in playlists/ into the decks.json the game loads.
//
// It finds a Deezer track ID for each song and cross-checks the year with
// MusicBrainz. Lookup trouble only produces warnings: a song without an ID
// still works, because the game can search Deezer itself during play.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type Card struct {
	Artist   string `json:"artist"`
	Title    string `json:"title"`
	Year     int    `json:"year"`
	Deezer   int64  `json:"deezer,omitempty"`
	Lang     string `json:"lang,omitempty"` // read aloud in this language, if not English
	Explicit bool   `json:"explicit,omitempty"`
}

func (c Card) key() string { return c.Artist + " | " + c.Title }

// noYear in the cache means MusicBrainz answered but had no match.
const noYear = -1

type cached struct {
	Deezer int64  `json:"deezer,omitempty"`
	MBYear int    `json:"mbYear,omitempty"`
	Lyrics string `json:"lyrics,omitempty"` // "clean" or "explicit", according to Deezer
}

// Playlist is one file in playlists/. Its ID is the file name.
type Playlist struct {
	ID    string `json:"id"`
	Genre string `json:"genre"`
	Name  string `json:"name"`
	Cards []Card `json:"cards"`
}

const minSongs = 10

func main() {
	dir := flag.String("playlists", "playlists", "directory with one .txt file per playlist")
	out := flag.String("out", "site/decks.json", "file to write")
	cachePath := flag.String("cache", "cache.json", "lookup cache")
	offline := flag.Bool("offline", false, "skip all lookups (cached results are still used)")
	mbBudget := flag.Duration("mb-budget", 4*time.Minute, "how long to spend on MusicBrainz")
	flag.Parse()
	log.SetFlags(0)

	lists, err := readPlaylists(*dir)
	if err != nil {
		log.Fatal(err)
	}

	cache := map[string]cached{}
	if b, err := os.ReadFile(*cachePath); err == nil {
		if err := json.Unmarshal(b, &cache); err != nil {
			warn("ignoring unreadable cache: %v", err)
			cache = map[string]cached{}
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		log.Fatal(err)
	}

	if !*offline {
		var all []Card
		for _, p := range lists {
			all = append(all, p.Cards...)
		}
		lookup(all, cache, newClient(userAgent()), *mbBudget)
	}
	for i := range lists {
		p := &lists[i]
		p.Cards = build(p.Cards, cache)
		if len(p.Cards) < minSongs {
			log.Fatalf("%s: only %d usable songs, need at least %d", p.ID, len(p.Cards), minSongs)
		}
		withID, explicit := 0, 0
		for _, d := range p.Cards {
			if d.Deezer != 0 {
				withID++
			}
			if d.Explicit {
				explicit++
			}
		}
		log.Printf("%s, %s: %d songs, %d with a Deezer ID, %d explicit", p.Genre, p.Name, len(p.Cards), withID, explicit)
	}
	if err := writeJSON(*out, lists); err != nil {
		log.Fatal(err)
	}
	if !*offline {
		if err := writeJSON(*cachePath, cache); err != nil {
			log.Fatal(err)
		}
	}
}

func rank(p Playlist) int {
	if p.Name == "Hits" {
		return 0
	}
	return 1
}

// readPlaylists loads every .txt file in dir, in file name order.
func readPlaylists(dir string) ([]Playlist, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.txt"))
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("no .txt files in %s", dir)
	}
	var lists []Playlist
	years := map[string]int{}
	for _, path := range files {
		b, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		p, err := parseSongs(bytes.NewReader(b))
		if err != nil {
			return nil, fmt.Errorf("%s: %v", path, err)
		}
		p.ID = strings.TrimSuffix(filepath.Base(path), ".txt")
		if p.Name == "" {
			p.Name = p.ID
		}
		if p.Genre == "" {
			p.Genre = "Other"
		}
		for _, c := range p.Cards {
			key := norm(c.Artist) + "|" + norm(c.Title)
			if y, ok := years[key]; ok && y != c.Year {
				return nil, fmt.Errorf("%s: %s is from %d here but %d in another playlist", path, c.key(), c.Year, y)
			}
			years[key] = c.Year
		}
		lists = append(lists, p)
	}
	// Genres in alphabetical order, and Hits before the harder versions.
	slices.SortStableFunc(lists, func(a, b Playlist) int {
		if c := strings.Compare(a.Genre, b.Genre); c != 0 {
			return c
		}
		return rank(a) - rank(b)
	})
	return lists, nil
}

// lookup fills the cache for every song it doesn't know yet. Deezer goes first,
// because the game needs it. MusicBrainz is often overloaded and mostly just
// double-checks years, so it gets a time budget. What it doesn't reach is picked
// up by the next run, since the cache is kept between runs.
func lookup(list []Card, cache map[string]cached, c *client, mbBudget time.Duration) {
	for _, s := range list {
		hit := cache[s.key()]
		if hit.Deezer != 0 && hit.Lyrics != "" {
			continue
		}
		t, err := c.deezer(s, hit.Deezer)
		if err != nil {
			warn("%s: Deezer: %v (the game will search for it instead)", s.key(), err)
			continue
		}
		hit.Deezer, hit.Lyrics = t.ID, "clean"
		if t.Explicit {
			hit.Lyrics = "explicit"
		}
		cache[s.key()] = hit
	}

	// Songs without a year can't be used at all until they have one.
	todo := slices.Clone(list)
	slices.SortStableFunc(todo, func(a, b Card) int { return min(a.Year, 1) - min(b.Year, 1) })
	deadline := time.Now().Add(mbBudget)
	todo = slices.DeleteFunc(todo, func(s Card) bool { return cache[s.key()].MBYear != 0 })
	// Busy spells pass, so go around again for the songs that failed.
	for pass := 1; pass <= 6 && len(todo) > 0; pass++ {
		var again []Card
		for _, s := range todo {
			if time.Now().After(deadline) {
				again = append(again, s)
				continue
			}
			y, err := c.musicBrainz(s)
			if errors.Is(err, errNoMatch) {
				y = noYear
			} else if err != nil {
				again = append(again, s)
				continue
			}
			hit := cache[s.key()]
			hit.MBYear = y
			cache[s.key()] = hit
		}
		log.Printf("MusicBrainz, round %d: %d of %d songs answered", pass, len(todo)-len(again), len(todo))
		todo = again
	}
	if len(todo) > 0 {
		log.Printf("MusicBrainz: %d songs not checked yet; the next run tries them again", len(todo))
	}
}

// build settles the year of each song and adds what the cache knows.
func build(list []Card, cache map[string]cached) []Card {
	var deck []Card
	for _, s := range list {
		hit := cache[s.key()]
		mb := max(hit.MBYear, 0) // noYear counts as unknown
		switch {
		case s.Year == 0 && mb == 0:
			warn("%s: skipped, no year given and none found", s.key())
			continue
		case s.Year == 0:
			s.Year = mb
			log.Printf("%s: using MusicBrainz year %d", s.key(), s.Year)
		case mb != 0 && mb < s.Year:
			// Only an EARLIER date is suspicious; a later one is usually a reissue.
			warn("%s: the playlist says %d but MusicBrainz has a release from %d", s.key(), s.Year, mb)
		}
		s.Deezer, s.Explicit = hit.Deezer, hit.Lyrics == "explicit"
		deck = append(deck, s)
	}
	return deck
}

// warn shows up as an annotation on the run page in GitHub Actions.
func warn(format string, args ...any) {
	prefix := "warning: "
	if os.Getenv("GITHUB_ACTIONS") == "true" {
		prefix = "::warning::"
	}
	fmt.Fprintln(os.Stdout, prefix+fmt.Sprintf(format, args...))
}

// MusicBrainz asks for a User-Agent that says who is calling.
func userAgent() string {
	if repo := os.Getenv("GITHUB_REPOSITORY"); repo != "" {
		return "yearworm-builddeck/1.0 (https://github.com/" + repo + ")"
	}
	return "yearworm-builddeck/1.0 (local build)"
}

func writeJSON(path string, v any) error {
	var sb strings.Builder
	enc := json.NewEncoder(&sb)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", " ")
	if err := enc.Encode(v); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(sb.String()), 0o644)
}

func newClient(ua string) *client {
	return &client{
		http:      &http.Client{Timeout: 15 * time.Second},
		ua:        ua,
		deezerURL: "https://api.deezer.com",
		mbURL:     "https://musicbrainz.org",
		deezerGap: 150 * time.Millisecond,
		mbGap:     1100 * time.Millisecond,
		backoff:   3 * time.Second,
	}
}
