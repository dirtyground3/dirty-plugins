package protocol

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestReadRequestRejectsMalformedInput(t *testing.T) {
	for input, message := range map[string]string{
		"":       "Stash did not provide plugin input",
		"  \n":   "Stash did not provide plugin input",
		"{":      "Invalid plugin input",
		"[1, 2]": "Plugin input must be a JSON object",
		"{}{}":   "Invalid plugin input: extra data",
		"{} x":   "Invalid plugin input: extra data",
	} {
		_, err := ReadRequest(strings.NewReader(input))
		if err == nil || !strings.HasPrefix(err.Error(), message) {
			t.Errorf("ReadRequest(%q) = %v, want %q", input, err, message)
		}
	}
}

func TestReadRequestKeepsLargeIntegers(t *testing.T) {
	request, err := ReadRequest(strings.NewReader(`{"args":{"mode":"probe","revision":9007199254740993}}`))
	if err != nil {
		t.Fatal(err)
	}
	if request.Mode("x") != "probe" || request.Args["revision"].(json.Number).String() != "9007199254740993" {
		t.Fatalf("unexpected request %#v", request.Args)
	}
	if (Request{}).Mode("getAllSettings") != "getAllSettings" {
		t.Fatal("missing mode must fall back")
	}
}

func TestOutputIsAnASCIIStringEnvelope(t *testing.T) {
	var buffer bytes.Buffer
	if err := WriteOutput(&buffer, map[string]any{"name": "Zoë 🎬 <&>"}); err != nil {
		t.Fatal(err)
	}
	for _, b := range buffer.Bytes() {
		if b >= 0x80 {
			t.Fatalf("non-ASCII byte in %q", buffer.String())
		}
	}
	var envelope map[string]string
	if err := json.Unmarshal(buffer.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	var output map[string]string
	if err := json.Unmarshal([]byte(envelope["output"]), &output); err != nil {
		t.Fatal(err)
	}
	if output["name"] != "Zoë 🎬 <&>" {
		t.Fatalf("round trip gave %q", output["name"])
	}
}

func TestLogPrefixesEveryLine(t *testing.T) {
	var buffer bytes.Buffer
	Log(&buffer, 'e', "one\r\ntwo")
	if buffer.String() != "\x01e\x02one\n\x01e\x02two\n" {
		t.Fatalf("got %q", buffer.String())
	}
	// Python's str.splitlines() or [""].
	for message, want := range map[string]string{"": "\x01i\x02\n", "a\n": "\x01i\x02a\n", "a\rb\n\n": "\x01i\x02a\n\x01i\x02b\n\x01i\x02\n"} {
		buffer.Reset()
		if Log(&buffer, 'i', message); buffer.String() != want {
			t.Errorf("Log(%q) = %q, want %q", message, buffer.String(), want)
		}
	}
}

// Hashes of PythonJSON match hashes of Python's json.dumps(value, separators=(",", ":")).
func TestPythonJSONEscapesLikePython(t *testing.T) {
	got, err := PythonJSON([]any{"a\x7f\u00e9<&>\b\U0001F600", map[string]any{"b": 1, "a": nil}})
	want := `["a\u007f\u00e9<&>\b\ud83d\ude00",{"a":null,"b":1}]`
	if err != nil || string(got) != want {
		t.Fatalf("PythonJSON = %s, %v; want %s", got, err, want)
	}
}

func TestDumpsReplacementCharacter(t *testing.T) {
	for ascii, want := range map[bool]string{true: "\"\\ufffd\"", false: "\"\ufffd\""} {
		got, err := Dumps("\ufffd", ascii, false)
		if err != nil || string(got) != want {
			t.Fatalf("ASCII %v: got %s (%v), want %s", ascii, got, err, want)
		}
	}
}

func TestReadRequestToleratesAMalformedConnection(t *testing.T) {
	for input, port := range map[string]string{
		`{"server_connection":{"Scheme":"http","Port":9999,"PluginDir":"p"}}`: "9999",
		`{"server_connection":{"Port":"bad"}}`:                                "",
		`{"server_connection":null}`:                                          "",
		`{"server_connection":"x"}`:                                           "",
		`{}`:                                                                  "",
	} {
		request, err := ReadRequest(strings.NewReader(input))
		if err != nil || request.ServerConnection == nil || request.ServerConnection.Port.String() != port {
			t.Errorf("ReadRequest(%s) = %+v, %v", input, request.ServerConnection, err)
		}
	}
	request, err := ReadRequest(strings.NewReader(`{"server_connection":{"PluginDir":"/plugins/x","Port":"bad"}}`))
	if err != nil || request.ServerConnection.PluginDir != "/plugins/x" {
		t.Fatalf("a malformed port must keep PluginDir: %+v, %v", request.ServerConnection, err)
	}
}
