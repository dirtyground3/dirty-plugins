package hub

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const session = `{"settings": {"rows": 2,  "columns": 3}, "session": {"seed": 4294967295}}`

type values = map[string]any

// savedGrids sends DirtyMultiscreen's requests to a hub with a database of its own.
type savedGrids struct {
	*testing.T
	root string
}

func newSavedGrids(t *testing.T) savedGrids {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	return savedGrids{t, t.TempDir()}
}

func (g savedGrids) try(mode string, args values, target any) error {
	g.Helper()
	raw, err := json.Marshal(args)
	if err != nil {
		g.Fatal(err)
	}
	request, err := protocol.ReadRequest(strings.NewReader(`{"args":` + string(raw) + `}`))
	if err != nil {
		g.Fatal(err)
	}
	output, err := Run(mode, request, g.root)
	if err != nil {
		return err
	}
	if raw, err = json.Marshal(output); err == nil && target != nil {
		err = json.Unmarshal(raw, target)
	}
	return err
}

func (g savedGrids) must(mode string, args values, target any) {
	g.Helper()
	if err := g.try(mode, args, target); err != nil {
		g.Fatalf("%s %v: %v", mode, args, err)
	}
}

func (g savedGrids) refuse(mode string, args values, message string) {
	g.Helper()
	if err := g.try(mode, args, nil); err == nil || !strings.Contains(err.Error(), message) {
		g.Errorf("%s %.60v: %v, want %q", mode, args, err, message)
	}
}

// save writes a grid, with changes to an ordinary request.
func (g savedGrids) save(name string, changes values) (grid savedGrid) {
	g.Helper()
	g.must("gridSave", request(name, changes), &grid)
	return grid
}

func request(name string, changes values) values {
	args := values{"name": name, "rows": 2, "columns": 3, "data": session}
	for key, value := range changes {
		args[key] = value
	}
	return args
}

// autosave keeps the grid that is playing among the recent ones.
func (g savedGrids) autosave(name string, id any, keep int) *savedGrid {
	g.Helper()
	var answer struct{ Grid *savedGrid }
	g.must("gridRecent", request(name, values{"id": id, "keep": keep}), &answer)
	return answer.Grid
}

func (g savedGrids) list() []savedGrid {
	g.Helper()
	var answer struct{ Grids []savedGrid }
	g.must("gridList", nil, &answer)
	return answer.Grids
}

// names lists the saved grids, with a star for the recent ones.
func (g savedGrids) names() string {
	g.Helper()
	var names []string
	for _, grid := range g.list() {
		if grid.Recent {
			grid.Name += "*"
		}
		names = append(names, grid.Name)
	}
	return strings.Join(names, ", ")
}

func (g savedGrids) wantNames(want string) {
	g.Helper()
	if got := g.names(); got != want {
		g.Errorf("grids = %s, want %s", got, want)
	}
}

func (g savedGrids) insert(statement string, rows ...[]any) {
	g.Helper()
	if _, err := storage.WithDatabase(g.root, func(conn *sql.Conn, _ string) (any, error) {
		return nil, storage.Write(conn, func() error {
			for _, row := range rows {
				if _, err := conn.ExecContext(context.Background(), statement, row...); err != nil {
					return err
				}
			}
			return nil
		})
	}); err != nil {
		g.Fatal(err)
	}
}

const insertGrid = "INSERT INTO dirty_multiscreen_grids(name,grid_rows,grid_columns,data,updated_at,recent) VALUES(?,1,1,'{}',?,?)"

func (g savedGrids) fill(count int) {
	g.Helper()
	rows := make([][]any, count)
	for i := range rows {
		rows[i] = []any{fmt.Sprint("Filler ", i), 1, 0}
	}
	g.insert(insertGrid, rows...)
}

