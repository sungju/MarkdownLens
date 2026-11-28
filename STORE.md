# Chrome Web Store listing — Markdown Lens

Copy for the developer dashboard. Not shipped in the package.

## Basics

- **Name:** Markdown Lens
- **Category:** Developer Tools (secondary: Productivity)
- **Language:** English
- **Developer:** Sungju Kwon (personal developer account)
- **Price:** Free, no in-app purchases
- **Website:** https://github.com/sungju/MarkdownLens
- **Support URL:** https://github.com/sungju/MarkdownLens/issues
- **Privacy policy URL:** https://github.com/sungju/MarkdownLens/blob/main/PRIVACY.md

## Short description (132 characters max)

The store shows the manifest's `description` as the summary, so this must
match `src/manifest.json` word for word; `npm run store-kit` refuses to build
if it does not.

> Render Markdown files beautifully in Chrome. 20 document themes, every
> highlight.js code theme, math, diagrams, and a live outline.

(131 characters.)

## Detailed description

Write this as sentences, not lists of names. The first submission was
rejected for keyword spam because one bullet listed the document themes by
name; `npm run store-kit` now refuses copy with long comma-separated runs.

> Markdown Lens turns Markdown files into clean, readable documents the moment
> you open them, right in your browser. Your documents are never uploaded and
> never leave your browser.
>
> CHOOSE HOW YOUR DOCUMENTS LOOK
> • Twenty document themes, each in a light and a dark version, including
>   high-contrast options for easier reading.
> • Every highlight.js code colour scheme is included. Search them from the
>   toolbar and preview each one on your own code before you choose.
> • Code colours can follow the document theme, use their own light and dark
>   pair, or stay on one favourite. Press D to switch between light and dark
>   at any time.
> • Adjust the fonts, text size, line spacing and page width, or add your own
>   CSS.
>
> FULL MARKDOWN SUPPORT
> • Tables, task lists, footnotes and the other common Markdown extensions.
> • Mathematical notation, typeset with KaTeX.
> • Flowcharts and other diagrams written in Mermaid, coloured to match the
>   current theme.
> • Callout boxes for notes, tips and warnings, including GitHub alerts.
> • Document metadata at the top of a file is shown as a neat table.
>
> MADE FOR READING
> • An optional outline of the headings that follows your position. Switch it
>   on in Settings and dock it on either side.
> • A reading-progress bar, a copy button on every code block and optional
>   line numbers.
> • Zoom in and out from the toolbar. Images, tables and diagrams grow along
>   with the text, and the level is remembered.
> • A source view that shows the original Markdown with syntax colouring.
> • Read a document in another language with the translator built into
>   Chrome. It runs on your computer, and code and formulas stay as written.
> • Your place in each document is remembered, and pages print cleanly.
>
> PRIVATE BY DESIGN
> Markdown Lens never sends your documents anywhere and downloads no code.
> Everything it needs is inside the extension. Translation runs on your
> computer too; Chrome fetches a language pack the first time you use one.
> Nothing about you is collected, and there is no account to create.
>
> Editing a file on a local server? It refreshes as you save. Documents on
> other sites are only re-read when you press Reload.
>
> To read files from your own disk, turn on "Allow access to file URLs" on the
> extension's details page. Chrome keeps that off until you ask. Prefer not
> to? Drag a file onto the bundled viewer instead.
>
> Free software by Sungju Kwon. https://github.com/sungju/MarkdownLens

## Permission justifications

Paste these into the dashboard's permission-justification fields.

**storage**
> Saves the user's own display preferences (theme, fonts, layout, feature
> toggles) so documents render consistently, and syncs them across the user's
> signed-in Chrome profiles. No other data is stored.

**scripting**
> Registers and unregisters the optional "scan every page" content script at
> runtime, so that script only exists when the user has explicitly enabled the
> feature and granted the matching host permission.

