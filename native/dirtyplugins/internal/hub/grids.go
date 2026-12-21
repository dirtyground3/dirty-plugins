package hub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const (
	maxGridName    = 80
	maxGridBytes   = 4 * 1024 * 1024
	maxLayoutBytes = 64 * 1024
	maxGrids       = 200
	maxLayouts     = 200
	maxGridAddress = 2048
	gridSizes      = "multiscreen.gridSize"
)

const gridsTable = `CREATE TABLE IF NOT EXISTS dirty_multiscreen_grids (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, grid_rows INTEGER NOT NULL,
    grid_columns INTEGER NOT NULL, data TEXT NOT NULL, updated_at REAL NOT NULL, recent INTEGER NOT NULL DEFAULT 0
)`

const layoutsTable = `CREATE TABLE IF NOT EXISTS dirty_multiscreen_layouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, screens INTEGER NOT NULL,
    data TEXT NOT NULL, updated_at REAL NOT NULL
)`

type gridError string

func (e gridError) Error() string { return string(e) }

type gridStorageError struct{ error }

func (gridStorageError) PublicMessage() string {
	return "DirtyMultiscreen could not use its saved grids"
}

func isGridMode(mode string) bool {
	switch mode {
	case "gridSizeGet", "gridSizeSave", "gridList", "gridGet", "gridSave", "gridRecent",
		"gridKeep", "gridRename", "gridDelete", "layoutList", "layoutSave", "layoutRename", "layoutDelete":
		return true
	default:
		return false
	}
}

func runGridMode(root, mode string, args protocol.Request) (any, error) {
	var request gridRequest
	if err := args.Decode(&request); err != nil {
		return nil, err
	}
	if err := request.check(mode); err != nil {
		return nil, err
	}
	result, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		repo := gridStore{conn}
		write := true
		switch mode {
		case "gridSizeGet", "gridGet", "layoutList":
			write = false
		case "gridList":
			write = request.Keep != nil
		}
		transaction := storage.Read
		if write {
			transaction = storage.Write
		}
		var result any
		err := transaction(conn, func() error {
			var err error
			switch {
			case mode == "gridSizeGet" || mode == "gridSizeSave":
				result, err = repo.gridSize(mode, request)
			case strings.HasPrefix(mode, "layout"):
				result, err = repo.layoutMode(mode, request)
			default:
				result, err = repo.gridMode(mode, request)
			}
			return err
		})
		return result, err
	})
	var validation gridError
	if err != nil && !errors.As(err, &validation) {
		return nil, gridStorageError{err}
	}
	return result, err
}

type gridSize struct {
	Rows    int64 `json:"rows"`
	Columns int64 `json:"columns"`
}

type savedGrid struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	gridSize
	UpdatedAt float64 `json:"updatedAt"`
	Recent    bool    `json:"recent"`
}

type savedGridData struct {
	savedGrid
	Data string `json:"data"`
}

type savedLayout struct {
	ID        int64   `json:"id"`
	Name      string  `json:"name"`
	Screens   int64   `json:"screens"`
	UpdatedAt float64 `json:"updatedAt"`
	Data      string  `json:"data"`
}

type gridStore struct{ *sql.Conn }

// gridRequest is checked before opening SQLite, so malformed requests cannot create database files.
type gridRequest struct {
	ID         *int64 `json:"id"`
	ReplaceID  *int64 `json:"replaceId"`
	Keep       *int64 `json:"keep"`
	KeepRecent *int64 `json:"keepRecent"`
	Address    string `json:"address"`
	Name       string `json:"name"`
	Data       string `json:"data"`
	Screens    int64  `json:"screens"`
	gridSize
}

func (r *gridRequest) check(mode string) error {
	kind := "grid"
	if strings.HasPrefix(mode, "layout") {
		kind = "layout"
	}
	switch mode {
	case "layoutList":
		return nil
	case "gridList":
		if r.Keep = r.KeepRecent; r.Keep == nil {
			return nil
		}
		return r.checkKeep()
	case "gridSizeGet", "gridSizeSave":
		long := utf8.RuneCountInString(r.Address) > maxGridAddress
		if r.Address = strings.TrimSpace(r.Address); long || r.Address == "" {
			return gridError("Unknown Stash address")
		}
		if mode == "gridSizeSave" {
			return r.gridSize.check()
		}
		return nil
	case "gridRecent":
		if err := r.checkKeep(); err != nil {
			return err
		}
	default:
		r.Keep = nil // only the recent list is trimmed
	}
	switch mode {
	case "gridSave", "gridRecent", "gridRename", "gridKeep", "layoutSave", "layoutRename":
		r.Name = strings.Join(strings.Fields(r.Name), " ")
		if r.Name == "" {
			return gridError("Enter a name for the " + kind)
		}
		if utf8.RuneCountInString(r.Name) > maxGridName {
			return gridError(fmt.Sprintf("A %s name has at most %d characters", kind, maxGridName))
		}
	}
	switch mode {
	case "gridSave", "gridRecent":
		if err := r.gridSize.check(); err != nil {
			return err
		}
		return checkGridData(r.Data, "Grid", maxGridBytes)
	case "layoutSave":
		const maxScreens = maxGridRows * maxGridColumns
		if r.Screens < 1 || r.Screens > maxScreens {
			return gridError(fmt.Sprintf("A layout has between 1 and %d screens", maxScreens))
		}
		return checkGridData(r.Data, "Layout", maxLayoutBytes)
	}
	if r.ID == nil {
		return gridError("Unknown saved " + kind)
	}
	return nil
}

