package protocol

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
)

// KV is one key of an Ordered object.
type KV struct {
	Key   string
	Value any
}

// Ordered is a JSON object whose keys keep their order, like a Python dict.
type Ordered []KV

// Dumps encodes value like Python's json.dumps(value, separators=(",", ":")),
// with ensure_ascii and sort_keys as given, so hashes of it match the ones
// Python computed. Numbers decoded with UseNumber keep their literal.
func Dumps(value any, ascii, sortKeys bool) ([]byte, error) {
	var out bytes.Buffer
	err := dump(&out, value, ascii, sortKeys)
	return out.Bytes(), err
}

func dump(out *bytes.Buffer, value any, ascii, sortKeys bool) error {
	switch v := value.(type) {
	case nil:
		out.WriteString("null")
	case bool:
		out.WriteString(strconv.FormatBool(v))
	case string:
		dumpString(out, v, ascii)
	case json.Number:
		out.WriteString(v.String())
	case int:
		out.WriteString(strconv.Itoa(v))
	case int64:
		out.WriteString(strconv.FormatInt(v, 10))
	case uint64:
		out.WriteString(strconv.FormatUint(v, 10))
	case []any:
		return dumpList(out, len(v), func(i int) any { return v[i] }, ascii, sortKeys)
	case []string:
		return dumpList(out, len(v), func(i int) any { return v[i] }, ascii, sortKeys)
	case []int64:
		return dumpList(out, len(v), func(i int) any { return v[i] }, ascii, sortKeys)
	case map[string]any:
		object := make(Ordered, 0, len(v))
		for key, item := range v {
			object = append(object, KV{key, item})
		}
		slices.SortFunc(object, func(a, b KV) int { return compareStrings(a.Key, b.Key) })
		return dumpObject(out, object, ascii, sortKeys)
	case Ordered:
		object := v
		if sortKeys {
			object = slices.Clone(v)
			slices.SortStableFunc(object, func(a, b KV) int { return compareStrings(a.Key, b.Key) })
		}
		return dumpObject(out, object, ascii, sortKeys)
	default:
		return fmt.Errorf("Dumps cannot encode %T", value)
	}
	return nil
}

func compareStrings(a, b string) int {
	// UTF-8 byte order is code point order, which is how Python sorts str keys.
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

func dumpList(out *bytes.Buffer, n int, item func(int) any, ascii, sortKeys bool) error {
	out.WriteByte('[')
	for i := range n {
		if i > 0 {
			out.WriteByte(',')
		}
		if err := dump(out, item(i), ascii, sortKeys); err != nil {
			return err
		}
	}
	out.WriteByte(']')
	return nil
}

func dumpObject(out *bytes.Buffer, object Ordered, ascii, sortKeys bool) error {
	out.WriteByte('{')
	for i, kv := range object {
		if i > 0 {
			out.WriteByte(',')
		}
		dumpString(out, kv.Key, ascii)
		out.WriteByte(':')
		if err := dump(out, kv.Value, ascii, sortKeys); err != nil {
			return err
		}
	}
	out.WriteByte('}')
	return nil
}

// dumpString escapes like Python: quote, backslash and the short control escapes,
// other control characters as \u00XX, and with ascii everything from U+007F.
func dumpString(out *bytes.Buffer, text string, ascii bool) {
	out.WriteByte('"')
	for _, r := range text {
		switch r {
		case '"':
			out.WriteString(`\"`)
		case '\\':
			out.WriteString(`\\`)
		case '\n':
			out.WriteString(`\n`)
		case '\r':
			out.WriteString(`\r`)
		case '\t':
			out.WriteString(`\t`)
		case '\b':
			out.WriteString(`\b`)
		case '\f':
			out.WriteString(`\f`)
		default:
			switch {
			case r < 0x20:
				fmt.Fprintf(out, `\u%04x`, r)
			case !ascii || r < 0x7f:
				out.WriteRune(r)
			case r > 0xFFFF:
				r -= 0x10000
				fmt.Fprintf(out, `\u%04x\u%04x`, 0xD800+(r>>10), 0xDC00+(r&0x3FF))
			default:
				fmt.Fprintf(out, `\u%04x`, r)
			}
		}
	}
	out.WriteByte('"')
}
