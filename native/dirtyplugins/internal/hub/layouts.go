package hub

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

const layoutColumns = "id,name,screens,updated_at,data"

func scanLayout(row rowScanner) (savedLayout, error) {
	var layout savedLayout
	err := row.Scan(&layout.ID, &layout.Name, &layout.Screens, &layout.UpdatedAt, &layout.Data)
	if errors.Is(err, sql.ErrNoRows) {
		err = gridError("This saved layout no longer exists")
	}
	return layout, err
}

func (s gridStore) layout(id int64) (savedLayout, error) {
	return scanLayout(s.QueryRowContext(context.Background(),
		"SELECT "+layoutColumns+" FROM dirty_multiscreen_layouts WHERE id=?", id))
}

func (s gridStore) layoutMode(mode string, request gridRequest) (any, error) {
	ctx := context.Background()
	if _, err := s.ExecContext(ctx, layoutsTable); err != nil {
		return nil, err
	}
	switch mode {
	case "layoutList":
		rows, err := s.QueryContext(ctx, "SELECT "+layoutColumns+" FROM dirty_multiscreen_layouts ORDER BY name COLLATE NOCASE,id")
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		layouts := []savedLayout{}
		for rows.Next() {
			layout, err := scanLayout(rows)
			if err != nil {
				return nil, err
			}
			layouts = append(layouts, layout)
		}
		return map[string]any{"layouts": layouts}, rows.Err()
	case "layoutSave":
		return s.saveLayout(request)
	}
	id := *request.id
	if mode == "layoutDelete" {
		return deleted(s.ExecContext(ctx, "DELETE FROM dirty_multiscreen_layouts WHERE id=?", id))
	}
	if _, err := s.layout(id); err != nil {
		return nil, err
	}
	if _, err := s.ExecContext(ctx, "UPDATE dirty_multiscreen_layouts SET name=? WHERE id=?", request.name, id); err != nil {
		return nil, err
	}
	return s.layout(id)
}

func (s gridStore) saveLayout(request gridRequest) (any, error) {
	ctx := context.Background()
	values := []any{request.name, request.screens, request.data, gridTimestamp()}
	if request.id != nil {
		id := *request.id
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
