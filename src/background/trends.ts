// Recent-activity ranking: the downloads each mod gained inside a window,
// whatever its release date. Nexus publishes only all-time totals, so gains come from two
// dated snapshots of those totals. No browser extension APIs or DOM.

export interface ModCounts {
    downloads: number;
    uniqueDownloads: number;
    views: number;
    endorsements?: number;
}

/** One day's totals for a game, keyed by mod id. */
export interface SnapshotDay {
    day: string; // YYYY-MM-DD (UTC)
    capturedAt?: string;
    /** Name of an extra capture taken later the same day (YYYY-MM-DDTHHMM); the day's first capture has none. */
    file?: string;
}

export interface Snapshot extends SnapshotDay {
    mods: Map<number, ModCounts>;
}

export type TrendMetric = 'downloads' | 'uniqueDownloads' | 'endorsements';

export interface TrendRow {
    modId: number;
    gain: number;
    total: number;
    createdAfter?: number;
}

/** Parse Nexus's public live_download_counts CSV: `modId,downloads,uniqueDownloads,views`. */
export function parseDownloadCountsCsv(text: string, rowLimit = 1_000_000): Map<number, ModCounts> {
    const mods = new Map<number, ModCounts>();
    let rows = 0;
    for (const [raw] of text.matchAll(/[^\n]+/g)) {
        if (++rows > rowLimit) throw new Error('Trends snapshot exceeds row limit');
        const parts = raw.trim().split(',', 4);
        if (parts.length < 4 || parts.some(p => !p.trim())) continue;
        const nums = parts.slice(0, 4).map(p => Number(p));
        if (nums.some(n => !Number.isFinite(n) || n < 0) || !Number.isInteger(nums[0]) || nums[0] <= 0) continue;
        mods.set(nums[0], { downloads: nums[1], uniqueDownloads: nums[2], views: nums[3] });
    }
    if (!mods.size) throw new Error('Trends snapshot contains no counts');
    return mods;
}

const DAY_MS = 86_400_000;
const CSV_LIMITS = { headerMs: 15_000, totalMs: 25_000, bytes: 40 * 1024 * 1024 };

export async function fetchSnapshot(url: string, day: SnapshotDay, limits = CSV_LIMITS): Promise<Snapshot> {
    const controller = new AbortController();
    const headerTimer = setTimeout(() => controller.abort(), limits.headerMs);
    const totalTimer = setTimeout(() => controller.abort(), limits.totalMs);
    try {
        const response = await fetch(url, {signal: controller.signal});
        clearTimeout(headerTimer);
        if (!response.ok || !response.body) throw new Error(`Trends snapshot ${response.status}`);
        if (Number(response.headers.get('Content-Length')) > limits.bytes) {
            throw new Error('Trends snapshot exceeds byte limit');
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let bytes = 0;
        let csv = '';
        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > limits.bytes) throw new Error('Trends snapshot exceeds byte limit');
            csv += decoder.decode(value, {stream: true});
        }
        return {...day, mods: parseDownloadCountsCsv(csv + decoder.decode())};
    } catch (error) {
        if (controller.signal.aborted) throw new Error('Trends snapshot timed out');
        throw error;
    } finally {
        clearTimeout(headerTimer);
        clearTimeout(totalTimer);
        controller.abort();
    }
}

const FILE_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3])[0-5]\d$/;

/** Every stored capture, oldest first: a day can hold several, so one is kept per capture, not per day. */
export function parseSnapshotDays(payload: unknown): SnapshotDay[] {
    const entries = Array.isArray(payload) ? payload : (payload as {days?: unknown})?.days;
    if (!Array.isArray(entries)) throw new Error('Invalid trends days response');
    const captures = new Map<string, SnapshotDay>();
    for (const entry of entries) {
        const day = typeof entry === 'string' ? entry : entry?.day;
        if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        const midnight = Date.parse(day);
        if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) continue;
        if (entry?.file !== undefined && !(typeof entry.file === 'string' && FILE_RE.test(entry.file) && entry.file.startsWith(day))) continue;
        const file: string | undefined = entry?.file;
        const name = file ?? day;
        const capturedAt = entry?.capturedAt;
        const capture: SnapshotDay = {day};
        if (typeof capturedAt === 'string' && Number.isFinite(Date.parse(capturedAt))) capture.capturedAt = capturedAt;
        if (file) capture.file = file;
        if (capture.capturedAt || !captures.has(name)) captures.set(name, capture);
    }
    return [...captures.values()].sort((a, b) => captureTime(a) - captureTime(b) || a.day.localeCompare(b.day));
}

