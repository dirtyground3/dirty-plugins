package tasks

import (
	"maps"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// Rendered folder and file names keep combining accents as typed; they are not
// NFC-normalized, which would need golang.org/x/text.

const unknownValue = "Unknown"

// spaceClass is every space in a name: \s lacks \v, U+001C to U+001F and Unicode spaces.
const spaceClass = `\t\n\v\f\r \x1c-\x1f\x{85}\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}`

var (
	tokenPattern  = regexp.MustCompile(`(?i)\{([a-z][a-z0-9_]*)\}`)
	spaces        = regexp.MustCompile(`[` + spaceClass + `]+`)
	emptyBrackets = regexp.MustCompile(`\([` + spaceClass + `]*\)|\[[` + spaceClass + `]*\]|\{[` + spaceClass + `]*\}`)
	edgeMarks     = regexp.MustCompile(`^[` + spaceClass + `\-–—_|,;·.]+|[` + spaceClass + `\-–—_|,;·.]+$`)
	datePattern   = regexp.MustCompile(`^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?`)
	reservedNames = func() map[string]bool {
		names := map[string]bool{"CON": true, "PRN": true, "AUX": true, "NUL": true}
		for n := 1; n <= 9; n++ {
			names["COM"+strconv.Itoa(n)], names["LPT"+strconv.Itoa(n)] = true, true
		}
		return names
	}()
	// variableNames are the menu's variables plus the documented {females_performers} alias.
	variableNames = func() map[string]bool {
		names := map[string]bool{"females_performers": true}
		for _, item := range organizationConstants.Variables {
			names[item[0]] = true
		}
		return names
	}()
	renameSeparators = func() []*regexp.Regexp {
		var patterns []*regexp.Regexp
		for _, separator := range []string{"-", "–", "—", "|", ",", ";", "·", "_", "."} {
			patterns = append(patterns, regexp.MustCompile(`(?:[`+spaceClass+`]*`+regexp.QuoteMeta(separator)+`[`+spaceClass+`]*){2,}`))
		}
		return patterns
	}()
)

// organizationScene is the part of a Stash scene the organization templates use.
// The planner requests only the fields its templates name; the others stay empty.
type organizationScene struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Date      string `json:"date"`
	Rating100 *int   `json:"rating100"`
	Organized bool   `json:"organized"`
	Studio    *struct {
		Name         string `json:"name"`
		ParentStudio *struct {
			Name string `json:"name"`
		} `json:"parent_studio"`
	} `json:"studio"`
	Performers []struct {
		Name   string `json:"name"`
		Gender string `json:"gender"`
	} `json:"performers"`
	Tags []struct {
		Name string `json:"name"`
	} `json:"tags"`
	Groups []struct {
		SceneIndex *int `json:"scene_index"`
		Group      *struct {
			Name string `json:"name"`
		} `json:"group"`
	} `json:"groups"`
	StashIDs []struct {
		StashID string `json:"stash_id"`
	} `json:"stash_ids"`
	Files []sceneFile `json:"files"`
}

type sceneFile struct {
	ID         string   `json:"id"`
	Path       string   `json:"path"`
	Basename   string   `json:"basename"`
	Duration   *float64 `json:"duration"`
	Height     *int     `json:"height"`
	VideoCodec string   `json:"video_codec"`
}

func cleanText(text string) string {
	if text = strings.TrimSpace(text); text != "" {
		return text
	}
	return unknownValue
}

func cleanNumber(value *int) string {
	if value == nil {
		return unknownValue
	}
	return strconv.Itoa(*value)
}

// sortedNames sorts distinct names without case.
func sortedNames(values []string) []string {
	seen := map[string]bool{}
	var result []string
	for _, value := range values {
		if value != unknownValue && !seen[value] {
			seen[value] = true
			result = append(result, value)
		}
	}
	slices.SortStableFunc(result, func(a, b string) int {
		if c := strings.Compare(casefold(a), casefold(b)); c != 0 {
			return c
		}
		return strings.Compare(a, b)
	})
	return result
}

