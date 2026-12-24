package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type client struct {
	http             *http.Client
	ua               string
	deezerURL, mbURL string
	deezerGap, mbGap time.Duration
	backoff          time.Duration
}

var errNoMatch = errors.New("no match")

type deezerTrack struct {
	ID           int64  `json:"id"`
	Title        string `json:"title"`
	TitleVersion string `json:"title_version"`
	Explicit     bool   `json:"explicit_lyrics"`
	Artist       struct {
		Name string `json:"name"`
	} `json:"artist"`
	Album struct {
		Title string `json:"title"`
	} `json:"album"`
}

// deezer finds the track for a song. A known ID only refreshes its details.
func (c *client) deezer(s Card, id int64) (*deezerTrack, error) {
	if id != 0 {
		var t deezerTrack
		if err := c.get(fmt.Sprintf("%s/track/%d", c.deezerURL, id), c.deezerGap, &t); err == nil && t.ID == id {
			return &t, nil
		}
	}
	title := strings.ReplaceAll(baseTitle(s.Title), `"`, "")
	var near []string
	for _, q := range []string{
		fmt.Sprintf(`artist:"%s" track:"%s"`, s.Artist, title),
		s.Artist + " " + title,
	} {
		var res struct {
			Data  []deezerTrack `json:"data"`
			Error *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		u := c.deezerURL + "/search?limit=25&q=" + url.QueryEscape(q)
		if err := c.get(u, c.deezerGap, &res); err != nil {
			return nil, err
		}
		if res.Error != nil {
			return nil, errors.New(res.Error.Message)
		}
		if t := pick(s, res.Data); t != nil {
			return t, nil
		}
		for _, t := range res.Data[:min(4, len(res.Data))] {
			near = append(near, t.Artist.Name+" | "+t.Title)
		}
	}
	if len(near) > 0 {
		return nil, fmt.Errorf("%w; Deezer has: %s", errNoMatch, strings.Join(near, "; "))
	}
	return nil, errNoMatch
}

// pick returns the first original recording. Whether it is playable is left to
// the game, since that depends on the player's country and not on the CI runner's.
func pick(s Card, tracks []deezerTrack) *deezerTrack {
	for i, t := range tracks {
		if norm(t.Artist.Name) == norm(s.Artist) && norm(t.Title) == norm(s.Title) &&
			!unwanted.MatchString(extras(t.Title)+" "+t.TitleVersion) && !badAlbum.MatchString(t.Album.Title) {
			return &tracks[i]
		}
	}
	return nil
}

// musicBrainz returns the earliest release year of any recording that matches.
func (c *client) musicBrainz(s Card) (int, error) {
	esc := strings.NewReplacer(`\`, "", `"`, "")
	q := fmt.Sprintf(`artist:"%s" AND recording:"%s"`, esc.Replace(s.Artist), esc.Replace(baseTitle(s.Title)))
	var res struct {
		Recordings []struct {
			Title  string `json:"title"`
			First  string `json:"first-release-date"`
			Credit []struct {
				Name string `json:"name"`
			} `json:"artist-credit"`
		} `json:"recordings"`
	}
	u := c.mbURL + "/ws/2/recording?fmt=json&limit=100&query=" + url.QueryEscape(q)
	if err := c.get(u, c.mbGap, &res); err != nil {
		return 0, err
	}
	best := 0
	for _, r := range res.Recordings {
		if len(r.First) < 4 || len(r.Credit) == 0 ||
			norm(r.Title) != norm(s.Title) || norm(r.Credit[0].Name) != norm(s.Artist) {
			continue
		}
		if y, err := strconv.Atoi(r.First[:4]); err == nil && y > 1900 && (best == 0 || y < best) {
			best = y
		}
	}
	if best == 0 {
		return 0, errNoMatch
	}
	return best, nil
}

// get waits gap before each request and retries when the server is busy.
func (c *client) get(u string, gap time.Duration, v any) error {
	var last error
	for try := 0; try < 2; try++ {
		time.Sleep(gap + time.Duration(try)*c.backoff)
		req, err := http.NewRequest("GET", u, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", c.ua)
		req.Header.Set("Accept", "application/json")
		resp, err := c.http.Do(req)
		if err != nil {
			last = err
			continue
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			last = errors.New(resp.Status)
			if resp.StatusCode == 429 || resp.StatusCode >= 500 {
				continue
			}
			return last
		}
		err = json.NewDecoder(resp.Body).Decode(v)
		resp.Body.Close()
		return err
	}
	return last
}
