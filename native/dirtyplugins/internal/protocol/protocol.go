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
	"unicode/utf16"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// Request is the part of Stash's raw input the hub reads.
type Request struct {
	ServerConnection *stash.Connection `json:"server_connection"`
	Args             json.RawMessage   `json:"args"`
	Mode             string            `json:"-"`
	BackendVersion   *int              `json:"-"`
}

// Hook is the context Stash adds to a hook's arguments.
type Hook struct {
	ID          int64    `json:"id"`
	Type        string   `json:"type"`
	Input       any      `json:"input"` // an object, a list for a bulk edit, or nil when Stash made the change
	InputFields []string `json:"inputFields"`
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
	var envelope struct {
		ServerConnection json.RawMessage `json:"server_connection"`
		Args             json.RawMessage `json:"args"`
	}
	var wrongType *json.UnmarshalTypeError
	if err := json.Unmarshal(raw, &envelope); errors.As(err, &wrongType) {
		return Request{}, errors.New("Plugin input must be a JSON object")
	} else if err != nil {
		return Request{}, fmt.Errorf("Invalid plugin input: %w", err)
	}
	request := Request{ServerConnection: &stash.Connection{}, Args: envelope.Args}
	// A malformed connection fails only the calls that need Stash, with ErrEndpoint.
	// PluginDir still identifies the caller.
	if len(envelope.ServerConnection) > 0 && json.Unmarshal(envelope.ServerConnection, request.ServerConnection) != nil {
		var caller struct{ PluginDir string }
		json.Unmarshal(envelope.ServerConnection, &caller)
		request.ServerConnection = &stash.Connection{PluginDir: caller.PluginDir}
	}
	var common struct {
		Mode           string `json:"mode"`
		BackendVersion *int   `json:"backendVersion"`
	}
	err = request.Decode(&common)
	request.Mode, request.BackendVersion = common.Mode, common.BackendVersion
	return request, err
}

// Decode reads the arguments a backend uses into its own type. Numbers in
// untyped values keep the text the browser sent.
func (r Request) Decode(target any) error {
	if len(r.Args) == 0 {
		return nil
	}
	decoder := json.NewDecoder(bytes.NewReader(r.Args))
	decoder.UseNumber()
	err := decoder.Decode(target)
	var wrongType *json.UnmarshalTypeError
	if errors.As(err, &wrongType) {
		if wrongType.Field == "" {
			return errors.New("Plugin arguments must be an object")
		}
		return fmt.Errorf("Invalid plugin arguments: %s has the wrong type", wrongType.Field)
	}
	return err
}

// WriteOutput writes the success envelope. Like the Python hub, the result travels as a
// JSON string so Stash's Go maps cannot reorder its keys.
func WriteOutput(w io.Writer, output any) error {
	inner, err := JSON(output, true)
	if err != nil {
		return err
	}
	envelope, err := JSON(map[string]string{"output": string(inner)}, true)
	if err != nil {
		return err
	}
	_, err = w.Write(append(envelope, '\n'))
	return err
}

// WriteError writes the failure envelope.
func WriteError(w io.Writer, message string) error {
	envelope, err := JSON(map[string]string{"error": message}, true)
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

// JSON encodes value compactly with sorted map keys and unescaped <>&. Hashes of
// it name stored approvals, checks and encoding results, so its bytes must not change.
func JSON(value any, ascii bool) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	encoded := bytes.TrimRight(buffer.Bytes(), "\n")
	if !ascii {
		// encoding/json always escapes these two characters; the stored hashes do not.
		literal := strings.NewReplacer(`\\`, `\\`, `\u2028`, "\u2028", `\u2029`, "\u2029")
		return []byte(literal.Replace(string(encoded))), nil
	}
	var out []byte
	for _, r := range string(encoded) {
		if r < 0x7f {
			out = append(out, byte(r))
			continue
		}
		for _, unit := range utf16.Encode([]rune{r}) {
			out = fmt.Appendf(out, `\u%04x`, unit)
		}
	}
	return out, nil
}