/** The capture's file name on alkeari.com. */
export const snapshotName = (snapshot: SnapshotDay): string => snapshot.file ?? snapshot.day;

export function captureTime(snapshot: SnapshotDay): number {
    return snapshot.capturedAt ? Date.parse(snapshot.capturedAt) : Date.parse(snapshot.day);
}

function latestPossibleCapture(snapshot: SnapshotDay): number {
    // A date-only index cannot establish that a same-day release came after its capture.
    return captureTime(snapshot) + (snapshot.capturedAt ? 0 : DAY_MS - 1);
}

export function coveredDays(from: SnapshotDay, to: SnapshotDay): number {
    const elapsed = from.capturedAt && to.capturedAt
        ? captureTime(to) - captureTime(from)
        : Date.parse(to.day) - Date.parse(from.day);
    return elapsed / DAY_MS;
}

function dayNumber(day: string): number {
    return Math.floor(Date.parse(`${day}T00:00:00Z`) / 86400000);
}

/** Largest number of days a ranking may ask for, a technical limit rather than a choice. */
export const MAX_RANK_DAYS = 3650;

/** A typed number of days as a whole number from 1 to MAX_RANK_DAYS, or null when it is not a number at all. */
export function clampDays(value: unknown): number | null {
    const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
    if (!Number.isFinite(n) || String(value ?? '').trim() === '') return null;
    return Math.min(MAX_RANK_DAYS, Math.max(1, Math.round(n)));
}

/**
 * Pick the saved captures to compare for a window of `windowDays` days: the newest capture and the one nearest to
 * that many days before it. When the saved captures span less than the window, the oldest one is used and `short`
 * is true, so the ranking covers what is saved (which can be hours) and says so. `coveredDays` is the real span.
 * Null when fewer than two captures exist.
 */
export function windowPair<S extends SnapshotDay>(snapshots: S[], windowDays: number):
    { from: S; to: S; coveredDays: number; short: boolean } | null {
    const sorted = [...snapshots].sort((a, b) => captureTime(a) - captureTime(b));
    if (sorted.length < 2) return null;
    const to = sorted[sorted.length - 1];
    const target = captureTime(to) - windowDays * DAY_MS;
    let from = sorted[0];
    for (const s of sorted.slice(0, -1)) {
        if (Math.abs(captureTime(s) - target) < Math.abs(captureTime(from) - target)) from = s;
    }
    const covered = (captureTime(to) - captureTime(from)) / DAY_MS;
    if (!(covered > 0)) return null;
    return {from, to, coveredDays: covered, short: from === sorted[0] && captureTime(from) > target + HOUR_MS};
}

const HOUR_MS = 3_600_000;

/** A span of days as hours when under a day ("18 hours"), else days ("3.5 days"), in the user's language. */
export function formatSpan(days: number, locale?: string): string {
    const hours = days * 24;
    if (hours < 1) {
        const minutes = Math.max(1, Math.round(hours * 60));
        return new Intl.NumberFormat(locale, {style: 'unit', unit: 'minute', unitDisplay: 'long', maximumFractionDigits: 0}).format(minutes);
    }
    if (days < 1) {
        return new Intl.NumberFormat(locale, {style: 'unit', unit: 'hour', unitDisplay: 'long', maximumFractionDigits: 0}).format(Math.max(1, Math.round(hours)));
    }
    return new Intl.NumberFormat(locale, {style: 'unit', unit: 'day', unitDisplay: 'long', maximumFractionDigits: 1}).format(Math.round(days * 10) / 10);
}

/**
 * Order positive gains for metadata verification. Missing baseline counts can only be used
 * after verifying the mod was created after the baseline capture.
 */
