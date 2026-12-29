# Firefox Add-ons (AMO) listing — Markdown Lens

Copy for the AMO Developer Hub, in the order its submission pages ask for it.
Not shipped in the package. The Chrome Web Store listing is `STORE.md`.

Developer Hub: https://addons.mozilla.org/developers/addon/submit/distribution

## Prepare

```bash
npm ci
npm run release:firefox                 # releases/markdown-lens-firefox-<version>.zip
git archive -o releases/markdown-lens-<version>-source.zip HEAD
node scripts/smoke.mjs --keep --firefox-shots   # test/screenshots-firefox/
```

Commit before archiving, so the source ZIP is exactly the commit the package
was built from. A clean checkout rebuilds `dist-firefox/` byte for byte (checked
with Node 26.12 and npm 11.20 on macOS).

## 1. How to distribute

**On this site** (listed).

For an update, open
https://addons.mozilla.org/developers/addon/markdown-lens-viewer/versions/submit/upload-listed
and check that the page says "On this site" before choosing a file. The form
can open on "On your own" instead, as it did for 1.0.7 after the agreement
page, and a self-distributed upload uses up the version number.

## 2. Upload version

| Field | Value |
|---|---|
| File | `releases/markdown-lens-firefox-<version>.zip` |
| Compatible platforms | Leave as offered. Firefox for Android is ticked and locked, because the manifest declares `gecko_android` (see `scripts/firefox.mjs`); every listed version so far includes it |

Expect no errors. The 21 warnings are explained in the reviewer notes below.

## 3. Source code

**Yes.** The package is bundled and minified with esbuild, so AMO needs the
source. Upload `releases/markdown-lens-<version>-source.zip`.

For 1.0.7 and 1.0.8 the form skipped this step and went straight to the notes.
Opening `…/versions/submit/<id>/source` brought it back, but its Continue button
then submitted the version without the notes. If that happens, choose **Edit
version** on the last page, add the version notes and the notes to reviewer
there, and check that Source code shows "View current".

## 4. Describe add-on

| Field | Value |
|---|---|
| Name | Markdown Lens |
| Add-on URL | `markdown-lens` (if taken: `markdown-lens-viewer`) |
| Summary | From the Firefox manifest: "Render Markdown files beautifully in Firefox. 20 document themes, every highlight.js code theme, math, diagrams, and a live outline." |
| Description | The text below |
| This add-on is experimental | No |
| Requires payment, non-free services or software | No |
| Categories | Appearance; Web Development |
| Support email | Leave empty |
| Support website | https://github.com/sungju/MarkdownLens/issues |
| License | MIT/X11 License |
| This add-on has a privacy policy | Leave unticked. Nothing is collected, the manifest declares `data_collection_permissions: none`, and `PRIVACY.md` describes the Chrome version (Translator, Chrome sync) |
| Notes to reviewer | The text below |

The description is written as sentences rather than lists of names, for the
same reason as the Chrome listing (`STORE.md`). It leaves out translation and
the `text/markdown` fix, which the Firefox version does not have.

### Description

```
Markdown Lens turns Markdown files into clean, readable documents the moment you open them, right in your browser. Your documents are never uploaded and never leave your browser.

CHOOSE HOW YOUR DOCUMENTS LOOK
• Twenty document themes, each in a light and a dark version, including high-contrast options for easier reading.
• Every highlight.js code colour scheme is included. Search them from the toolbar and preview each one on your own code before you choose.
• Code colours can follow the document theme, use their own light and dark pair, or stay on one favourite. Press D to switch between light and dark at any time.
• Adjust the fonts, text size, line spacing and page width, or add your own CSS.

FULL MARKDOWN SUPPORT
• Tables, task lists, footnotes and the other common Markdown extensions.
• Mathematical notation, typeset with KaTeX.
• Flowcharts and other diagrams written in Mermaid, coloured to match the current theme.
• Callout boxes for notes, tips and warnings, including GitHub alerts.
• Document metadata at the top of a file is shown as a neat table.

MADE FOR READING
• An optional outline of the headings that follows your position. Switch it on in Settings and dock it on either side.
• A reading-progress bar, a copy button on every code block and optional line numbers.
• Zoom in and out from the toolbar. Images, tables and diagrams grow along with the text, and the level is remembered.
• A source view that shows the original Markdown with syntax colouring.
• Pages print cleanly.

PRIVATE BY DESIGN
Markdown Lens never sends your documents anywhere and downloads no code. Everything it needs is inside the extension. Nothing about you is collected, and there is no account to create.

Editing a file on a local server? It refreshes as you save. Documents on other sites are only re-read when you press Reload.

To read files from your own disk, allow access to local files in about:addons → Markdown Lens → Permissions. Prefer not to? Drag a file onto the bundled viewer instead.

Free software by Sungju Kwon. https://github.com/sungju/MarkdownLens
```

### Notes to reviewer

Replace `<commit>` with the commit the source ZIP was made from.

```
Source: the attached source ZIP is `git archive` of https://github.com/sungju/MarkdownLens at commit <commit>.

Build (tested with Node 26.12, npm 11.20, macOS; output is byte-identical to the uploaded package):
  npm ci
  npm run release:firefox
The package is then in dist-firefox/ (and zipped in releases/). scripts/build.mjs bundles with esbuild; scripts/firefox.mjs copies dist/ and rewrites only manifest.json for Firefox.

Bundled libraries (exact versions in package-lock.json): markdown-it and its plugins, highlight.js, KaTeX, Mermaid, DOMPurify, js-yaml.

Linter warnings:
- Function constructor / eval: lodash-es (`Function("return this")`), cytoscape and @mermaid-js/parser, all in Mermaid's dependency tree. Mermaid is loaded only when a document contains a diagram.
- innerHTML in our own code: the rendered document is DOMPurify output (src/app/render.js), the source view is highlight.js output, the toolbar icons are constant SVG strings (src/app/shell.js), and diagrams are Mermaid SVG rendered with securityLevel "strict" (src/lazy/mermaid.js). The other innerHTML warnings are inside d3-selection, DOMPurify, highlight.js and Mermaid. The content.js warning is a dynamic import of the extension's own app/main.js.

Permissions: storage (display settings), scripting (registers the optional "scan every page" content script only after the user grants the optional *://*/* host permission in Settings). Content scripts run on file:///* and URLs ending in Markdown extensions (*.md and similar), read the page text and render it in place.

No remote code and no analytics. The only network activity is live reload, which re-reads the open document only when it is on localhost.

To test: open https://raw.githubusercontent.com/sungju/MarkdownLens/main/README.md, which should render as a themed document with an outline toggle, code highlighting and a toolbar. Settings (about:addons → Markdown Lens → Options) has a live preview. The welcome page's "Open a sample document" button shows a document with math and a Mermaid diagram.
```

## After submitting: Edit Product Page

| Field | Value |
|---|---|
| Icon | `icons/icon-128.png` (or let AMO use the manifest icon) |
| Screenshots | From `test/screenshots-firefox/`, in this order: `content-script.png`, `content-script-dark-code.png`, `content-script-math.png`, `options.png`, `code-theme-picker.png` (all 1280×800, translate list box removed) |
| Homepage | https://github.com/sungju/MarkdownLens |
| Tags | AMO offers only a fixed checklist (ad blocker, dark mode, privacy, …) with nothing for Markdown; "dark mode" is the only near fit |