// Go changes the case of single letters only, so the common ones that fold to several are spelled out.
var foldedLetters = strings.NewReplacer("ß", "ss", "ẞ", "ss", "İ", "i\u0307",
	"ﬀ", "ff", "ﬁ", "fi", "ﬂ", "fl", "ﬃ", "ffi", "ﬄ", "ffl", "ﬅ", "st", "ﬆ", "st")

// casefold makes names that differ only in letter case equal.
func casefold(text string) string {
	return strings.ToLower(strings.ToUpper(foldedLetters.Replace(text)))
}

func ratingBucket(value *int) string {
	if value == nil {
		return unknownValue
	}
	rating := max(0, min(100, *value))
	if rating >= 90 {
		return "90-100"
	}
	lower := rating / 10 * 10
	return strconv.Itoa(lower) + "-" + strconv.Itoa(lower+9)
}

func grade(value *int) string {
	if value == nil {
		return unknownValue
	}
	switch rating := max(0, min(100, *value)); {
	case rating >= 90:
		return "A"
	case rating >= 80:
		return "B"
	case rating >= 70:
		return "C"
	case rating >= 60:
		return "D"
	case rating >= 50:
		return "E"
	}
	return "F"
}

func resolution(height *int) string {
	if height == nil {
		return unknownValue
	}
	switch pixels := *height; {
	case pixels >= 2160:
		return "4K"
	case pixels >= 1440:
		return "1440p"
	case pixels >= 1080:
		return "1080p"
	case pixels >= 720:
		return "720p"
	case pixels >= 480:
		return "480p"
	case pixels > 0:
		return strconv.Itoa(pixels) + "p"
	}
	return unknownValue
}

func durationBucket(seconds *float64) string {
	if seconds == nil {
		return unknownValue
	}
	switch minutes := *seconds / 60; {
	case minutes < 10:
		return "Under 10m"
	case minutes < 30:
		return "10-30m"
	case minutes < 60:
		return "30-60m"
	}
	return "60m+"
}

func joinOr(values []string, separator string) string {
	if len(values) == 0 {
		return unknownValue
	}
	return strings.Join(values, separator)
}

func firstOr(values []string) string {
	if len(values) == 0 {
		return unknownValue
	}
	return values[0]
}

