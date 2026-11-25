package tags

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

var (
	ErrTagAlreadyExists   = errors.New("tag already exists")
	ErrTagNotFound        = errors.New("tag not found")
	ErrInvalidTagName     = errors.New("invalid canonical tag name")
	ErrInvalidTagRelation = errors.New("invalid tag relation")
)

const (
	HiddenTag          = "meta:hide"
	SourceTagCategory  = "source_tag"
	DefaultLabelLocale = "zh-CN"
	EnglishLabelLocale = "en-US"

	AspectRatioTolerance   = 0.035
	WallpaperMinLongEdge   = 1200
	WallpaperMinShortEdge  = 700
)

var (
	categorySepRe = regexp.MustCompile(`[^a-z0-9_]+`)
	canonicalCatRe = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)
	dateYMDRe     = regexp.MustCompile(`^(\d{4})-(\d{2})-(\d{2})$`)
)

type aspectPair struct {
	W int
	H int
}

var commonAspectRatios = []aspectPair{
	{1, 1}, {16, 9}, {9, 16}, {16, 10}, {10, 16},
	{21, 9}, {9, 21}, {4, 3}, {3, 4}, {3, 2},
	{2, 3}, {5, 4}, {4, 5}, {2, 1}, {1, 2},
}

var defaultCategoryOrder = map[string]int{
	"artist":     10,
	"uploader":   10,
	"source":     15,
	"character":  20,
	"series":     30,
	"type":       35,
	"clothing":   40,
	"source_tag": 45,
	"rating":     50,
	"date":       80,
	"meta":       90,
	"general":    100,
}

type TagCategory struct {
	Name      string `json:"name"`
	Color     string `json:"color"`
	Order     int    `json:"order"`
	IsDefault bool   `json:"is_default"`
}

type SourceTagDetail struct {
	Name           string `json:"name"`
	TranslatedName string `json:"translated_name,omitempty"`
	Locale         string `json:"locale,omitempty"`
}

type CanonicalTag struct {
	Name         string            `json:"name"`
	Category     string            `json:"category"`
	Aliases      []string          `json:"aliases"`
	Labels       map[string]string `json:"labels"`
	Implications []string          `json:"implications"`
	Suggestions  []string          `json:"suggestions"`
	Description  string            `json:"description,omitempty"`
}

type canonicalTagInternal struct {
	Name         string
	Category     string
	Aliases      map[string]struct{}
	Labels       map[string]string
	Implications map[string]struct{}
	Suggestions  map[string]struct{}
	Description  string
}

func (t *canonicalTagInternal) snapshot() CanonicalTag {
	aliases := make([]string, 0, len(t.Aliases))
	for a := range t.Aliases {
		aliases = append(aliases, a)
	}
	sort.Slice(aliases, func(i, j int) bool {
		return NormalizeName(aliases[i]) < NormalizeName(aliases[j])
	})

	labels := make(map[string]string, len(t.Labels))
	for k, v := range t.Labels {
		labels[k] = v
	}

	implications := make([]string, 0, len(t.Implications))
	for imp := range t.Implications {
		implications = append(implications, imp)
	}
	sort.Strings(implications)

	suggestions := make([]string, 0, len(t.Suggestions))
	for sug := range t.Suggestions {
		suggestions = append(suggestions, sug)
	}
	sort.Strings(suggestions)

	return CanonicalTag{
		Name:         t.Name,
		Category:     t.Category,
		Aliases:      aliases,
		Labels:       labels,
		Implications: implications,
		Suggestions:  suggestions,
		Description:  t.Description,
	}
}

func NormalizeName(value string) string {
	return strings.ToLower(norm.NFKC.String(strings.TrimSpace(value)))
}

func isTagBodyRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r) || r == '_' || r == '.' || r == '+' || r == '-'
}

func cleanTagBody(body string) string {
	var b strings.Builder
	prevSep := false
	for _, r := range body {
		if isTagBodyRune(r) {
			b.WriteRune(r)
			prevSep = false
		} else if !prevSep {
			b.WriteByte('_')
			prevSep = true
		}
	}
	return strings.Trim(b.String(), "._-")
}

func CanonicalTagName(name string) (string, error) {
	n := NormalizeName(name)
	idx := strings.IndexByte(n, ':')
	if idx < 0 {
		return "", fmt.Errorf("%w: %s", ErrInvalidTagName, name)
	}
	cat := strings.Trim(categorySepRe.ReplaceAllString(n[:idx], "_"), "_")
	body := cleanTagBody(n[idx+1:])
	if !canonicalCatRe.MatchString(cat) || body == "" {
		return "", fmt.Errorf("%w: %s", ErrInvalidTagName, name)
	}
	return cat + ":" + body, nil
}

