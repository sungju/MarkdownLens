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

/**
 * Whether local `file://` documents will render.
 *
 * Chrome answers through `isAllowedFileSchemeAccess`, which mirrors the switch
 * on the extension's details page. Firefox up to 152 always answers false
 * there, because local files come under the host permission that the
 * `file:///*` content-script match already asks for, so that is checked too.
 */
export async function fileAccessAllowed() {
  const allowed = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
  if (allowed || !isFirefox()) return allowed;
  return chrome.permissions.contains({ origins: ['file:///*'] }).catch(() => false);
}

/**
 * Firefox will not let an extension open about:addons, so the button that
 * would take the reader to the details page is replaced by directions.
 */
export const FIREFOX_FILE_HINT =
  'In Firefox, open about:addons, choose Markdown Lens, and allow its access on the Permissions tab.';
