/**
 * End-to-end smoke test.
 *
 * Loads dist/ into a headless Chrome, visits the content-script path and every
 * extension page over the DevTools protocol, asserts the rendered DOM and
 * fails on any console error or uncaught exception. Screenshots land in
 * test/screenshots/ so the layout can be eyeballed afterwards.
 *
 *   node scripts/smoke.mjs              # all pages
 *   node scripts/smoke.mjs --keep       # leave the screenshots, print paths
 *   node scripts/smoke.mjs --firefox-shots  # screenshots for the Firefox listing
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const FIXTURES = path.join(ROOT, 'test');
// Firefox has no Translator API, so its listing must not show the translate
// list box. The DOM is shared with the content script's world, so removing the
// box just before each capture shows the toolbar Firefox users actually get.
const FIREFOX_SHOTS = process.argv.includes('--firefox-shots');
const SHOTS = path.join(FIXTURES, FIREFOX_SHOTS ? 'screenshots-firefox' : 'screenshots');
const PROFILE = path.join(ROOT, '.smoke-profile');

const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// The Chrome Web Store accepts screenshots at exactly 1280×800, so the shots
// this harness captures can be uploaded without being cropped first. It stays
// clear of the viewer's 1100px breakpoint, so the outline is still docked.
const VIEWPORT = { width: 1280, height: 800 };

/** Chrome derives an unpacked extension's id from its absolute path. */
function extensionId(dir) {
  const digest = createHash('sha256').update(dir, 'utf8').digest('hex').slice(0, 32);
  return [...digest].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/* ------------------------------------------------------------ fixture host */

const MIME = {
  '.md': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

async function startFixtureServer() {
  const server = createServer(async (req, res) => {
    const name = path.basename(new URL(req.url, 'http://x').pathname);
    const file = path.join(FIXTURES, name);
    if (!existsSync(file) || !file.startsWith(FIXTURES)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(name)] || 'text/plain' });
    res.end(await readFile(file));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}

/* ------------------------------------------------------------------- chrome */

/**
 * Chrome no longer honours --load-extension, so the extension is installed at
 * runtime with Extensions.loadUnpacked. That command is only exposed over the
 * debugging pipe, which is why this does not use the HTTP endpoint.
 */
async function launchChrome() {
  await rm(PROFILE, { recursive: true, force: true });

  const child = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--enable-unsafe-extension-debugging',
    '--remote-debugging-pipe',
    `--user-data-dir=${PROFILE}`,
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)));

  if (!child.stdio[3] || !child.stdio[4]) {
    child.kill('SIGKILL');
    throw new Error(`Chrome did not open the debugging pipe.\n${stderr.join('')}`);
  }

  return { child, stderr };
}

/* --------------------------------------------------------- devtools client */

/** Minimal CDP client speaking the NUL-delimited JSON pipe protocol. */
class Devtools {
  #write;
  #nextId = 1;
  #pending = new Map();
  #listeners = new Set();

  static connect(child) {
    const client = new Devtools();
    const [, , , outgoing, incoming] = child.stdio;
    client.#write = (text) => outgoing.write(`${text}\0`);

    let buffer = '';
    incoming.on('data', (chunk) => {
      buffer += chunk;
      let end = buffer.indexOf('\0');
      while (end !== -1) {
        client.#receive(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        end = buffer.indexOf('\0');
      }
    });

    return client;
  }

  #receive(raw) {
    const message = JSON.parse(raw);
    if (message.id !== undefined) {
      const entry = this.#pending.get(message.id);
      if (!entry) return;
      this.#pending.delete(message.id);
      if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
      else entry.resolve(message.result);
      return;
    }
    for (const listener of this.#listeners) listener(message);
  }

  on(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  send(method, params = {}, sessionId) {
    const id = this.#nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.#write(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, method });
      setTimeout(() => {
        if (!this.#pending.delete(id)) return;
        reject(new Error(`${method} timed out`));
      }, 30_000);
    });
  }

}

/* ------------------------------------------------------------------ checks */

/**
 * Rough luminance test for the colour strings getComputedStyle returns.
 * A fully transparent colour is not dark — it means nothing was painted.
 */
function isDark(colour) {
  const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/.exec(colour || '');
  if (!match) return false;
  const [r, g, b, a = 1] = match.slice(1).map((n) => (n === undefined ? 1 : Number(n)));
  if (a < 0.5) return false;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.4;
}

/**
 * Each probe runs in the page and returns a plain object; the matching
 * `expect` turns it into pass/fail lines.
 */
/*
 * Stands in for Chrome's on-device models, which a test profile would have to
 * download first. The real API's shape, with a translation anyone can spot.
 */
function fakeTranslator() {
  class FakeDetector {
    static async availability() { return 'available'; }
    static async create() { return new FakeDetector(); }
    async detect() { return [{ detectedLanguage: 'en', confidence: window.__unsure ? 0.2 : 0.99 }]; }
  }
  class FakeTranslator {
    static async availability({ targetLanguage }) { return targetLanguage === 'sv' ? 'unavailable' : 'available'; }
    static async create(options) {
      // The first download is refused the way Chrome refuses one whose
      // click has expired, when a test asks for that.
      if (window.__refuseOnce) {
        window.__refuseOnce = false;
        throw new DOMException('Requires a user gesture', 'NotAllowedError');
      }
      return Object.assign(new FakeTranslator(), { options });
    }
    async translate(text) {
      if (window.__slow) await new Promise((resolve) => setTimeout(resolve, 20));
      return `«${this.options.targetLanguage}» ${text}`;
    }
  }
  Object.defineProperty(window, 'Translator', { value: FakeTranslator, configurable: true, writable: true });
  Object.defineProperty(window, 'LanguageDetector', { value: FakeDetector, configurable: true, writable: true });
}

const chooseLanguage = (code) => ({
  expression: `(() => { const s = document.querySelector('.mdl-translate-select'); s.value = ${JSON.stringify(code)}; s.dispatchEvent(new Event('change')); })()`,
  wait: 1200,
});

/*
 * Scroll memory across navigations. sessionStorage carries the readings, since
 * every step replaces the page. The link is noreferrer because that is what a
 * file:// link looks like to the page it opens: no referrer at all.
 */
const settleScroll = (top) => ({
  expression: `window.scrollTo({ top: ${top}, behavior: 'instant' })`, wait: 700,
});
const noteScroll = (name) => ({
  expression: `sessionStorage.setItem(${JSON.stringify(name)}, location.pathname + ' ' + Math.round(scrollY))`, wait: 50,
});
const followLink = (href, parent) => ({
  expression: `(() => {
    const link = Object.assign(document.createElement('a'), { href: ${JSON.stringify(href)}, rel: 'noreferrer', textContent: 'next' });
    document.querySelector(${JSON.stringify(parent)}).append(link);
    link.click();
  })()`,
  wait: 1500,
});

