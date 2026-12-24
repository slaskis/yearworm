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

// parseSongs reads a playlist: an optional "name: ..." line, then the songs.
func parseSongs(r io.Reader) (name string, list []Card, err error) {
	seen := map[string]int{}
	sc := bufio.NewScanner(r)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if v, ok := strings.CutPrefix(line, "name:"); ok && len(list) == 0 {
			name = strings.TrimSpace(v)
			continue
		}
		p := strings.SplitN(line, "|", 3)
		if len(p) != 3 {
			return "", nil, fmt.Errorf("line %d: want \"year | artist | title\"", n)
		}
		c := Card{Artist: strings.TrimSpace(p[1]), Title: strings.TrimSpace(p[2])}
		if c.Artist == "" || c.Title == "" {
			return "", nil, fmt.Errorf("line %d: artist and title are required", n)
		}
		if y := strings.TrimSpace(p[0]); y != "" {
			v, err := strconv.Atoi(y)
			if err != nil || v < 1900 || v > 2100 {
				return "", nil, fmt.Errorf("line %d: bad year %q", n, y)
			}
			c.Year = v
		}
		key := norm(c.Artist) + "|" + norm(c.Title)
		if first, dup := seen[key]; dup {
			return "", nil, fmt.Errorf("line %d: same song as line %d", n, first)
		}
		seen[key] = n
		list = append(list, c)
	}
	return name, list, sc.Err()
}

// Matching rules. site/js/deezer.js has the same ones: keep them in step.

var (
	parens     = regexp.MustCompile(`\([^)]*\)|\[[^\]]*\]`)
	dashSuffix = regexp.MustCompile(`\s[-–—]\s.*$`)
	unwanted   = regexp.MustCompile(`(?i)\b(live|karaoke|tribute|cover|instrumental|remix|mix|acoustic|demo|re-?recorded|re-?recording|new recording|taylor.?s version|made famous|originally performed|sped up|slowed)\b`)
	badAlbum   = regexp.MustCompile(`(?i)\b(karaoke|tribute|live (at|in|from)|re-?recorded)\b`)
	accents    = strings.NewReplacer("é", "e", "è", "e", "á", "a", "à", "a", "ä", "a", "å", "a", "ö", "o", "ó", "o", "ü", "u", "ú", "u", "í", "i", "ñ", "n", "ç", "c")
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