export function gainCandidates(from: Snapshot, to: Snapshot, metric: TrendMetric): TrendRow[] {
    if (!from.mods.size || !to.mods.size) throw new Error('Trends snapshot contains no counts');
    const baseline = latestPossibleCapture(from);
    const rows: TrendRow[] = [];
    for (const [modId, now] of to.mods) {
        const total = now[metric];
        if (total === undefined) continue;
        const previous = from.mods.get(modId);
        if (previous && previous[metric] === undefined) continue;
        const gain = total - (previous?.[metric] ?? 0);
        if (gain > 0) rows.push({ modId, gain, total, createdAfter: previous ? undefined : baseline });
    }
    rows.sort((a, b) => b.gain - a.gain || b.total - a.total || a.modId - b.modId);
    return rows;
}

// ── Day picking, Rising now and Revived classics ─────────────────────

/** Smallest 7-day gain a mod needs to appear in Rising now, so tiny mods cannot dominate by ratio. */
export const RISING_MIN_GAIN = 50;
/** Floor for a mod's prior weekly pace, so a mod with no earlier downloads does not score infinity. */
export const RISING_PRIOR_FLOOR = 10;
export const RECENT_DAYS = 7;
export const PRIOR_DAYS = 30;
export const REVIVED_MIN_AGE_DAYS = 365;
export const REVIVED_MAX_UPDATE_AGE_DAYS = 30;

/** Newest stored day at or before `target`; the oldest stored day when none is that old. */
export function pickDay(days: string[], target: string): string | null {
    const sorted = [...days].sort((a, b) => dayNumber(a) - dayNumber(b));
    if (!sorted.length) return null;
    let pick = sorted[0];
    for (const d of sorted) {
        if (dayNumber(d) <= dayNumber(target)) pick = d; else break;
    }
    return pick;
}

export function dayBefore(day: string, back: number): string {
    return new Date((dayNumber(day) - back) * 86400000).toISOString().slice(0, 10);
}

export interface RisingRow extends TrendRow {
    score: number;
}

/**
 * Last-7-day gain over the mod's prior daily average times 7. `recent` spans newest back about 7 days,
 * `prior` spans the 30 days before that; each is a snapshot pair with its real covered days. A mod
 * absent from an older snapshot requires metadata verification before its counts can be used.
 */
export function risingCandidates(
    newest: Snapshot, mid: Snapshot, oldest: Snapshot, metric: TrendMetric = 'downloads'
): RisingRow[] {
    if (!newest.mods.size || !mid.mods.size || !oldest.mods.size) throw new Error('Trends snapshot contains no counts');
    const recentDays = coveredDays(mid, newest);
    const priorDays = coveredDays(oldest, mid);
    if (recentDays <= 0 || priorDays <= 0) throw new Error('Invalid trends capture interval');
    const midCapture = latestPossibleCapture(mid);
    const oldCapture = latestPossibleCapture(oldest);
    const rows: RisingRow[] = [];
    for (const [modId, now] of newest.mods) {
        const total = now[metric];
        if (total === undefined) continue;
        const middle = mid.mods.get(modId);
        const older = oldest.mods.get(modId);
        if ((middle && middle[metric] === undefined) || (older && older[metric] === undefined)) continue;
        const midTotal = middle?.[metric] ?? 0;
        const oldTotal = older?.[metric] ?? 0;
        const gain = total - midTotal;
        if (gain < RISING_MIN_GAIN) continue;
        const recentDaily = gain / recentDays;
        const priorWeekly = Math.max(Math.max(0, midTotal - oldTotal) / priorDays * 7, RISING_PRIOR_FLOOR);
        const createdAfter = !middle ? midCapture : !older ? oldCapture : undefined;
        rows.push({ modId, gain, total, score: (recentDaily * 7) / priorWeekly, createdAfter });
    }
    rows.sort((a, b) => b.score - a.score || b.gain - a.gain || a.modId - b.modId);
    return rows;
}