func (size gridSize) check() error {
	if size.Rows < minGridRows || size.Rows > maxGridRows {
		return gridError(fmt.Sprintf("Grid rows must be between %d and %d", minGridRows, maxGridRows))
	}
	if size.Columns < minGridColumns || size.Columns > maxGridColumns {
		return gridError(fmt.Sprintf("Grid columns must be between %d and %d", minGridColumns, maxGridColumns))
	}
	return nil
}

func (r *gridRequest) checkKeep() error {
	if r.Keep == nil || *r.Keep < 0 || *r.Keep > maxRecentGrids {
		return gridError(fmt.Sprintf("Recent grids to keep must be between 0 and %d", maxRecentGrids))
	}
	return nil
}

func checkGridData(text, kind string, limit int) error {
	if len(text) > limit {
		return gridError("This " + strings.ToLower(kind) + " is too large to save")
	}
	if !json.Valid([]byte(text)) {
		return gridError(kind + " data is not valid JSON")
	}
	if strings.TrimSpace(text)[0] != '{' {
		return gridError(kind + " data must be a JSON object")
	}
	return nil
}

func (s gridStore) gridSize(mode string, request gridRequest) (any, error) {
	if mode == "gridSizeGet" {
		var size json.RawMessage
		err := storage.Metadata(s.Conn, gridSizes, request.Address, &size)
		return map[string]any{"grid": size}, err
	}
	return map[string]any{"grid": request.gridSize}, storage.PutMetadata(s.Conn, gridSizes, request.Address, request.gridSize)
}

const gridColumns = "id,name,grid_rows,grid_columns,updated_at,recent"

func scanGrid(row storage.Row, withData bool) (savedGridData, error) {
	var grid savedGridData
	fields := []any{&grid.ID, &grid.Name, &grid.Rows, &grid.Columns, &grid.UpdatedAt, &grid.Recent}
	if withData {
		fields = append(fields, &grid.Data)
	}
	err := row.Scan(fields...)
	if errors.Is(err, sql.ErrNoRows) {
		err = gridError("This saved grid no longer exists")
	}
	return grid, err
}

func (s gridStore) grid(id int64, withData bool) (savedGridData, error) {
	columns := gridColumns
	if withData {
		columns += ",data"
	}
	return scanGrid(s.QueryRowContext(context.Background(), "SELECT "+columns+" FROM dirty_multiscreen_grids WHERE id=?", id), withData)
}

func (s gridStore) gridMode(mode string, request gridRequest) (any, error) {
	ctx := context.Background()
	if _, err := s.ExecContext(ctx, gridsTable); err != nil {
		return nil, err
	}
	switch mode {
	case "gridList":
		return s.listGrids(request.Keep)
	case "gridSave", "gridRecent":
		return s.saveGrid(request)
	}
	id := *request.ID
	switch mode {
	case "gridGet":
		return s.grid(id, true)
	case "gridDelete":
		return deleted(s.ExecContext(ctx, "DELETE FROM dirty_multiscreen_grids WHERE id=?", id))
	}
	current, err := s.grid(id, false)
	if err != nil {
		return nil, err
	}
	if mode == "gridKeep" {
		if !current.Recent {
			return nil, gridError("This grid is already saved")
		}
		if err := s.makeRoomToKeep(request); err != nil {
			return nil, err
		}
		_, err = s.ExecContext(ctx, "UPDATE dirty_multiscreen_grids SET name=?, recent=0 WHERE id=?", request.Name, id)
		if err != nil {
			return nil, err
		}
	} else {
		if _, err := s.ExecContext(ctx, "UPDATE dirty_multiscreen_grids SET name=? WHERE id=?", request.Name, id); err != nil {
			return nil, err
		}
	}
	grid, err := s.grid(id, false)
	return grid.savedGrid, err
}

