import type {DownloadFailure, DownloadVerdict} from '../types';

/**
 * chrome.downloads.download resolves once the browser accepts a download, not
 * once the file lands. Everything the extension says about a finished download
 * is decided here, from the browser's own record of it.
 */

/** The fields of a DownloadItem this reads; Chrome and Firefox both supply them. */
export interface DownloadItemLike {
    id: number;
    state?: string;
    error?: string;
    mime?: string;
    exists?: boolean;
    bytesReceived?: number;
    totalBytes?: number;
    url?: string;
    finalUrl?: string;
}

export function judgeDownload(downloadId: number, item: DownloadItemLike | undefined | null): DownloadVerdict {
    const failed = (failure: DownloadFailure, errorCode?: string): DownloadVerdict =>
        errorCode ? {downloadId, state: 'failed', failure, errorCode} : {downloadId, state: 'failed', failure};

    if (!item) return failed('untracked');
    if (item.state === 'interrupted') {
        const code = String(item.error || '');
        // The user's own cancel is not the browser failing, and saying so would send them hunting a network fault.
        if (code === 'USER_CANCELED' || code === 'USER_SHUTDOWN') return failed('canceled', code);
        return failed('interrupted', code || undefined);
    }
    if (item.state !== 'complete') return {downloadId, state: 'pending'};

    // A login or error page saved under the file's name is a finished download of the wrong thing.
    if (/^text\/html\b/i.test(String(item.mime || ''))) return failed('webPage');
    const total = Number(item.totalBytes);
    const received = Number(item.bytesReceived);
    if (total > 0 && received >= 0 && received < total) return failed('incomplete');
    if (item.exists === false) return failed('removed');
    return {downloadId, state: 'complete'};
}

export async function readDownloadStates(downloadIds: unknown): Promise<DownloadVerdict[]> {
    const ids = Array.isArray(downloadIds)
        ? downloadIds.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 0).slice(0, 200)
        : [];
    const verdicts: DownloadVerdict[] = [];
    for (const id of ids) {
        let item: DownloadItemLike | undefined;
        try {
            [item] = await chrome.downloads.search({id}) as DownloadItemLike[];
        } catch (_) {
            // A failed lookup is not a failed download: report it as still running and ask again.
            verdicts.push({downloadId: id, state: 'pending'});
            continue;
        }
        verdicts.push(judgeDownload(id, item));
    }
    return verdicts;
}

/** One download this extension started, kept so a later run knows which mod a file belongs to. */
export interface DownloadLogEntry {
    url: string;
    gameDomain: string;
    modId: string;
    at: number;
}

const DOWNLOAD_LOG_KEY = 'nmaDownloadLog';
const DOWNLOAD_LOG_MAX = 1000;

/**
 * Nexus serves files from CDN paths that carry neither the game nor the mod
 * (/cdn/94/55/01/<uuid>), so the browser's history alone cannot say which mod a
 * file is. Every download started here is logged with the link it was given.
 */
let logWrites: Promise<void> = Promise.resolve();

export function logDownload(entry: DownloadLogEntry): Promise<void> {
    // Writes are queued: two files started together must not each read the log
    // before the other has written, or one of them is lost.
    logWrites = logWrites.catch(() => {}).then(async () => {
        const stored = await chrome.storage.local.get([DOWNLOAD_LOG_KEY]);
        const log = Array.isArray(stored[DOWNLOAD_LOG_KEY]) ? stored[DOWNLOAD_LOG_KEY] as DownloadLogEntry[] : [];
        log.push(entry);
        await chrome.storage.local.set({[DOWNLOAD_LOG_KEY]: log.slice(-DOWNLOAD_LOG_MAX)});
    });
    return logWrites;
}

/**
 * Which of these mods already have a download this extension started that the
 * browser finished in full and still holds on disk.
 */
export function modsAlreadyDownloaded(items: DownloadItemLike[], log: DownloadLogEntry[], gameDomain: string, modIds: string[]): string[] {
    const wanted = new Set(modIds.map(String));
    const modByUrl = new Map<string, string>();
    for (const e of log) {
        if (e && e.gameDomain === gameDomain && wanted.has(String(e.modId)) && e.url) modByUrl.set(e.url, String(e.modId));
    }
    const found = new Set<string>();
    for (const item of items) {
        if (judgeDownload(item.id, item).state !== 'complete') continue;
        const modId = modByUrl.get(String(item.url || '')) || modByUrl.get(String(item.finalUrl || ''));
        if (modId) found.add(modId);
    }
    return Array.from(found);
}

export async function readModsAlreadyDownloaded(gameDomain: string, modIds: unknown): Promise<string[]> {
    const ids = Array.isArray(modIds) ? modIds.map(String).filter(id => /^\d+$/.test(id)).slice(0, 100) : [];
    if (ids.length === 0) return [];
    const stored = await chrome.storage.local.get([DOWNLOAD_LOG_KEY]);
    const log = Array.isArray(stored[DOWNLOAD_LOG_KEY]) ? stored[DOWNLOAD_LOG_KEY] as DownloadLogEntry[] : [];
    if (log.length === 0) return [];
    const items = await chrome.downloads.search({state: 'complete'}) as DownloadItemLike[];
    return modsAlreadyDownloaded(items, log, gameDomain, ids);
}
