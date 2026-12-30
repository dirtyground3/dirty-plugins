# DirtyUI

DirtyUI gives Stash's own pages the look of your Dirty Plugins theme and lets you arrange cards, the menu bar and the
filter bar. It keeps every page Stash draws. The other Dirty plugins do not need it.

Install **DirtyUI** from the [package source](../../README.md#installation-from-stash), then refresh the Stash page. Its
settings are in **Settings → Dirty Plugins → DirtyUI** and save automatically.

## Features

### Theme

- Stash's pages, menus and dialogs use the theme you choose for Dirty Plugins. **StockStash** keeps Stash's own colours.
- **Theme** in the header switches the theme from any page.
- Stash's menu pages have icons that match the theme. An icon that another plugin adds in a single colour gets two of the
  theme's; one with colours of its own keeps them.
- **Fine-tune → Pages** leaves the colours to Stash or another theme plugin. DirtyUI then only arranges cards and bars.

### Cards

- Pick a look with one click: **Clean**, **Only pictures**, **Detailed** or **Like Stash**. A look changes the cards, but
  not the number of columns or which rating they show. Once you change something the cards have **Yours**, which is kept
  while you try the others.
- **Fine-tune** has a tab for all cards, one for scenes and one for performers. Click anything on the card in the preview
  to move it, change its size or hide it, and choose **Hover** for what shows while you point at a card.
- **Masonry** gives every picture its own shape, without gaps; **Rows** gives all cards the same one. The number of columns
  is the most there are: a narrow window has fewer.
- Studios and tags have compact cards. A tag without a picture is only its name and counts.

### Lists

- Lists load more as you scroll, and going back returns to the card you left.
- The filter bar stands above the list or in the menu bar, where it has room. Hide or reorder its tools and the filters
  beside the list.
- On phones the bar is one row; its arrow opens the other tools.

### Menu bar

- Pages show icons, names or both. Click an entry in the settings to hide it, drag it to move it.
- The buttons of your other Dirty plugins are listed too, also while they are turned off. Clicking one that is off turns
  it on in its own plugin's settings.
- Phones, and any window narrower than 1200 pixels, can have their own.

## How it works

DirtyUI adds to Stash's components and styles them; it replaces none. It also turns on Bootstrap's `flip` option, so that
labels and small windows open where the window has room for them.

`stash-colors.css` repeats Stash's own colour rules with theme colours. After a Stash update, regenerate it from a
running Stash and review the colours it lists as unmapped:

```powershell
node plugins/DirtyUI/generate-colors.mjs http://localhost:9999
```

The other stylesheets are handwritten: `dirtyUI.css` for colour roles and shapes, `display.css` for cards and the menu
bar, and `filters.css` for lists.

## License

DirtyUI is licensed under [AGPL-3.0](LICENSE), as Stash is, because its colour rules come from Stash's stylesheet.