func TestSavedGridsComeBackAsTheyWere(t *testing.T) {
	g := newSavedGrids(t)
	g.wantNames("")
	evening := g.save("  Evening\u0085 \u00a0mix ", nil)
	if evening.Name != "Evening mix" || evening.Rows != 2 || evening.Columns != 3 || evening.Recent {
		t.Errorf("saved %+v", evening)
	}
	late := g.save("afternoon", nil)
	g.wantNames("afternoon, Evening mix")
	var listed struct{ Grids []values }
	g.must("gridList", nil, &listed)
	if _, ok := listed.Grids[0]["data"]; ok {
		t.Error("the list carries every session")
	}
	var full savedGridData
	if g.must("gridGet", values{"id": evening.ID}, &full); full.Data != session {
		t.Errorf("the session came back as %s", full.Data)
	}
	if again := g.save("Evening mix", values{"id": evening.ID, "columns": 1, "data": "{}"}); again.ID != evening.ID || again.Columns != 1 {
		t.Errorf("replaced %+v", again)
	}
	if g.must("gridGet", values{"id": evening.ID}, &full); full.Data != "{}" {
		t.Errorf("the replaced session came back as %s", full.Data)
	}
	var renamed savedGrid
	g.must("gridRename", values{"id": late.ID, "name": "Late"}, &renamed)
	if renamed.Name != "Late" || renamed.UpdatedAt != late.UpdatedAt {
		t.Errorf("renamed %+v from %+v", renamed, late)
	}
	for _, want := range []bool{true, false} {
		var answer struct{ Deleted bool }
		if g.must("gridDelete", values{"id": late.ID}, &answer); answer.Deleted != want {
			t.Errorf("deleted = %v, want %v", answer.Deleted, want)
		}
	}
	g.wantNames("Evening mix")
}

func TestRefusedGridsAndLayoutsChangeNothing(t *testing.T) {
	g := newSavedGrids(t)
	grid := g.save("Kept", nil)
	var layout savedLayout
	g.must("layoutSave", values{"name": "Kept", "screens": 4, "data": "{}"}, &layout)
	for _, c := range []struct {
		change  values
		message string
	}{
		{values{"name": "  "}, "Enter a name for the grid"},
		{values{"name": strings.Repeat("n", 81)}, "A grid name has at most 80 characters"},
		{values{"rows": 0}, "Grid rows must be between 1 and 6"},
		{values{"columns": 7}, "Grid columns must be between 1 and 6"},
		{values{"rows": 1.5}, "rows has the wrong type"},
		{values{"data": `{"x": NaN}`}, "Grid data is not valid JSON"},
		{values{"data": "[]"}, "Grid data must be a JSON object"},
		{values{"data": `{"pad":"` + strings.Repeat("x", maxGridBytes) + `"}`}, "This grid is too large to save"},
		{values{"id": 999}, "This saved grid no longer exists"},
	} {
		g.refuse("gridSave", request("Other", c.change), c.message)
	}
	g.refuse("gridGet", values{"id": 999}, "This saved grid no longer exists")
	g.refuse("gridRename", values{"id": grid.ID, "name": ""}, "Enter a name for the grid")
	for _, c := range []struct {
		change  values
		message string
	}{
		{values{"name": " "}, "Enter a name for the layout"},
		{values{"screens": 0}, "A layout has between 1 and 36 screens"},
		{values{"screens": 37}, "A layout has between 1 and 36 screens"},
		{values{"data": "[]"}, "Layout data must be a JSON object"},
		{values{"data": `{"pad":"` + strings.Repeat("x", maxLayoutBytes) + `"}`}, "This layout is too large to save"},
		{values{"id": 999}, "This saved layout no longer exists"},
	} {
		args := values{"name": "Other", "screens": 2, "data": "{}"}
		for key, value := range c.change {
			args[key] = value
		}
		g.refuse("layoutSave", args, c.message)
	}
	g.refuse("layoutRename", values{"id": layout.ID, "name": ""}, "Enter a name for the layout")
	var layouts struct{ Layouts []savedLayout }
	g.must("layoutList", nil, &layouts)
	if grids := g.list(); !reflect.DeepEqual(grids, []savedGrid{grid}) || !reflect.DeepEqual(layouts.Layouts, []savedLayout{layout}) {
		t.Errorf("left %+v and %+v", grids, layouts.Layouts)
	}
}

