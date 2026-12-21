# Themes

bb custom themes: plain CSS, not plugins. bb reads each one from
`<bb theme dir>/<id>/theme.css`, and the folder name is the theme id.

| Theme | Look |
| --- | --- |
| [`zeron`](zeron/theme.css) | Geist type and compact rounded corners in light and dark modes. Your messages have cobalt bubbles with a dark highlight for selected text. Replies use neutral bubbles for prose. Code blocks, tables and figures in replies span the full chat column. |

## Install

Download the theme into bb's theme directory and turn it on:

```sh
d="$(bb theme dir)/zeron"
mkdir -p "$d"
curl -fsSL https://raw.githubusercontent.com/ivan-anchev/bb-plugins/main/themes/zeron/theme.css -o "$d/theme.css"
bb theme set zeron
```

Run the same commands again to update it. `bb theme reset` goes back to bb's
default.
