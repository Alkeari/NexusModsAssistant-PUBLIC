/**
 * trends-view.ts - the panel's ranking list: top downloads or most endorsed over any number of days the user types,
 * Rising now and Revived classics. The ranking itself is computed by the background worker (GET_TRENDS); this
 * module only asks for it and draws it, so it holds no ranking logic and no game names.
 */

import { request } from './messaging';
import { t } from '../i18n';
import type { Scope } from './lifecycle';
import { getEpoch, isCurrent } from './epoch';
import { STATUS_CONFIG } from './badges';
import { verdictText } from './report';

/** What a tile's compatibility check answers, as far as a ranking row needs it. */
export interface RowVerdict {
    status?: string;
    detectedVersion?: string | null;
    message?: string;
    reason?: string;
    modId?: string | number;
    gameDomain?: string;
}

/**
 * The content script's own tile check, handed in so a ranking row asks the very same question (same request,
 * same lane, same dedup key, so the background cache answers it). `enabled` is false with no API key or no
 * selected version for this game, and then rows carry no badge at all.
 */
export interface RowChecker {
    enabled(domain: string): boolean;
    check(modId: string, domain: string): Promise<RowVerdict>;
}

let rowChecker: RowChecker | null = null;
export function setRowChecker(checker: RowChecker | null): void { rowChecker = checker; }

export interface RowBadgeModel { text: string; tone: string; status: string; detail: string }

/** The badge a verdict draws: the tile's label, tone and tooltip. */
export function rowBadgeModel(result: RowVerdict | null | undefined): RowBadgeModel {
    const status = result?.status && STATUS_CONFIG[result.status] ? result.status : 'UNKNOWN';
    const label = STATUS_CONFIG[status].label;
    return {
        text: verdictText(label, status, result?.detectedVersion),
        tone: STATUS_CONFIG[status].tone,
        status,
        detail: result?.message || result?.reason || ''
    };
}

/** The mod id a ranking row links to, or '' when the link is not a mod link. */
export function rowModId(href: string | null | undefined): string {
    const m = /\/mods\/(\d+)(?:[/?#]|$)/.exec(String(href ?? ''));
    return m ? m[1] : '';
}

/** A verdict belongs to a row only when it names the same mod and game, or names neither. */
export function verdictMatchesRow(result: RowVerdict | null | undefined, modId: string, domain: string): boolean {
    if (result?.modId !== undefined && result.modId !== null && String(result.modId) !== modId) return false;
    if (result?.gameDomain && result.gameDomain !== domain) return false;
    return true;
}

export interface TrendsRowView {
    modId: number;
    name: string;
    gain: number;
    total: number;
    score?: number;
    approximate?: boolean;
}

export interface TrendsResultView {
    status: 'ok' | 'collecting' | 'building' | 'partial' | 'first';
    view: 'top' | 'rising' | 'revived' | 'endorsed';
    newestDay: string;
    requestedDays: number;
    coveredDays: number;
    priorCoveredDays?: number;
    /** The saved captures span less than the days asked for. */
    short?: boolean;
    interim?: boolean;
    fullSpanDays?: number;
    /** When the next capture is due, while only one is saved. */
    nextCaptureAt?: string;
    counted?: number;
    total?: number;
    rows: TrendsRowView[];
}

export const MIN_DAYS = 1;
/** Technical limit only; typing more is quietly brought down to it. */
export const MAX_DAYS = 3650;
export const DEFAULT_DAYS = 7;
const DEBOUNCE_MS = 400;
const PREFS_KEY = 'trendsPrefs';

type TrendView = 'top' | 'rising' | 'revived' | 'endorsed';

/** The ranking choices; Top downloads and Most endorsed take a number of days, the other two are fixed. */
export const TREND_VIEWS: Record<string, { view: TrendView; windowDays?: number; takesDays: boolean }> = {
    top: {view: 'top', takesDays: true},
    endorsed: {view: 'endorsed', takesDays: true},
    rising: {view: 'rising', windowDays: 7, takesDays: false},
    revived: {view: 'revived', windowDays: 30, takesDays: false}
};

/** A typed number of days as a whole number from MIN_DAYS to MAX_DAYS, or null when it is not a number. */
export function parseDaysInput(text: string): number | null {
    const trimmed = String(text ?? '').trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    return Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.round(n)));
}

/** A saved span as minutes, hours or days in the user's language ("18 hours", "2.5 days"). */
export function formatSpan(days: number, locale?: string): string {
    const unit = (u: string, value: number, digits: number) =>
        new Intl.NumberFormat(locale, {style: 'unit', unit: u, unitDisplay: 'long', maximumFractionDigits: digits}).format(value);
    const hours = days * 24;
    if (hours < 1) return unit('minute', Math.max(1, Math.round(hours * 60)), 0);
    if (days < 1) return unit('hour', Math.max(1, Math.round(hours)), 0);
    return unit('day', Math.round(days * 10) / 10, 1);
}