func DerivedIdentityTag(category, value string) string {
	if strings.TrimSpace(value) == "" {
		return ""
	}
	canonical, err := CanonicalTagName(category + ":" + value)
	if err != nil {
		return ""
	}
	return canonical
}

func TagCategoryName(tag string) string {
	if idx := strings.IndexByte(tag, ':'); idx >= 0 {
		return tag[:idx]
	}
	return "general"
}

func SortTagNames(list []string) []string {
	out := append([]string(nil), list...)
	sort.Slice(out, func(i, j int) bool {
		ci := TagCategoryName(out[i])
		cj := TagCategoryName(out[j])
		oi, ok := defaultCategoryOrder[ci]
		if !ok {
			oi = defaultCategoryOrder["general"]
		}
		oj, ok := defaultCategoryOrder[cj]
		if !ok {
			oj = defaultCategoryOrder["general"]
		}
		if oi != oj {
			return oi < oj
		}
		if ci != cj {
			return ci < cj
		}
		return out[i] < out[j]
	})
	return out
}

func IsHiddenTag(tag string) bool {
	canonical, err := CanonicalTagName(tag)
	if err != nil {
		return false
	}
	parts := strings.SplitN(canonical, ":", 2)
	if len(parts) != 2 || parts[0] != "meta" {
		return false
	}
	body := parts[1]
	return body == "hide" || strings.HasPrefix(body, "hide_") || strings.HasPrefix(body, "hide-")
}

func OrientationTag(width, height int) string {
	if width <= 0 || height <= 0 {
		return ""
	}
	if width > height {
		return "meta:landscape"
	}
	if height > width {
		return "meta:portrait"
	}
	return "meta:square"
}

func aspectTag(w, h int) string {
	return fmt.Sprintf("meta:aspect_%d_%d", w, h)
}

func gcd(a, b int) int {
	for b != 0 {
		a, b = b, a%b
	}
	if a < 0 {
		return -a
	}
	return a
}

func closestCommonAspect(width, height int) (aspectPair, bool) {
	ratio := float64(width) / float64(height)
	bestDist := math.MaxFloat64
	var best aspectPair
	found := false
	for _, p := range commonAspectRatios {
		cr := float64(p.W) / float64(p.H)
		dist := math.Abs(ratio-cr) / cr
		if dist <= AspectRatioTolerance && (!found || dist < bestDist) {
			bestDist = dist
			best = p
			found = true
		}
	}
	if found {
		return best, true
	}
	d := gcd(width, height)
	if d > 0 {
		rw, rh := width/d, height/d
		for _, p := range commonAspectRatios {
			if p.W == rw && p.H == rh {
				return p, true
			}
		}
	}
	return aspectPair{}, false
}

func hasWallpaperResolution(width, height int) bool {
	longEdge, shortEdge := width, height
	if height > width {
		longEdge, shortEdge = height, width
	}
	return longEdge >= WallpaperMinLongEdge && shortEdge >= WallpaperMinShortEdge
}

func AspectTags(width, height int, isAnimated bool) []string {
	if width <= 0 || height <= 0 {
		return nil
	}
	out := []string{}
	if orient := OrientationTag(width, height); orient != "" {
		out = append(out, orient)
	}
	if common, ok := closestCommonAspect(width, height); ok {
		out = append(out, aspectTag(common.W, common.H))
	} else {
		out = append(out, "meta:unusual_aspect")
	}
	if !isAnimated && hasWallpaperResolution(width, height) {
		if width > height {
			r := float64(width) / float64(height)
			if r >= 1.45 && r <= 2.45 {
				out = append(out, "meta:landscape_wallpaper")
			}
		} else if height > width {
			r := float64(height) / float64(width)
			if r >= 1.45 && r <= 2.45 {
				out = append(out, "meta:portrait_wallpaper")
			}
		}
	}
	return out
}

func DateTags(artworkDate string) []string {
	m := dateYMDRe.FindStringSubmatch(strings.TrimSpace(artworkDate))
	if m == nil {
		return nil
	}
	return []string{
		"date:" + m[1],
		"date:" + m[1] + "_" + m[2],
		"date:" + m[1] + "_" + m[2] + "_" + m[3],
	}
}

