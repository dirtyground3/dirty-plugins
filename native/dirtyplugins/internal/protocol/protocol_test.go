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
		"{}{}":   "Invalid plugin input: ",
		"{} x":   "Invalid plugin input: ",
	} {
		_, err := ReadRequest(strings.NewReader(input))
		if err == nil || !strings.HasPrefix(err.Error(), message) {
			t.Errorf("ReadRequest(%q) = %v, want %q", input, err, message)
		}
	}
}

func TestDecodeReadsArgumentsIntoTheirTypes(t *testing.T) {
	read := func(args string) (Request, error) { return ReadRequest(strings.NewReader(`{"args":` + args + `}`)) }
	type arguments struct {
		Name     string         `json:"name"`
		Revision *int64         `json:"revision"`
		Settings map[string]any `json:"settings"`
	}
	var got arguments
	request, err := read(`{"mode":"probe","backendVersion":2,"revision":9007199254740993,"settings":{"big":9007199254740993,"rate":1.0}}`)
	if err == nil {
		err = request.Decode(&got)
	}
	if err != nil || request.Mode != "probe" || *request.BackendVersion != 2 || *got.Revision != 9007199254740993 ||
		got.Settings["big"] != json.Number("9007199254740993") || got.Settings["rate"] != json.Number("1.0") {
		t.Fatalf("unexpected request %+v %+v: %v", request, got, err)
	}
	for _, args := range []string{`null`, `{}`, `{"mode":null,"name":null,"revision":null}`} {
		got = arguments{}
		if request, err := read(args); err != nil || request.Mode != "" || request.Decode(&got) != nil || got.Revision != nil {
			t.Errorf("args %s: %+v %v", args, request, err)
		}
	}
	for args, want := range map[string]string{
		`["x"]`:                 "Plugin arguments must be an object",
		`"bad"`:                 "Plugin arguments must be an object",
		`{"mode":7}`:            "Invalid plugin arguments: mode has the wrong type",
		`{"name":7}`:            "Invalid plugin arguments: name has the wrong type",
		`{"revision":"1"}`:      "Invalid plugin arguments: revision has the wrong type",
		`{"revision":1.5}`:      "Invalid plugin arguments: revision has the wrong type",
		`{"settings":[]}`:       "Invalid plugin arguments: settings has the wrong type",
		`{"backendVersion":""}`: "Invalid plugin arguments: backendVersion has the wrong type",
	} {
		request, err := read(args)
		if err == nil {
			err = request.Decode(&got)
		}
		if err == nil || err.Error() != want {
			t.Errorf("args %s: %v, want %q", args, err, want)
		}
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
	// An empty message is still one line.
	for message, want := range map[string]string{"": "\x01i\x02\n", "a\n": "\x01i\x02a\n", "a\rb\n\n": "\x01i\x02a\n\x01i\x02b\n\x01i\x02\n"} {
		buffer.Reset()
		if Log(&buffer, 'i', message); buffer.String() != want {
			t.Errorf("Log(%q) = %q, want %q", message, buffer.String(), want)
		}
	}
}

// Stored hashes cover these bytes.
func TestJSONKeepsHashedBytes(t *testing.T) {
	value := []any{"a\x7f\u00e9<&>\b\U0001F600\ufffd", map[string]any{"b": json.Number("1.0"), "a": nil}, "\u2028\u2029\\u2028"}
	for ascii, want := range map[bool]string{
		true:  `["a\u007f\u00e9<&>\b\ud83d\ude00\ufffd",{"a":null,"b":1.0},"\u2028\u2029\\u2028"]`,
		false: "[\"a\x7f\u00e9<&>\\b\U0001F600\ufffd\",{\"a\":null,\"b\":1.0},\"\u2028\u2029\\\\u2028\"]",
	} {
		if got, err := JSON(value, ascii); err != nil || string(got) != want {
			t.Errorf("JSON(ascii %v) = %s, %v; want %s", ascii, got, err, want)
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