/** Saved days (oldest to newest) needed before Rising now uses the exact prior 30 days method. */
export const RISING_FULL_SPAN_DAYS = RECENT_DAYS + PRIOR_DAYS;
/** Youngest a mod may be for the interim Rising ranking, so brand-new mods do not dominate. */
export const RISING_INTERIM_MIN_AGE_DAYS = 30;
/** How many top gainers the interim ranking looks up dates for. */
export const RISING_INTERIM_POOL = 300;

/** True while the saved days (oldest to newest) are too few for the exact method. */
export function risingNeedsInterim(days: string[]): boolean {
    if (days.length < 2) return true;
    const nums = days.map(dayNumber);
    return Math.max(...nums) - Math.min(...nums) < RISING_FULL_SPAN_DAYS;
}

/** Gain candidates the interim ranking can use: mods present in both captures with a gain worth ranking over `covered` days. */
export function interimPool(candidates: TrendRow[], covered: number): TrendRow[] {
    const floor = Math.max(5, Math.ceil(RISING_MIN_GAIN * covered / RECENT_DAYS));
    return candidates.filter(row => row.createdAfter === undefined && row.gain >= floor).slice(0, RISING_INTERIM_POOL);
}

/**
 * Interim Rising now: recent daily pace over the saved span against the mod's lifetime daily average
 * (total downloads over days since it was created). Mods under RISING_INTERIM_MIN_AGE_DAYS old are left out.
 * Score is the ratio of the two paces.
 */
export function interimRising(pool: TrendRow[], dates: Map<number, ModDates>, capture: number, covered: number): RisingRow[] {
    const rows: RisingRow[] = [];
    for (const row of pool) {
        const created = Date.parse(dates.get(Number(row.modId))?.createdAt ?? '');
        if (!Number.isFinite(created)) continue;
        const age = (capture - created) / DAY_MS;
        if (age < RISING_INTERIM_MIN_AGE_DAYS) continue;
        const lifetimeDaily = row.total / age;
        if (!(lifetimeDaily > 0) || !(covered > 0)) continue;
        rows.push({modId: row.modId, gain: row.gain, total: row.total, score: (row.gain / covered) / lifetimeDaily});
    }
    rows.sort((a, b) => b.score - a.score || b.gain - a.gain || a.modId - b.modId);
    return rows;
}

export interface ModDates {
    createdAt: string;
    updatedAt: string;
}

/** A classic was first published over a year before capture and updated in the preceding 30 days. */
export function isRevivedClassic(dates: ModDates | undefined, capture: number): boolean {
    if (!dates) return false;
    const created = Date.parse(dates.createdAt);
    const updated = Date.parse(dates.updatedAt);
    if (!Number.isFinite(created) || !Number.isFinite(updated)) return false;
    return capture - created > REVIVED_MIN_AGE_DAYS * DAY_MS
        && updated <= capture
        && capture - updated <= REVIVED_MAX_UPDATE_AGE_DAYS * DAY_MS
        && updated >= created;
}


export interface ModMeta extends ModDates {
    name: string;
    uid?: string;
}

const META_BATCH_SIZE = 50;
const MAX_META_BATCHES = 10;

export async function qualifyTrendRows<Row extends TrendRow>(
    candidates: Row[], fetchMeta: (ids: number[]) => Promise<Map<number, ModMeta>>,
    limit: number, revivedCapture?: number
): Promise<{ rows: (Row & {name: string})[]; complete: boolean }> {
    const rows: (Row & {name: string})[] = [];
    let offset = 0;
    for (let batch = 0; batch < MAX_META_BATCHES && offset < candidates.length; batch++) {
        const page = candidates.slice(offset, offset + META_BATCH_SIZE);
        const meta = await fetchMeta(page.map(row => row.modId));
        for (const row of page) {
            const mod = meta.get(Number(row.modId));
            if (row.createdAfter !== undefined && !(Date.parse(mod?.createdAt ?? '') > row.createdAfter)) continue;
            if (revivedCapture !== undefined && !isRevivedClassic(mod, revivedCapture)) continue;
            rows.push({...row, name: mod?.name ?? ''});
            if (rows.length === limit) return {rows, complete: true};
        }
        offset += page.length;
    }
    return {rows, complete: offset === candidates.length};
}