func MetadataTags(source, artworkDate, sourceType, ageRating string, isAI, isAnimated bool) []string {
	out := DateTags(artworkDate)
	for _, pair := range [][2]string{
		{"source", source},
		{"type", sourceType},
		{"rating", ageRating},
	} {
		if t := DerivedIdentityTag(pair[0], pair[1]); t != "" {
			out = append(out, t)
		}
	}
	if isAI {
		out = append(out, "meta:ai_generated")
	}
	if isAnimated {
		out = append(out, "meta:animated")
	}
	return out
}

func SourceTagName(name, translatedName string) (string, error) {
	basis := strings.TrimSpace(translatedName)
	if basis == "" {
		basis = strings.TrimSpace(name)
	}
	return CanonicalTagName(SourceTagCategory + ":" + basis)
}

type Catalog struct {
	mu         sync.RWMutex
	categories map[string]TagCategory
	tags       map[string]*canonicalTagInternal
	nameIndex  map[string]string
}

func NewCatalog() *Catalog {
	return &Catalog{
		categories: make(map[string]TagCategory),
		tags:       make(map[string]*canonicalTagInternal),
		nameIndex:  make(map[string]string),
	}
}

func DefaultCatalog() *Catalog {
	c := NewCatalog()
	defaults := []TagCategory{
		{Name: "general", Color: "#9ca3af", Order: 100, IsDefault: true},
		{Name: "artist", Color: "#f59e0b", Order: 10},
		{Name: "uploader", Color: "#f59e0b", Order: 10},
		{Name: "source", Color: "#14b8a6", Order: 15},
		{Name: "character", Color: "#22c55e", Order: 20},
		{Name: "series", Color: "#3b82f6", Order: 30},
		{Name: "type", Color: "#a855f7", Order: 35},
		{Name: "clothing", Color: "#ec4899", Order: 40},
		{Name: SourceTagCategory, Color: "#06b6d4", Order: 45},
		{Name: "rating", Color: "#ef4444", Order: 50},
		{Name: "date", Color: "#64748b", Order: 80},
		{Name: "meta", Color: "#8b5cf6", Order: 90},
	}
	for _, cat := range defaults {
		_ = c.AddCategory(cat)
	}
	seedTags := []struct {
		name    string
		aliases []string
	}{
		{"source:pixiv", nil},
		{"source:upload", nil},
		{"source:x", []string{"twitter"}},
		{"source:fanbox", nil},
		{"source:misskey", nil},
		{"type:illustration", []string{"illust", "image"}},
		{"type:manga", nil},
		{"type:ugoira", nil},
		{"type:video", []string{"mp4", "webm", "mov", "视频"}},
		{"type:novel", nil},
		{"type:text", []string{"txt", "markdown", "md", "文本", "文字", "笔记"}},
		{"rating:safe", nil},
		{"rating:r18", []string{"R-18", "R18", "r18"}},
		{"rating:r18g", []string{"R-18G", "R18G", "r18g"}},
		{"meta:ai_generated", []string{"AI", "AI generated"}},
		{"meta:hide", []string{"hide", "hidden", "隐藏", "不显示"}},
		{"meta:animated", []string{"动图", "动画", "animated"}},
		{"meta:landscape", []string{"横屏", "横向"}},
		{"meta:portrait", []string{"竖屏", "竖向"}},
		{"meta:square", []string{"方形", "正方形"}},
		{"meta:unusual_aspect", []string{"异形", "异形比例", "特殊比例"}},
		{"meta:landscape_wallpaper", []string{"横屏壁纸", "横屏壁纸推荐", "桌面壁纸推荐"}},
		{"meta:portrait_wallpaper", []string{"竖屏壁纸", "竖屏壁纸推荐", "手机壁纸推荐"}},
	}
	for _, st := range seedTags {
		_, _ = c.AddTag(TagInput{Name: st.name, Aliases: st.aliases})
	}
	for _, p := range commonAspectRatios {
		_, _ = c.AddTag(TagInput{
			Name:    aspectTag(p.W, p.H),
			Aliases: []string{fmt.Sprintf("%d:%d", p.W, p.H), fmt.Sprintf("%dx%d", p.W, p.H)},
		})
	}
	return c
}

type TagInput struct {
	Name         string
	Category     string
	Aliases      []string
	Labels       map[string]string
	Implications []string
	Suggestions  []string
	Description  string
}

func (c *Catalog) AddCategory(cat TagCategory) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.addCategoryLocked(cat)
}

