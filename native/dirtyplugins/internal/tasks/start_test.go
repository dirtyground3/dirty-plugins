package tasks

import (
	"fmt"
	"net/http"
	"testing"
)

func TestCheckStart(t *testing.T) {
	const enabled = `[{"id":"dirtyPlugins","enabled":true},{"id":"dirtyTasks","enabled":true}]`
	const busy = `[{"id":"9","status":"RUNNING","subTasks":["Updating dirtyPlugins"]}]`
	for _, tc := range []struct {
		name, plugins, queue, step string
		want                       error
	}{
		{"clear", enabled, "[]", "", nil},
		{"unrelated", enabled, `[{"status":"RUNNING","subTasks":["Updating dirtyStats"]}]`, "", nil},
		{"busy", enabled, busy, "Updating dirtyPlugins", nil},
		{"mid-replacement", "[]", busy, "Updating dirtyPlugins", nil},
		{"failed update", `[{"id":"dirtyTasks","enabled":true}]`, "[]", "", ErrUnavailable},
		{"disabled", `[{"id":"dirtyTasks","enabled":false},{"id":"dirtyPlugins","enabled":true}]`, "[]", "", ErrUnavailable},
		{"idle", enabled, "null", "", nil},
		{"invalid queue", enabled, "false", "", ErrNetwork},
	} {
		t.Run(tc.name, func(t *testing.T) {
			info := endpoint(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.Header.Get("ApiKey") != "test-key" {
					t.Error("expected authenticated query")
				}
				fmt.Fprintf(w, `{"data":{"plugins":%s,"jobQueue":%s}}`, tc.plugins, tc.queue)
			})
			job, err := CheckStart(t.Context(), info)
			if err != tc.want || job.HubStep() != tc.step {
				t.Fatalf("job=%+v err=%v", job, err)
			}
		})
	}
}