const PAGES = [
  {
    name: 'content-script',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 3000,
    seed: { toc: true },
    shots: [
      { suffix: '-admonitions', anchor: '#admonitions' },
      { suffix: '-code', anchor: '#code-blocks' },
      { suffix: '-math', anchor: '#math' },
    ],
    probe: () => ({
      booted: !!document.querySelector('.mdl-root'),
      title: document.title,
      headings: document.querySelectorAll('.mdl-content h1, .mdl-content h2').length,
      outline: document.querySelectorAll('.mdl-toc nav a').length,
      codeBlocks: document.querySelectorAll('.mdl-code-block').length,
      highlighted: document.querySelectorAll('.mdl-content .hljs .hljs-keyword').length,
      copyButtons: document.querySelectorAll('.mdl-code-block button').length,
      frontMatter: document.querySelectorAll('.mdl-frontmatter-table tr').length,
      admonitions: document.querySelectorAll('.mdl-admonition').length,
      tasks: document.querySelectorAll('.mdl-content input[type=checkbox]').length,
      tables: document.querySelectorAll('.mdl-table-wrap table').length,
      math: document.querySelectorAll('.katex').length,
      diagrams: document.querySelectorAll('.mdl-diagram svg').length,
      footnotes: document.querySelectorAll('.footnotes li').length,
      emoji: document.querySelector('.mdl-content')?.textContent.includes('\u{1F680}'),
      details: document.querySelectorAll('.mdl-content details').length,
      theme: document.documentElement.dataset.mdlTheme,
      codeThemeHref: document.getElementById('mdl-css-code')?.getAttribute('href') || '',
      rawScript: !!document.querySelector('body > pre'),
      translateBox: !!document.querySelector('.mdl-toolbar select.mdl-translate-select'),
      visibility: getComputedStyle(document.documentElement).visibility,
      prebootStyle: !!document.getElementById('mdl-preboot-hide'),
      firstHeadingBox: (() => {
        const h = document.querySelector('.mdl-content h1');
        if (!h) return null;
        const box = h.getBoundingClientRect();
        return { w: Math.round(box.width), h: Math.round(box.height) };
      })(),
      // What the clipboard would receive for a heading. The permalink marker
      // is decorative, so it must not come along for the ride.
      headingSelection: (() => {
        const h = document.querySelector('.mdl-content h2');
        if (!h) return '';
        const range = document.createRange();
        range.selectNode(h);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const text = selection.toString();
        selection.removeAllRanges();
        return text.trim();
      })(),
      // What Cmd+A → Cmd+C actually puts on the clipboard. Everything the
      // viewer adds around the document — outline, button labels — has to
      // stay out of it, so selecting the whole page must
      // yield exactly what selecting the document alone yields.
      chrome: {
        fileName: !!document.querySelector('.mdl-toolbar')?.textContent.includes('fixture.md'),
        footer: !!document.querySelector('.mdl-page > footer, .mdl-footer'),
      },
      selection: (() => {
        const take = (node) => {
          if (!node) return '';
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          const text = selection.toString();
          selection.removeAllRanges();
          return text.trim();
        };

        const whole = take(document.body);
        const content = take(document.querySelector('.mdl-page'));
        const furniture = ['.mdl-toolbar', '.mdl-toc', '.mdl-to-top']
          .filter((sel) => {
            const own = document.querySelector(sel)?.textContent.trim();
            return own && own.length > 2 && whole.includes(own);
          });

        return {
          whole,
          content,
          furniture,
          // A copied code block should be the code. The language caption and
          // the Copy button sit in the same wrapper and would otherwise be
          // pasted as two stray lines above it.
          codeBlock: take(document.querySelector('.mdl-code-block')),
          codeLang: document.querySelector('.mdl-code-lang')?.textContent || '',
        };
      })(),
    }),
    expect: (r) => [
      ['renders the shell', r.booted],
      ['reveals the page after booting', r.visibility === 'visible' && !r.prebootStyle],
      ['lays the content out', (r.firstHeadingBox?.w ?? 0) > 200 && (r.firstHeadingBox?.h ?? 0) > 20],
      ['uses the document title', r.title.includes('A tour of Markdown Lens')],
      ['replaces the plain-text source', !r.rawScript],
      // Chrome's on-device Translator API reaches the content script's world.
      ['offers the translate list box', r.translateBox],
      ['applies a document theme', !!r.theme],
      ['loads a code theme stylesheet', r.codeThemeHref.startsWith('chrome-extension://') && r.codeThemeHref.includes('/hljs/')],
      ['builds the outline', r.outline >= 8],
      ['renders headings', r.headings >= 8],
      // Nine fences in the fixture, one of which becomes the diagram.
      ['renders every fence', r.codeBlocks === 8],
      ['highlights syntax', r.highlighted >= 10],
      ['adds copy buttons', r.copyButtons === 8],
      ['renders front matter', r.frontMatter >= 4],
      ['renders admonitions', r.admonitions === 3],
      ['renders task list items', r.tasks === 2],
      ['wraps tables', r.tables >= 1],
      ['typesets math', r.math >= 3],
      ['draws the diagram', r.diagrams === 1],
      ['renders footnotes', r.footnotes === 2],
      ['renders emoji', r.emoji === true],
      ['keeps inline HTML', r.details === 1],
      ['copies headings without the permalink marker',
        r.headingSelection.length > 0 && !r.headingSelection.startsWith('#')],
      ['selects the whole document', r.selection.whole.length > 500],
      ['selecting all copies the document and nothing else',
        r.selection.whole === r.selection.content],
      ['leaves the viewer\'s own furniture unselectable',
        r.selection.furniture.length === 0],
      // The page is the document alone: no file name in the toolbar and no
      // footer under the text.
      ['shows no file name in the toolbar', !r.chrome.fileName],
      ['shows no footer', !r.chrome.footer],
      ['copies code without its caption or Copy button',
        r.selection.codeBlock.length > 20
        && !r.selection.codeBlock.includes(r.selection.codeLang)
        && !r.selection.codeBlock.includes('Copy')],
    ],
  },
  {
    // Code is still code when its author leaves off the language. Untagged
    // fences and indented blocks once came out uncoloured, and indented ones
    // missed the code styling and Copy button too.
    name: 'untagged-code',
    url: ({ fixture }) => `${fixture}/untagged.md`,
    settle: 2500,
    probe: () => {
      const blocks = [...document.querySelectorAll('.mdl-content pre')];
      return blocks.map((pre) => ({
        styled: pre.classList.contains('mdl-code') && !!pre.closest('.mdl-code-block'),
        tokens: pre.querySelectorAll('[class^="hljs-"]').length,
        code: pre.querySelector('code')?.className || '',
        label: pre.closest('.mdl-code-block')?.querySelector('.mdl-code-lang')?.textContent || '',
      }));
    },
    expect: (r) => [
      ['renders all five blocks', r.length === 5],
      ['colours untagged shell commands', r[0]?.tokens >= 1 && r[0]?.code.includes('language-bash')],
      ['colours untagged JSON', r[1]?.tokens >= 3 && r[1]?.code.includes('language-json')],
      ['colours an indented block', r[2]?.tokens >= 3 && r[2]?.code.includes('language-python')],
      ['gives an indented block the code styling', r[2]?.styled],
      ['leaves plain output uncoloured', r[3]?.tokens === 0],
      ['colours a block tagged with an unknown language', r[4]?.tokens >= 3],
      ['labels a guessed block with nothing', r[0]?.label === '' && r[1]?.label === '' && r[2]?.label === ''],
      ['keeps the author\'s unknown tag as the label', r[4]?.label.toLowerCase() === 'frobnicate'],
    ],
  },
  {
    // A Markdown file is untrusted input: it arrives from the web and renders
    // into a page the extension controls. Nothing in test/hostile.md may
    // execute, and none of it may survive into the DOM.
    name: 'sanitiser',
    url: ({ fixture }) => `${fixture}/hostile.md`,
    settle: 3000,
    preload: () => {
      window.__fired = [];
      window.alert = (message) => window.__fired.push(String(message));
      window.confirm = window.alert;
      window.prompt = window.alert;
    },
    probe: () => {
      const article = document.querySelector('.mdl-content');
      const all = article ? [...article.querySelectorAll('*')] : [];
      const handlerAttrs = [];
      for (const node of all) {
        for (const attr of node.attributes) {
          if (/^on/i.test(attr.name)) handlerAttrs.push(`${node.localName}[${attr.name}]`);
        }
      }
      const hrefs = all
        .flatMap((n) => [n.getAttribute('href'), n.getAttribute('xlink:href')])
        .filter(Boolean);
      return {
        rendered: !!article,
        fired: window.__fired || [],
        scripts: article ? article.querySelectorAll('script').length : -1,
        styles: article ? article.querySelectorAll('style').length : -1,
        frames: article ? article.querySelectorAll('iframe, object, embed, base, form').length : -1,
        handlerAttrs,
        badHrefs: hrefs.filter((h) => /^(?:javascript|vbscript|data):/i.test(h.replace(/[\u0000- ]/g, ''))),
        // The benign tail of the document has to come through untouched.
        annotationXml: article ? article.querySelectorAll('annotation-xml').length : -1,
        inAnnotation: article ? article.querySelectorAll('annotation *').length : -1,
        goodLink: !!article?.querySelector('a[href="https://github.com/sungju/MarkdownLens"]'),
        highlighted: article ? article.querySelectorAll('.hljs-string, .hljs-keyword').length : 0,
        tableCells: article ? article.querySelectorAll('td').length : 0,
        // This fixture carries TOML front matter, a format the store listing
        // advertises but no other pass exercises.
        frontMatterRows: document.querySelectorAll('.mdl-frontmatter-table tr').length,
        frontMatterText: document.querySelector('.mdl-frontmatter-table')?.textContent || '',
      };
    },
    expect: (r) => [
      ['renders the document at all', r.rendered],
      ['executes nothing', r.fired.length === 0],
      ['strips script elements', r.scripts === 0],
      ['strips style elements', r.styles === 0],
      ['strips framing and form elements', r.frames === 0],
      ['strips every event-handler attribute', r.handlerAttrs.length === 0],
      ['strips dangerous URL schemes', r.badHrefs.length === 0],
      ['keeps active content out of annotations', r.annotationXml === 0 && r.inAnnotation === 0],
      ['keeps ordinary links', r.goodLink],
      ['still highlights code', r.highlighted >= 2],
      ['still renders tables', r.tableCells >= 2],
      ['parses TOML front matter into a table', r.frontMatterRows >= 10],
      ['folds multi-line TOML arrays and keeps hashes inside strings',
        r.frontMatterText.includes('security, sanitising') && r.frontMatterText.includes('#f6f8fa')],
      ['reads TOML strings, numbers, booleans and dates',
        ['Hostile input fixture', 'Sungju Kwon', '42', '1.5', 'false', '2026-10-01']
          .every((text) => r.frontMatterText.includes(text))],
      ['reads TOML arrays and tables',
        r.frontMatterText.includes('security, sanitising') && r.frontMatterText.includes('depth: 2')],
      ['unescapes TOML strings', r.frontMatterText.includes('a "quoted" word')],
    ],
  },
  {
    // Documents are read here and then pasted elsewhere, often through a copier
    // that keeps the formatting. Whatever the viewer turns into a link, an
    // emoji or a formula by mistake ends up in someone's reply, and whatever it
    // draws from source (math) has to carry that source along.
    name: 'posting',
    url: ({ fixture }) => `${fixture}/posting.md`,
    settle: 3000,
    seed: { lineNumbers: true },
    probe: () => {
      const article = document.querySelector('.mdl-content');
      const text = article?.textContent ?? '';
      const take = (node) => {
        if (!node) return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const taken = selection.toString();
        selection.removeAllRanges();
        return taken;
      };
      return {
        links: [...(article?.querySelectorAll('p a[href]') ?? [])].map((a) => a.getAttribute('href')),
        text,
        rocket: text.includes('\u{1F680}'),
        formulas: [...(article?.querySelectorAll('.katex annotation') ?? [])].map((n) => n.textContent.trim()),
        strayTex: [...(article?.querySelectorAll('.katex-mathml math') ?? [])]
          .filter((m) => [...m.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim())).length,
        alerts: [...(article?.querySelectorAll('.mdl-admonition') ?? [])].map((box) => [
          /mdl-admonition-(\w+)/.exec(box.className.replace(/mdl-admonition-title/g, ''))?.[1],
          box.querySelector('.mdl-admonition-title')?.innerHTML,
          [...box.children].slice(1).map((n) => n.textContent.trim().replace(/\s+/g, ' ')).join(' | '),
          box.closest('li') ? 'li' : '',
        ].join('; ')),
        quotes: [...(article?.querySelectorAll('blockquote') ?? [])].map((q) => q.textContent.trim().replace(/\s+/g, ' ')),
        message: article?.querySelector('.mdl-diagram-message')?.textContent ?? '',
        diagram: take(article?.querySelector('.mdl-diagram-error')),
        code: take(article?.querySelector('.mdl-code-block pre.has-gutter')),
      };
    },
    expect: (r) => [
      ['links addresses, not file names',
        r.links.join(' ') === 'https://example.com/docs http://www.example.org'
          + ' http://www.example.net/a?b=1 http://www.example.co.kr http://www.example.com.kr https://example.com/note'],
      ['leaves emoticon-like text alone', r.text.includes('load <3, note :/ and')],
      ['still reads emoji short names', r.rocket],
      ['leaves dollar amounts and shell variables alone',
        r.text.includes('$HOME/$USER cost $5 and $6. Both ${A}/${B} and x$a$y stay.'
          + ' So do $A:$B; $C, then p$a$ q, and $PATH:/opt/$USER. Run $(uname -r)/$(uname -m),'
          + ' $VAR1:$(pwd), echo \u201c$1\u201d or \u201c$@\u201d, rc=$?/$? and \u201c$A\u201d for \u201c5$\u201d too.')],
      ['keeps the TeX of every formula', r.formulas.join(' / ') === 'x=\\text{\\$\'s} / E=mc^2 / n_i / \\sum_{k=1}^{n} k'],
      ['leaves no stray TeX in the MathML', r.strayTex === 0],
      ['draws GitHub alerts as admonitions',
        r.alerts.join('\n') === [
          'warning; Warning; Back up first.; ',
          'tip; Try <em>this</em>; Second line. | item; ',
          'note; Note; only a line; ',
          'important; Titled; Then this.; ',
          'tip; Titled list; a; ',
          'caution; Caution; In a list.; li',
        ].join('\n')],
      ['leaves other quotes as quotes',
        r.quotes.join(' / ') === '!NOTE is a link here / [!UNKNOWN] Plain quote. / Plain quote too. / [!NOTE] Escaped.'],
      ['selects a broken diagram without the viewer\'s message',
        r.message.length > 10 && r.diagram?.includes('not a diagram !!') && !r.diagram.includes(r.message)],
      ['selects code without its line numbers', r.code?.trim() === 'echo one\necho two'],
    ],
  },
  {
    // The copy button is an advertised feature and the only part of the viewer
    // that writes to the system clipboard. Line numbers are switched on at the
    // same time, because the gutter sits inside the <pre> and must not end up
    // in the copied text.
    name: 'copy-button',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 3000,
    seed: { lineNumbers: true },
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    clicks: ['.mdl-code-block .mdl-copy'],
    probe: async () => {
      const button = document.querySelector('.mdl-code-block .mdl-copy');
      const code = document.querySelector('.mdl-code-block pre code');
      let clipboard = '';
      try {
        clipboard = await navigator.clipboard.readText();
      } catch (error) {
        clipboard = `__unreadable__ ${error.name}`;
      }
      return {
        clipboard,
        expected: code?.textContent ?? '',
        label: button?.textContent || '',
        done: !!button?.classList.contains('is-done'),
        gutters: document.querySelectorAll('.mdl-code-block pre.has-gutter .mdl-gutter').length,
        gutterText: document.querySelector('.mdl-gutter')?.textContent || '',
      };
    },
    expect: (r) => [
      ['renders the line-number gutter', r.gutters >= 1 && r.gutterText.startsWith('1')],
      ['writes the code to the clipboard', r.clipboard.length > 0 && r.clipboard === r.expected],
      ['keeps line numbers out of the copied text', !/^\s*1\s*2\s*3/.test(r.clipboard)],
      ['confirms the copy in the button', r.done && /cop/i.test(r.label)],
    ],
  },
  {
    // A table selected and copied must paste as a complete grid. Chrome writes
    // each cell's matched rules into the clipboard HTML, and the viewer's own
    // grid is per-side borders with the frame on a wrapper div, which editors
    // rebuilt as a table with no vertical lines in its body. The page itself
    // must be back to its usual look once the copy is done.
    name: 'copy-table',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 3000,
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    actions: [{
      gesture: true,
      wait: 500,
      expression: `(() => {
        const range = document.createRange();
        range.selectNode(document.querySelector('.mdl-table-wrap'));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.execCommand('copy');
      })()`,
    }],
    probe: async () => {
      let html = '';
      try {
        for (const item of await navigator.clipboard.read()) {
          if (item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
        }
      } catch (error) {
        html = `__unreadable__ ${error.name}`;
      }
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const sides = ['Top', 'Right', 'Bottom', 'Left'];
      const boxed = (node) => !!node && sides.every((side) =>
        parseFloat(node.style[`border${side}Width`]) >= 1 && node.style[`border${side}Style`] === 'solid');
      const cells = [...doc.querySelectorAll('th, td')];
      const table = doc.querySelector('table');
      const live = document.querySelector('.mdl-table-wrap table');
      return {
        cells: cells.length,
        bodyCells: doc.querySelectorAll('tbody td').length,
        boxedCells: cells.filter(boxed).length,
        tableBoxed: boxed(table),
        tableAttr: table?.getAttribute('border') ?? null,
        copying: document.documentElement.classList.contains('mdl-copying'),
        liveAttr: live.hasAttribute('border'),
        liveLastRight: getComputedStyle(live.querySelector('tbody tr:last-child td:last-child')).borderRightWidth,
        liveWrap: getComputedStyle(document.querySelector('.mdl-table-wrap')).borderTopWidth,
      };
    },
    expect: (r) => [
      ['copies the table as HTML', r.cells > 0 && r.bodyCells > 0],
      ['gives every copied cell all four borders', r.boxedCells === r.cells],
      ['frames the copied table itself', r.tableBoxed && r.tableAttr === '1'],
      ['puts the page back after the copy',
        !r.copying && !r.liveAttr && r.liveLastRight === '0px' && r.liveWrap === '1px'],
    ],
  },
  {
    name: 'scroll-memory',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    actions: [
      settleScroll(900),
      followLink('posting.md', '.mdl-content'),
      followLink('fixture.md', '.mdl-content'),
      noteScroll('linked'),
      settleScroll(700),
      { expression: `location.reload()`, wait: 1500 },
      noteScroll('reloaded'),
      { expression: `history.back()`, wait: 1500 },
      { expression: `history.forward()`, wait: 1500 },
      noteScroll('returned'),
      // Outside the article, so nothing sees the click: to the document this
      // is the same as being opened from a bookmark.
      followLink('posting.md', '.mdl-content'),
      followLink('fixture.md', 'body'),
      noteScroll('reopened'),
      // No click to see either, but the referrer says a page led here.
      { expression: `location.href = 'posting.md'`, wait: 1500 },
      { expression: `location.href = 'fixture.md'`, wait: 1500 },
      noteScroll('referred'),
    ],
    probe: () => ({ ...sessionStorage }),
    expect: (r) => [
      ['a link opens an already read document at the top', r.linked === '/fixture.md 0'],
      ['so does a link from a page the viewer does not run on', r.referred === '/fixture.md 0'],
      ['reloading keeps the place', r.reloaded === '/fixture.md 700'],
      ['Back and Forward keep the place', r.returned === '/fixture.md 700'],
      ['reopening a document keeps the place', r.reopened === '/fixture.md 700'],
    ],
  },
  {
    // Nothing saved yet, as on a fresh install: the outline stays out of the
    // page until the reader asks for it.
    name: 'outline-default',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    probe: () => {
      const main = document.querySelector('.mdl-main');
      return {
        headings: document.querySelectorAll('.mdl-content h1, .mdl-content h2').length,
        toc: !!document.querySelector('.mdl-toc, .mdl-toc-nav, .mdl-toc-link'),
        outlineButton: !!document.querySelector('.mdl-toolbar button[aria-label="Outline"]'),
        mainOffset: main ? parseFloat(getComputedStyle(main).marginLeft) : -1,
      };
    },
    expect: (r) => [
      ['renders the document', r.headings >= 8],
      ['starts without an outline', !r.toc],
      ['starts without an outline button', !r.outlineButton],
      ['gives the text the full width', r.mainOffset === 0],
    ],
  },
  {
    // Picking a language translates the prose in place and nothing else:
    // code, inline code and math stay exactly as written.
    name: 'translate',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    seed: { toc: true },
    preload: fakeTranslator,
    actions: [
      { expression: `document.querySelector('.mdl-content').insertAdjacentHTML('beforeend', '<p id="t-em">A <strong>fast</strong>, themeable viewer.</p>')`, wait: 100 },
      chooseLanguage('ko'),
    ],
    probe: () => {
      const article = document.querySelector('.mdl-content');
      const marked = (sel) => [...article.querySelectorAll(sel)].some((n) => n.textContent.includes('«'));
      return {
        paragraph: article.querySelector('p')?.textContent || '',
        // The sample's first paragraph holds inline code, so it goes run by run.
        fragments: (article.querySelector('p')?.textContent.match(/«ko»/g) || []).length,
        emphasis: document.getElementById('t-em')?.textContent || '',
        heading: article.querySelector('h1, h2')?.textContent || '',
        code: marked('pre, code'),
        codeCount: article.querySelectorAll('code').length,
        outline: [...document.querySelectorAll('.mdl-toc-link')].some((a) => a.textContent.includes('«ko»')),
        lang: article.getAttribute('lang'),
        // The nearest lang, not any: the page itself says lang="en".
        codeLang: [...article.querySelectorAll('pre')].every((pre) => pre.closest('[lang]')?.getAttribute('lang') === 'en'),
        status: document.querySelector('.mdl-translate-status')?.textContent,
        retryShown: getComputedStyle(document.querySelector('.mdl-translate-retry')).display !== 'none',
      };
    },
    expect: (r) => [
      ['translates the prose', r.paragraph.includes('«ko»')],
      ['translates a sentence with only emphasis in one piece',
        r.emphasis === '«ko» A fast, themeable viewer.'],
      ['goes run by run around code', r.fragments >= 2],
      ['translates headings', r.heading.includes('«ko»')],
      ['leaves code as written', r.codeCount > 0 && !r.code],
      ['translates the outline with the headings', r.outline],
      ['marks the article with its new language', r.lang === 'ko'],
      ['keeps code marked as the source language', r.codeLang],
      ['finishes without a message', r.status === ''],
      ['shows no Continue button', !r.retryShown],
    ],
  },
  {
    // "Original" puts back exactly what was there.
    name: 'translate-restore',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    preload: fakeTranslator,
    actions: [
      { expression: `window.__before = document.querySelector('.mdl-content').innerHTML`, wait: 100 },
      chooseLanguage('ja'),
      chooseLanguage(''),
    ],
    probe: () => ({
      same: document.querySelector('.mdl-content').innerHTML === window.__before,
      lang: document.querySelector('.mdl-content').hasAttribute('lang'),
    }),
    expect: (r) => [
      ['restores the original exactly', r.same],
      ['drops the language mark', !r.lang],
    ],
  },
  {
    // On a first use Chrome refuses the download once the click has expired.
    // The Continue button is the fresh click that finishes it.
    name: 'translate-continue',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    preload: fakeTranslator,
    actions: [
      { expression: `window.__refuseOnce = true`, wait: 100 },
      chooseLanguage('fr'),
      { expression: `window.__offered = getComputedStyle(document.querySelector('.mdl-translate-retry')).display !== 'none'`, wait: 100 },
      { expression: `document.querySelector('.mdl-translate-retry').click()`, wait: 1200 },
    ],
    probe: () => ({
      offered: window.__offered,
      // Rendered, not the property: .mdl-btn's display once overrode [hidden].
      hiddenAfter: getComputedStyle(document.querySelector('.mdl-translate-retry')).display === 'none',
      translated: document.querySelector('.mdl-content p')?.textContent.includes('«fr»'),
    }),
    expect: (r) => [
      ['offers Continue when the download is refused', r.offered === true],
      ['translates after Continue', r.translated],
      ['puts the button away again', r.hiddenAfter],
    ],
  },
  {
    // Switching language while a translation is still running: nothing of
    // the abandoned language may be left behind.
    name: 'translate-switch',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    preload: fakeTranslator,
    actions: [
      { expression: `window.__slow = true`, wait: 50 },
      { ...chooseLanguage('ko'), wait: 150 },
      { ...chooseLanguage('fr'), wait: 3000 },
    ],
    probe: () => {
      const text = document.querySelector('.mdl-content').textContent;
      return { ko: text.includes('«ko»'), fr: text.includes('«fr»'), lang: document.querySelector('.mdl-content').getAttribute('lang') };
    },
    expect: (r) => [
      ['leaves nothing of the abandoned language', !r.ko],
      ['finishes the new one', r.fr && r.lang === 'fr'],
    ],
  },
  {
    // A language it cannot identify is reported, not guessed as English.
    name: 'translate-undetected',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    preload: fakeTranslator,
    actions: [{ expression: `window.__unsure = true`, wait: 50 }, chooseLanguage('en')],
    probe: () => ({
      status: document.querySelector('.mdl-translate-status')?.textContent || '',
      marked: document.querySelector('.mdl-content').textContent.includes('«'),
    }),
    expect: (r) => [
      ['says it could not tell the language', r.status === "Couldn't tell what language this is in"],
      ['leaves the text untouched', !r.marked],
    ],
  },
  {
    // A pair Chrome cannot do says so and leaves the text alone.
    name: 'translate-unsupported',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    preload: fakeTranslator,
    actions: [chooseLanguage('sv')],
    probe: () => ({
      status: document.querySelector('.mdl-translate-status')?.textContent || '',
      state: document.querySelector('.mdl-translate')?.dataset.state,
      value: document.querySelector('.mdl-translate-select')?.value,
      marked: document.querySelector('.mdl-content').textContent.includes('«'),
    }),
    expect: (r) => [
      ['explains the pair is unsupported', r.status === "Chrome can't translate English to Swedish"],
      ['shows it as an error', r.state === 'error'],
      ['puts the list box back on Original', r.value === ''],
      ['leaves the text untouched', !r.marked],
    ],
  },
  {
    // Chrome without the API (older, or a page that is not a secure context)
    // gets no list box at all rather than one that cannot work.
    name: 'translate-missing',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    preload: () => { delete window.Translator; delete window.LanguageDetector; },
    probe: () => ({
      booted: !!document.querySelector('.mdl-root .mdl-content p'),
      box: !!document.querySelector('.mdl-translate'),
    }),
    expect: (r) => [
      ['still renders the document', r.booted],
      ['offers no list box', !r.box],
    ],
  },
  {
    // The toolbar's zoom buttons, pressed for real. Two presses from 100%
    // walk Chrome's stops to 125%, and the page reflows rather than scaling:
    // a magnified page must still fit the window.
    name: 'zoom',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    clicks: [
      '.mdl-toolbar button[aria-label="Zoom in"]',
      '.mdl-toolbar button[aria-label="Zoom in"]',
    ],
    probe: () => {
      const page = document.querySelector('.mdl-page');
      const level = document.querySelector('.mdl-zoom-level');
      return {
        zoom: page ? getComputedStyle(page).zoom : '',
        label: level?.textContent || '',
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        toolbarZoom: getComputedStyle(document.querySelector('.mdl-toolbar')).zoom,
      };
    },
    expect: (r) => [
      ['zooms the document in by two stops', r.zoom === '1.25'],
      ['shows the level on the reset button', r.label === '125%'],
      ['leaves the toolbar its own size', r.toolbarZoom === '1'],
      ['still fits the window', r.overflow <= 0],
    ],
  },
  {
    // A stored level is applied on load, and the keys step from it: + to
    // 175%, 0 back to 100%, - to 90%.
    name: 'zoom-keys',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    seed: { zoom: 1.5 },
    // Dispatched in the page: + and - have no Key* code for the input
    // pipeline's key events to carry.
    actions: ['+', '0', '-'].map((key) => ({
      expression: `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }))`,
      wait: 700,
    })),
    probe: () => ({
      zoom: getComputedStyle(document.querySelector('.mdl-page')).zoom,
      label: document.querySelector('.mdl-zoom-level')?.textContent || '',
    }),
    expect: (r) => [
      ['steps through the stops from the stored level', r.zoom === '0.9'],
      ['shows the level on the reset button', r.label === '90%'],
    ],
  },
  {
    // At the top stop there is nowhere further to go, and the button says so.
    name: 'zoom-limit',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    seed: { zoom: 3 },
    probe: () => ({
      zoom: getComputedStyle(document.querySelector('.mdl-page')).zoom,
      zoomIn: document.querySelector('.mdl-toolbar button[aria-label="Zoom in"]')?.disabled,
      zoomOut: document.querySelector('.mdl-toolbar button[aria-label="Zoom out"]')?.disabled,
    }),
    expect: (r) => [
      ['applies the stored level on load', r.zoom === '3'],
      ['disables zooming in past the last stop', r.zoomIn === true],
      ['still allows zooming out', r.zoomOut === false],
    ],
  },
  {
    // "Show the document outline" switched off in Settings must keep the
    // sidebar off the page, with the toolbar still showing.
    name: 'outline-off',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    seed: { toc: false, showToolbar: true },
    // Pressing O used to switch the outline straight back on.
    keys: ['o'],
    probe: () => {
      const main = document.querySelector('.mdl-main');
      const range = document.createRange();
      range.selectNodeContents(document.body);
      return {
        toc: !!document.querySelector('.mdl-toc, .mdl-toc-nav, .mdl-toc-link'),
        outlineButton: !!document.querySelector('.mdl-toolbar button[aria-label="Outline"]'),
        mainOffset: main ? parseFloat(getComputedStyle(main).marginLeft) : -1,
        toolbar: !!document.querySelector('.mdl-toolbar') && getComputedStyle(document.querySelector('.mdl-toolbar')).display !== 'none',
        pageText: range.toString(),
      };
    },
    expect: (r) => [
      ['keeps the toolbar', r.toolbar],
      ['leaves no outline in the page', !r.toc],
      ['leaves no outline button', !r.outlineButton],
      ['leaves no outline text to copy', !r.pageText.includes('OUTLINE') && !/\bOutline\b/.test(r.pageText)],
      ['gives the text the full width', r.mainOffset === 0],
    ],
  },
  {
    // The same switch flipped while the document is already open.
    name: 'outline-off-live',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    seed: { toc: true },
    liveSeed: { toc: false },
    // Pressing O used to switch the outline straight back on.
    keys: ['o'],
    probe: () => {
      const main = document.querySelector('.mdl-main');
      const range = document.createRange();
      range.selectNodeContents(document.body);
      return {
        toc: !!document.querySelector('.mdl-toc, .mdl-toc-nav, .mdl-toc-link'),
        outlineButton: !!document.querySelector('.mdl-toolbar button[aria-label="Outline"]'),
        mainOffset: main ? parseFloat(getComputedStyle(main).marginLeft) : -1,
        toolbar: !!document.querySelector('.mdl-toolbar') && getComputedStyle(document.querySelector('.mdl-toolbar')).display !== 'none',
        pageText: range.toString(),
      };
    },
    expect: (r) => [
      ['keeps the toolbar', r.toolbar],
      ['leaves no outline in the page', !r.toc],
      ['leaves no outline button', !r.outlineButton],
      ['leaves no outline text to copy', !r.pageText.includes('OUTLINE') && !/\bOutline\b/.test(r.pageText)],
      ['gives the text the full width', r.mainOffset === 0],
    ],
  },
  {
    // Switching the outline back on with the document open has to rebuild it,
    // since switching it off removed it from the page.
    name: 'outline-back-on',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 2500,
    seed: { toc: false },
    liveSeed: { toc: true },
    probe: () => ({
      links: document.querySelectorAll('.mdl-toc .mdl-toc-link').length,
      button: !!document.querySelector('.mdl-toolbar button[aria-label="Outline"]'),
      open: !!document.querySelector('.mdl-root.mdl-toc-open'),
    }),
    expect: (r) => [
      ['rebuilds the outline', r.links >= 8],
      ['brings the outline button back', r.button],
      ['opens the outline', r.open],
    ],
  },
  {
    // Dragging a slider fires an input event per step. Chrome's synced storage
    // takes 120 writes a minute, so a few drags used to exhaust it and every
    // later change — the outline switch included — was silently dropped while
    // the Settings page went on showing it as saved.
    name: 'settings-burst',
    url: ({ ext }) => `${ext}/options.html`,
    settle: 1500,
    actions: [
      {
        expression: `(() => {
          const range = document.querySelector('[data-setting="contentWidth"]');
          for (let i = 0; i < 200; i++) {
            range.value = String(560 + (i % 40) * 20);
            range.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const toc = document.querySelector('[data-setting="toc"]');
          toc.checked = true;
          toc.dispatchEvent(new Event('change', { bubbles: true }));
        })()`,
        wait: 1500,
      },
    ],
    probe: async () => {
      const stored = await chrome.storage.sync.get(['toc', 'contentWidth']);
      return {
        toc: stored.toc,
        contentWidth: stored.contentWidth,
        shown: Number(document.querySelector('[data-setting="contentWidth"]').value),
      };
    },
    expect: (r) => [
      ['saves a switch flipped after dragging a slider', r.toc === true],
      ['saves where the slider was left', r.contentWidth === r.shown],
    ],
  },
  {
    // Same document again, flipped to dark with the keyboard shortcut. This is
    // the headline feature, so it gets its own pass rather than an assertion
    // tacked onto the end of the one above.
    name: 'content-script-dark',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 3000,
    seed: { toc: true },
    keys: ['d'],
    settleAfterKeys: 2000,
    shots: [{ suffix: '-code', anchor: '#code-blocks' }],
    probe: () => ({
      scheme: document.documentElement.dataset.mdlScheme,
      theme: document.documentElement.dataset.mdlTheme,
      colorScheme: document.documentElement.style.colorScheme,
      codeThemeHref: document.getElementById('mdl-css-code')?.getAttribute('href') || '',
      background: getComputedStyle(document.body).backgroundColor,
      diagramFill: (() => {
        const node = document.querySelector('.mdl-diagram svg .node rect, .mdl-diagram svg rect');
        return node ? getComputedStyle(node).fill : '';
      })(),
      stillHighlighted: document.querySelectorAll('.mdl-content .hljs .hljs-keyword').length,
      diagrams: document.querySelectorAll('.mdl-diagram svg').length,
    }),
    expect: (r) => [
      ['switches to the dark scheme', r.scheme === 'dark'],
      ['switches to the paired dark theme', r.theme === 'github-dark'],
      ['tells the browser about it', r.colorScheme === 'dark'],
      ['swaps the code stylesheet', r.codeThemeHref.includes('/hljs/github-dark.min.css')],
      ['paints a dark background', isDark(r.background)],
      ['keeps the highlighting', r.stillHighlighted >= 10],
      ['re-renders the diagram', r.diagrams === 1],
      ['rethemes the diagram', r.diagramFill !== '' && isDark(r.diagramFill)],
    ],
  },
  {
    // Drives the toolbar's code-theme picker the way a reader would: open it,
    // type a filter, click a result, and check the stylesheet actually changed.
    name: 'code-theme-picker',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 3000,
    seed: { toc: true },
    actions: [
      { expression: `document.querySelector('[aria-label="Code theme"]').click()`, wait: 400 },
      { expression: `(() => {
          const input = document.querySelector('.mdl-menu-code .mdl-menu-input');
          input.value = 'monokai';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`, wait: 300 },
    ],
    probe: () => {
      const menu = document.querySelector('.mdl-menu-code');
      const visible = [...menu.querySelectorAll('.mdl-menu-row')].filter((r) => !r.hidden);
      return {
        open: getComputedStyle(menu).display !== 'none',
        total: menu.querySelectorAll('.mdl-menu-row').length,
        matches: visible.map((r) => r.dataset.code),
        head: menu.querySelector('.mdl-menu-head')?.textContent || '',
        hasSearch: !!menu.querySelector('.mdl-menu-input'),
        selected: [...menu.querySelectorAll('.is-selected')].map((r) => r.dataset.code),
      };
    },
    expect: (r) => [
      ['opens the picker', r.open],
      ['lists every code theme plus the two modes', r.total === 260],
      ['announces the count', /\b258\b/.test(r.head)],
      ['offers a filter box', r.hasSearch],
      ['filters down to matches', r.matches.length > 0 && r.matches.length < 20],
      ['matches by name and id', r.matches.every((id) => id.includes('monokai'))],
      ['marks the current mode', r.selected.includes('auto')],
    ],
  },
  {
    name: 'code-theme-applied',
    url: ({ fixture }) => `${fixture}/fixture.md`,
    settle: 3000,
    seed: { toc: true },
    actions: [
      { expression: `document.querySelector('[aria-label="Code theme"]').click()`, wait: 400 },
      { expression: `document.querySelector('.mdl-menu-code [data-code="monokai"]').click()`, wait: 900 },
    ],
    shots: [{ suffix: '-code', anchor: '#code-blocks' }],
    probe: () => ({
      href: document.getElementById('mdl-css-code')?.getAttribute('href') || '',
      menuOpen: (() => {
        const menu = document.querySelector('.mdl-menu-code');
        return menu ? getComputedStyle(menu).display !== 'none' : false;
      })(),
      codeBackground: (() => {
        const pre = document.querySelector('.mdl-content pre.mdl-code');
        return pre ? getComputedStyle(pre).backgroundColor : '';
      })(),
      codeForeground: (() => {
        const code = document.querySelector('.mdl-content pre.mdl-code code');
        return code ? getComputedStyle(code).color : '';
      })(),
      documentTheme: document.documentElement.dataset.mdlTheme,
      pageBackground: getComputedStyle(document.body).backgroundColor,
    }),
    expect: (r) => [
      ['swaps to the chosen stylesheet', r.href.endsWith('/hljs/monokai.min.css')],
      ['closes the picker', !r.menuOpen],
      ['leaves the document theme alone', r.documentTheme === 'github-light'],
      ['keeps the page light', !isDark(r.pageBackground)],
      // A dark code theme on a light page has to bring its own background,
      // otherwise its light foreground text lands on a light surface.
      ['keeps the code block readable', isDark(r.codeBackground) !== isDark(r.codeForeground)],
    ],
  },
  {
    name: 'options',
    url: ({ ext }) => `${ext}/options.html`,
    settle: 2500,
    probe: () => ({
      cards: document.querySelectorAll('.card').length,
      controls: document.querySelectorAll('[data-setting]').length,
      themeOptions: document.querySelector('[data-setting="theme"]')?.options.length || 0,
      codeThemeOptions: document.querySelector('[data-setting="codeTheme"]')?.options.length || 0,
      fontOptions: document.querySelector('[data-setting="font"]')?.options.length || 0,
      outline: document.querySelector('[data-setting="toc"]')?.checked,
      pairs: ['themeLight', 'themeDark', 'codeThemeLight', 'codeThemeDark']
        .map((key) => [key, document.querySelector(`[data-setting="${key}"]`)?.value ?? '']),
      preview: document.querySelectorAll('#preview .mdl-code-block').length,
      previewHighlighted: document.querySelectorAll('#preview .hljs-keyword').length,
      support: [...document.querySelectorAll('a')].some((a) => a.href.startsWith('https://github.com/sungju/MarkdownLens/issues')),
      privacy: [...document.querySelectorAll('a')].some((a) => a.href === 'https://github.com/sungju/MarkdownLens/blob/main/PRIVACY.md'),
    }),
    expect: (r) => [
      ['renders the settings cards', r.cards >= 6],
      ['binds the controls', r.controls >= 25],
      ['lists the document themes', r.themeOptions >= 20],
      ['lists the code themes', r.codeThemeOptions >= 100],
      ['lists the fonts', r.fontOptions >= 5],
      ['leaves the outline unchecked by default', r.outline === false],
      // An empty pair select means the default is not in its light/dark group.
      ['resolves every light/dark pair', r.pairs.every(([, value]) => value !== '')],
      ['renders the live preview', r.preview >= 1],
      ['highlights inside the preview', r.previewHighlighted >= 1],
      ['links to support', r.support],
      // The store holds the listing to its privacy policy URL, so the page it
      // points at has to stay reachable from inside the extension too.
      ['links to the privacy policy', r.privacy],
    ],
  },
  {
    name: 'popup',
    url: ({ ext }) => `${ext}/popup.html`,
    settle: 1500,
    viewport: { width: 320, height: 520 },
    probe: () => ({
      width: document.body.scrollWidth,
      selects: document.querySelectorAll('select').length,
      switches: document.querySelectorAll('input[type=checkbox]').length,
      buttons: document.querySelectorAll('button').length,
      themeOptions: document.querySelector('[data-setting="theme"]')?.options.length || 0,
    }),
    expect: (r) => [
      ['fits the popup width', r.width <= 320],
      ['offers the theme pickers', r.selects >= 2 && r.themeOptions >= 20],
      ['offers the quick toggles', r.switches >= 3],
      ['offers the actions', r.buttons >= 3],
    ],
  },
  {
    name: 'welcome',
    url: ({ ext }) => `${ext}/welcome.html`,
    settle: 1000,
    probe: () => ({
      steps: document.querySelectorAll('.steps li').length,
      shortcuts: document.querySelectorAll('kbd').length,
      sample: !!document.getElementById('open-sample'),
      fileState: document.getElementById('file-state')?.textContent || '',
      theme: document.documentElement.dataset.mdlTheme || '',
      support: [...document.querySelectorAll('a')].some((a) => a.href.startsWith('https://github.com/sungju/MarkdownLens/issues')),
      privacy: [...document.querySelectorAll('a')].some((a) => a.href === 'https://github.com/sungju/MarkdownLens/blob/main/PRIVACY.md'),
    }),
    expect: (r) => [
      ['explains the first-run steps', r.steps >= 3],
      ['documents the shortcuts', r.shortcuts >= 4],
      ['offers the sample document', r.sample],
      ['reports the file-access state', r.fileState.length > 0 && !r.fileState.includes('Checking')],
      ['themes itself like the viewer', !!r.theme],
      ['links to support', r.support],
      // The store holds the listing to its privacy policy URL, so the page it
      // points at has to stay reachable from inside the extension too.
      ['links to the privacy policy', r.privacy],
    ],
  },
  {
    name: 'viewer',
    url: ({ ext }) => `${ext}/viewer.html?sample=1`,
    settle: 2500,
    seed: { toc: true },
    probe: () => ({
      booted: !!document.querySelector('.mdl-root'),
      codeBlocks: document.querySelectorAll('.mdl-code-block').length,
      picker: !!document.querySelector('input[type=file]'),
      outline: document.querySelectorAll('.mdl-toc nav a').length,
      footer: !!document.querySelector('.mdl-page > footer, .mdl-footer'),
    }),
    expect: (r) => [
      ['boots the sample document', r.booted],
      ['renders code', r.codeBlocks >= 1],
      ['keeps the file picker attached', r.picker],
      ['builds the outline', r.outline >= 2],
      ['shows no footer', !r.footer],
    ],
  },
];

/** Console noise that is not worth failing a build over. */
const IGNORED = [
  /Unchecked runtime\.lastError/i,
  /favicon/i,
  /ERR_FILE_NOT_FOUND.*favicon/i,
  // hostile.md deliberately points an <img> at a missing file: the image has
  // to fail for the stripped onerror handler to have had its chance to fire.
  /Failed to load resource.*\/x\)/,
];

