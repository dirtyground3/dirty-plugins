"""Grid sizes, saved grids and layouts for DirtyMultiscreen; standard library only."""

import dirty_multiscreen_grids as grids


def run(args):
    mode = args.get("mode")
    if mode == "gridSizeGet":
        return {"grid": grids.get_grid_size(args.get("address"))}
    if mode == "gridSizeSave":
        return {"grid": grids.save_grid_size(args.get("address"), args.get("rows"), args.get("columns"))}
    if mode == "gridList":
        return {"grids": grids.list_grids(args.get("keepRecent"))}
    if mode == "gridGet":
        return grids.get_grid(args.get("id"))
    if mode == "gridSave":
        return grids.save_grid(args.get("name"), args.get("rows"), args.get("columns"), args.get("data"),
                               args.get("id"))
    if mode == "gridRecent":
        return {"grid": grids.save_recent(args.get("name"), args.get("rows"), args.get("columns"),
                                          args.get("data"), args.get("keep"), args.get("id"))}
    if mode == "gridKeep":
        return grids.keep_grid(args.get("id"), args.get("name"), args.get("replaceId"))
    if mode == "gridRename":
        return grids.rename_grid(args.get("id"), args.get("name"))
    if mode == "gridDelete":
        return {"deleted": grids.delete_grid(args.get("id"))}
    if mode == "layoutList":
        return {"layouts": grids.list_layouts()}
    if mode == "layoutSave":
        return grids.save_layout(args.get("name"), args.get("screens"), args.get("data"), args.get("id"))
    if mode == "layoutRename":
        return grids.rename_layout(args.get("id"), args.get("name"))
    if mode == "layoutDelete":
        return {"deleted": grids.delete_layout(args.get("id"))}
    raise ValueError("Unsupported DirtyMultiscreen operation")


