/**
 * Turns the Chrome build in dist/ into a Firefox package.
 *
 * The code is the same bundle; only the manifest changes. Firefox runs MV3
 * background code as an event page (`background.scripts`) rather than a
 * service worker, ignores `minimum_chrome_version`, and needs an add-on ID
 * before it will sign the package. Writing a second hand-kept manifest would
 * let the two drift, so this derives one from the other on every build.
 *
 * Writes dist-firefox/ and releases/markdown-lens-firefox-<version>.zip.
 * Run `npm run release:firefox`, which builds dist/ first.
 */

import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'dist-firefox');
const RELEASES = path.join(ROOT, 'releases');

// Permanent once signed: a different ID is a different add-on to Firefox, and
// the reader's synced settings would not follow it.
const GECKO_ID = 'markdown-lens@sungju.github.io';
// 140 is the ESR line and the first release that reads data_collection_permissions.
const MIN_FIREFOX = '140.0';

export function firefoxManifest(manifest) {
  const result = { ...manifest };
  const { service_worker: worker, ...rest } = manifest.background;
  result.background = { ...rest, scripts: [worker] };
  delete result.minimum_chrome_version;
  // AMO shows the manifest description as the listing summary.
  if (!manifest.description.includes(' in Chrome.')) {
    throw new Error('the manifest description no longer says "in Chrome."; update the Firefox wording in scripts/firefox.mjs');
  }
  result.description = manifest.description.replace(' in Chrome.', ' in Firefox.');
  // The content-type fix matches on response headers, which Firefox's
  // declarativeNetRequest cannot do, and Firefox will not offer this
  // permission as optional. The options page leaves it out of its request.
  result.optional_permissions = (manifest.optional_permissions ?? [])
    .filter((name) => name !== 'declarativeNetRequestWithHostAccess');
  if (!result.optional_permissions.length) delete result.optional_permissions;
  result.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      strict_min_version: MIN_FIREFOX,
      // The listing promises no document text leaves the browser; AMO wants that declared.
      data_collection_permissions: { required: ['none'] },
    },
    // Firefox for Android reads data_collection_permissions only from 142.
    gecko_android: { strict_min_version: '142.0' },
  };
  return result;
}

async function main() {
  if (!existsSync(path.join(DIST, 'manifest.json'))) {
    throw new Error('dist/ not found. Run `npm run build -- --release` first.');
  }

  const manifest = JSON.parse(await readFile(path.join(DIST, 'manifest.json'), 'utf8'));
  await rm(OUT, { recursive: true, force: true });
  await cp(DIST, OUT, { recursive: true });
  await writeFile(path.join(OUT, 'manifest.json'), `${JSON.stringify(firefoxManifest(manifest), null, 2)}\n`);

  await mkdir(RELEASES, { recursive: true });
  const zipPath = path.join(RELEASES, `markdown-lens-firefox-${manifest.version}.zip`);
  await rm(zipPath, { force: true });
  const result = spawnSync('zip', ['-r', '-q', '-X', '-9', zipPath, '.'], { cwd: OUT, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    throw new Error(`zip failed${result.error ? `: ${result.error.message}` : ` with status ${result.status}`}`);
  }

  console.log(`Markdown Lens ${manifest.version} for Firefox`);
  console.log(`  ${path.relative(ROOT, zipPath)} (unpacked copy in ${path.relative(ROOT, OUT)}/)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