func (c *Catalog) addCategoryLocked(cat TagCategory) error {
	key := NormalizeName(cat.Name)
	if key == "" {
		return errors.New("category name is required")
	}
	if _, exists := c.categories[key]; exists {
		return fmt.Errorf("%w: category %s", ErrTagAlreadyExists, cat.Name)
	}
	if cat.IsDefault {
		for k, existing := range c.categories {
			existing.IsDefault = false
			c.categories[k] = existing
		}
	}
	cat.Name = key
	if cat.Color == "" {
		cat.Color = "#9ca3af"
	}
	c.categories[key] = cat
	return nil
}

func (c *Catalog) ensureCategoryLocked(name string) {
	key := NormalizeName(name)
	if _, exists := c.categories[key]; exists {
		return
	}
	maxOrder := 0
	for _, cat := range c.categories {
		if cat.Order > maxOrder {
			maxOrder = cat.Order
		}
	}
	c.categories[key] = TagCategory{Name: key, Color: "#9ca3af", Order: maxOrder + 10}
}

func (c *Catalog) AddTag(in TagInput) (CanonicalTag, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.addTagLocked(in)
}

func (c *Catalog) addTagLocked(in TagInput) (CanonicalTag, error) {
	canonical, err := CanonicalTagName(in.Name)
	if err != nil {
		return CanonicalTag{}, err
	}
	cat := NormalizeName(in.Category)
	if cat == "" {
		cat = TagCategoryName(canonical)
	}
	c.ensureCategoryLocked(cat)
	if _, exists := c.tags[canonical]; exists {
		return CanonicalTag{}, fmt.Errorf("%w: %s", ErrTagAlreadyExists, in.Name)
	}
	namesToCheck := make([]string, 0, 1+len(in.Aliases))
	namesToCheck = append(namesToCheck, canonical)
	for _, a := range in.Aliases {
		if strings.TrimSpace(a) != "" {
			namesToCheck = append(namesToCheck, strings.TrimSpace(a))
		}
	}
	for _, nm := range namesToCheck {
		normName := NormalizeName(nm)
		if existing, ok := c.nameIndex[normName]; ok && existing != canonical {
			if !c.releaseSourceAliasLocked(nm, cat) {
				return CanonicalTag{}, fmt.Errorf("%w: %s belongs to %s", ErrTagAlreadyExists, nm, existing)
			}
		}
	}

	tag := &canonicalTagInternal{
		Name:         canonical,
		Category:     cat,
		Aliases:      make(map[string]struct{}),
		Labels:       normalizeLabels(in.Labels),
		Implications: make(map[string]struct{}),
		Suggestions:  make(map[string]struct{}),
		Description:  strings.TrimSpace(in.Description),
	}
	for _, a := range in.Aliases {
		trimmed := strings.TrimSpace(a)
		if trimmed == "" || NormalizeName(trimmed) == NormalizeName(canonical) {
			continue
		}
		tag.Aliases[trimmed] = struct{}{}
	}
	c.tags[canonical] = tag
	c.nameIndex[NormalizeName(canonical)] = canonical
	for a := range tag.Aliases {
		c.nameIndex[NormalizeName(a)] = canonical
	}
	if len(in.Implications) > 0 {
		if err := c.setImplicationsLocked(canonical, in.Implications); err != nil {
			delete(c.tags, canonical)
			delete(c.nameIndex, NormalizeName(canonical))
			for a := range tag.Aliases {
				delete(c.nameIndex, NormalizeName(a))
			}
			return CanonicalTag{}, err
		}
	}
	if len(in.Suggestions) > 0 {
		if err := c.setSuggestionsLocked(canonical, in.Suggestions); err != nil {
			delete(c.tags, canonical)
			delete(c.nameIndex, NormalizeName(canonical))
			for a := range tag.Aliases {
				delete(c.nameIndex, NormalizeName(a))
			}
			return CanonicalTag{}, err
		}
	}
	return tag.snapshot(), nil
}

func (c *Catalog) EnsureTag(name string) (CanonicalTag, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ensureTagLocked(name)
}

func (c *Catalog) ensureTagLocked(name string) (CanonicalTag, error) {
	if resolved := c.resolveLocked(name); resolved != "" {
		if tag, ok := c.tags[resolved]; ok {
			return tag.snapshot(), nil
		}
	}
	canonical, err := CanonicalTagName(name)
	if err != nil {
		return CanonicalTag{}, err
	}
	if tag, ok := c.tags[canonical]; ok {
		return tag.snapshot(), nil
	}
	return c.addTagLocked(TagInput{Name: canonical})
}

