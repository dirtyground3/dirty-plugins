"""DirtyMultiscreen's grid sizes, saved grids and layouts in the shared DirtyPlugins database.

Each address Stash is opened at, such as a reverse proxy and localhost, keeps its own grid size, since its browser
keeps the session played there. Named grids are kept until deleted. Recent grids are saved automatically while they play; only the newest few
stay, and naming one keeps it as a named grid. A layout keeps only where the screens are, without their scenes.
"""

import json
import re
import time

import dirty_plugins_storage as storage
from dirty_multiscreen_metadata import LIMITS


MAX_NAME_LENGTH = 80
# A grid launched from another plugin's list keeps that list's IDs, so a session can be large.
MAX_DATA_BYTES = 4 * 1024 * 1024
MAX_GRIDS = 200
MAX_RECENT = LIMITS["recentGrids"]["max"]
# A layout is a small tree of at most one screen per cell of the largest grid.
MAX_LAYOUT_BYTES = 64 * 1024
MAX_LAYOUTS = 200
MAX_SCREENS = LIMITS["rows"]["max"] * LIMITS["columns"]["max"]
GRID_SIZES = "multiscreen.gridSize"
MAX_ADDRESS_LENGTH = 2048


class GridError(ValueError):
    """A request the browser can show as it is: it never names a path."""


def _connection(immediate=True):
    return storage.transaction(immediate=immediate)


def _ensure_table(connection):
    connection.execute("""CREATE TABLE IF NOT EXISTS dirty_multiscreen_grids (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        grid_rows INTEGER NOT NULL,
        grid_columns INTEGER NOT NULL,
        data TEXT NOT NULL,
        updated_at REAL NOT NULL,
        recent INTEGER NOT NULL DEFAULT 0
    )""")


def _summary(row):
    return {"id": row["id"], "name": row["name"], "rows": row["grid_rows"],
            "columns": row["grid_columns"], "updatedAt": row["updated_at"], "recent": bool(row["recent"])}


# Go's unicode.IsSpace. str.split() would also split at U+001C to U+001F.
_SPACE = re.compile("[\t\n\v\f\r \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+")


def _name(value, kind="grid"):
    name = " ".join(part for part in _SPACE.split(value) if part) if isinstance(value, str) else ""
    if not name:
        raise GridError(f"Enter a name for the {kind}")
    if len(name) > MAX_NAME_LENGTH:
        raise GridError(f"A {kind} name has at most {MAX_NAME_LENGTH} characters")
    return name


def _whole(value):
    return not isinstance(value, bool) and isinstance(value, (int, float)) and value == int(value)


def _side(value, label):
    limits = LIMITS[label]
    if not _whole(value):
        raise GridError(f"Grid {label} must be a whole number")
    if not limits["min"] <= int(value) <= limits["max"]:
        raise GridError(f"Grid {label} must be between {limits['min']} and {limits['max']}")
    return int(value)


def _keep(value):
    if not _whole(value) or not 0 <= int(value) <= MAX_RECENT:
        raise GridError(f"Recent grids to keep must be between 0 and {MAX_RECENT}")
    return int(value)


def _no_constant(name):
    raise ValueError(name + " is not JSON")


def _data(value, kind="Grid", most=MAX_DATA_BYTES):
    """The session is stored as the JSON text the browser sent, so no number or key changes on the way."""
    if not isinstance(value, str):
        raise GridError(f"{kind} data must be JSON text")
    if len(value.encode("utf-8")) > most:
        raise GridError(f"This {kind.lower()} is too large to save")
    try:
        parsed = json.loads(value, parse_constant=_no_constant)
    except ValueError as exc:
        raise GridError(f"{kind} data is not valid JSON") from exc
    if not isinstance(parsed, dict):
        raise GridError(f"{kind} data must be a JSON object")
    return value


def _id(value, kind="grid"):
    if not _whole(value):
        raise GridError(f"Unknown saved {kind}")
    return int(value)


def _row(connection, grid_id):
    row = connection.execute("SELECT * FROM dirty_multiscreen_grids WHERE id=?", (_id(grid_id),)).fetchone()
    if row is None:
        raise GridError("This saved grid no longer exists")
    return row


def _room_for_named(connection):
    count = connection.execute("SELECT COUNT(*) FROM dirty_multiscreen_grids WHERE recent=0").fetchone()[0]
    if count >= MAX_GRIDS:
        raise GridError(f"At most {MAX_GRIDS} grids can be saved. Delete one first")


