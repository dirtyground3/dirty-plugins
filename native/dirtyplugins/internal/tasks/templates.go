package tasks

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
)

// Rendered folder and file names are not NFC-normalized as the Python backend's
// were (decided 2026-12-19: no golang.org/x/text). Names typed with combining
// accents can therefore differ from the Python backend's.

const unknownValue = "Unknown"

// pySpace is Python's \s and str.isspace(): Go's \s lacks \v, U+001C to U+001F and Unicode spaces.
const pySpace = `\t\n\v\f\r \x1c-\x1f\x{85}\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}`

var (
	tokenPattern  = regexp.MustCompile(`(?i)\{([a-z][a-z0-9_]*)\}`)
	spaces        = regexp.MustCompile(`[` + pySpace + `]+`)
	emptyBrackets = regexp.MustCompile(`\([` + pySpace + `]*\)|\[[` + pySpace + `]*\]|\{[` + pySpace + `]*\}`)
	edgeMarks     = regexp.MustCompile(`^[` + pySpace + `\-–—_|,;·.]+|[` + pySpace + `\-–—_|,;·.]+$`)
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
		for _, item := range organizationConstants["variables"].([]any) {
			names[item.([]any)[0].(string)] = true
		}
		return names
	}()
	renameSeparators = func() []*regexp.Regexp {
		var patterns []*regexp.Regexp
		for _, separator := range []string{"-", "–", "—", "|", ",", ";", "·", "_", "."} {
			patterns = append(patterns, regexp.MustCompile(`(?:[`+pySpace+`]*`+regexp.QuoteMeta(separator)+`[`+pySpace+`]*){2,}`))
		}
		return patterns
	}()
)

func isPySpace(r rune) bool {
	return strings.ContainsRune(" \t\n\v\f\r\x85\xa0     　", r) || r >= 0x1c && r <= 0x1f || r >= 0x2000 && r <= 0x200a
}

func cleanText(value any) string {
	if value == nil {
		return unknownValue
	}
	if text := pyStrip(pyStr(value)); text != "" {
		return text
	}
	return unknownValue
}

// sortedNames sorts distinct names without case, as Python's sorted(key=str.casefold).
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

// casefold is Python's str.casefold() without the strip that fold adds.
func casefold(text string) string {
	var folded strings.Builder
	for _, r := range text {
		if value, ok := casefolds[r]; ok {
			folded.WriteString(value)
		} else {
			folded.WriteRune(r)
		}
	}
	return folded.String()
}

func objects(value any) []map[string]any {
	items, _ := value.([]any)
	var result []map[string]any
	for _, item := range items {
		if object, ok := item.(map[string]any); ok {
			result = append(result, object)
		}
	}
	return result
}

func names(items []map[string]any) []string {
	var values []string
	for _, item := range items {
		values = append(values, cleanText(item["name"]))
	}
	return sortedNames(values)
}

func pyFloat(value any) (float64, bool) {
	switch v := value.(type) {
	case bool:
		if v {
			return 1, true
		}
		return 0, true
	case json.Number:
		f, err := v.Float64()
		return f, err == nil
	case string:
		f, err := strconv.ParseFloat(strings.ReplaceAll(pyStrip(v), "_", ""), 64)
		return f, err == nil
	}
	return 0, false
}

func clamp100(value any) (int64, bool) {
	rating, ok := pyInt(value)
	return max(0, min(100, rating)), ok
}

func ratingBucket(value any) string {
	rating, ok := clamp100(value)
	if !ok {
		return unknownValue
	}
	if rating >= 90 {
		return "90-100"
	}
	lower := rating / 10 * 10
	return strconv.FormatInt(lower, 10) + "-" + strconv.FormatInt(lower+9, 10)
}