func (c *Catalog) UpdateTag(name string, aliases *[]string, labels *map[string]string, implications *[]string, suggestions *[]string, description *string) (CanonicalTag, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	canonical := c.resolveLocked(name)
	if canonical == "" {
		return CanonicalTag{}, fmt.Errorf("%w: %s", ErrTagNotFound, name)
	}
	tag, ok := c.tags[canonical]
	if !ok {
		if IsHiddenTag(canonical) {
			if _, err := c.addTagLocked(TagInput{Name: canonical}); err != nil {
				return CanonicalTag{}, err
			}
			tag = c.tags[canonical]
		} else {
			return CanonicalTag{}, fmt.Errorf("%w: %s", ErrTagNotFound, name)
		}
	}
	if aliases != nil {
		if err := c.setAliasesLocked(canonical, *aliases); err != nil {
			return CanonicalTag{}, err
		}
	}
	if labels != nil {
		tag.Labels = normalizeLabels(*labels)
	}
	if implications != nil {
		if err := c.setImplicationsLocked(canonical, *implications); err != nil {
			return CanonicalTag{}, err
		}
	}
	if suggestions != nil {
		if err := c.setSuggestionsLocked(canonical, *suggestions); err != nil {
			return CanonicalTag{}, err
		}
	}
	if description != nil {
		tag.Description = strings.TrimSpace(*description)
	}
	return tag.snapshot(), nil
}

func (c *Catalog) setAliasesLocked(canonical string, aliases []string) error {
	tag := c.tags[canonical]
	seen := make(map[string]struct{})
	unique := make([]string, 0, len(aliases))
	normCanonical := NormalizeName(canonical)
	for _, raw := range aliases {
		a := strings.TrimSpace(raw)
		if a == "" {
			continue
		}
		na := NormalizeName(a)
		if na == normCanonical {
			continue
		}
		if _, dup := seen[na]; dup {
			continue
		}
		if existing, ok := c.nameIndex[na]; ok && existing != canonical {
			if !c.releaseSourceAliasLocked(a, tag.Category) {
				return fmt.Errorf("%w: alias %s already belongs to %s", ErrTagAlreadyExists, a, existing)
			}
		}
		seen[na] = struct{}{}
		unique = append(unique, a)
	}
	for old := range tag.Aliases {
		delete(c.nameIndex, NormalizeName(old))
	}
	tag.Aliases = make(map[string]struct{}, len(unique))
	for _, a := range unique {
		tag.Aliases[a] = struct{}{}
		c.nameIndex[NormalizeName(a)] = canonical
	}
	c.nameIndex[normCanonical] = canonical
	return nil
}

func (c *Catalog) setImplicationsLocked(canonical string, implications []string) error {
	tag, ok := c.tags[canonical]
	if !ok {
		return fmt.Errorf("%w: %s", ErrTagNotFound, canonical)
	}
	resolved := make(map[string]struct{}, len(implications))
	for _, raw := range implications {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		ensured, err := c.ensureTagLocked(raw)
		if err != nil {
			return err
		}
		if ensured.Name == canonical {
			return fmt.Errorf("%w: tag cannot imply itself", ErrInvalidTagRelation)
		}
		resolved[ensured.Name] = struct{}{}
	}
	prev := tag.Implications
	tag.Implications = resolved
	if c.hasImplicationCycleLocked() {
		tag.Implications = prev
		return fmt.Errorf("%w: implication cycle around %s", ErrInvalidTagRelation, canonical)
	}
	return nil
}

func (c *Catalog) setSuggestionsLocked(canonical string, suggestions []string) error {
	tag, ok := c.tags[canonical]
	if !ok {
		return fmt.Errorf("%w: %s", ErrTagNotFound, canonical)
	}
	resolved := make(map[string]struct{}, len(suggestions))
	for _, raw := range suggestions {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		ensured, err := c.ensureTagLocked(raw)
		if err != nil {
			return err
		}
		if ensured.Name == canonical {
			return fmt.Errorf("%w: tag cannot suggest itself", ErrInvalidTagRelation)
		}
		resolved[ensured.Name] = struct{}{}
	}
	tag.Suggestions = resolved
	return nil
}

func (c *Catalog) hasImplicationCycleLocked() bool {
	visiting := make(map[string]bool)
	visited := make(map[string]bool)
	var visit func(string) bool
	visit = func(name string) bool {
		if visiting[name] {
			return true
		}
		if visited[name] {
			return false
		}
		visiting[name] = true
		if tag, ok := c.tags[name]; ok {
			for child := range tag.Implications {
				if visit(child) {
					return true
				}
			}
		}
		delete(visiting, name)
		visited[name] = true
		return false
	}
	for name := range c.tags {
		if visit(name) {
			return true
		}
	}
	return false
}

