package extractor

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type record map[string]string

type operation struct {
	kind, id, source, destination, action string
	start, end                            float64
	size                                  int64
}

type extractionPlan struct {
	operations       []operation
	names, originals map[string]bool
	originalFiles    []os.FileInfo
}

func pathKey(path string) string {
	absolute, err := filepath.Abs(path)
	if err == nil {
		path = absolute
	}
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return path
}

// Canonicalize the parent so an alias to a source directory cannot overwrite an original.
func outputKey(path string) string {
	if parent, err := filepath.EvalSymlinks(filepath.Dir(path)); err == nil {
		path = filepath.Join(parent, filepath.Base(path))
	}
	return pathKey(path)
}

func cleanName(value string) string {
	value = strings.Map(func(r rune) rune {
		if r <= 31 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, strings.TrimSpace(value))
	return strings.Trim(strings.Join(strings.Fields(value), " "), " .")
}

func truncate(value string, length int) string {
	runes := []rune(value)
	return strings.TrimRightFunc(string(runes[:min(length, len(runes))]), func(r rune) bool { return r == ' ' || r == '.' })
}

func splitName(name string) (string, string) {
	if i := strings.LastIndexByte(name, '.'); i > 0 && i < len(name)-1 && strings.TrimLeft(name[:i], ".") != "" {
		return name[:i], name[i:]
	}
	return name, ""
}

func markerName(name, title, id string) string {
	stem, _ := splitName(name)
	label := fmt.Sprintf("%s - %s [marker-%s]", cmp.Or(strings.TrimSpace(stem), "scene"), cmp.Or(cleanName(title), "marker"), id)
	return truncate(label, 216) + ".mp4"
}

func (p extractionPlan) destination(op operation, requested, policy string) (string, string) {
	occupied := func(path string) bool {
		_, err := os.Lstat(path)
		return err == nil || p.names[outputKey(path)]
	}
	if (op.kind != "marker" || policy == "overwrite") && sameFile(op.source, requested) {
		return requested, "same-file"
	}
	if !occupied(requested) {
		if op.kind == "marker" {
			return requested, "extract"
		}
		return requested, "copy"
	}
	switch policy {
	case "skip":
		return requested, "skip"
	case "overwrite":
		if p.protectsSource(op.source, requested) {
			return requested, "same-file"
		}
		return requested, "overwrite"
	}
	stem, extension := splitName(filepath.Base(requested))
	for n := 2; ; n++ {
		candidate := filepath.Join(filepath.Dir(requested), fmt.Sprintf("%s (%d)%s", stem, n, extension))
		if !occupied(candidate) {
			return candidate, "rename"
		}
	}
}

func sameFile(a, b string) bool {
	info, err := os.Stat(a)
	if err != nil {
		return false
	}
	other, err := os.Stat(b)
	return err == nil && os.SameFile(info, other)
}

func (p extractionPlan) protectsSource(source, destination string) bool {
	if p.originals[outputKey(destination)] || sameFile(source, destination) {
		return true
	}
	// A mapped drive, bind mount or case-insensitive volume can expose the
	// same source through paths that symlink resolution still treats separately.
	info, err := os.Stat(destination)
	if err != nil {
		return false
	}
	for _, original := range p.originalFiles {
		if os.SameFile(info, original) {
			return true
		}
	}
	return false
}

func makePlan(ctx context.Context, items []item, opt options, result *extractionResult) (extractionPlan, error) {
	plan := extractionPlan{names: map[string]bool{}, originals: map[string]bool{}}
	seen := map[string]bool{}
	if opt.policy == "overwrite" {
		for _, item := range items {
			if err := ctx.Err(); err != nil {
				return plan, err
			}
			for _, file := range item.files {
				if file.Path == "" {
					continue
				}
				plan.originals[outputKey(file.Path)] = true
				if resolved, err := filepath.EvalSymlinks(file.Path); err == nil {
					plan.originals[pathKey(resolved)] = true
				}
				if info, err := os.Stat(file.Path); err == nil && info.Mode().IsRegular() {
					plan.originalFiles = append(plan.originalFiles, info)
				}
			}
		}
	}
	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return plan, err
		}
		folder := opt.root
		if opt.folders {
			title := truncate(cleanName(item.title), 120)
			if title != "" && !filepath.IsLocal(title) {
				title = "" // Windows keeps names such as NUL for devices
			}
			folder = filepath.Join(folder, cmp.Or(title, item.folderKind+"-"+item.folderID))
		}
		missing := func(reason string) {
			result.Missing = append(result.Missing, record{item.kind + "_id": item.id, "reason": reason})
		}
		if len(item.files) == 0 {
			missing(item.kind + " has no files")
			continue
		}
		files := item.files
		base := operation{kind: item.kind, id: item.id}
		if clip := item.clip; clip != nil {
			if clip.Seconds == nil {
				missing("marker start time is not a number (None)")
				continue
			}
			files = files[:1]
			base.start = *clip.Seconds
			if clip.End != nil {
				base.end = *clip.End
			} else {
				base.end = base.start + opt.defaultSeconds
				if files[0].Duration > 0 {
					base.end = min(base.end, files[0].Duration)
				}
			}
			if base.start < 0 || base.end <= base.start {
				missing("marker end time is not after its start time")
				continue
			}
		}
		for _, file := range files {
			op := base
			op.source = filepath.Clean(file.Path)
			entry := record{"source": op.source}
			if item.clip != nil {
				entry["marker_id"] = item.id
			}
			if item.clip == nil {
				key := pathKey(op.source)
				if seen[key] {
					entry["reason"] = "duplicate selection"
					result.Skipped = append(result.Skipped, entry)
					continue
				}
				seen[key] = true
			}
			info, err := os.Stat(op.source)
			if err != nil || !info.Mode().IsRegular() {
				entry["reason"] = "source file not found"
				result.Missing = append(result.Missing, entry)
				continue
			}
			name := filepath.Base(cmp.Or(file.Basename, op.source))
			if item.clip != nil {
				name = markerName(name, item.clip.Title, item.clip.ID)
			} else {
				op.size = info.Size()
			}
			op.destination, op.action = plan.destination(op, filepath.Join(folder, name), opt.policy)
			if op.action == "skip" || op.action == "same-file" {
				entry["reason"] = op.action
				result.Skipped = append(result.Skipped, entry)
				continue
			}
			plan.names[outputKey(op.destination)] = true
			if opt.dry {
				op.action = "dry-run"
			}
			plan.operations = append(plan.operations, op)
		}
	}
	return plan, nil
}
