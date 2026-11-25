package tags

import (
	"regexp"
	"strings"
	"time"
)

type NaturalQueryPlan struct {
	Query         string   `json:"query"`
	After         string   `json:"after,omitempty"`
	Before        string   `json:"before,omitempty"`
	Terms         []string `json:"terms"`
	ExcludedTerms []string `json:"excluded_terms"`
}

var (
	lastWeekRe  = regexp.MustCompile(`(?i)最近\s*(一周|7\s*天)|last\s+week|past\s+week`)
	lastMonthRe = regexp.MustCompile(`(?i)最近\s*(一个月|一月|30\s*天)|last\s+month|past\s+month`)
	excludeR18  = regexp.MustCompile(`(?i)(R18|R-18|十八禁).{0,4}(除外|排除|exclude|excluded)|\bwithout\s+r18\b`)
	splitWordRe = regexp.MustCompile(`[^\s,，]+`)
)

func ParseNaturalQuery(text string, catalog *Catalog, now time.Time) NaturalQueryPlan {
	source := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	if now.IsZero() {
		now = time.Now().UTC()
	}
	var after, before string
	if lastWeekRe.MatchString(source) {
		after = now.AddDate(0, 0, -7).Format("2006-01-02")
		before = now.AddDate(0, 0, 1).Format("2006-01-02")
		source = lastWeekRe.ReplaceAllString(source, " ")
	} else if lastMonthRe.MatchString(source) {
		after = now.AddDate(0, 0, -30).Format("2006-01-02")
		before = now.AddDate(0, 0, 1).Format("2006-01-02")
		source = lastMonthRe.ReplaceAllString(source, " ")
	}

	excludedTerms := []string{}
	if excludeR18.MatchString(source) {
		excludedTerms = append(excludedTerms, "rating:r18", "rating:r18g")
		source = excludeR18.ReplaceAllString(source, " ")
	}

	terms := []string{}
	for _, raw := range splitWordRe.FindAllString(source, -1) {
		cand := strings.Trim(raw, "\"'()（）")
		if cand == "" {
			continue
		}
		neg := strings.HasPrefix(cand, "-")
		if neg {
			cand = cand[1:]
		}
		resolved := catalog.Resolve(cand)
		if resolved == "" {
			resolved = catalog.Resolve(strings.ReplaceAll(cand, "_", " "))
		}
		if resolved != "" {
			if neg {
				excludedTerms = append(excludedTerms, resolved)
			} else {
				terms = append(terms, resolved)
			}
		}
	}

	terms = dedupePreserveOrder(terms)
	excludedTerms = dedupePreserveOrder(excludedTerms)
	parts := make([]string, 0, len(terms)+len(excludedTerms))
	parts = append(parts, terms...)
	for _, e := range excludedTerms {
		parts = append(parts, "-"+e)
	}
	return NaturalQueryPlan{
		Query:         strings.Join(parts, " "),
		After:         after,
		Before:        before,
		Terms:         terms,
		ExcludedTerms: excludedTerms,
	}
}

func dedupePreserveOrder(items []string) []string {
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		out = append(out, item)
	}
	return out
}
