// Package protocol implements Stash's raw plugin interface as the Python hub does:
// one JSON request on stdin, one ASCII JSON envelope on stdout and log lines on stderr.
package protocol

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// Request is the part of Stash's raw input the hub reads.
type Request struct {
	ServerConnection *stash.Connection `json:"server_connection"`
	Args             map[string]any    `json:"args"`
}

// ReadRequest decodes the single JSON object Stash writes to stdin.
func ReadRequest(r io.Reader) (Request, error) {
	raw, err := io.ReadAll(r)
	if err != nil {
		return Request{}, fmt.Errorf("Could not read plugin input: %w", err)
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return Request{}, errors.New("Stash did not provide plugin input")
	}
	var value any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return Request{}, fmt.Errorf("Invalid plugin input: %w", err)
	}
	if _, err := decoder.Token(); err != io.EOF {
		return Request{}, errors.New("Invalid plugin input: extra data after the JSON object")
	}
	object, ok := value.(map[string]any)
	if !ok {
		return Request{}, errors.New("Plugin input must be a JSON object")
	}
	request := Request{ServerConnection: &stash.Connection{}}
	var envelope struct {
		ServerConnection json.RawMessage `json:"server_connection"`
	}
	// A malformed connection fails only the calls that need Stash, with ErrEndpoint.
	// PluginDir still identifies the caller.
	if json.Unmarshal(raw, &envelope) == nil && json.Unmarshal(envelope.ServerConnection, request.ServerConnection) != nil {
		var caller struct{ PluginDir string }
		json.Unmarshal(envelope.ServerConnection, &caller)
		request.ServerConnection = &stash.Connection{PluginDir: caller.PluginDir}
	}
	request.Args, _ = object["args"].(map[string]any)
	if request.Args == nil && !empty(object["args"]) {
		return Request{}, errors.New("Plugin arguments must be an object")
	}
	return request, nil
}

// Mode returns the requested mode, or fallback when the request names none.
func (r Request) Mode(fallback string) string {
	if empty(r.Args["mode"]) {
		return fallback
	}
	return Text(r.Args["mode"])
}

// Text matches Python's str(value or "") for the scalars a request carries.
func Text(value any) string {
	if empty(value) {
		return ""
	}
	if value == true {
		return "True"
	}
	return fmt.Sprint(value)
}

// Python's payload.get("args") or {} and args.get("mode") or default.
func empty(value any) bool {
	switch v := value.(type) {
	case nil:
		return true
	case bool:
		return !v
	case string:
		return v == ""
	case []any:
		return len(v) == 0
	case map[string]any:
		return len(v) == 0
	case json.Number:
		number, _ := v.Float64()
		return number == 0
	}
	return false
}

// WriteOutput writes the success envelope. Like the Python hub, the result travels as a
// JSON string so Stash's Go maps cannot reorder its keys.
func WriteOutput(w io.Writer, output any) error {
	inner, err := asciiJSON(output)
	if err != nil {
		return err
	}
	envelope, err := asciiJSON(map[string]string{"output": string(inner)})
	if err != nil {
		return err
	}
	_, err = w.Write(append(envelope, '\n'))
	return err
}

// WriteError writes the failure envelope.
func WriteError(w io.Writer, message string) error {
	envelope, err := asciiJSON(map[string]string{"error": message})
	if err != nil {
		return err
	}
	_, err = w.Write(append(envelope, '\n'))
	return err
}

// PublicMessage keeps private backend failures in the logs and out of the envelope.
func PublicMessage(err error) string {
	var private interface{ PublicMessage() string }
	if errors.As(err, &private) {
		return private.PublicMessage()
	}
	return err.Error()
}

// Log writes one Stash log line per message line: "\x01<level>\x02<text>" on stderr.
// Lines split like Python's str.splitlines() or [""] for \n, \r\n and \r.
func Log(w io.Writer, level byte, message string) {
	message = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(message)
	for _, line := range strings.Split(strings.TrimSuffix(message, "\n"), "\n") {
		fmt.Fprintf(w, "\x01%c\x02%s\n", level, line)
	}
}

// PythonJSON encodes value like Python's json.dumps with compact separators: ASCII only,
// with map keys sorted, so hashes of it match the ones Python stored.
func PythonJSON(value any) ([]byte, error) { return asciiJSON(value) }

// asciiJSON encodes value as JSON that contains only ASCII, matching Python's json.dumps.
func asciiJSON(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	encoded := bytes.TrimRight(buffer.Bytes(), "\n")
	var out bytes.Buffer
	out.Grow(len(encoded))
	for len(encoded) > 0 {
		r, size := utf8.DecodeRune(encoded)
		encoded = encoded[size:]
		switch {
		case r < 0x7f:
			out.WriteRune(r)
		case r > 0xFFFF:
			r -= 0x10000
			fmt.Fprintf(&out, `\u%04x\u%04x`, 0xD800+(r>>10), 0xDC00+(r&0x3FF))
		default:
			fmt.Fprintf(&out, `\u%04x`, r)
		}
	}
	return out.Bytes(), nil
}
