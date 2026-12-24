package main

import (
	"bufio"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// parseSongs reads a playlist: optional "genre: ..." and "name: ..." lines, then the songs.
func parseSongs(r io.Reader) (p Playlist, err error) {
	seen := map[string]int{}
	sc := bufio.NewScanner(r)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if v, ok := strings.CutPrefix(line, "name:"); ok && len(p.Cards) == 0 {
			p.Name = strings.TrimSpace(v)
			continue
		}
		if v, ok := strings.CutPrefix(line, "genre:"); ok && len(p.Cards) == 0 {
			p.Genre = strings.TrimSpace(v)
			continue
		}
		f := strings.Split(line, "|")
		if len(f) != 3 && len(f) != 4 {
			return p, fmt.Errorf("line %d: want \"year | artist | title\", and maybe \"| sv\"", n)
		}
		c := Card{Artist: strings.TrimSpace(f[1]), Title: strings.TrimSpace(f[2])}
		if len(f) == 4 {
			c.Lang = strings.TrimSpace(f[3])
		}
		if c.Artist == "" || c.Title == "" {
			return p, fmt.Errorf("line %d: artist and title are required", n)
		}
		if y := strings.TrimSpace(f[0]); y != "" {
			v, err := strconv.Atoi(y)
			if err != nil || v < 1900 || v > 2100 {
				return p, fmt.Errorf("line %d: bad year %q", n, y)
			}
			c.Year = v
		}
		key := norm(c.Artist) + "|" + norm(c.Title)
		if first, dup := seen[key]; dup {
			return p, fmt.Errorf("line %d: same song as line %d", n, first)
		}
		seen[key] = n
		p.Cards = append(p.Cards, c)
	}
	return p, sc.Err()
}

// Matching rules. site/js/deezer.js has the same ones: keep them in step.

var (
	parens     = regexp.MustCompile(`\([^)]*\)|\[[^\]]*\]`)
	dashSuffix = regexp.MustCompile(`\s[-–—]\s.*$`)
	unwanted   = regexp.MustCompile(`(?i)\b(live|karaoke|tribute|cover|instrumental|remix|mix|acoustic|demo|re-?recorded|re-?recording|new recording|taylor.?s version|made famous|originally performed|sped up|slowed)\b`)
	badAlbum   = regexp.MustCompile(`(?i)\b(karaoke|tribute|live (at|in|from)|re-?recorded)\b`)
	accents    = strings.NewReplacer("é", "e", "è", "e", "á", "a", "à", "a", "ä", "a", "å", "a", "ö", "o", "ó", "o", "ü", "u", "ú", "u", "í", "i", "ÿ", "y", "ñ", "n", "ç", "c")
)

func baseTitle(s string) string {
	b := strings.TrimSpace(dashSuffix.ReplaceAllString(parens.ReplaceAllString(s, " "), ""))
	if b == "" {
		return s
	}
	return b
}

// extras is everything baseTitle removes, e.g. "(Live at Folsom Prison)".
func extras(s string) string {
	return strings.Join(parens.FindAllString(s, -1), " ") + " " + dashSuffix.FindString(parens.ReplaceAllString(s, " "))
}

func norm(s string) string {
	s = accents.Replace(strings.ToLower(baseTitle(s)))
	s = strings.ReplaceAll(s, "&", " and ")
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		} else if unicode.IsSpace(r) {
			b.WriteByte(' ')
		}
	}
	return strings.TrimPrefix(strings.Join(strings.Fields(b.String()), " "), "the ")
}