def _trim_recent(connection, keep):
    connection.execute(
        "DELETE FROM dirty_multiscreen_grids WHERE recent=1 AND id NOT IN ("
        "SELECT id FROM dirty_multiscreen_grids WHERE recent=1 ORDER BY updated_at DESC, id DESC LIMIT ?)",
        (keep,))


def list_grids(keep_recent=None):
    """Recent grids first, newest first, then named grids by name. A number trims the recent grids to it first."""
    keep = None if keep_recent is None else _keep(keep_recent)
    with _connection(immediate=keep is not None) as connection:
        _ensure_table(connection)
        if keep is not None:
            _trim_recent(connection, keep)
        rows = connection.execute(
            "SELECT id, name, grid_rows, grid_columns, updated_at, recent FROM dirty_multiscreen_grids "
            "ORDER BY recent DESC, CASE WHEN recent=1 THEN -updated_at END, name COLLATE NOCASE, id")
        return [_summary(row) for row in rows]


def get_grid(grid_id):
    with _connection(immediate=False) as connection:
        _ensure_table(connection)
        row = _row(connection, grid_id)
        return {**_summary(row), "data": row["data"]}


def save_grid(name, rows, columns, data, grid_id=None, now=None):
    """Add a named grid, or replace the screens of an existing one when its ID is given."""
    values = (_name(name), _side(rows, "rows"), _side(columns, "columns"), _data(data),
              time.time() if now is None else now)
    with _connection() as connection:
        _ensure_table(connection)
        if grid_id is None:
            _room_for_named(connection)
            grid_id = connection.execute(
                "INSERT INTO dirty_multiscreen_grids(name, grid_rows, grid_columns, data, updated_at) "
                "VALUES (?, ?, ?, ?, ?)", values).lastrowid
        else:
            if _row(connection, grid_id)["recent"]:
                _room_for_named(connection)
            connection.execute(
                "UPDATE dirty_multiscreen_grids SET name=?, grid_rows=?, grid_columns=?, data=?, updated_at=?, "
                "recent=0 WHERE id=?", (*values, _id(grid_id)))
        return _summary(_row(connection, grid_id))


def save_recent(name, rows, columns, data, keep, grid_id=None, now=None):
    """Update the recent grid with this ID, or add one when it is gone or was kept under a name.

    Only the newest `keep` recent grids stay; with 0 none are saved and every recent grid goes.
    """
    keep = _keep(keep)
    values = (_name(name), _side(rows, "rows"), _side(columns, "columns"), _data(data))
    stamp = time.time() if now is None else now
    with _connection() as connection:
        _ensure_table(connection)
        if not keep:
            _trim_recent(connection, 0)
            return None
        # A clock set back never makes a new autosave older than the others.
        latest = connection.execute("SELECT max(updated_at) FROM dirty_multiscreen_grids WHERE recent=1").fetchone()[0]
        if latest is not None and latest >= stamp:
            stamp = latest + 0.001
        values = (*values, stamp)
        current = None if grid_id is None else connection.execute(
            "SELECT id FROM dirty_multiscreen_grids WHERE id=? AND recent=1", (_id(grid_id),)).fetchone()
        if current is None:
            grid_id = connection.execute(
                "INSERT INTO dirty_multiscreen_grids(name, grid_rows, grid_columns, data, updated_at, recent) "
                "VALUES (?, ?, ?, ?, ?, 1)", values).lastrowid
        else:
            connection.execute(
                "UPDATE dirty_multiscreen_grids SET name=?, grid_rows=?, grid_columns=?, data=?, updated_at=? "
                "WHERE id=?", (*values, _id(grid_id)))
        _trim_recent(connection, keep)
        return _summary(_row(connection, grid_id))


def keep_grid(grid_id, name, replace_id=None):
    """Keep a recent grid under a name, replacing only the named grid the browser confirmed.

    Another one of that name, such as one saved in another tab, refuses the request instead.
    """
    name = _name(name)
    replace_id = None if replace_id is None else _id(replace_id)
    with _connection() as connection:
        _ensure_table(connection)
        if not _row(connection, grid_id)["recent"]:
            raise GridError("This grid is already saved")
        replaced = replace_id is not None and connection.execute(
            "DELETE FROM dirty_multiscreen_grids WHERE id=? AND recent=0 AND name=? COLLATE NOCASE",
            (replace_id, name)).rowcount > 0
        if not replaced:
            if connection.execute("SELECT 1 FROM dirty_multiscreen_grids WHERE recent=0 AND name=? COLLATE NOCASE",
                                  (name,)).fetchone():
                raise GridError(f'Another saved grid is named "{name}"')
            _room_for_named(connection)
        connection.execute("UPDATE dirty_multiscreen_grids SET name=?, recent=0 WHERE id=?", (name, _id(grid_id)))
        return _summary(_row(connection, grid_id))


