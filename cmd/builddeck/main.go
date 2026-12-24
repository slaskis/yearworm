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
	"strings"
	"time"
)

type Card struct {
	Artist string `json:"artist"`
	Title  string `json:"title"`
	Year   int    `json:"year"`
	Deezer int64  `json:"deezer,omitempty"`
}

type cached struct {
	Deezer int64 `json:"deezer,omitempty"`
	MBYear int   `json:"mbYear,omitempty"`
}

// Playlist is one file in playlists/. Its ID is the file name.
type Playlist struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Cards []Card `json:"cards"`
}

const minSongs = 10

func main() {
	dir := flag.String("playlists", "playlists", "directory with one .txt file per playlist")
	out := flag.String("out", "site/decks.json", "file to write")
	cachePath := flag.String("cache", "cache.json", "lookup cache")
	offline := flag.Bool("offline", false, "skip all lookups (cached results are still used)")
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

	var c *client
	if !*offline {
		c = newClient(userAgent())
	}
	for i := range lists {
		p := &lists[i]
		p.Cards = build(p.Cards, cache, c)
		if len(p.Cards) < minSongs {
			log.Fatalf("%s: only %d usable songs, need at least %d", p.ID, len(p.Cards), minSongs)
		}
		withID := 0
		for _, d := range p.Cards {
			if d.Deezer != 0 {
				withID++
			}
		}
		log.Printf("%s: %d songs, %d with a Deezer ID", p.Name, len(p.Cards), withID)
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
	for _, path := range files {
		b, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		name, cards, err := parseSongs(bytes.NewReader(b))
		if err != nil {
			return nil, fmt.Errorf("%s: %v", path, err)
		}
		id := strings.TrimSuffix(filepath.Base(path), ".txt")
		if name == "" {
			name = id
		}
		lists = append(lists, Playlist{ID: id, Name: name, Cards: cards})
	}
	return lists, nil
}

// build resolves every song. A nil client means offline. cache is updated in place.
func build(list []Card, cache map[string]cached, c *client) []Card {
	var deck []Card
	for _, s := range list {
		key := s.Artist + " | " + s.Title
		hit := cache[key]
		if c != nil && hit.Deezer == 0 {
			id, err := c.deezer(s)
			if err != nil {
				warn("%s: Deezer: %v (the game will search for it instead)", key, err)
			}
			hit.Deezer = id
		}
		if c != nil && hit.MBYear == 0 {
			y, err := c.musicBrainz(s)
			if err != nil {
				log.Printf("%s: MusicBrainz: %v", key, err)
			}
			hit.MBYear = y
		}
		if hit != (cached{}) {
			cache[key] = hit
		}
		switch {
		case s.Year == 0 && hit.MBYear == 0:
			warn("%s: skipped, no year given and none found", key)
			continue
		case s.Year == 0:
			s.Year = hit.MBYear
			log.Printf("%s: using MusicBrainz year %d", key, s.Year)
		case hit.MBYear != 0 && hit.MBYear < s.Year:
			// Only an EARLIER date is suspicious; a later one is usually a reissue.
			warn("%s: the playlist says %d but MusicBrainz has a release from %d", key, s.Year, hit.MBYear)
		}
		s.Deezer = hit.Deezer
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