func TestRecentGridsMakeRoomForNewOnes(t *testing.T) {
	g := newSavedGrids(t)
	named := g.save("Named", nil)
	first := g.autosave("First", nil, 2)
	if again := g.autosave("First again", first.ID, 2); again.ID != first.ID {
		t.Errorf("an autosave added grid %d instead of updating %d", again.ID, first.ID)
	}
	g.autosave("Second", nil, 2)
	g.autosave("Third", nil, 2)
	g.wantNames("Third*, Second*, Named")
	// A recent grid that is gone, or a named grid's ID, starts a new one.
	for _, id := range []int64{first.ID, named.ID} {
		if grid := g.autosave("New", id, 2); grid.ID == id {
			t.Errorf("an autosave wrote over grid %d", id)
		}
	}
	g.wantNames("New*, New*, Named")

	// After the clock was set back, a new autosave is still the newest.
	g.insert(insertGrid, []any{"Ahead", time.Now().Unix() + 3600, 1})
	g.autosave("Now", nil, 2)
	g.wantNames("Now*, Ahead*, Named")

	g.must("gridList", values{"keepRecent": 1}, nil)
	g.wantNames("Now*, Named")
	if grid := g.autosave("Off", nil, 0); grid != nil {
		t.Errorf("saved %+v with recent grids off", grid)
	}
	g.wantNames("Named")
	for _, keep := range []any{-1, maxRecentGrids + 1, nil} {
		g.refuse("gridRecent", request("Bad", values{"keep": keep}), "Recent grids to keep must be between 0 and")
	}
}

func TestKeepingARecentGridReplacesOnlyTheConfirmedOne(t *testing.T) {
	g := newSavedGrids(t)
	named, other := g.save("Evening", nil), g.save("Other", nil)
	recent := g.autosave("Recent", nil, 3)
	g.refuse("gridKeep", values{"id": recent.ID, "name": " evening "}, `Another saved grid is named "evening"`)
	g.refuse("gridKeep", values{"id": recent.ID, "name": "evening", "replaceId": other.ID}, `Another saved grid is named "evening"`)
	g.wantNames("Recent*, Evening, Other")
	var kept savedGrid
	g.must("gridKeep", values{"id": recent.ID, "name": "evening", "replaceId": named.ID}, &kept)
	if kept.ID != recent.ID || kept.Name != "evening" || kept.Recent {
		t.Errorf("kept %+v", kept)
	}
	g.wantNames("evening, Other")
	g.refuse("gridKeep", values{"id": kept.ID, "name": "Twice"}, "This grid is already saved")
	// The confirmed grid was renamed in another tab: it stays.
	recent = g.autosave("Recent", nil, 3)
	g.must("gridKeep", values{"id": recent.ID, "name": "Fresh", "replaceId": other.ID}, nil)
	g.wantNames("evening, Fresh, Other")
}

func TestSavedGridsAndLayoutsHaveALimit(t *testing.T) {
	g := newSavedGrids(t)
	one := g.save("One", nil)
	g.fill(maxGrids - 1)
	recent := g.autosave("Recent", nil, 3) // these do not count
	limit := fmt.Sprintf("At most %d grids can be saved", maxGrids)
	g.refuse("gridSave", request("Two", nil), limit)
	g.refuse("gridSave", request("Two", values{"id": recent.ID}), limit)
	g.refuse("gridKeep", values{"id": recent.ID, "name": "Two"}, limit)
	g.save("One", values{"id": one.ID})
	g.must("gridKeep", values{"id": recent.ID, "name": "one", "replaceId": one.ID}, nil)

	var layout savedLayout
	args := values{"name": "One", "screens": 2, "data": "{}"}
	g.must("layoutSave", args, &layout)
	rows := make([][]any, maxLayouts-1)
	for i := range rows {
		rows[i] = []any{fmt.Sprint("Filler ", i)}
	}
	g.insert("INSERT INTO dirty_multiscreen_layouts(name,screens,data,updated_at) VALUES(?,2,'{}',1)", rows...)
	g.refuse("layoutSave", args, fmt.Sprintf("At most %d layouts can be saved", maxLayouts))
	args["id"] = layout.ID
	g.must("layoutSave", args, nil)
}