// sceneTemplateVariables are the variables every file of a scene shares.
func sceneTemplateVariables(scene organizationScene, separator string) map[string]string {
	date, year, month, day := unknownValue, unknownValue, unknownValue, unknownValue
	text := strings.TrimSpace(scene.Date)
	if match := datePattern.FindStringSubmatch(text); match != nil {
		date, year = text, match[1]
		if match[2] != "" {
			month = match[2]
		}
		if match[3] != "" {
			day = match[3]
		}
	}
	var performers, females, males []string
	for _, performer := range scene.Performers {
		name := cleanText(performer.Name)
		performers = append(performers, name)
		switch strings.ToUpper(performer.Gender) {
		case "FEMALE":
			females = append(females, name)
		case "MALE":
			males = append(males, name)
		}
	}
	performers, females, males = sortedNames(performers), sortedNames(females), sortedNames(males)
	var tags []string
	for _, tag := range scene.Tags {
		tags = append(tags, cleanText(tag.Name))
	}
	tags = sortedNames(tags)
	studio, parentStudio := unknownValue, unknownValue
	if scene.Studio != nil {
		studio, parentStudio = cleanText(scene.Studio.Name), cleanText(scene.Studio.Name)
		if parent := scene.Studio.ParentStudio; parent != nil && parent.Name != "" {
			parentStudio = cleanText(parent.Name)
		}
	}
	// The group is the one with the lowest scene position; groups without one come last.
	group, position := unknownValue, unknownValue
	var first *int
	for i, item := range scene.Groups {
		index := item.SceneIndex
		if i > 0 && (index == nil || first != nil && *index >= *first) {
			continue
		}
		first, position = index, cleanNumber(index)
		group = unknownValue
		if item.Group != nil {
			group = cleanText(item.Group.Name)
		}
	}
	var stashIDs []string
	for _, item := range scene.StashIDs {
		if value := strings.TrimSpace(item.StashID); value != "" {
			stashIDs = append(stashIDs, value)
		}
	}
	stashIDs = sortedNames(stashIDs)
	organized := "Unorganized"
	if scene.Organized {
		organized = "Organized"
	}
	return map[string]string{
		"title":                  cleanText(scene.Title),
		"scene_id":               cleanText(scene.ID),
		"stash_id":               firstOr(stashIDs),
		"date":                   date,
		"year":                   year,
		"month":                  month,
		"day":                    day,
		"rating":                 cleanNumber(scene.Rating100),
		"grade":                  grade(scene.Rating100),
		"rating_bucket":          ratingBucket(scene.Rating100),
		"organized":              organized,
		"performers":             joinOr(performers, separator),
		"first_performer":        firstOr(performers),
		"female_performers":      joinOr(females, separator),
		"females_performers":     joinOr(females, separator),
		"male_performers":        joinOr(males, separator),
		"first_female_performer": firstOr(females),
		"first_male_performer":   firstOr(males),
		"performer_count":        strconv.Itoa(len(performers)),
		"studio":                 studio,
		"parent_studio":          parentStudio,
		"tags":                   joinOr(tags, separator),
		"first_tag":              firstOr(tags),
		"group":                  group,
		"group_position":         position,
	}
}

