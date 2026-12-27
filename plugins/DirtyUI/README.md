# DirtyUI

DirtyUI gives Stash's own pages the look of the Dirty Plugins theme. It keeps every page Stash draws:
it changes colours and shapes and adds a few small things, and removes nothing.

## Features

- Stash's pages, menus and dialogs use the theme you choose for Dirty Plugins. **StockStash** keeps Stash's own colours.
- **Theme** in the header switches the theme from any page.
- Scene cards show the performers' names.

## How it works

`stash-colors.css` repeats Stash's own colour rules with theme colours. After a Stash update, regenerate it from a
running Stash and review the colours it lists as unmapped:

```powershell
node plugins/DirtyUI/generate-colors.mjs http://localhost:9999
```

`dirtyUI.css` holds the handwritten part: the colour roles, shapes and the additions.

## License

DirtyUI is licensed under [AGPL-3.0](LICENSE), as Stash is, because its colour rules come from Stash's stylesheet.