// Only the named grid the browser confirmed is replaced. Another one of that
// name, such as one saved in another tab, refuses the request instead.
func (s gridStore) makeRoomToKeep(request gridRequest) error {
	ctx := context.Background()
	if request.ReplaceID != nil {
		removed, err := s.ExecContext(ctx, "DELETE FROM dirty_multiscreen_grids WHERE id=? AND recent=0 AND name=? COLLATE NOCASE", *request.ReplaceID, request.Name)
		if err != nil {
			return err
		}
		if n, err := removed.RowsAffected(); err != nil || n > 0 {
			return err
		}
	}
	var same int
	if err := s.QueryRowContext(ctx, "SELECT count(*) FROM dirty_multiscreen_grids WHERE recent=0 AND name=? COLLATE NOCASE", request.Name).Scan(&same); err != nil {
		return err
	}
	if same > 0 {
		return gridError("Another saved grid is named \"" + request.Name + "\"")
	}
	return s.roomForGrid()
}

func deleted(result sql.Result, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	count, err := result.RowsAffected()
	return map[string]bool{"deleted": count > 0}, err
}

func (s gridStore) trimRecent(keep int64) error {
	_, err := s.ExecContext(context.Background(), `DELETE FROM dirty_multiscreen_grids WHERE recent=1 AND id NOT IN
    (SELECT id FROM dirty_multiscreen_grids WHERE recent=1 ORDER BY updated_at DESC,id DESC LIMIT ?)`, keep)
	return err
}

func (s gridStore) listGrids(keep *int64) (any, error) {
	if keep != nil {
		if err := s.trimRecent(*keep); err != nil {
			return nil, err
		}
	}
	grids, err := storage.Query(s.Conn, func(row storage.Row, grid *savedGrid) error {
		found, err := scanGrid(row, false)
		*grid = found.savedGrid
		return err
	}, "SELECT "+gridColumns+` FROM dirty_multiscreen_grids
    ORDER BY recent DESC, CASE WHEN recent=1 THEN -updated_at END, name COLLATE NOCASE, id`)
	return map[string]any{"grids": append([]savedGrid{}, grids...)}, err
}

func (s gridStore) roomForGrid() error {
	var count int
	err := s.QueryRowContext(context.Background(), "SELECT count(*) FROM dirty_multiscreen_grids WHERE recent=0").Scan(&count)
	if err == nil && count >= maxGrids {
		err = gridError(fmt.Sprintf("At most %d grids can be saved. Delete one first", maxGrids))
	}
	return err
}

func (s gridStore) saveGrid(request gridRequest) (any, error) {
	recent := request.Keep != nil
	if recent && *request.Keep == 0 {
		return map[string]any{"grid": nil}, s.trimRecent(0)
	}
	ctx := context.Background()
	var id int64
	var err error
	update := request.ID != nil
	if update {
		id = *request.ID
		if recent {
			err = s.QueryRowContext(ctx, "SELECT id FROM dirty_multiscreen_grids WHERE id=? AND recent=1", id).Scan(&id)
			update = !errors.Is(err, sql.ErrNoRows)
			if err != nil && update {
				return nil, err
			}
		} else {
			grid, err := s.grid(id, false)
			if err != nil {
				return nil, err
			}
			if grid.Recent {
				if err := s.roomForGrid(); err != nil {
					return nil, err
				}
			}
		}
	}
	stamp := gridTimestamp()
	if recent {
		// A clock set back never makes a new autosave older than the others.
		var latest sql.NullFloat64
		if err := s.QueryRowContext(ctx, "SELECT max(updated_at) FROM dirty_multiscreen_grids WHERE recent=1").Scan(&latest); err != nil {
			return nil, err
		}
		if latest.Valid && latest.Float64 >= stamp {
			stamp = latest.Float64 + 0.001
		}
	}
	values := []any{request.Name, request.gridSize.Rows, request.gridSize.Columns, request.Data, stamp, recent}
	if update {
		_, err = s.ExecContext(ctx, `UPDATE dirty_multiscreen_grids SET
    name=?,grid_rows=?,grid_columns=?,data=?,updated_at=?,recent=? WHERE id=?`, append(values, id)...)
	} else {
		if !recent {
			if err := s.roomForGrid(); err != nil {
				return nil, err
			}
		}
		insert, insertErr := s.ExecContext(ctx, `INSERT INTO dirty_multiscreen_grids
    (name,grid_rows,grid_columns,data,updated_at,recent) VALUES(?,?,?,?,?,?)`, values...)
		err = insertErr
		if err == nil {
			id, err = insert.LastInsertId()
		}
	}
	if err != nil {
		return nil, err
	}
	if recent {
		if err := s.trimRecent(*request.Keep); err != nil {
			return nil, err
		}
	}
	grid, err := s.grid(id, false)
	if recent {
		return map[string]any{"grid": grid.savedGrid}, err
	}
	return grid.savedGrid, err
}

func gridTimestamp() float64 { return float64(time.Now().UnixMicro()) / 1e6 }