func TestSavedLayouts(t *testing.T) {
	g := newSavedGrids(t)
	const data = `{"layout": {"size": 1,  "axis": "row"}}`
	var left, across, renamed savedLayout
	g.must("layoutSave", values{"name": "  Big   left ", "screens": 5, "data": data}, &left)
	g.must("layoutSave", values{"name": "across", "screens": 2, "data": data}, &across)
	if left.Name != "Big left" || left.Screens != 5 || left.Data != data {
		t.Errorf("saved %+v", left)
	}
	list := func() (names []string) {
		t.Helper()
		var answer struct{ Layouts []savedLayout }
		g.must("layoutList", nil, &answer)
		for _, layout := range answer.Layouts {
			names = append(names, layout.Name)
		}
		return names
	}
	if got := list(); !reflect.DeepEqual(got, []string{"across", "Big left"}) {
		t.Errorf("layouts = %v", got)
	}
	g.must("layoutSave", values{"id": left.ID, "name": "Big left", "screens": 3, "data": "{}"}, &left)
	if left.Screens != 3 || left.Data != "{}" {
		t.Errorf("replaced %+v", left)
	}
	g.must("layoutRename", values{"id": across.ID, "name": "Wide"}, &renamed)
	if renamed.Name != "Wide" || renamed.UpdatedAt != across.UpdatedAt {
		t.Errorf("renamed %+v from %+v", renamed, across)
	}
	g.must("layoutDelete", values{"id": across.ID}, nil)
	if got := list(); !reflect.DeepEqual(got, []string{"Big left"}) {
		t.Errorf("layouts = %v", got)
	}
	g.wantNames("")
}

func TestEachAddressKeepsItsGridSize(t *testing.T) {
	g := newSavedGrids(t)
	const proxy, local = "https://stash.example.test", "http://localhost:9999"
	size := func(address string, want *gridSize) {
		t.Helper()
		var answer struct{ Grid *gridSize }
		if g.must("gridSizeGet", values{"address": address}, &answer); !reflect.DeepEqual(answer.Grid, want) {
			t.Errorf("%s has %+v, want %+v", address, answer.Grid, want)
		}
	}
	size(proxy, nil)
	g.must("gridSizeSave", values{"address": " " + proxy + " ", "rows": 1, "columns": 3}, nil)
	g.must("gridSizeSave", values{"address": local, "rows": 4, "columns": 4}, nil)
	g.refuse("gridSizeSave", values{"address": proxy, "rows": 7, "columns": 2}, "Grid rows")
	for _, address := range []string{" ", strings.Repeat("a", maxGridAddress+1)} {
		g.refuse("gridSizeGet", values{"address": address}, "Unknown Stash address")
	}
	size(proxy, &gridSize{1, 3})
	size(local, &gridSize{4, 4})
}

// Any failure of the database could name a private path, so the browser gets a fixed message.
func TestGridStorageErrorsStayPrivate(t *testing.T) {
	g := newSavedGrids(t)
	path := filepath.Join(g.root, "broken.sqlite3")
	if err := os.WriteFile(path, []byte("invalid SQLite file"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", path)
	err := g.try("gridList", nil, nil)
	public, ok := err.(interface{ PublicMessage() string })
	if !ok || public.PublicMessage() != "DirtyMultiscreen could not use its saved grids" || !strings.Contains(err.Error(), "not a database") {
		t.Fatalf("error = %v", err)
	}
}

func TestCapacityCountsAVolumeOnce(t *testing.T) {
	g := newSavedGrids(t)
	first, second, missing := filepath.Join(g.root, "a"), filepath.Join(g.root, "b"), filepath.Join(g.root, "missing")
	for _, path := range []string{first, second} {
		if err := os.Mkdir(path, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	var result capacityResult
	g.must("capacity", values{"paths": []string{first, missing, second, first}}, &result)
	if len(result.Volumes) != 1 || !reflect.DeepEqual(result.Volumes[0].Sources, []string{first, second}) ||
		result.Total == 0 || result.Total != result.Volumes[0].Total || len(result.Errors) != 1 || result.Errors[0].Path != missing {
		t.Errorf("result = %+v", result)
	}
	g.refuse("capacity", values{"paths": []string{""}}, "Source paths must be a list of nonempty strings")
	if files, err := filepath.Glob(filepath.Join(g.root, "*.sqlite3*")); err != nil || len(files) != 0 {
		t.Errorf("measuring opened a database: %v, %v", files, err)
	}
}
