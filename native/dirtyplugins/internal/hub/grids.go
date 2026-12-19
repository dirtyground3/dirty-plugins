package hub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"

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

func runGridMode(root, mode string, args map[string]any) (any, error) {
	request, err := parseGridRequest(mode, args)
	if err != nil {
		return nil, err
	}
	result, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		repo := gridStore{conn}
		write := true
		switch mode {
		case "gridSizeGet", "gridGet", "layoutList":
			write = false
		case "gridList":
			write = request.keep != nil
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

type rowScanner interface{ Scan(...any) error }

// Decode before opening SQLite, so malformed requests cannot create database files.
type gridRequest struct {
	id, keep, replace   *int64
	address, name, data string
	size                gridSize
	screens             int64
}

func parseGridRequest(mode string, args map[string]any) (gridRequest, error) {
	var request gridRequest
	var err error
	switch mode {
	case "gridSizeGet", "gridSizeSave":
		raw, _ := args["address"].(string)
		request.address = strings.TrimSpace(raw)
		if request.address == "" || utf8.RuneCountInString(raw) > maxGridAddress {
			return request, gridError("Unknown Stash address")
		}
		if mode == "gridSizeSave" {
			request.size, err = parseGridSize(args)
		}
		return request, err
	case "gridList":
		if raw := args["keepRecent"]; raw != nil {
			keep, err := gridKeep(raw)
			request.keep = &keep
			return request, err
		}
		return request, nil
	case "layoutList":
		return request, nil
	}

	kind := "grid"
	if strings.HasPrefix(mode, "layout") {
		kind = "layout"
	}
	switch mode {
	case "gridSave", "gridRecent", "layoutSave":
		if err := request.parseSave(mode, args, kind); err != nil {
			return request, err
		}
		// With autosave off, trim the recent list without using the optional ID.
		if args["id"] == nil || request.keep != nil && *request.keep == 0 {
			return request, nil
		}
	case "gridRename", "gridKeep", "layoutRename":
		if request.name, err = gridName(args["name"], kind); err != nil {
			return request, err
		}
		if raw := args["replaceId"]; mode == "gridKeep" && raw != nil {
			replace, err := gridID(raw, kind)
			if err != nil {
				return request, err
			}
			request.replace = &replace
		}
	}
	id, err := gridID(args["id"], kind)
	request.id = &id
	return request, err
}

func (request *gridRequest) parseSave(mode string, args map[string]any, kind string) error {
	if mode == "gridRecent" {
		keep, err := gridKeep(args["keep"])
		if err != nil {
			return err
		}
		request.keep = &keep
	}
	var err error
	if request.name, err = gridName(args["name"], kind); err != nil {
		return err
	}
	if mode == "layoutSave" {
		screens, whole := gridNumber(args["screens"])
		const maxScreens = maxGridRows * maxGridColumns
		if !whole || screens < 1 || screens > maxScreens {
			return gridError(fmt.Sprintf("A layout has between 1 and %d screens", maxScreens))
		}
		request.screens = int64(screens)
		request.data, err = gridData(args["data"], "Layout", maxLayoutBytes)
		return err
	}
	if request.size, err = parseGridSize(args); err != nil {
		return err
	}
	request.data, err = gridData(args["data"], "Grid", maxGridBytes)
	return err
}

func gridName(value any, kind string) (string, error) {
	raw, _ := value.(string)
	name := strings.Join(strings.Fields(raw), " ")
	if name == "" {
		return "", gridError("Enter a name for the " + kind)
	}
	if utf8.RuneCountInString(name) > maxGridName {
		return "", gridError(fmt.Sprintf("A %s name has at most %d characters", kind, maxGridName))
	}
	return name, nil
}

func gridNumber(value any) (float64, bool) {
	raw, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	number, err := raw.Float64()
	return number, err == nil && number == math.Trunc(number)
}

func gridID(value any, kind string) (int64, error) {
	number, _ := value.(json.Number)
	if id, err := number.Int64(); err == nil {
		return id, nil
	}
	if whole, ok := gridNumber(value); ok && whole >= math.MinInt64 && whole < math.MaxInt64 {
		return int64(whole), nil
	}
	return 0, gridError("Unknown saved " + kind)
}

func gridSide(value any, label string, lower, upper float64) (int64, error) {
	number, whole := gridNumber(value)
	if !whole {
		return 0, gridError("Grid " + label + " must be a whole number")
	}
	if number < lower || number > upper {
		return 0, gridError(fmt.Sprintf("Grid %s must be between %.0f and %.0f", label, lower, upper))
	}
	return int64(number), nil
}

func parseGridSize(args map[string]any) (gridSize, error) {
	rows, err := gridSide(args["rows"], "rows", minGridRows, maxGridRows)
	if err != nil {
		return gridSize{}, err
	}
	columns, err := gridSide(args["columns"], "columns", minGridColumns, maxGridColumns)
	return gridSize{rows, columns}, err
}

func gridKeep(value any) (int64, error) {
	number, ok := gridNumber(value)
	if !ok || number < 0 || number > maxRecentGrids {
		return 0, gridError(fmt.Sprintf("Recent grids to keep must be between 0 and %d", maxRecentGrids))
	}
	return int64(number), nil
}

func gridData(value any, kind string, limit int) (string, error) {
	text, ok := value.(string)
	if !ok {
		return "", gridError(kind + " data must be JSON text")
	}
	if len(text) > limit {
		return "", gridError("This " + strings.ToLower(kind) + " is too large to save")
	}
	if !json.Valid([]byte(text)) {
		return "", gridError(kind + " data is not valid JSON")
	}
	if strings.TrimSpace(text)[0] != '{' {
		return "", gridError(kind + " data must be a JSON object")
	}
	return text, nil
}

func (s gridStore) gridSize(mode string, request gridRequest) (any, error) {
	if mode == "gridSizeGet" {
		var size json.RawMessage
		err := storage.Metadata(s.Conn, gridSizes, request.address, &size)
		return map[string]any{"grid": size}, err
	}
	return map[string]any{"grid": request.size}, storage.PutMetadata(s.Conn, gridSizes, request.address, request.size)
}

const gridColumns = "id,name,grid_rows,grid_columns,updated_at,recent"

func scanGrid(row rowScanner, withData bool) (savedGridData, error) {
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
		return s.listGrids(request.keep)
	case "gridSave", "gridRecent":
		return s.saveGrid(request)
	}
	id := *request.id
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
		_, err = s.ExecContext(ctx, "UPDATE dirty_multiscreen_grids SET name=?, recent=0 WHERE id=?", request.name, id)
		if err != nil {
			return nil, err
		}
	} else {
		if _, err := s.ExecContext(ctx, "UPDATE dirty_multiscreen_grids SET name=? WHERE id=?", request.name, id); err != nil {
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
	if request.replace != nil {
		removed, err := s.ExecContext(ctx, "DELETE FROM dirty_multiscreen_grids WHERE id=? AND recent=0 AND name=? COLLATE NOCASE", *request.replace, request.name)
		if err != nil {
			return err
		}
		if n, err := removed.RowsAffected(); err != nil || n > 0 {
			return err
		}
	}
	var same int
	if err := s.QueryRowContext(ctx, "SELECT count(*) FROM dirty_multiscreen_grids WHERE recent=0 AND name=? COLLATE NOCASE", request.name).Scan(&same); err != nil {
		return err
	}
	if same > 0 {
		return gridError("Another saved grid is named \"" + request.name + "\"")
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
	rows, err := s.QueryContext(context.Background(), "SELECT "+gridColumns+` FROM dirty_multiscreen_grids
    ORDER BY recent DESC, CASE WHEN recent=1 THEN -updated_at END, name COLLATE NOCASE, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	grids := []savedGrid{}
	for rows.Next() {
		grid, err := scanGrid(rows, false)
		if err != nil {
			return nil, err
		}
		grids = append(grids, grid.savedGrid)
	}
	return map[string]any{"grids": grids}, rows.Err()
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
	recent := request.keep != nil
	if recent && *request.keep == 0 {
		return map[string]any{"grid": nil}, s.trimRecent(0)
	}
	ctx := context.Background()
	var id int64
	var err error
	update := request.id != nil
	if update {
		id = *request.id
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
	values := []any{request.name, request.size.Rows, request.size.Columns, request.data, stamp, recent}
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
		if err := s.trimRecent(*request.keep); err != nil {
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
