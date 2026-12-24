/**
 * The few places where Chrome and Firefox differ enough that a page has to ask
 * which one it is running in. Everything else goes through the shared
 * `chrome.*` namespace, which Firefox also provides.
 */

/** True in Firefox, judged by the scheme of the extension's own pages. */
export function isFirefox() {
  try {
    return chrome.runtime.getURL('').startsWith('moz-extension:');
  } catch {
    return false;
  }
}

/** The first Firefox with its own "Access local files on your computer" switch. */
const FIREFOX_FILE_SWITCH_SINCE = 153;

/** Firefox's major version. Unknown counts as current, which claims no access. */
async function firefoxVersion() {
  try {
    return parseInt((await chrome.runtime.getBrowserInfo()).version, 10) || Infinity;
  } catch {
    return Infinity;
  }
}

/**
 * Whether local `file://` documents will render.
 *
 * `isAllowedFileSchemeAccess` mirrors the browser's own switch in Chrome and,
 * from 153, in Firefox. Before that Firefox had no such switch and always
 * answered false, because local files came under the host permission that the
 * `file:///*` content-script match asks for, so older versions are asked about
 * that instead. Newer ones must not be: the host permission stays granted
 * while the switch is off, and would report access that is not there.
 */
export async function fileAccessAllowed() {
  const allowed = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
  if (allowed || !isFirefox()) return allowed;
  if (await firefoxVersion() >= FIREFOX_FILE_SWITCH_SINCE) return false;
  return chrome.permissions.contains({ origins: ['file:///*'] }).catch(() => false);
}

/**
 * Firefox will not let an extension open about:addons, so the button that
 * would take the reader to the details page is replaced by directions.
 */
export const FIREFOX_FILE_HINT =
  'In Firefox, open about:addons, choose Markdown Lens, and turn on access to local files under Permissions.';