func (c *Catalog) releaseSourceAliasLocked(alias, targetCategory string) bool {
	if NormalizeName(targetCategory) == SourceTagCategory {
		return false
	}
	normAlias := NormalizeName(alias)
	existing, ok := c.nameIndex[normAlias]
	if !ok {
		return false
	}
	tag, exists := c.tags[existing]
	if !exists || tag.Category != SourceTagCategory || normAlias == NormalizeName(existing) {
		return false
	}
	for a := range tag.Aliases {
		if NormalizeName(a) == normAlias {
			delete(tag.Aliases, a)
		}
	}
	delete(c.nameIndex, normAlias)
	return true
}

func (c *Catalog) EnsureSourceTag(name, translatedName, locale string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ensureSourceTagLocked(name, translatedName, locale)
}

func (c *Catalog) ensureSourceTagLocked(name, translatedName, locale string) string {
	rawName := strings.TrimSpace(name)
	if rawName == "" {
		return ""
	}
	translated := strings.TrimSpace(translatedName)
	canonical, err := SourceTagName(rawName, translated)
	if err != nil {
		return ""
	}
	tag, exists := c.tags[canonical]
	if !exists {
		if _, err := c.addTagLocked(TagInput{Name: canonical, Category: SourceTagCategory}); err != nil {
			return ""
		}
		tag = c.tags[canonical]
	}
	if _, ok := tag.Labels[DefaultLabelLocale]; !ok && rawName != "" {
		tag.Labels[DefaultLabelLocale] = rawName
	}
	if translated != "" {
		targetLocale := strings.TrimSpace(locale)
		if targetLocale == "" {
			targetLocale = EnglishLabelLocale
		}
		if _, ok := tag.Labels[targetLocale]; !ok {
			tag.Labels[targetLocale] = translated
		}
	}
	for _, alias := range []string{rawName, translated} {
		alias = strings.TrimSpace(alias)
		if alias == "" {
			continue
		}
		na := NormalizeName(alias)
		if existing, ok := c.nameIndex[na]; ok && existing != canonical {
			continue
		}
		tag.Aliases[alias] = struct{}{}
		c.nameIndex[na] = canonical
	}
	return canonical
}

func (c *Catalog) Resolve(name string) string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.resolveLocked(name)
}

func (c *Catalog) resolveLocked(name string) string {
	n := NormalizeName(name)
	if canonical, ok := c.nameIndex[n]; ok {
		return canonical
	}
	return hiddenAliasTag(n)
}

func hiddenAliasTag(normalized string) string {
	if IsHiddenTag(normalized) {
		if canonical, err := CanonicalTagName(normalized); err == nil {
			return canonical
		}
	}
	trimmed := strings.TrimPrefix(normalized, "/")
	if trimmed == "hide" {
		return HiddenTag
	}
	for _, prefix := range []string{"hide-", "hide_"} {
		if strings.HasPrefix(trimmed, prefix) {
			suffix := cleanTagBody(trimmed[len(prefix):])
			if suffix != "" {
				if canonical, err := CanonicalTagName("meta:hide_" + suffix); err == nil {
					return canonical
				}
			}
			return HiddenTag
		}
	}
	return ""
}

func (c *Catalog) ExpandImplications(tagNames []string) []string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.expandImplicationsLocked(tagNames)
}

func (c *Catalog) expandImplicationsLocked(tagNames []string) []string {
	expanded := make(map[string]struct{}, len(tagNames))
	stack := append([]string(nil), tagNames...)
	for len(stack) > 0 {
		n := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		canonical := c.resolveLocked(n)
		if canonical == "" {
			var err error
			canonical, err = CanonicalTagName(n)
			if err != nil {
				continue
			}
		}
		if _, seen := expanded[canonical]; seen {
			continue
		}
		expanded[canonical] = struct{}{}
		if tag, ok := c.tags[canonical]; ok {
			for imp := range tag.Implications {
				stack = append(stack, imp)
			}
		}
	}
	out := make([]string, 0, len(expanded))
	for name := range expanded {
		out = append(out, name)
	}
	return SortTagNames(out)
}

type CanonicalizeInput struct {
	SourceTags       []string
	SourceTagDetails []SourceTagDetail
	CanonicalTags    []string
	Source           string
	ArtistName       string
	UploaderUsername string
	Width            int
	Height           int
	ArtworkDate      string
	SourceType       string
	AgeRating        string
	IsAIGenerated    bool
	IsAnimated       bool
	MimeType         string
}

