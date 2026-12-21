package hub

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const layoutColumns = "id,name,screens,updated_at,data"

func scanLayout(row storage.Row, layout *savedLayout) error {
	err := row.Scan(&layout.ID, &layout.Name, &layout.Screens, &layout.UpdatedAt, &layout.Data)
	if errors.Is(err, sql.ErrNoRows) {
		err = gridError("This saved layout no longer exists")
	}
	return err
}

func (s gridStore) layout(id int64) (savedLayout, error) {
	var layout savedLayout
	err := scanLayout(s.QueryRowContext(context.Background(),
		"SELECT "+layoutColumns+" FROM dirty_multiscreen_layouts WHERE id=?", id), &layout)
	return layout, err
}

func (s gridStore) layoutMode(mode string, request gridRequest) (any, error) {
	ctx := context.Background()
	if _, err := s.ExecContext(ctx, layoutsTable); err != nil {
		return nil, err
	}
	switch mode {
	case "layoutList":
		layouts, err := storage.Query(s.Conn, scanLayout,
			"SELECT "+layoutColumns+" FROM dirty_multiscreen_layouts ORDER BY name COLLATE NOCASE,id")
		return map[string]any{"layouts": append([]savedLayout{}, layouts...)}, err
	case "layoutSave":
		return s.saveLayout(request)
	}
	id := *request.ID
	if mode == "layoutDelete" {
		return deleted(s.ExecContext(ctx, "DELETE FROM dirty_multiscreen_layouts WHERE id=?", id))
	}
	if _, err := s.layout(id); err != nil {
		return nil, err
	}
	if _, err := s.ExecContext(ctx, "UPDATE dirty_multiscreen_layouts SET name=? WHERE id=?", request.Name, id); err != nil {
		return nil, err
	}
	return s.layout(id)
}

func (s gridStore) saveLayout(request gridRequest) (any, error) {
	ctx := context.Background()
	values := []any{request.Name, request.Screens, request.Data, gridTimestamp()}
	if request.ID != nil {
		id := *request.ID
		if _, err := s.layout(id); err != nil {
			return nil, err
		}
		if _, err := s.ExecContext(ctx, `UPDATE dirty_multiscreen_layouts
    SET name=?,screens=?,data=?,updated_at=? WHERE id=?`, append(values, id)...); err != nil {
			return nil, err
		}
		return s.layout(id)
	}
	var count int
	if err := s.QueryRowContext(ctx, "SELECT count(*) FROM dirty_multiscreen_layouts").Scan(&count); err != nil {
		return nil, err
	}
	if count >= maxLayouts {
		return nil, gridError(fmt.Sprintf("At most %d layouts can be saved. Delete one first", maxLayouts))
	}
	insert, err := s.ExecContext(ctx, `INSERT INTO dirty_multiscreen_layouts(name,screens,data,updated_at) VALUES(?,?,?,?)`, values...)
	if err != nil {
		return nil, err
	}
	id, err := insert.LastInsertId()
	if err != nil {
		return nil, err
	}
	return s.layout(id)
}
