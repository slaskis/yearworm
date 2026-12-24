package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestParseSongs(t *testing.T) {
	p, err := parseSongs(strings.NewReader("genre: Folk\nname: Old stuff\n# hi\n\n1973 | Dolly Parton | Jolene\n | Merle Haggard | Mama Tried | sv\n"))
	got := p.Cards
	if err != nil || p.Name != "Old stuff" || p.Genre != "Folk" || got[1].Lang != "sv" || len(got) != 2 || got[0].Year != 1973 || got[1].Year != 0 {
		t.Fatalf("got %v, %v", got, err)
	}
	for _, bad := range []string{"1973 | Dolly", "x | A | B", "1973 | | B", "1973 | A | B\n1974 | The A | B (Live)"} {
		if _, err := parseSongs(strings.NewReader(bad)); err == nil {
			t.Errorf("%q: want error", bad)
		}
	}
}

func TestShippedPlaylists(t *testing.T) {
	lists, err := readPlaylists("../../playlists")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range lists {
		if len(p.Cards) < minSongs {
			t.Errorf("%s has only %d songs", p.ID, len(p.Cards))
		}
	}
}

func TestPickSkipsOtherVersions(t *testing.T) {
	tr := func(id int64, artist, title, version, album string) deezerTrack {
		d := deezerTrack{ID: id, Title: title, TitleVersion: version}
		d.Artist.Name, d.Album.Title = artist, album
		return d
	}
	tracks := []deezerTrack{
		tr(1, "Tim McGraw", "Live Like You Were Dying (Live)", "(Live)", "X"),
		tr(2, "Karaoke Kings", "Live Like You Were Dying", "", "X"),
		tr(3, "Tim McGraw", "Live Like You Were Dying", "", "Live at Home"),
		tr(4, "Tim McGraw", "Live Like You Were Dying - Remastered", "", "Hits"),
	}
	got := pick(Card{Artist: "Tim McGraw", Title: "Live Like You Were Dying"}, tracks)
	if got == nil || got.ID != 4 {
		t.Fatalf("got %+v, want 4", got)
	}
}

func TestBuild(t *testing.T) {
	calls, busy := 0, true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path == "/search" {
			io.WriteString(w, `{"data":[{"id":7,"title":"Jolene","explicit_lyrics":true,"artist":{"name":"Dolly Parton"},"album":{"title":"Jolene"}}]}`)
			return
		}
		if busy { // the first call fails the way MusicBrainz does when overloaded
			busy = false
			w.WriteHeader(503)
			return
		}
		io.WriteString(w, `{"recordings":[
			{"title":"Jolene","first-release-date":"1999-01-01","artist-credit":[{"name":"Dolly Parton"}]},
			{"title":"Jolene","first-release-date":"1973-10-15","artist-credit":[{"name":"Dolly Parton"}]},
			{"title":"Jolene","first-release-date":"1950","artist-credit":[{"name":"Someone Else"}]}]}`)
	}))
	defer srv.Close()
	c := &client{http: srv.Client(), deezerURL: srv.URL, mbURL: srv.URL}
	cache := map[string]cached{}
	list := []Card{{Artist: "Dolly Parton", Title: "Jolene"}}
	want := Card{Artist: "Dolly Parton", Title: "Jolene", Year: 1973, Deezer: 7, Explicit: true}
	lookup(list, cache, c, time.Minute)
	if got := build(list, cache); len(got) != 1 || got[0] != want {
		t.Fatalf("got %+v", got)
	}
	before := calls
	lookup(list, cache, c, time.Minute)
	if got := build(list, cache); got[0] != want || calls != before {
		t.Fatalf("second build should come from cache: %+v, %d new calls", got, calls-before)
	}
	list[0].Year = 1974
	if got := build(list, cache); got[0].Year != 1974 {
		t.Fatal("the year in the playlist must win")
	}
}

func TestMusicBrainzBudget(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search" {
			t.Error("MusicBrainz called with no time left")
		}
		io.WriteString(w, `{"data":[{"id":7,"title":"Jolene","artist":{"name":"Dolly Parton"}}]}`)
	}))
	defer srv.Close()
	c := &client{http: srv.Client(), deezerURL: srv.URL, mbURL: srv.URL}
	cache := map[string]cached{}
	list := []Card{{Artist: "Dolly Parton", Title: "Jolene", Year: 1973}}
	lookup(list, cache, c, -1)
	if got := build(list, cache); len(got) != 1 || got[0].Deezer != 7 {
		t.Fatalf("got %+v", got)
	}
}

func TestMusicBrainzTriesAgain(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/search" {
			io.WriteString(w, `{"data":[]}`)
			return
		}
		if calls++; calls <= 4 { // busy for two whole rounds
			w.WriteHeader(503)
			return
		}
		io.WriteString(w, `{"recordings":[{"title":"Jolene","first-release-date":"1973","artist-credit":[{"name":"Dolly Parton"}]}]}`)
	}))
	defer srv.Close()
	c := &client{http: srv.Client(), deezerURL: srv.URL, mbURL: srv.URL}
	cache := map[string]cached{}
	s := Card{Artist: "Dolly Parton", Title: "Jolene"}
	lookup([]Card{s}, cache, c, time.Minute)
	if got := cache[s.key()].MBYear; got != 1973 {
		t.Fatalf("got %d", got)
	}
}
