package tags

import (
	"sort"
	"strings"
)

type SearchQuery struct {
	Required         []string `json:"required"`
	Excluded         []string `json:"excluded"`
	FilenameRequired []string `json:"filename_required"`
	FilenameExcluded []string `json:"filename_excluded"`
	ExcludeHidden    bool     `json:"exclude_hidden"`
}

func (c *Catalog) ParseQuery(query string) SearchQuery {
	c.mu.RLock()
	defer c.mu.RUnlock()

	tokens := splitShellTokens(query)
	coalesced := c.coalesceTokensLocked(tokens)

	reqSet := make(map[string]struct{})
	excSet := make(map[string]struct{})
	fnReqSet := make(map[string]struct{})
	fnExcSet := make(map[string]struct{})

	for _, tok := range coalesced {
		isExcluded := strings.HasPrefix(tok, "-") && len(tok) > 1
		val := tok
		if isExcluded {
			val = tok[1:]
		}
		if fnTerm, ok := filenameQueryTerm(val); ok {
			if isExcluded {
				fnExcSet[fnTerm] = struct{}{}
			} else {
				fnReqSet[fnTerm] = struct{}{}
			}
			continue
		}
		canonical := c.resolveLocked(val)
		if canonical == "" {
			if parsed, err := CanonicalTagName(val); err == nil {
				canonical = parsed
			}
		}
		if canonical == "" {
			if isExcluded {
				fnExcSet[val] = struct{}{}
			} else {
				fnReqSet[val] = struct{}{}
			}
			continue
		}
		if isExcluded {
			excSet[canonical] = struct{}{}
		} else {
			reqSet[canonical] = struct{}{}
		}
	}

	_, wantLandWP := reqSet["meta:landscape_wallpaper"]
	_, wantPortWP := reqSet["meta:portrait_wallpaper"]
	_, wantAnim := reqSet["meta:animated"]
	if (wantLandWP || wantPortWP) && !wantAnim {
		excSet["meta:animated"] = struct{}{}
	}

	explicitHidden := false
	for t := range reqSet {
		if IsHiddenTag(t) {
			explicitHidden = true
			break
		}
	}
	excludeHidden := false
	if !explicitHidden {
		excSet[HiddenTag] = struct{}{}
		excludeHidden = true
	}

	return SearchQuery{
		Required:         sortedKeys(reqSet),
		Excluded:         sortedKeys(excSet),
		FilenameRequired: sortedKeys(fnReqSet),
		FilenameExcluded: sortedKeys(fnExcSet),
		ExcludeHidden:    excludeHidden,
	}
}

func (c *Catalog) coalesceTokensLocked(tokens []string) []string {
	out := make([]string, 0, len(tokens))
	for i := 0; i < len(tokens); {
		raw := tokens[i]
		isExcluded := strings.HasPrefix(raw, "-") && len(raw) > 1
		bestVal := ""
		bestEnd := i
		parts := []string{}

		for j := i; j < len(tokens); j++ {
			candRaw := tokens[j]
			candExc := strings.HasPrefix(candRaw, "-") && len(candRaw) > 1
			if candExc != isExcluded {
				break
			}
			val := candRaw
			if candExc {
				val = candRaw[1:]
			}
			if _, ok := filenameQueryTerm(val); ok {
				break
			}
			parts = append(parts, val)
			for _, phrase := range phraseCandidates(parts) {
				if c.resolveLocked(phrase) != "" {
					bestVal = phrase
					bestEnd = j
				}
			}
		}

		if bestVal != "" && bestEnd > i {
			if isExcluded {
				out = append(out, "-"+bestVal)
			} else {
				out = append(out, bestVal)
			}
			i = bestEnd + 1
			continue
		}
		out = append(out, raw)
		i++
	}
	return out
}

func phraseCandidates(parts []string) []string {
	if len(parts) == 0 {
		return nil
	}
	cands := []string{
		strings.Join(parts, " "),
		strings.Join(parts, ""),
		strings.Join(parts, "_"),
	}
	seen := make(map[string]struct{}, 3)
	out := make([]string, 0, 3)
	for _, s := range cands {
		if _, dup := seen[s]; !dup {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}

func filenameQueryTerm(val string) (string, bool) {
	idx := strings.IndexByte(val, ':')
	if idx < 0 {
		return "", false
	}
	prefix := NormalizeName(val[:idx])
	if prefix != "filename" && prefix != "file" && prefix != "original_filename" {
		return "", false
	}
	term := strings.TrimSpace(val[idx+1:])
	if term == "" {
		return "", false
	}
	return term, true
}

func splitShellTokens(input string) []string {
	var tokens []string
	var cur strings.Builder
	var quote rune
	escaped := false
	flush := func() {
		if cur.Len() > 0 {
			tokens = append(tokens, cur.String())
			cur.Reset()
		}
	}
	for _, r := range input {
		if escaped {
			cur.WriteRune(r)
			escaped = false
			continue
		}
		if r == '\\' && quote != '\'' {
			escaped = true
			continue
		}
		if quote != 0 {
			if r == quote {
				quote = 0
			} else {
				cur.WriteRune(r)
			}
			continue
		}
		if r == '\'' || r == '"' {
			quote = r
			continue
		}
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' {
			flush()
			continue
		}
		cur.WriteRune(r)
	}
	flush()
	return tokens
}

func sortedKeys(m map[string]struct{}) []string {
	if len(m) == 0 {
		return nil
	}
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