/** Show elapsed time for each comparison, including windows that span extra days. */
export function coverageLine(r: TrendsResultView): string {
    // Preserve small timing differences when rounding to hundredths would hide them.
    const format = (days: number, requested: number) => {
        const rounded = Math.round(days * 100) / 100;
        const maximumFractionDigits = rounded === requested && days !== requested ? 8 : 2;
        return new Intl.NumberFormat(undefined, {maximumFractionDigits}).format(days);
    };
    if ((r.view === 'top' || r.view === 'revived') && r.short) return t('content_trendsCoveredSpan', [formatSpan(r.coveredDays), r.newestDay]);
    const recent = format(r.coveredDays, r.requestedDays);
    if (r.view === 'rising' && r.interim) {
        return t('content_trendsRisingInterim', [formatSpan(r.coveredDays), String(r.fullSpanDays ?? 37), r.newestDay]);
    }
    if (r.view === 'rising') {
        return t('content_trendsRisingCovered', [recent, format(r.priorCoveredDays ?? 0, 30), r.newestDay]);
    }
    return t('content_trendsCovered', [recent, r.newestDay]);
}

export function renderResult(box: HTMLElement, domain: string, r: TrendsResultView): void {
    box.textContent = '';
    if (r.status === 'collecting' || r.status === 'building' || r.status === 'first') {
        const p = document.createElement('div');
        p.className = 'nma-trends-note';
        if (r.status === 'first') {
            const when = r.nextCaptureAt ? new Date(r.nextCaptureAt) : null;
            const time = when && Number.isFinite(when.getTime())
                ? new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'}).format(when)
                : '';
            p.textContent = t('content_trendsFirstCapture', [time]);
        } else {
            p.textContent = t(r.status === 'building' ? 'content_trendsEndorsedBuilding' : 'content_trendsCollecting');
        }
        box.appendChild(p);
        return;
    }
    const cover = document.createElement('div');
    cover.className = 'nma-trends-note';
    cover.textContent = r.status === 'partial'
        ? t('content_trendsPartial', [String(r.counted ?? 0), String(r.total ?? 0)])
        : r.view === 'endorsed' ? '' : coverageLine(r);
    if (cover.textContent) box.appendChild(cover);
    if (!r.rows.length) {
        const p = document.createElement('div');
        p.className = 'nma-trends-note';
        p.textContent = t('content_trendsEmpty');
        box.appendChild(p);
        return;
    }
    const list = document.createElement('ol');
    list.className = 'nma-trends-list';
    const nf = new Intl.NumberFormat();
    for (const row of r.rows) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `https://www.nexusmods.com/${encodeURIComponent(domain)}/mods/${row.modId}`;
        a.textContent = row.name || t('content_trendsUnnamed', [String(row.modId)]);
        const figure = document.createElement('span');
        figure.className = 'nma-trends-figure';
        figure.textContent = r.view === 'rising' && row.score !== undefined
            ? t('content_trendsRisingGain', [nf.format(row.gain), (Math.round(row.score * 10) / 10).toString()])
            : r.view === 'endorsed'
                ? t(row.approximate ? 'content_trendsGainEndorsedAbout' : 'content_trendsGainEndorsed', [nf.format(row.gain)])
                : t('content_trendsGain', [nf.format(row.gain)]);
        li.append(a, figure);
        list.appendChild(li);
    }
    box.appendChild(list);
}

/**
 * Badges the rows of a freshly drawn list as they scroll into view. Returns the function that stops it. Every
 * asynchronous step re-checks that the row is still in the page, still the same mod and that the epoch has not
 * moved, so a verdict never lands on a row that was redrawn for another ranking.
 */
export function badgeRows(box: HTMLElement, domain: string, isStale: () => boolean): () => void {
    const checker = rowChecker;
    if (!checker || !checker.enabled(domain) || typeof IntersectionObserver === 'undefined') return () => {};
    const rows = Array.from(box.querySelectorAll('ol.nma-trends-list > li')) as HTMLElement[];
    if (!rows.length) return () => {};
    const epoch = getEpoch();
    let stopped = false;
    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const li = entry.target as HTMLElement;
            observer.unobserve(li);
            const modId = rowModId(li.querySelector('a')?.getAttribute('href'));
            if (!modId || li.querySelector('.nma-trends-badge')) continue;
            const live = () => !stopped && !isStale() && isCurrent(epoch) && li.isConnected
                && rowModId(li.querySelector('a')?.getAttribute('href')) === modId;
            checker.check(modId, domain).then(result => {
                if (!live() || !verdictMatchesRow(result, modId, domain)) return;
                const model = rowBadgeModel(result);
                const badge = document.createElement('span');
                badge.className = `nma-trends-badge tone-${model.tone} nma-status-${model.status}`;
                badge.textContent = model.text;
                if (model.detail) badge.title = model.detail;
                li.appendChild(badge);
            }).catch(() => { /* a failed or canceled check leaves the row without a badge, never an error */ });
        }
    }, {rootMargin: '200px'});
    for (const li of rows) observer.observe(li);
    return () => { stopped = true; observer.disconnect(); };
}