// baseName is the last part of a path.
func baseName(path string) string {
	if path == "" {
		return ""
	}
	name := filepath.Base(path)
	if name == "." || name == string(filepath.Separator) || strings.HasSuffix(name, `\`) || filepath.VolumeName(path) == path {
		return ""
	}
	return name
}

// suffix is the last dot and what follows, unless the dot leads or ends the name.
func suffix(name string) string {
	if i := strings.LastIndex(name, "."); i > 0 && i < len(name)-1 {
		return name[i:]
	}
	return ""
}

// fileBasename is the name Stash reports, or the last element of the path.
func (f sceneFile) basename() string {
	if f.Basename != "" {
		return f.Basename
	}
	return baseName(f.Path)
}

// sceneVariables adds a file's own variables to the scene's.
func sceneVariables(file sceneFile, sourceRoot string, values map[string]string) map[string]string {
	basename := file.basename()
	extension := suffix(basename)
	result := make(map[string]string, len(values)+8)
	for key, value := range values {
		result[key] = value
	}
	duration := unknownValue
	if file.Duration != nil && !math.IsNaN(*file.Duration) && !math.IsInf(*file.Duration, 0) {
		duration = strconv.FormatFloat(max(0, math.RoundToEven(*file.Duration/60)), 'f', 0, 64)
	}
	ext := strings.TrimLeft(extension, ".")
	if ext == "" {
		ext = unknownValue
	}
	result["resolution"] = resolution(file.Height)
	result["height"] = cleanNumber(file.Height)
	result["video_codec"] = cleanText(file.VideoCodec)
	result["duration"] = duration
	result["duration_bucket"] = durationBucket(file.Duration)
	result["source"] = cleanText(baseName(sourceRoot))
	result["original_name"] = cleanText(strings.TrimSuffix(basename, extension))
	result["extension"] = ext
	return result
}

// renderTemplate fills a template; missing values take replacement, unknown names Unknown.
func renderTemplate(template string, variables map[string]string, replacement string) (string, []string, []string) {
	missing, invalid := map[string]bool{}, map[string]bool{}
	rendered := tokenPattern.ReplaceAllStringFunc(template, func(token string) string {
		name := strings.ToLower(token[1 : len(token)-1])
		if !variableNames[name] {
			invalid[name] = true
			return unknownValue
		}
		value, found := variables[name]
		if !found || value == unknownValue {
			missing[name] = true
			return replacement
		}
		return value
	})
	return rendered, slices.Sorted(maps.Keys(missing)), slices.Sorted(maps.Keys(invalid))
}

func cleanRenameSeparators(value string) string {
	value = emptyBrackets.ReplaceAllString(value, "")
	for i, separator := range []string{"-", "–", "—", "|", ",", ";", "·", "_", "."} {
		value = renameSeparators[i].ReplaceAllStringFunc(value, func(match string) string {
			if separator == "_" || separator == "." {
				return separator
			}
			if strings.ContainsFunc(match, isSpace) {
				return " " + separator + " "
			}
			return separator
		})
	}
	value = edgeMarks.ReplaceAllString(value, "")
	return trimText(spaces.ReplaceAllString(value, " "))
}

func templateVariableNames(template string) []string {
	var result []string
	for _, match := range tokenPattern.FindAllStringSubmatch(template, -1) {
		name := strings.ToLower(match[1])
		if variableNames[name] && !slices.Contains(result, name) {
			result = append(result, name)
		}
	}
	return result
}

func trimDotsSpaces(value string) string { return strings.TrimRight(value, ". ") }

func sanitizeSegment(value string) string {
	value = invalidPathChars.ReplaceAllString(value, "")
	value = trimDotsSpaces(trimText(spaces.ReplaceAllString(value, " ")))
	if value == "" || value == "." || value == ".." {
		return unknownValue
	}
	if value = trimDotsSpaces(runes(value, 240)); value == "" {
		return unknownValue
	}
	return value
}

const (
	minFilename = 16
	maxFilename = 255
	// Many Windows programs cannot open a longer path.
	maxWindowsPath = 259
)

// nameLimit is how long a filename may be. Every system allows 255 per name, but
// Windows counts UTF-16 units and the others count bytes.
type nameLimit struct {
	characters int // chosen in the settings; 0 leaves it to the system
	system     int
	size       func(rune) int
}

func filenameLimit(goos string, chosen int, folder string) nameLimit {
	limit := nameLimit{chosen, maxFilename, utf8.RuneLen}
	if goos == "windows" {
		limit.size = utf16.RuneLen
		if chosen == 0 {
			room := maxWindowsPath - 1 // the separator after the folder
			for _, r := range folder {
				room -= limit.size(r)
			}
			limit.system = max(minFilename, min(maxFilename, room))
		}
	}
	return limit
}

// fit shortens a name so that it still fits with the ending that must stay.
func (l nameLimit) fit(name, ending string) string {
	characters, room := l.characters, l.system
	for _, r := range ending {
		characters--
		room -= l.size(r)
	}
	for i, r := range name {
		characters--
		room -= l.size(r)
		if room < 0 || l.characters > 0 && characters < 0 {
			return name[:i]
		}
	}
	return name
}

func sanitizeFilename(rendered, extension string, limit nameLimit) (string, string) {
	stem := sanitizeSegment(rendered)
	if extension != "" && !strings.HasPrefix(extension, ".") {
		extension = "." + extension
	}
	if stem = limit.fit(stem, extension); stem == "" {
		return "", "The maximum filename length is too short for the file extension."
	}
	if stem = trimDotsSpaces(stem); stem == "" {
		return "", "The rendered filename is empty after sanitization."
	}
	if reservedNames[strings.ToUpper(stem)] {
		return "", stem + " is a reserved filename."
	}
	return stem + extension, ""
}

// normalizePath makes a path absolute and comparable: links in the part that exists
// are resolved, and Windows compares without case.
func normalizePath(path string) string {
	absolute, err := filepath.Abs(path)
	if err != nil {
		absolute = filepath.Clean(path)
	}
	resolved := absolute
	for rest := ""; ; {
		if real, err := filepath.EvalSymlinks(resolved); err == nil {
			resolved = filepath.Join(real, rest)
			break
		}
		parent := filepath.Dir(resolved)
		if parent == resolved {
			resolved = absolute
			break
		}
		rest = filepath.Join(filepath.Base(resolved), rest)
		resolved = parent
	}
	if runtime.GOOS == "windows" {
		return strings.ToLower(resolved)
	}
	return resolved
}

// normalizer memoizes normalizePath for one plan.
type normalizer map[string]string

func (n normalizer) path(path string) string {
	if value, ok := n[path]; ok {
		return value
	}
	value := normalizePath(path)
	n[path] = value
	return value
}

func pathWithin(path, root string, n normalizer) bool {
	inner, outer := n.path(path), n.path(root)
	if inner == outer {
		return true
	}
	rel, err := filepath.Rel(outer, inner)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// findSourceRoot is the innermost configured root that contains path.
func findSourceRoot(path string, roots []string, n normalizer) string {
	best := ""
	for _, root := range roots {
		if root != "" && pathWithin(path, root, n) && (best == "" || len(n.path(root)) > len(n.path(best))) {
			best = root
		}
	}
	return best
}

type rendering struct {
	value            string
	missing, invalid []string
	warnings         []string
	kept             bool // the original filename, as no variable has a value
	err              string
}

func renderFolder(root string, levels []string, variables map[string]string) rendering {
	destination := filepath.Clean(root)
	result := rendering{}
	for _, level := range levels {
		rendered, missing, invalid := renderTemplate(level, variables, unknownValue)
		result.missing = union(result.missing, missing)
		result.invalid = union(result.invalid, invalid)
		segment := sanitizeSegment(rendered)
		if reservedNames[strings.ToUpper(segment)] {
			result.value, result.err = destination, segment+" is a reserved folder name."
			return result
		}
		destination = filepath.Join(destination, segment)
	}
	result.value = destination
	return result
}

func renderFilename(basename, pattern string, variables map[string]string, limit nameLimit) rendering {
	result := rendering{value: basename}
	if pattern == "" {
		result.err = "Renaming is enabled but the filename pattern is empty."
		return result
	}
	rendered, missing, invalid := renderTemplate(pattern, variables, "")
	rendered = cleanRenameSeparators(rendered)
	result.invalid = invalid
	used := templateVariableNames(pattern)
	allMissing := len(used) > 0
	for _, name := range used {
		if value, found := variables[name]; found && value != unknownValue {
			allMissing = false
		}
	}
	if allMissing && len(invalid) == 0 {
		result.kept = true
		result.warnings = append(result.warnings, "Kept the original filename because all filename variables are missing.")
		return result
	}
	result.missing = missing
	result.value, result.err = sanitizeFilename(rendered, suffix(basename), limit)
	return result
}

type validation struct {
	status   string
	actions  []string
	warnings []string
}

// validateDestination keeps the status precedence: identical paths are unchanged even with warnings.
func validateDestination(sourcePath, sourceRoot, sourceBasename, folder, basename, status string, n normalizer) validation {
	destination := filepath.Join(folder, basename)
	result := validation{status: status, actions: []string{}, warnings: []string{}}
	if !pathWithin(destination, sourceRoot, n) {
		result.status = "blocked"
		result.warnings = append(result.warnings, "The destination would leave the file's Stash source.")
	}
	if n.path(sourcePath) == n.path(destination) {
		result.status = "unchanged"
		return result
	}
	if n.path(filepath.Dir(sourcePath)) != n.path(folder) {
		result.actions = append(result.actions, "move")
	}
	if sourceBasename != basename {
		result.actions = append(result.actions, "rename")
	}
	if _, err := os.Lstat(destination); err == nil {
		result.status = "blocked"
		result.warnings = append(result.warnings, "A file already exists at the destination.")
	}
	return result
}