func grade(value any) string {
	rating, ok := clamp100(value)
	switch {
	case !ok:
		return unknownValue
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

func resolution(height any) string {
	pixels, ok := pyInt(height)
	switch {
	case !ok:
		return unknownValue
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
		return strconv.FormatInt(pixels, 10) + "p"
	}
	return unknownValue
}

func durationBucket(value any) string {
	seconds, ok := pyFloat(value)
	minutes := seconds / 60
	switch {
	case !ok:
		return unknownValue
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

func byGender(items []map[string]any, gender string) []map[string]any {
	var result []map[string]any
	for _, item := range items {
		if strings.ToUpper(pyStr(orEmpty(item["gender"]))) == gender && truthy(item["gender"]) {
			result = append(result, item)
		}
	}
	return result
}

// sceneTemplateVariables are the variables every file of a scene shares.
func sceneTemplateVariables(scene map[string]any, separator string) map[string]string {
	date, year, month, day := unknownValue, unknownValue, unknownValue, unknownValue
	text := ""
	if truthy(scene["date"]) {
		text = pyStrip(pyStr(scene["date"]))
	}
	if match := datePattern.FindStringSubmatch(text); match != nil {
		date, year = text, match[1]
		if match[2] != "" {
			month = match[2]
		}
		if match[3] != "" {
			day = match[3]
		}
	}
	performerItems := objects(scene["performers"])
	performers := names(performerItems)
	females := names(byGender(performerItems, "FEMALE"))
	males := names(byGender(performerItems, "MALE"))
	tags := names(objects(scene["tags"]))
	studio, _ := scene["studio"].(map[string]any)
	parent, _ := studio["parent_studio"].(map[string]any)
	parentName := parent["name"]
	if !truthy(parentName) {
		parentName = studio["name"]
	}
	groups := objects(scene["groups"])
	slices.SortStableFunc(groups, func(a, b map[string]any) int {
		missingA, missingB := a["scene_index"] == nil, b["scene_index"] == nil
		if missingA != missingB {
			if missingA {
				return 1
			}
			return -1
		}
		x, _ := pyFloat(orZero(a["scene_index"]))
		y, _ := pyFloat(orZero(b["scene_index"]))
		switch {
		case x < y:
			return -1
		case x > y:
			return 1
		}
		return 0
	})
	var group map[string]any
	var groupValue map[string]any
	if len(groups) > 0 {
		group = groups[0]
		groupValue, _ = group["group"].(map[string]any)
	}
	var stashIDs []string
	for _, item := range objects(scene["stash_ids"]) {
		if truthy(item["stash_id"]) {
			if value := pyStrip(pyStr(item["stash_id"])); value != "" {
				stashIDs = append(stashIDs, value)
			}
		}
	}
	stashIDs = sortedNames(stashIDs)
	organized := "Unorganized"
	if truthy(scene["organized"]) {
		organized = "Organized"
	}
	rating := scene["rating100"]
	return map[string]string{
		"title":                  cleanText(scene["title"]),
		"scene_id":               cleanText(scene["id"]),
		"stash_id":               firstOr(stashIDs),
		"date":                   date,
		"year":                   year,
		"month":                  month,
		"day":                    day,
		"rating":                 cleanText(rating),
		"grade":                  grade(rating),
		"rating_bucket":          ratingBucket(rating),
		"organized":              organized,
		"performers":             joinOr(performers, separator),
		"first_performer":        firstOr(performers),
		"female_performers":      joinOr(females, separator),
		"females_performers":     joinOr(females, separator),
		"male_performers":        joinOr(males, separator),
		"first_female_performer": firstOr(females),
		"first_male_performer":   firstOr(males),
		"performer_count":        strconv.Itoa(len(performers)),
		"studio":                 cleanText(studio["name"]),
		"parent_studio":          cleanText(parentName),
		"tags":                   joinOr(tags, separator),
		"first_tag":              firstOr(tags),
		"group":                  cleanText(groupValue["name"]),
		"group_position":         cleanText(group["scene_index"]),
	}
}

func orZero(value any) any {
	if !truthy(value) {
		return json.Number("0")
	}
	return value
}

// baseName is Python's Path(path).name.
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

// suffix is Python's PurePath.suffix: the last dot and what follows, unless the dot leads or ends the name.
func suffix(name string) string {
	if i := strings.LastIndex(name, "."); i > 0 && i < len(name)-1 {
		return name[i:]
	}
	return ""
}

// sceneVariables adds a file's own variables to the scene's.
func sceneVariables(scene, file map[string]any, sourceRoot, separator string, values map[string]string) map[string]string {
	basename := pyStr(orEmpty(file["basename"]))
	if !truthy(file["basename"]) {
		basename = baseName(pyStr(orEmpty(file["path"])))
	}
	extension := suffix(basename)
	original := strings.TrimSuffix(basename, extension)
	duration := unknownValue
	if seconds, ok := pyFloat(file["duration"]); ok && !math.IsNaN(seconds) && !math.IsInf(seconds, 0) {
		duration = strconv.FormatFloat(max(0, math.RoundToEven(seconds/60)), 'f', 0, 64)
	}
	if values == nil {
		values = sceneTemplateVariables(scene, separator)
	}
	result := make(map[string]string, len(values)+8)
	for key, value := range values {
		result[key] = value
	}
	ext := strings.TrimLeft(extension, ".")
	if ext == "" {
		ext = unknownValue
	}
	result["resolution"] = resolution(file["height"])
	result["height"] = cleanText(file["height"])
	result["video_codec"] = cleanText(file["video_codec"])
	result["duration"] = duration
	result["duration_bucket"] = durationBucket(file["duration"])
	result["source"] = cleanText(baseName(sourceRoot))
	result["original_name"] = cleanText(original)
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
	return rendered, sortedKeys(missing), sortedKeys(invalid)
}

func sortedKeys(set map[string]bool) []string {
	keys := make([]string, 0, len(set))
	for key := range set {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	return keys
}

func cleanRenameSeparators(value string) string {
	value = emptyBrackets.ReplaceAllString(value, "")
	for i, separator := range []string{"-", "–", "—", "|", ",", ";", "·", "_", "."} {
		value = renameSeparators[i].ReplaceAllStringFunc(value, func(match string) string {
			if separator == "_" || separator == "." {
				return separator
			}
			if strings.IndexFunc(match, isPySpace) >= 0 {
				return " " + separator + " "
			}
			return separator
		})
	}
	value = edgeMarks.ReplaceAllString(value, "")
	return pyStrip(spaces.ReplaceAllString(value, " "))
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
	value = trimDotsSpaces(pyStrip(spaces.ReplaceAllString(value, " ")))
	if value == "" || value == "." || value == ".." {
		return unknownValue
	}
	if value = trimDotsSpaces(runes(value, 240)); value == "" {
		return unknownValue
	}
	return value
}

func sanitizeFilename(rendered, extension string, maxLength int64) (string, string) {
	stem := sanitizeSegment(rendered)
	if extension != "" && !strings.HasPrefix(extension, ".") {
		extension = "." + extension
	}
	available := maxLength - int64(len([]rune(extension)))
	if available < 1 {
		return "", "The maximum filename length is too short for the file extension."
	}
	if stem = trimDotsSpaces(runes(stem, int(available))); stem == "" {
		return "", "The rendered filename is empty after sanitization."
	}
	if reservedNames[strings.ToUpper(stem)] {
		return "", stem + " is a reserved filename."
	}
	return stem + extension, ""
}

// normalizePath is the Python backend's normcase(realpath(abspath(normpath(path)))):
// links in the part that exists are resolved, and Windows compares without case.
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

// normalizer memoizes normalizePath for one plan, as the Python backend's lru_cache did.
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
	err              string
}

func renderFolder(root string, levels []any, variables map[string]string) rendering {
	destination := filepath.Clean(root)
	result := rendering{}
	for _, level := range levels {
		rendered, missing, invalid := renderTemplate(level.(string), variables, unknownValue)
		result.missing = append(result.missing, missing...)
		result.invalid = append(result.invalid, invalid...)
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

func renderFilename(basename, pattern string, variables map[string]string, maxLength int64) rendering {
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
		result.warnings = append(result.warnings, "Kept the original filename because all filename variables are missing.")
		return result
	}
	result.missing = missing
	result.value, result.err = sanitizeFilename(rendered, suffix(basename), maxLength)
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
