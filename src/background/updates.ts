// Release update check. The data is the public file alkeari.com publishes for every
// release; it is served with Access-Control-Allow-Origin: *, so the worker reads it without a
// host permission, and nothing is sent but the request for that one file.

import type {AvailableUpdate, UpdateStatus} from '../types';

const UPDATES_URL = 'https://alkeari.com/updates/nexus-mods-assistant.json';
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 15000;
// A symbol rather than a word, so the badge reads the same in every locale and fits its four characters.
const UPDATE_BADGE = '\u2191';

// The toolbar badge takes colors from script, not CSS, so the two palette colors it uses are
// repeated here from the :root blocks of content.css and popup.css.
const FORGED_GOLD = '#FFDA00';
const OBSIDIAN_BLACK = '#000000';

export type InstallSource = 'Chrome Web Store' | 'Firefox AMO' | 'Nexus Mods';

/** True when version a is later than version b, compared number by number. */
export function isNewer(a: string, b: string): boolean {
    const pa = String(a).split('.').map(part => parseInt(part, 10) || 0);
    const pb = String(b).split('.').map(part => parseInt(part, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff > 0;
    }
    return false;
}

/**
 * The newest version live on the store this copy came from, and that store's page. A store's own
 * version is used rather than the release's, since a version still in one store's review is not
 * yet an update anyone installed from that store can get.
 */
export function newestFor(data: any, source: InstallSource): AvailableUpdate | null {
    let best: AvailableUpdate | null = null;
    for (const line of Array.isArray(data?.lines) ? data.lines : []) {
        const store = (Array.isArray(line?.stores) ? line.stores : []).find((s: any) => s?.store === source);
        const version = typeof store?.version === 'string' ? store.version : null;
        const url = typeof store?.url === 'string' && store.url.startsWith('https://') ? store.url : null;
        if (version && url && (!best || isNewer(version, best.version))) best = {version, url};
    }
    return best;
}

async function installSource(): Promise<InstallSource> {
    if (chrome.runtime.getURL('').startsWith('moz-extension:')) return 'Firefox AMO';
    try {
        // A copy from the Chrome Web Store installs as "normal"; the Nexus download is loaded unpacked.
        const self = await chrome.management.getSelf();
        return self.installType === 'normal' ? 'Chrome Web Store' : 'Nexus Mods';
    } catch (_) {
        return 'Chrome Web Store';
    }
}

function currentVersion(): string {
    return chrome.runtime.getManifest().version;
}

async function storedUpdate(): Promise<AvailableUpdate | null> {
    const {availableUpdate} = await chrome.storage.local.get(['availableUpdate']);
    const update = availableUpdate as AvailableUpdate | undefined;
    return update && typeof update.version === 'string' && isNewer(update.version, currentVersion()) ? update : null;
}

async function isCheckEnabled(): Promise<boolean> {
    const {checkForUpdates} = await chrome.storage.local.get(['checkForUpdates']);
    return checkForUpdates !== false;
}

/** The toolbar badge is the notice: shown while a newer version is out, and only then. */
async function applyBadge(): Promise<void> {
    const update = (await isCheckEnabled()) ? await storedUpdate() : null;
    try {
        await chrome.action.setBadgeText({text: update ? UPDATE_BADGE : ''});
        if (update) {
            await chrome.action.setBadgeBackgroundColor({color: FORGED_GOLD});
            await (chrome.action as any).setBadgeTextColor?.({color: OBSIDIAN_BLACK});
        }
    } catch (_) { /* a badge is a courtesy; the popup still says it */ }
}

/** Reads the update file at most once a day, and only while the user leaves the check on. */
export async function checkForUpdate(): Promise<void> {
    try {
        if (!(await isCheckEnabled())) {
            await chrome.storage.local.remove(['availableUpdate']);
            await applyBadge();
            return;
        }
        const {lastUpdateCheck} = await chrome.storage.local.get(['lastUpdateCheck']);
        if (Math.abs(Date.now() - (Number(lastUpdateCheck) || 0)) >= CHECK_EVERY_MS) {
            await chrome.storage.local.set({lastUpdateCheck: Date.now()});
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
            try {
                const response = await fetch(UPDATES_URL, {cache: 'no-cache', credentials: 'omit', signal: controller.signal});
                if (response.ok) {
                    const newest = newestFor(await response.json(), await installSource());
                    if (newest && isNewer(newest.version, currentVersion())) {
                        await chrome.storage.local.set({availableUpdate: newest});
                    } else {
                        await chrome.storage.local.remove(['availableUpdate']);
                    }
                }
            } finally {
                clearTimeout(timer);
            }
        }
    } catch (_) {
        // Offline or a changed file: say nothing, and try again tomorrow.
    }
    await applyBadge();
}

export async function getUpdateStatus(): Promise<UpdateStatus> {
    const enabled = await isCheckEnabled();
    return {enabled, current: currentVersion(), available: enabled ? await storedUpdate() : null};
}

/** Registered by the worker at evaluation, so switching the setting takes effect at once. */
export function watchUpdateSetting(): void {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.checkForUpdates) return;
        // Switched back on, the check runs at once rather than waiting out the day the last one started.
        if (changes.checkForUpdates.newValue !== false) {
            chrome.storage.local.remove(['lastUpdateCheck']).then(checkForUpdate);
        } else {
            checkForUpdate();
        }
    });
}