func isMotionAsset(sourceType, mimeType string, isAnimated bool) bool {
	if isAnimated {
		return true
	}
	if NormalizeName(sourceType) == "ugoira" {
		return true
	}
	m := NormalizeName(strings.SplitN(mimeType, ";", 2)[0])
	return m == "application/zip" || m == "image/apng" || m == "image/gif"
}

func (c *Catalog) CanonicalizeTags(in CanonicalizeInput) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	resolved := make(map[string]struct{})
	for _, raw := range in.SourceTags {
		if can := c.resolveLocked(raw); can != "" {
			resolved[can] = struct{}{}
		}
	}
	deduped := make(map[string]SourceTagDetail)
	for _, d := range in.SourceTagDetails {
		name := strings.TrimSpace(d.Name)
		if name == "" {
			continue
		}
		k := NormalizeName(name)
		if cur, ok := deduped[k]; ok {
			if cur.TranslatedName == "" && strings.TrimSpace(d.TranslatedName) != "" {
				cur.TranslatedName = strings.TrimSpace(d.TranslatedName)
				cur.Locale = strings.TrimSpace(d.Locale)
				deduped[k] = cur
			}
			continue
		}
		deduped[k] = SourceTagDetail{Name: name, TranslatedName: strings.TrimSpace(d.TranslatedName), Locale: strings.TrimSpace(d.Locale)}
	}
	for _, raw := range in.SourceTags {
		name := strings.TrimSpace(raw)
		if name == "" {
			continue
		}
		k := NormalizeName(name)
		if _, ok := deduped[k]; !ok {
			deduped[k] = SourceTagDetail{Name: name}
		}
	}
	for _, d := range deduped {
		if can := c.ensureSourceTagLocked(d.Name, d.TranslatedName, d.Locale); can != "" {
			resolved[can] = struct{}{}
		}
	}
	for _, raw := range in.CanonicalTags {
		if can := c.resolveLocked(raw); can != "" {
			resolved[can] = struct{}{}
		} else if can, err := CanonicalTagName(raw); err == nil {
			resolved[can] = struct{}{}
		}
	}

	motion := isMotionAsset(in.SourceType, in.MimeType, in.IsAnimated)
	for _, t := range AspectTags(in.Width, in.Height, motion) {
		resolved[t] = struct{}{}
	}
	for _, t := range MetadataTags(in.Source, in.ArtworkDate, in.SourceType, in.AgeRating, in.IsAIGenerated, motion) {
		resolved[t] = struct{}{}
	}
	// Semantic isolation: uploader != artist.
	if uploaderTag := DerivedIdentityTag("uploader", in.UploaderUsername); uploaderTag != "" {
		if can := c.resolveLocked(uploaderTag); can != "" {
			resolved[can] = struct{}{}
		} else {
			resolved[uploaderTag] = struct{}{}
		}
	}
	if in.ArtistName != "" && NormalizeName(in.ArtistName) != NormalizeName(in.UploaderUsername) {
		if artistTag := DerivedIdentityTag("artist", in.ArtistName); artistTag != "" {
			if can := c.resolveLocked(artistTag); can != "" {
				resolved[can] = struct{}{}
			} else {
				resolved[artistTag] = struct{}{}
			}
		}
	}

	list := make([]string, 0, len(resolved))
	for k := range resolved {
		list = append(list, k)
	}
	return c.expandImplicationsLocked(list)
}

func (c *Catalog) Suggest(prefix string, limit int) []CanonicalTag {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if limit <= 0 {
		limit = 20
	}
	needle := NormalizeName(prefix)
	if needle == "" {
		return nil
	}
	seen := make(map[string]struct{})
	matches := make([]CanonicalTag, 0, limit)
	for normName, canonical := range c.nameIndex {
		if _, dup := seen[canonical]; dup {
			continue
		}
		if !strings.Contains(normName, needle) {
			continue
		}
		if tag, ok := c.tags[canonical]; ok {
			seen[canonical] = struct{}{}
			matches = append(matches, tag.snapshot())
		}
	}
	c.sortCanonicalTagsLocked(matches)
	if len(matches) > limit {
		matches = matches[:limit]
	}
	return matches
}

func (c *Catalog) Get(name string) (CanonicalTag, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	canonical := c.resolveLocked(name)
	if canonical == "" {
		return CanonicalTag{}, false
	}
	tag, ok := c.tags[canonical]
	if !ok {
		return CanonicalTag{}, false
	}
	return tag.snapshot(), true
}

