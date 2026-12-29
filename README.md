# Markdown Lens

A fast, themeable Markdown viewer for Chrome and Firefox. Open any `.md` file — local or on
the web — and it is rendered with real typography, an optional live outline, syntax
highlighting, math and diagrams.

Free software by [Sungju Kwon](https://github.com/sungju). No account, no
tracking, and nothing sent anywhere.

## Features

**Themes**

- 20 document themes (GitHub, Solarized, Nord, Dracula, One, Gruvbox, Tokyo
  Night, Catppuccin, Rosé Pine, Sepia, Paper, Midnight, high contrast, …), each
  available in light and dark.
- All 258 highlight.js code themes are bundled, searchable from the toolbar with
  a live preview as you hover.
- Code themes can follow the document theme automatically, follow your own
  light/dark pair, or be pinned to one specific theme.
- Everything follows the OS light/dark setting by default, and `d` flips it.

**Rendering**

- CommonMark plus tables, task lists, footnotes, definition lists,
  abbreviations, subscript, superscript, `==mark==`, `++ins++`, emoji and
  optional attribute syntax.
- Math with KaTeX (`$…$`, `$$…$$` and `\begin{align}` environments).
- Diagrams with Mermaid, rethemed when you switch between light and dark.
- Admonitions: `::: note`, `::: warning`, `::: danger` and seven more, and
  GitHub alerts such as `> [!WARNING]`.
- Addresses become links; file names such as `setup.py` do not. `$HOME` and `$5`
  stay text.
- YAML, TOML and JSON front matter, shown as a table or as raw source.
- Output is sanitised with DOMPurify.

**Reading**

- Optional sticky outline that tracks your position, dockable left or right.
  Off by default; switch it on in Settings or the popup.
- Reading-progress bar, copy buttons on code blocks, optional line numbers,
  permalinks on headings, horizontally scrollable tables.
- Raw source view, also syntax highlighted.
- Translate the document from a list box in the toolbar, using Chrome's
  built-in on-device translator (Chrome 138 or later). The text never leaves
  your computer; code, math and diagrams stay as written. Chrome downloads a
  language pack the first time a language is used. Chrome only: Firefox has no
  such translator, so the list box does not appear there.
- Zoom in, zoom out and reset from the toolbar. Zoom scales images, tables and
  diagrams along with the text, and the level is remembered.
- Adjustable body and code font, text size, line height, content width and
  paragraph spacing, plus a custom CSS escape hatch.
- Scroll position is remembered per document when you reload, go back or reopen
  it, while a link opens at the top; print stylesheet included.

**Keyboard shortcuts**

| Key       | Action                 |
| --------- | ---------------------- |
| `o`       | Open or close the outline (when it is switched on) |
| `r`       | Toggle the raw source  |
| `d`       | Light / dark           |
| `+` / `-` | Zoom in / out          |
| `0`       | Reset zoom to 100%     |
| `Shift+P` | Print                  |
| `g` / `G` | Top / bottom           |

## Install

Markdown Lens runs in Chrome and Firefox, built from the same source.

| | Chrome | Firefox |
|---|---|---|
| Version | 128 or later (translation needs 138) | 140 or later |
| From a store | the Chrome Web Store (search for "Markdown Lens") | addons.mozilla.org, once Mozilla has reviewed it |
| Signed download | none needed | a signed `.xpi` from [GitHub Releases](https://github.com/sungju/MarkdownLens/releases/latest) (see [Install the signed download](#install-the-signed-download-in-firefox)) |
| From source | `npm run build`, then load `dist/` | `npm run release:firefox`, then load `dist-firefox/` |
| A source install survives a browser restart | yes | no, unless the package is signed (see [Keeping it installed](#keeping-it-installed-in-firefox)) |
| Guide | [Install in Chrome](#install-in-chrome) | [Install in Firefox](#install-in-firefox) |

A store install updates itself and needs none of the steps below. The steps are for installing from source.
If a store copy is installed too, turn one of the two off: they are separate extensions with separate settings,
and both would render the same pages. Then see [Check that it works](#check-that-it-works) and
[Updating](#updating). [What Firefox leaves out](#what-firefox-leaves-out) lists the three features Firefox
lacks.

### Get the source and its dependencies

You need [Node.js](https://nodejs.org) 20 or later and npm (check with `node --version`). The Firefox build
also uses the `zip` command, which macOS and Linux include.

```bash
git clone https://github.com/sungju/MarkdownLens.git
cd MarkdownLens
npm ci
```

Without Git, choose **Code → Download ZIP** on [GitHub](https://github.com/sungju/MarkdownLens), unzip it, and
run `npm ci` in the unzipped folder. `npm ci` installs the libraries the build bundles (markdown-it, highlight.js,
KaTeX, Mermaid and others) into `node_modules/`; nothing is installed outside the folder. Keep the folder where it
is: the browser loads the extension from the build inside it.

### Install in Chrome

1. Build the Chrome version:

   ```bash
   npm run build
   ```

   It ends with `output: dist/`.
2. Enter `chrome://extensions` in the address bar and turn on **Developer mode** in the top right. The **Load
   unpacked** button appears only after this.
3. Click **Load unpacked** and choose the `dist/` folder inside the source folder, not the source folder itself.
   Choosing the wrong one gives a "Manifest file is missing" error.
4. The **Markdown Lens** card appears, and a welcome tab opens. Make sure the card's switch is on.
5. To render files from your own disk, click **Details** on the card and turn on **Allow access to file URLs**.
   Chrome keeps that off for every extension until you ask for it. If you would rather not, open the bundled
   viewer (the welcome tab's **Open a sample document**) and drag files onto it.
6. Open the puzzle-piece (Extensions) menu and pin **Markdown Lens**, for quick access to the popup.

### Install the signed download in Firefox

Mozilla has signed this file, so release Firefox keeps it installed across restarts. Nothing needs to be built.

1. Open [the latest release](https://github.com/sungju/MarkdownLens/releases/latest) and download
   `markdown-lens-firefox-<version>.xpi` under **Assets**. Firefox saves it to your Downloads folder instead of
   installing it, because GitHub serves it as a plain download.
2. Open `about:addons`, click the gear menu, choose **Install Add-on From File…** and pick the `.xpi`. (Dragging
   the file onto a Firefox window does the same.)
3. Click **Add** when Firefox asks, then follow [step 4](#4-allow-local-files) and [step 5](#5-pin-it) below.

If you loaded Markdown Lens as a temporary add-on before, remove that one in `about:debugging` first: both have
the same ID. A newer signed download installs over the old one the same way, and your settings are kept.

### Install in Firefox

Firefox loads a **Firefox package**: the same bundle as Chrome, with only `manifest.json` rewritten
(`scripts/firefox.mjs`).

#### 1. Build the Firefox package

```bash
npm run release:firefox
```

It ends with `releases/markdown-lens-firefox-<version>.zip (unpacked copy in dist-firefox/)`. You can load
either the ZIP or `dist-firefox/manifest.json`.

#### 2. Open the debugging page
Type `about:debugging#/runtime/this-firefox` in the address bar and press Return. (Or open `about:debugging` and
click **This Firefox** on the left.)

#### 3. Load the package
1. Under **Temporary Extensions**, click **Load Temporary Add-on…**.
2. Choose the ZIP, or `manifest.json` inside `dist-firefox/`. Do not choose `dist/manifest.json` (Chrome's) or
   `src/manifest.json`: their background script is set up the Chrome way, which Firefox does not run.
3. A **Markdown Lens** entry appears under Temporary Extensions, with **Reload** and **Remove** buttons. Its
   Extension ID is `markdown-lens@sungju.github.io`. A welcome tab opens.

#### 4. Allow local files
To render files from your own disk, open `about:addons`, click **Markdown Lens**, then the **Permissions and
data** tab, and turn on **Access local files on your computer**. Firefox decides for itself whether to show a
local `.md` file or offer to download it; if it offers a download, drag the file onto the bundled viewer instead
(the welcome tab's **Open a sample document**).

#### 5. Pin it
Click the puzzle-piece (Extensions) button on the toolbar, then the gear next to **Markdown Lens** → **Pin to
Toolbar**.

#### A temporary add-on goes away when Firefox quits
Firefox removes a temporary add-on when it quits, and with it, most likely, your settings. After each restart,
repeat steps 2 and 3 and set your themes again.

#### Keeping it installed in Firefox
Release Firefox installs an add-on permanently only if Mozilla has signed it:

- **From addons.mozilla.org**, once the listing is live: install it there and it updates itself. `AMO.md` has the
  listing material and the source archive AMO asks for; a clean checkout rebuilds `dist-firefox/` byte for byte.
- **A signed `.xpi`:** download it from [GitHub Releases](https://github.com/sungju/MarkdownLens/releases/latest)
  and install it as in [Install the signed download](#install-the-signed-download-in-firefox).
- **Firefox Developer Edition or Nightly** (and, by Mozilla's older notes, ESR) can install an unsigned
  package: in `about:config` set `xpinstall.signatures.required` to `false`, then use **Install Add-on From
  File…** with the ZIP. This turns off signature checks for every add-on in that browser, and company policy may
  lock the setting. Decide whether that is acceptable before doing it.

### Check that it works

1. Open https://raw.githubusercontent.com/sungju/MarkdownLens/main/README.md. It should appear as a formatted
   document with a toolbar at the top, not as plain text.
2. Press `d` to switch between light and dark, and `o` to show or hide the outline.
3. For local files, open any `.md` file from your disk, or reload one that is already open.

If a web page stays plain text, check that its address ends in `.md` (or another Markdown extension): other pages
are rendered only after you turn on **Scan every page for Markdown** in Settings. If a local file stays plain text, check the
file access setting (Chrome step 5, Firefox step 4).

### Updating

- **Store installs** update themselves.
- **Chrome from source:** run `git pull`, `npm ci` and `npm run build`. Press the reload button (↻) on the card at
  `chrome://extensions`, and reload any Markdown pages that are open. Your settings are kept.
- **Firefox from source:** run `git pull`, `npm ci` and `npm run release:firefox`. If Markdown Lens is still
  loaded, press **Reload** on its entry in `about:debugging`; otherwise load it as in step 3. A signed `.xpi` is
  updated by installing the new one from file.

From a ZIP, replace the source files with the new ones instead of `git pull`.

### What Firefox leaves out

- **Translation.** It uses Chrome's on-device Translator API, which Firefox does not have, so the list box does
  not appear.
- **The `text/markdown` fix.** Firefox's declarativeNetRequest cannot match on response headers, so documents a
  server sends as `text/markdown` are not rewritten. Scanning every page still works once access is granted.
- **Scroll memory** on `file://` and web documents. Firefox does not open session storage to content scripts, so
  the position is not kept across reloads.

## Permissions

| Permission                           | Why                                                             |
| ------------------------------------ | --------------------------------------------------------------- |
| `storage`                            | Save your settings, and sync them between your own machines.    |
| `scripting`                          | Register the scanner used by the optional "every page" mode.    |
| `file:///*` content script           | Render Markdown files you open from disk.                       |
| `*://*/*.md` and friends             | Render Markdown files served over the web.                      |
| `*://*/*` (optional, off by default) | "Scan every page" mode and the `text/markdown` content-type fix. |

The broad host permission is never requested at install time. It is only
granted if you turn on one of those two options in Settings, and revoking it
turns them back off.

Nothing is ever sent anywhere. Every library, stylesheet and font is bundled
in the package — see [PRIVACY.md](PRIVACY.md).

## Development

```bash
npm run build          # development build with source maps → dist/
npm run watch          # rebuild on change
npm test               # headless Chrome end-to-end smoke test
npm run release        # minified build + releases/markdown-lens-<version>.zip
npm run serve          # local server for the manual checks the harness cannot do
npm run icons          # redraw the PNG icons
npm run promo          # redraw the 440×280 store promo tile
npm run id             # print the extension id Chrome derives from dist/
```

See [AGENTS.md](AGENTS.md) for the reasoning behind the project's less obvious
decisions, and the conventions to follow when changing them.

`npm test` installs `dist/` into a throwaway Chrome profile, serves
`test/fixture.md` over localhost, and checks the rendered DOM of the
content-script path and all four extension pages — failing on any console error.
Screenshots of each pass land in `test/screenshots/`.

Chrome no longer honours `--load-extension`, so the harness installs the
extension over the DevTools protocol instead. That needs a real Chrome; set
`CHROME_PATH` if yours is not at the macOS default location.

### Layout

```
src/
  manifest.json      Extension manifest (MV3)
  background.js      Service worker: optional permissions, session storage
  content/loader.js  Decides whether a page is Markdown, then loads the app
  app/               The viewer: render pipeline, shell, outline, theming
  lazy/              KaTeX and Mermaid, imported only when a document needs them
  pages/             Settings, popup, welcome and the standalone viewer
  common/            Settings storage and the document theme catalogue
  assets/            Stylesheets
scripts/
  build.mjs          esbuild bundling, code-theme index, asset copying
  make-icons.mjs     Draws and encodes the PNG icons with no native deps
  smoke.mjs          End-to-end test
  package.mjs        Builds the Web Store zip
  firefox.mjs        Derives the Firefox package from dist/
```

The code-theme catalogue in `src/generated/hljs-themes.js` is written by the
build: it reads every stylesheet shipped with `@highlightjs/cdn-assets`, parses
the `.hljs` background colour and classifies the theme as light or dark from its
relative luminance. Do not edit it by hand.

## Built with

[markdown-it](https://github.com/markdown-it/markdown-it) ·
[highlight.js](https://highlightjs.org) ·
[KaTeX](https://katex.org) ·
[Mermaid](https://mermaid.js.org) ·
[DOMPurify](https://github.com/cure53/DOMPurify) ·
[js-yaml](https://github.com/nodeca/js-yaml) ·
[esbuild](https://esbuild.github.io)

## Licence

MIT — see [LICENSE](LICENSE). Bundled libraries keep their own licences.

Support: <https://github.com/sungju/MarkdownLens/issues>
