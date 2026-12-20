package tasks

import (
	"encoding/json"
	"strconv"
	"strings"
)

// Loose conversions of decoded JSON values. Only encoding settings and the
// source updates still use them; they go when those read typed input.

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
