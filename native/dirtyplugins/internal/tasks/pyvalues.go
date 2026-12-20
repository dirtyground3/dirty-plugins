package tasks

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// Loose conversions of decoded JSON values. Only encoding settings still use
// them; they go when the encoding port reads typed input.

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

// pyStr formats a decoded JSON value as text.
func pyStr(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return pythonString(value)
}

// get returns m[key], or fallback only when the key is absent.
func get(m map[string]any, key string, fallback any) any {
	if value, found := m[key]; found {
		return value
	}
	return fallback
}

func isBool(value any) bool { _, ok := value.(bool); return ok }

// truthy is Python's truth test for a decoded JSON value.
func truthy(value any) bool {
	switch v := value.(type) {
	case nil:
		return false
	case bool:
		return v
	case string:
		return v != ""
	case json.Number:
		f, _ := v.Float64()
		return f != 0
	case []any:
		return len(v) > 0
	case map[string]any:
		return len(v) > 0
	}
	return true
}

// pythonString formats a decoded JSON scalar as text, numbers by their literal.
func pythonString(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case json.Number:
		return v.String()
	case nil:
		return "None"
	case bool:
		if v {
			return "True"
		}
		return "False"
	}
	return fmt.Sprint(value)
}