func (c *Catalog) ListCategories() []TagCategory {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]TagCategory, 0, len(c.categories))
	for _, cat := range c.categories {
		out = append(out, cat)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Order != out[j].Order {
			return out[i].Order < out[j].Order
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func (c *Catalog) ListTags(category string) []CanonicalTag {
	c.mu.RLock()
	defer c.mu.RUnlock()
	catFilter := NormalizeName(category)
	out := make([]CanonicalTag, 0, len(c.tags))
	for _, tag := range c.tags {
		if catFilter != "" && tag.Category != catFilter {
			continue
		}
		out = append(out, tag.snapshot())
	}
	c.sortCanonicalTagsLocked(out)
	return out
}

func (c *Catalog) sortCanonicalTagsLocked(items []CanonicalTag) {
	sort.Slice(items, func(i, j int) bool {
		oi := 999
		if cat, ok := c.categories[NormalizeName(items[i].Category)]; ok {
			oi = cat.Order
		}
		oj := 999
		if cat, ok := c.categories[NormalizeName(items[j].Category)]; ok {
			oj = cat.Order
		}
		if oi != oj {
			return oi < oj
		}
		if items[i].Category != items[j].Category {
			return items[i].Category < items[j].Category
		}
		return items[i].Name < items[j].Name
	})
}

type catalogFilePayload struct {
	Categories []TagCategory  `json:"categories"`
	Tags       []CanonicalTag `json:"tags"`
}

func (c *Catalog) Save(path string) error {
	c.mu.RLock()
	cats := make([]TagCategory, 0, len(c.categories))
	for _, cat := range c.categories {
		cats = append(cats, cat)
	}
	sort.Slice(cats, func(i, j int) bool { return cats[i].Order < cats[j].Order })
	tagsList := make([]CanonicalTag, 0, len(c.tags))
	for _, tag := range c.tags {
		tagsList = append(tagsList, tag.snapshot())
	}
	sort.Slice(tagsList, func(i, j int) bool { return tagsList[i].Name < tagsList[j].Name })
	c.mu.RUnlock()

	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(catalogFilePayload{Categories: cats, Tags: tagsList}); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, buf.Bytes(), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func LoadCatalog(path string) (*Catalog, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return DefaultCatalog(), nil
		}
		return nil, err
	}
	var payload catalogFilePayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("parse tag catalog: %w", err)
	}
	c := NewCatalog()
	for _, cat := range payload.Categories {
		_ = c.AddCategory(cat)
	}
	for _, t := range payload.Tags {
		_, _ = c.AddTag(TagInput{
			Name:        t.Name,
			Category:    t.Category,
			Aliases:     t.Aliases,
			Labels:      t.Labels,
			Description: t.Description,
		})
	}
	for _, t := range payload.Tags {
		if len(t.Implications) > 0 || len(t.Suggestions) > 0 {
			imp := t.Implications
			sug := t.Suggestions
			_, _ = c.UpdateTag(t.Name, nil, nil, &imp, &sug, nil)
		}
	}
	c.EnsureDefaultTaxonomy()
	return c, nil
}

func (c *Catalog) EnsureDefaultTaxonomy() {
	defaults := DefaultCatalog()
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, cat := range defaults.categories {
		if _, ok := c.categories[cat.Name]; !ok {
			_ = c.addCategoryLocked(cat)
		}
	}
	for _, dt := range defaults.tags {
		availAliases := []string{}
		for a := range dt.Aliases {
			if _, used := c.nameIndex[NormalizeName(a)]; !used {
				availAliases = append(availAliases, a)
			}
		}
		existing, exists := c.tags[dt.Name]
		if !exists {
			_, _ = c.addTagLocked(TagInput{
				Name:        dt.Name,
				Category:    dt.Category,
				Aliases:     availAliases,
				Labels:      dt.Labels,
				Description: dt.Description,
			})
			continue
		}
		for loc, lbl := range dt.Labels {
			if _, has := existing.Labels[loc]; !has {
				existing.Labels[loc] = lbl
			}
		}
		for _, a := range availAliases {
			existing.Aliases[a] = struct{}{}
			c.nameIndex[NormalizeName(a)] = dt.Name
		}
	}
}

func normalizeLabels(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for k, v := range in {
		lk := strings.TrimSpace(k)
		lv := strings.TrimSpace(v)
		if lk != "" && lv != "" {
			out[lk] = lv
		}
	}
	return out
}