/** The ranking choice kept across a panel rebuild (a settings change rebuilds the panel and its select). */
export interface TrendsChoice { domain: string; view: string; days: number | null }
let kept: TrendsChoice | null = null;
export function keptTrendsChoice(): TrendsChoice | null { return kept; }
/** Forgets the kept choice (the extension was switched off). */
export function forgetTrendsChoice(): void { kept = null; }

/** What a freshly built panel restores: the kept view and days for the same game, or nothing (off stays off). */
export function planRestore(saved: TrendsChoice | null, domain: string): {view: string; days: number | null} | null {
    if (!saved || !domain || saved.domain !== domain || !TREND_VIEWS[saved.view]) return null;
    return {view: saved.view, days: saved.days};
}

/** The open ranking list's re-badge, set while a list is wired and cleared when its scope ends. */
let rebadger: (() => void) | null = null;
/** Called after a settings change has refreshed the configuration: re-badges the rows of an open ranking list. */
export function rebadgeTrendRows(): void {
    try { rebadger?.(); } catch (_) { /* a badge refresh never breaks the page */ }
}

export function wireTrendsView(host: HTMLElement, scope: Scope, domain: string): void {
    const select = host.querySelector('#nma-trends-select') as HTMLSelectElement | null;
    const daysBox = host.querySelector('#nma-trends-days-box') as HTMLElement | null;
    const daysInput = host.querySelector('#nma-trends-days') as HTMLInputElement | null;
    const box = host.querySelector('#nma-trends-results') as HTMLElement | null;
    if (!select || !box || !domain) return;
    let ticket = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopBadges: () => void = () => {};
    // Drops every drawn badge and badges the visible rows again under the current epoch. A redraw in flight
    // (no list in the box yet) is left alone: it badges itself when it lands, under the then-current epoch.
    const rebadge = () => {
        if (!scope.alive || !box.isConnected || !box.querySelector('ol.nma-trends-list')) return;
        const mine = ticket;
        stopBadges();
        box.querySelectorAll('.nma-trends-badge').forEach(el => el.remove());
        stopBadges = badgeRows(box, domain, () => mine !== ticket || !scope.alive);
    };
    rebadger = rebadge;
    scope.own(() => {
        if (timer) clearTimeout(timer);
        stopBadges();
        stopBadges = () => {};
        if (rebadger === rebadge) rebadger = null;
    });

    const remember = () => {
        const days = parseDaysInput(daysInput?.value ?? '');
        kept = {domain, view: select.value, days: days ?? kept?.days ?? null};
    };

    const run = async () => {
        const choice = TREND_VIEWS[select.value];
        const mine = ++ticket;
        stopBadges();
        stopBadges = () => {};
        if (!choice) {
            box.textContent = '';
            return;
        }
        let windowDays = choice.windowDays;
        if (choice.takesDays) {
            windowDays = parseDaysInput(daysInput?.value ?? '') ?? undefined;
            if (windowDays === undefined) {
                box.textContent = '';
                return;
            }
            // Show the number actually used when a larger one was clamped.
            if (daysInput && daysInput.value !== String(windowDays) && Number(daysInput.value) > MAX_DAYS) daysInput.value = String(windowDays);
        }
        box.textContent = t('content_trendsLoading');
        try {
            const res = await request<TrendsResultView>({type: 'GET_TRENDS', gameDomain: domain, view: choice.view, windowDays}, {timeoutMs: 90000, tries: 1, signal: scope.signal});
            if (mine === ticket && box.isConnected) {
                renderResult(box, domain, res);
                stopBadges = badgeRows(box, domain, () => mine !== ticket || !scope.alive);
            }
        } catch (_) {
            if (mine === ticket && box.isConnected) box.textContent = t('content_trendsError');
        }
    };

    const showDays = () => {
        if (daysBox) daysBox.hidden = !TREND_VIEWS[select.value]?.takesDays;
    };

    const restored = planRestore(kept, domain);
    try {
        chrome.storage.local.get([PREFS_KEY], prefs => {
            const saved = parseDaysInput(String(prefs?.[PREFS_KEY]?.days ?? ''));
            // A days value kept in memory is newer than the stored one.
            if (daysInput && saved !== null && !(restored && restored.days !== null)) daysInput.value = String(saved);
        });
    } catch (_) { /* storage can be unavailable; the default stays */ }

    scope.listen(select, 'change', () => {
        remember();
        showDays();
        void run();
    });
    if (daysInput) {
        scope.listen(daysInput, 'input', () => {
            remember();
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                const days = parseDaysInput(daysInput.value);
                if (days !== null) {
                    try { chrome.storage.local.set({[PREFS_KEY]: {days}}); } catch (_) { /* a convenience only */ }
                }
                void run();
            }, DEBOUNCE_MS);
        });
    }
    if (restored) {
        select.value = restored.view;
        if (daysInput && restored.days !== null) daysInput.value = String(restored.days);
        showDays();
        // Redraw the list the rebuild removed; its rows are badged under the settings now in force.
        if (select.value === restored.view) void run();
        return;
    }
    showDays();
}