/**
 * Settings are persisted, so a pass that changes the theme would otherwise
 * decide what the next pass sees. Clearing needs an extension context, which
 * is why it borrows a throwaway popup page.
 */
async function resetStorage(client, extUrl) {
  const { targetId } = await client.send('Target.createTarget', { url: `${extUrl}/popup.html` });
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
  await sleep(250);

  const { exceptionDetails } = await client.send('Runtime.evaluate', {
    expression: `Promise.all([
      chrome.storage.sync.clear(),
      chrome.storage.local.clear(),
      chrome.storage.session.clear(),
    ])`,
    awaitPromise: true,
  }, sessionId);

  await client.send('Target.closeTarget', { targetId });

  if (exceptionDetails) {
    throw new Error(`could not clear storage: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
  }
}

/** Write preferences into synced storage, so a pass can boot with them set. */
async function seedSettings(client, extUrl, settings) {
  const { targetId } = await client.send('Target.createTarget', { url: `${extUrl}/popup.html` });
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
  await sleep(250);

  const { exceptionDetails } = await client.send('Runtime.evaluate', {
    expression: `chrome.storage.sync.set(${JSON.stringify(settings)})`,
    awaitPromise: true,
  }, sessionId);

  await client.send('Target.closeTarget', { targetId });
  if (exceptionDetails) {
    throw new Error(`could not seed settings: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
  }
}

async function visit(client, page, urls) {
  const url = page.url(urls);
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });

  const problems = [];
  const off = client.on((message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Runtime.exceptionThrown') {
      const d = message.params.exceptionDetails;
      problems.push(`uncaught: ${d.exception?.description || d.text}`);
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(`console.error: ${message.params.args.map((a) => a.description || a.value).join(' ')}`);
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      const { text, url } = message.params.entry;
      problems.push(`log: ${text}${url ? ` (${url})` : ''}`);
    }
  });

  const viewport = page.viewport || VIEWPORT;
  await client.send('Runtime.enable', {}, sessionId);
  await client.send('Log.enable', {}, sessionId);
  await client.send('Page.enable', {}, sessionId);
  await client.send('Emulation.setDeviceMetricsOverride',
    { ...viewport, deviceScaleFactor: 1, mobile: false }, sessionId);

  // Runs before any page script, so a payload that fires during rendering is
  // still caught. Used by the sanitiser pass to trap alert()/opener access.
  if (page.preload) {
    await client.send('Page.addScriptToEvaluateOnNewDocument',
      { source: `(${page.preload.toString()})()` }, sessionId);
  }

  await client.send('Page.navigate', { url }, sessionId);
  await sleep(page.settle);

  // Settings changed while the page is already open, the way a reader flips a
  // switch in Settings with a document sitting in another tab.
  if (page.liveSeed) {
    await seedSettings(client, urls.ext, page.liveSeed);
    await sleep(600);
  }

  // `gesture` runs an action as if the reader had just pressed something,
  // which is what lets it start a copy with execCommand.
  for (const { expression, wait, gesture } of page.actions || []) {
    const { exceptionDetails } = await client.send('Runtime.evaluate',
      { expression, userGesture: !!gesture }, sessionId);
    if (exceptionDetails) {
      problems.push(`action failed: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
    }
    await sleep(wait ?? 300);
  }

  // A synthetic .click() is not a user gesture, and the clipboard API refuses
  // one. These go through the input pipeline, so the browser treats them as
  // real presses.
  for (const selector of page.clicks || []) {
    const { result } = await client.send('Runtime.evaluate', {
      expression: `(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        if (!node) return null;
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        const box = node.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`,
      returnByValue: true,
    }, sessionId);

    if (!result?.value) {
      problems.push(`click target not found: ${selector}`);
      continue;
    }
    const { x, y } = result.value;
    const common = { x, y, button: 'left', clickCount: 1 };
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...common }, sessionId);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...common }, sessionId);
    await sleep(600);
  }

  for (const key of page.keys || []) {
    const common = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', text: key, ...common }, sessionId);
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...common }, sessionId);
  }
  if (page.keys?.length) await sleep(page.settleAfterKeys ?? 1000);

  const { result, exceptionDetails } = await client.send('Runtime.evaluate', {
    expression: `(${page.probe.toString()})()`,
    returnByValue: true,
    awaitPromise: true,
  }, sessionId);

  if (exceptionDetails) {
    problems.push(`probe failed: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
  }

  for (const { suffix, anchor } of [{ suffix: '' }, ...(page.shots || [])]) {
    if (anchor) {
      await client.send('Runtime.evaluate', {
        // 'instant' matters: the viewer sets scroll-behavior: smooth, which
        // would still be animating when the screenshot is taken.
        expression: `document.querySelector(${JSON.stringify(anchor)})?.scrollIntoView({ block: 'start', behavior: 'instant' })`,
      }, sessionId);
      await sleep(500);
    }
    if (FIREFOX_SHOTS) {
      await client.send('Runtime.evaluate', { expression: `document.querySelector('.mdl-translate')?.remove()` }, sessionId);
      await sleep(200);
    }
    const shot = await client.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(path.join(SHOTS, `${page.name}${suffix}.png`), Buffer.from(shot.data, 'base64'));
  }

  off();
  await client.send('Target.closeTarget', { targetId });

  return {
    url,
    values: result?.value ?? {},
    problems: problems.filter((p) => !IGNORED.some((re) => re.test(p))),
  };
}

/* ------------------------------------------------------------ popup bridge */

/**
 * The popup talks to the rendered document over chrome.tabs.sendMessage, which
 * no single-page pass can reach: it needs a rendered tab and a popup alive at
 * the same time, with the document — not the popup — as the active tab.
 *
 * Opening the popup in its own tab makes it active, so the markdown tab is
 * re-activated and the popup reloaded; its init then queries the same active
 * tab a real toolbar popup would.
 */
async function checkPopupBridge(client, urls) {
  const problems = [];
  const targets = [];

  const open = async (url) => {
    const { targetId } = await client.send('Target.createTarget', { url });
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
    targets.push(targetId);
    return { targetId, sessionId };
  };

  const evaluate = async (sessionId, expression) => {
    const { result, exceptionDetails } = await client.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    }, sessionId);
    if (exceptionDetails) {
      problems.push(`popup-bridge: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
    }
    return result?.value;
  };

  const doc = await open(`${urls.fixture}/fixture.md`);
  await sleep(3000);

  const popup = await open(`${urls.ext}/popup.html`);
  await client.send('Target.activateTarget', { targetId: doc.targetId });
  await client.send('Page.enable', {}, popup.sessionId);
  await client.send('Page.reload', {}, popup.sessionId);
  await sleep(1500);

  const detected = await evaluate(popup.sessionId, `({
    status: document.getElementById('status').textContent,
    active: document.getElementById('status').classList.contains('is-active'),
    disabled: [...document.querySelectorAll('.popup-actions .btn')].filter((b) => b.disabled).length,
  })`) || {};

  const before = await evaluate(doc.sessionId, `!document.querySelector('pre.mdl-raw')?.hidden`);

  // The popup closes its own window right after sending, so the click is fired
  // without awaiting it and the result is read from the document instead.
  await client.send('Runtime.evaluate', {
    expression: `document.getElementById('toggle-raw').click()`,
  }, popup.sessionId).catch(() => {});
  await sleep(1200);

  const after = await evaluate(doc.sessionId, `({
    raw: !document.querySelector('pre.mdl-raw')?.hidden,
    highlighted: (document.querySelector('pre.mdl-raw code')?.innerHTML || '').includes('hljs-'),
    articleHidden: !!document.querySelector('article.mdl-content')?.hidden,
  })`) || {};

  for (const targetId of targets) {
    await client.send('Target.closeTarget', { targetId }).catch(() => {});
  }

  return {
    values: { detected, before, after },
    problems,
    checks: [
      ['finds the rendered tab', detected.active === true],
      ['reports it in the status line', /rendering this tab/i.test(detected.status || '')],
      ['enables the actions', detected.disabled === 0],
      ['starts in rendered mode', before === false],
      ['switches the tab to source', after.raw === true],
      ['highlights the source', after.highlighted === true],
      ['hides the rendered article', after.articleHidden === true],
    ],
  };
}

/* -------------------------------------------------------------------- main */

/**
 * Reloading the extension orphans the content scripts already in a page, and
 * every `chrome.*` call then throws synchronously — which is why a trailing
 * `.catch()` used to miss it and leave an uncaught error on the page.
 *
 * This runs in Node rather than the browser because an extension cannot be
 * made to orphan itself on demand: `chrome.runtime.id` is read-only, and
 * unloading the extension mid-run would take the harness down with it. The
 * failure is pure logic, so a fake `chrome` reproduces it exactly.
 */
/**
 * Store-readiness checks, run against the sources rather than the browser.
 *
 * Everything here is something the Chrome Web Store enforces at upload time or
 * that silently degrades the listing. Finding out at upload is a slow way to
 * learn it, and some of these facts live in two files that drift apart quietly.
 */
function checkStoreReadiness() {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'src', 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const checks = [];

  checks.push(['manifest and package versions agree', manifest.version === pkg.version]);
  checks.push([`name fits the 75-char limit (${manifest.name.length})`, manifest.name.length <= 75]);
  checks.push([`description fits the 132-char limit (${manifest.description.length})`,
    manifest.description.length > 0 && manifest.description.length <= 132]);
  checks.push(['points at the project page', manifest.homepage_url === 'https://github.com/sungju/MarkdownLens']);

  // This is a personal product, so everything the package links to has to be
  // the project's own repository. Read from dist/, because that is what ships.
  const pages = ['options.html', 'popup.html', 'welcome.html', 'viewer.html'];
  const foreign = pages.flatMap((page) => [...readFileSync(path.join(DIST, page), 'utf8')
    .matchAll(/href="(https?:[^"]+)"/g)]
    .map((m) => m[1])
    .filter((href) => href !== manifest.homepage_url && !href.startsWith(`${manifest.homepage_url}/`))
    .map((href) => `${page} → ${href}`));
  checks.push([`every page links only to the project${foreign.length ? `: ${foreign}` : ''}`,
    foreign.length === 0]);

  // An unknown top-level key is not an upload error — Chrome's own packer
  // ignores them silently — so nothing but a whitelist will catch a typo or a
  // key invented from memory.
  const KNOWN = new Set(['manifest_version', 'name', 'version', 'description', 'homepage_url',
    'minimum_chrome_version', 'icons', 'action', 'options_ui', 'background', 'permissions',
    'optional_permissions', 'host_permissions', 'optional_host_permissions', 'content_scripts',
    'web_accessible_resources', 'declarative_net_request', 'default_locale', 'commands']);
  const unknown = Object.keys(manifest).filter((key) => !KNOWN.has(key));
  checks.push([`declares no unrecognised manifest keys${unknown.length ? `: ${unknown}` : ''}`,
    unknown.length === 0]);

  // The content-type rule needs declarativeNetRequest response-header
  // conditions, which landed in Chrome 128. Advertising it to anyone older
  // would promise a feature that cannot work.
  const DNR_RESPONSE_HEADERS_SINCE = 128;
  const min = Number(manifest.minimum_chrome_version);
  checks.push([`minimum_chrome_version covers response-header rules (${min})`,
    min >= DNR_RESPONSE_HEADERS_SINCE]);

  const build = readFileSync(path.join(ROOT, 'scripts', 'build.mjs'), 'utf8');
  const target = build.match(/target:\s*\['chrome(\d+)'\]/)?.[1];
  checks.push([`build target matches the manifest minimum (chrome${target})`,
    Number(target) === min]);

  // Resolved against dist/ rather than the sources: these paths are what the
  // packed extension will actually resolve, so a copy step that missed a file
  // shows up here instead of in the store's review queue.
  for (const [size, file] of Object.entries(manifest.icons)) {
    const dim = pngSize(path.join(DIST, file));
    checks.push([`icon ${size} is ${size}×${size}`,
      dim !== null && dim.width === Number(size) && dim.height === Number(size)]);
  }

  const promo = pngSize(path.join(ROOT, 'store', 'promo-440x280.png'));
  checks.push(['promo tile is exactly 440×280',
    promo !== null && promo.width === 440 && promo.height === 280]);

  return checks;
}

/** Read a PNG's dimensions out of its IHDR chunk, or null if it is not there. */
function pngSize(file) {
  if (!existsSync(file)) return null;
  const buf = readFileSync(file);
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * The listing and the privacy policy promise that a document on someone
 * else's site is never re-requested on a timer. This holds the watcher to it.
 */
async function checkLiveReloadScope() {
  const { isLocalUrl, createWatcher } = await import(new URL('../src/app/watch.js', import.meta.url));
  const checks = [];

  for (const url of ['http://localhost:8000/a.md', 'http://127.0.0.1/a.md', 'http://[::1]:3000/a.md',
    'http://docs.localhost/a.md', 'file:///Users/me/a.md']) {
    checks.push([`treats ${url} as local`, isLocalUrl(url) === true]);
  }
  for (const url of ['https://raw.githubusercontent.com/x/y/main/README.md', 'http://localhost.example.com/a.md',
    'http://127.0.0.1.nip.io/a.md', 'http://192.168.1.10/a.md', 'not a url']) {
    checks.push([`treats ${url} as remote`, isLocalUrl(url) === false]);
  }

  // Run the watcher for real against a remote address and count requests.
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response('changed'); };
  globalThis.document = { hidden: false };
  try {
    const remote = createWatcher({ url: 'https://example.com/a.md', interval: 400, enabled: true,
      current: () => 'same', onChange: async () => {} });
    remote.start();
    await sleep(1000);
    remote.stop();
    checks.push(['never polls a remote document', requests === 0]);

    const local = createWatcher({ url: 'http://localhost:8000/a.md', interval: 400, enabled: true,
      current: () => 'same', onChange: async () => {} });
    local.start();
    await sleep(1000);
    local.stop();
    checks.push(['polls a local one', requests >= 1]);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
  }
  return checks;
}

async function checkOrphanedContext() {
  const { extensionAlive, guard, guardSync } =
    await import(new URL('../src/common/runtime.js', import.meta.url));

  const invalidated = () => { throw new Error('Extension context invalidated.'); };
  const checks = [];
  const original = globalThis.chrome;

  try {
    globalThis.chrome = { runtime: { id: 'abc' }, storage: { session: { set: async () => 'written' } } };
    checks.push(['sees a loaded extension', extensionAlive() === true]);
    checks.push(['passes a successful call through',
      await guard(() => chrome.storage.session.set()) === 'written']);
    checks.push(['passes a successful sync call through', guardSync(() => 42) === 42]);

    globalThis.chrome = { runtime: {}, storage: { session: { set: invalidated } } };
    checks.push(['sees an unloaded extension', extensionAlive() === false]);
    checks.push(['swallows the synchronous throw',
      await guard(() => chrome.storage.session.set()) === undefined]);
    checks.push(['returns the fallback instead', await guard(invalidated, 'fb') === 'fb']);
    checks.push(['swallows it for sync calls too', guardSync(invalidated, null) === null]);

    // The shape that caused the reported crash, kept as the thing not to do.
    let threw = false;
    try { chrome.storage.session.set({}).catch(() => {}); } catch { threw = true; }
    checks.push(['confirms a bare .catch() cannot catch it', threw === true]);

    globalThis.chrome = { runtime: { id: 'abc' },
      storage: { session: { set: async () => { throw new Error('closed'); } } } };
    checks.push(['catches a call that fails in flight',
      await guard(() => chrome.storage.session.set()) === undefined]);

    globalThis.chrome = undefined;
    checks.push(['copes with no chrome object at all', extensionAlive() === false]);
    checks.push(['guards a call with no chrome object',
      await guard(() => chrome.anything()) === undefined]);
  } finally {
    globalThis.chrome = original;
  }

  return checks;
}

/**
 * Settings and the welcome page say whether local files will render. The
 * answer has to follow the browser's own switch, not the host permission
 * Firefox 153 and later keep granted while that switch is off.
 */
async function checkFileAccess() {
  const { fileAccessAllowed } = await import(new URL('../src/common/platform.js', import.meta.url));
  const original = globalThis.chrome;
  const ask = async ({ scheme, version, allowed, host }) => {
    globalThis.chrome = {
      runtime: {
        getURL: () => `${scheme}://abc/`,
        ...(scheme === 'moz-extension' ? { getBrowserInfo: async () => ({ version }) } : {}),
      },
      extension: { isAllowedFileSchemeAccess: async () => allowed },
      permissions: { contains: async () => host },
    };
    return fileAccessAllowed();
  };
  const chromium = { scheme: 'chrome-extension', host: true };
  const firefox = { scheme: 'moz-extension', host: true };

  try {
    return [
      ['Chrome: on when the switch is on', await ask({ ...chromium, allowed: true }) === true],
      ['Chrome: off when the switch is off', await ask({ ...chromium, allowed: false }) === false],
      ['Firefox 153+: on when the switch is on',
        await ask({ ...firefox, version: '153.0', allowed: true }) === true],
      ['Firefox 153+: off when the switch is off, whatever the host permission says',
        await ask({ ...firefox, version: '153.0', allowed: false }) === false],
      ['Firefox 153+: reads a point release the same way',
        await ask({ ...firefox, version: '161.0.1', allowed: false }) === false],
      ['Firefox 152: follows the host permission when granted',
        await ask({ ...firefox, version: '152.0.2', allowed: false }) === true],
      ['Firefox 152: follows the host permission when withheld',
        await ask({ ...firefox, version: '152.0.2', allowed: false, host: false }) === false],
    ];
  } finally {
    globalThis.chrome = original;
  }
}