**declarativeNetRequestWithHostAccess (optional)**
> Not requested at install. Requested only when the user presses "Grant
> access" next to "Scan every page for Markdown" in Settings. It adds one
> dynamic rule that rewrites the Content-Type response header of documents
> served as text/markdown or text/x-markdown to text/plain, so Chrome displays them instead of
> downloading them. No requests are blocked, redirected or inspected.

**Host permission `*://*/*` (optional)**
> Not requested at install. Requested only when the user presses "Grant
> access" next to "Scan every page for Markdown" in Settings. It lets the
> extension check plain-text pages to see whether they are Markdown and render
> them, and lets the Content-Type rule above apply. Revoking it turns the
> feature off.

**Content scripts on `file:///*` and `*://*/*.md` (and other Markdown
extensions)**
> Reads the text of a Markdown document in order to render it in place. The
> text never leaves the browser.

**Remote code**
> None. The extension executes no remote code; every script, stylesheet and
> font is bundled in the package.

**Data usage disclosures**
> Does not collect or use any of the listed data types. Certify all three:
> no selling to third parties, no use unrelated to the single purpose, no use
> for creditworthiness or lending.

## Single purpose statement

> Markdown Lens renders Markdown documents as formatted, themeable pages in the
> browser.

## Assets to prepare

| Asset | Size | Notes |
| ----- | ---- | ----- |
| Store icon | 128×128 PNG | `icons/icon-128.png` |
| Screenshot 1 | 1280×800 | A document in GitHub Light with the outline open — `test/screenshots/content-script.png` is the right composition. |
| Screenshot 2 | 1280×800 | The same document in GitHub Dark, scrolled to the code blocks — `content-script-dark-code.png`. |
| Screenshot 3 | 1280×800 | Math and the Mermaid diagram — `content-script-math.png`. |
| Screenshot 4 | 1280×800 | Settings with the live preview — `options.png`. |
| Screenshot 5 | 1280×800 | The code-theme picker open — `code-theme-picker.png`. |
| Small promo tile | 440×280 | `store/promo-440x280.png`. Optional, but needed to be considered for featuring. |

Run `npm test` to regenerate the screenshots. They are captured at 1280×800
and can be uploaded as they are. `test/screenshots/` is not committed, so the
test run is the only way to get them; the promo tile is committed and only
needs `npm run promo` if the branding changes.

Note that `popup.png` is 320×520 and is not a store screenshot — the store
rejects anything that is not 1280×800 or 640×400.

## Browser support

`minimum_chrome_version` is **128**. The binding constraint is the
content-type rule: rewriting `text/markdown` responses relies on
declarativeNetRequest *response header* conditions, which Chrome only
supports from 128. On an older browser that feature would fail silently
while the listing advertised it, so the manifest excludes those versions
rather than under-deliver. Chrome is well past 154, so in practice this
excludes nobody.

## Release checklist

1. Bump `version` in `package.json`, `package-lock.json` and
   `src/manifest.json`.
2. `npm test` — every check green.
3. `npm run release` — produces `releases/markdown-lens-<version>.zip`.
4. Update the listing copy above if features changed.
5. `npm run store-kit` — gathers the zip, screenshots, icon, promo tile and
   paste-ready text into `releases/store-kit-<version>/`, with an `UPLOAD.md`
   that maps each file to its dashboard field. Upload from there, submit.

### Dashboard fields that live outside this repo

- **Privacy policy URL** — <https://github.com/sungju/MarkdownLens/blob/main/PRIVACY.md>.
  The dashboard requires one even though the extension collects nothing.
  That page is `PRIVACY.md` as it stands on `main`, so a change to it is not
  public until it is pushed: push before submitting.
- **Support URL** — <https://github.com/sungju/MarkdownLens/issues>.
- **Category** — Developer Tools.
- **Publisher name** — comes from the developer account, not the package. Set
  it to Sungju Kwon on the dashboard's Account page before submitting.
- **Official URL** — leave as None. It only offers sites verified in Search
  Console, and the Homepage URL field covers the project page.