def rename_grid(grid_id, name):
    name = _name(name)
    with _connection() as connection:
        _ensure_table(connection)
        _row(connection, grid_id)
        connection.execute("UPDATE dirty_multiscreen_grids SET name=? WHERE id=?", (name, _id(grid_id)))
        return _summary(_row(connection, grid_id))


def delete_grid(grid_id):
    with _connection() as connection:
        _ensure_table(connection)
        return connection.execute("DELETE FROM dirty_multiscreen_grids WHERE id=?", (_id(grid_id),)).rowcount > 0


def _address(value):
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_ADDRESS_LENGTH:
        raise GridError("Unknown Stash address")
    return value.strip()


def get_grid_size(address):
    """The grid size chosen last at this address, or None before Multiscreen first opened there."""
    stored = storage.get_metadata(GRID_SIZES, _address(address))
    return json.loads(stored) if stored else None


def save_grid_size(address, rows, columns):
    size = {"rows": _side(rows, "rows"), "columns": _side(columns, "columns")}
    storage.set_metadata(GRID_SIZES, _address(address), json.dumps(size))
    return size


def _ensure_layouts(connection):
    connection.execute("""CREATE TABLE IF NOT EXISTS dirty_multiscreen_layouts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        screens INTEGER NOT NULL,
        data TEXT NOT NULL,
        updated_at REAL NOT NULL
    )""")


def _layout(row):
    """Layouts are small, so each one travels with its list entry."""
    return {"id": row["id"], "name": row["name"], "screens": row["screens"], "updatedAt": row["updated_at"],
            "data": row["data"]}


def _screens(value):
    if not _whole(value) or not 1 <= int(value) <= MAX_SCREENS:
        raise GridError(f"A layout has between 1 and {MAX_SCREENS} screens")
    return int(value)


def _layout_row(connection, layout_id):
    row = connection.execute("SELECT * FROM dirty_multiscreen_layouts WHERE id=?",
                             (_id(layout_id, "layout"),)).fetchone()
    if row is None:
        raise GridError("This saved layout no longer exists")
    return row


def list_layouts():
    """Saved layouts by name, each with the layout itself."""
    with _connection(immediate=False) as connection:
        _ensure_layouts(connection)
        rows = connection.execute("SELECT * FROM dirty_multiscreen_layouts ORDER BY name COLLATE NOCASE, id")
        return [_layout(row) for row in rows]


def save_layout(name, screens, data, layout_id=None, now=None):
    """Add a layout, or replace an existing one when its ID is given."""
    values = (_name(name, "layout"), _screens(screens), _data(data, "Layout", MAX_LAYOUT_BYTES),
              time.time() if now is None else now)
    with _connection() as connection:
        _ensure_layouts(connection)
        if layout_id is None:
            count = connection.execute("SELECT COUNT(*) FROM dirty_multiscreen_layouts").fetchone()[0]
            if count >= MAX_LAYOUTS:
                raise GridError(f"At most {MAX_LAYOUTS} layouts can be saved. Delete one first")
            layout_id = connection.execute(
                "INSERT INTO dirty_multiscreen_layouts(name, screens, data, updated_at) VALUES (?, ?, ?, ?)",
                values).lastrowid
        else:
            _layout_row(connection, layout_id)
            connection.execute("UPDATE dirty_multiscreen_layouts SET name=?, screens=?, data=?, updated_at=? "
                               "WHERE id=?", (*values, _id(layout_id, "layout")))
        return _layout(_layout_row(connection, layout_id))


def rename_layout(layout_id, name):
    name = _name(name, "layout")
    with _connection() as connection:
        _ensure_layouts(connection)
        _layout_row(connection, layout_id)
        connection.execute("UPDATE dirty_multiscreen_layouts SET name=? WHERE id=?", (name, _id(layout_id, "layout")))
        return _layout(_layout_row(connection, layout_id))


def delete_layout(layout_id):
    with _connection() as connection:
        _ensure_layouts(connection)
        return connection.execute("DELETE FROM dirty_multiscreen_layouts WHERE id=?",
                                  (_id(layout_id, "layout"),)).rowcount > 0