async function main() {
  if (!existsSync(DIST)) throw new Error('dist/ not found. Run `npm run build` first.');
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}. Set CHROME_PATH.`);

  await mkdir(SHOTS, { recursive: true });

  let failures = 0;

  // These need no browser, and a failure in either is worth knowing about
  // before spending a minute on the browser passes.
  console.log('store-readiness');
  for (const [label, ok] of checkStoreReadiness()) {
    if (!ok) failures++;
    console.log(`  ${ok ? '✓' : '✗'} ${label}`);
  }
  console.log();

  console.log('live-reload-scope');
  for (const [label, ok] of await checkLiveReloadScope()) {
    if (!ok) failures++;
    console.log(`  ${ok ? '✓' : '✗'} ${label}`);
  }
  console.log();

  console.log('orphaned-context');
  for (const [label, ok] of await checkOrphanedContext()) {
    if (!ok) failures++;
    console.log(`  ${ok ? '✓' : '✗'} ${label}`);
  }
  console.log();

  console.log('file-access');
  for (const [label, ok] of await checkFileAccess()) {
    if (!ok) failures++;
    console.log(`  ${ok ? '✓' : '✗'} ${label}`);
  }
  console.log();

  const { server, port } = await startFixtureServer();
  const { child, stderr } = await launchChrome();

  try {
    const client = Devtools.connect(child);
    const version = await client.send('Browser.getVersion');

    let id;
    try {
      ({ id } = await client.send('Extensions.loadUnpacked', { path: DIST }));
    } catch (error) {
      throw new Error(`could not install the extension: ${error.message}\n${stderr.join('')}`);
    }
    if (id !== extensionId(DIST)) {
      console.log(`  ! extension id ${id} (expected ${extensionId(DIST)})`);
    }

    const urls = {
      fixture: `http://127.0.0.1:${port}`,
      ext: `chrome-extension://${id}`,
    };

    console.log(`Markdown Lens — smoke test (${version.product})\n`);

    // SMOKE_ONLY=zoom,viewer runs just those browser lanes, for quick
    // iteration. A full run is still what counts.
    const only = process.env.SMOKE_ONLY?.split(',').map((name) => name.trim()).filter(Boolean);
    for (const page of only?.length ? PAGES.filter((p) => only.includes(p.name)) : PAGES) {
      await resetStorage(client, urls.ext);
      if (page.seed) await seedSettings(client, urls.ext, page.seed);
      if (page.permissions) {
        await client.send('Browser.grantPermissions',
          { origin: urls.fixture, permissions: page.permissions });
      }

      const { values, problems } = await visit(client, page, urls);

      if (page.permissions) await client.send('Browser.resetPermissions');
      const checks = page.expect(values);

      console.log(`${page.name}`);
      for (const [label, ok] of checks) {
        if (!ok) failures++;
        console.log(`  ${ok ? '✓' : '✗'} ${label}`);
      }
      for (const problem of problems) {
        failures++;
        console.log(`  ✗ ${problem}`);
      }
      if (!checks.some(([, ok]) => !ok) && !problems.length) {
        console.log(`  → test/screenshots/${page.name}.png`);
      } else {
        console.log(`  values: ${JSON.stringify(values)}`);
      }
      console.log();
    }

    await resetStorage(client, urls.ext);
    const bridge = await checkPopupBridge(client, urls);
    console.log('popup-bridge');
    for (const [label, ok] of bridge.checks) {
      if (!ok) failures++;
      console.log(`  ${ok ? '✓' : '✗'} ${label}`);
    }
    for (const problem of bridge.problems) {
      failures++;
      console.log(`  ✗ ${problem}`);
    }
    if (bridge.checks.some(([, ok]) => !ok) || bridge.problems.length) {
      console.log(`  values: ${JSON.stringify(bridge.values)}`);
    }
    console.log();
  } finally {
    child.kill('SIGKILL');
    server.close();
    await rm(PROFILE, { recursive: true, force: true });
  }

  if (failures) {
    console.log(`${failures} check${failures === 1 ? '' : 's'} failed.`);
    process.exit(1);
  }
  console.log('All checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
