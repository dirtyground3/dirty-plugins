package protocol

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"
)

// Whatever Stash sends, reading it never crashes, and an answer reaches the browser unchanged as one ASCII line.
func FuzzRequestAndAnswer(f *testing.F) {
	f.Add([]byte(`{"server_connection":{"PluginDir":"C:\\plugins"},"args":{"mode":"getSettings","backendVersion":2}}`))
	f.Add([]byte(`{"server_connection":7,"args":{"mode":"x","text":"é 👩‍👩‍👧 \u2028 \u007f <&> \ud800"}}`))
	f.Add([]byte(`{"args":{"mode":"x","big":123456789012345678901234567890,"small":1E-400,"list":[null,true,""]}}`))
	f.Add([]byte(`{"args":[]}`))
	f.Add([]byte("  "))
	f.Fuzz(func(t *testing.T, input []byte) {
		request, err := ReadRequest(bytes.NewReader(input))
		if err != nil {
			return
		}
		var sent any
		if err := request.Decode(&sent); err != nil {
			t.Fatalf("arguments that were read once: %v", err)
		}
		var line bytes.Buffer
		if err := WriteOutput(&line, sent); err != nil {
			t.Fatal(err)
		}
		for i, b := range line.Bytes() {
			if b > 0x7e || b < 0x20 && i != line.Len()-1 {
				t.Fatalf("byte %#x in the answer %q", b, line.String())
			}
		}
		var envelope struct{ Output string }
		if err := json.Unmarshal(line.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		var received any
		if err := (Request{Args: json.RawMessage(envelope.Output)}).Decode(&received); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(sent, received) {
			t.Errorf("sent %#v, received %#v", sent, received)
		}
	})
}
