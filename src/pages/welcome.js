/** First-run page. */

import { getSettings } from '../common/settings.js';
import { resolveTheme } from '../common/themes.js';
import { prefersDark } from '../app/theming.js';
import { FIREFOX_FILE_HINT, fileAccessAllowed, isFirefox } from '../common/platform.js';

init();

async function init() {
  const settings = await getSettings();
  const theme = resolveTheme(settings, prefersDark());
  document.documentElement.setAttribute('data-mdl-theme', theme.id);
  document.documentElement.setAttribute('data-mdl-scheme', theme.scheme);
  document.documentElement.style.colorScheme = theme.scheme;

  const openDetails = document.getElementById('open-details');
  if (isFirefox()) {
    openDetails.remove();
    document.querySelector('#file-step h2').textContent = 'Let Firefox open local files';
    document.querySelector('#file-step p').textContent = FIREFOX_FILE_HINT;
  }
  openDetails.addEventListener('click', () => {
    chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
  });

  document.getElementById('open-settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  document.getElementById('open-sample').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html?sample=1') });
  });

  await refreshFileState();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshFileState();
  });
}

async function refreshFileState() {
  const node = document.getElementById('file-state');
  const allowed = await fileAccessAllowed();
  node.textContent = allowed
    ? 'Enabled — local Markdown files will render.'
    : 'Not enabled yet.';
  node.classList.toggle('is-ok', allowed);
}
