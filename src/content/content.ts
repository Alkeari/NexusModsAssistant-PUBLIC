import {
    nmaConnectPort, nmaRejectAllPending,
    nmaNotifyRouteToken, nmaGenerateRouteToken, nmaToDateInputValue,
    request, runLimited, cancelQueued, closePort, REQUIREMENTS_LANE
} from './messaging';
import {
    initObservers, isCardVisible,
    ensureScrollAcceleration, accelerateVisibleHidden,
    addPendingHidden, clearPendingHidden,
    clearPendingLowTimer, resetScrollState
} from './observers';
import {
    STATUS_CONFIG,
    initBadges,
    attachInlineIndicator,
    attachFileVerdict,
    toggleRequirementFilesDropdown,
    sweepOrphanBadges,
    refreshOpenFileLists
} from './badges';
import {
    setExclusionPhrases,
    getShowOldFiles, setShowOldFiles,
    getShowUpdateFiles, setShowUpdateFiles,
    getShowOptionalFiles, setShowOptionalFiles,
    getShowMiscFiles, setShowMiscFiles,
    getLastUpdatedStart, setLastUpdatedStart,
    getLastUpdatedEnd, setLastUpdatedEnd,
    setHideTranslations, getTranslationFilterReport,
    applyFilters, unhideAllCards, setFiltersAppliedHandler
} from './filters';
import {
    getSelection, clearSelection, clearAllSelections,
    ensureSelectionControl, restorePersistedSelection,
    syncSelectionCheckbox, updateSelectionButton,
    syncAllSelectionCheckboxes, dropSelectionsOutsideDomain
} from './file-picker';
import {
    initDownloads,
    getModFilesEntry, setModFilesEntry,
    getFileCategory, fetchModFilesList,
    updateControlPanelSummary,
    checkAndPromptDependencies,
    runFileDownloads, isBatchInFlight,
    clearModFilesCache, showNmaModal, abortBatch
} from './downloads';
import {
    injectFilterBar, getStatusListElement,
    resetPanelState, isPanelMounted, setPanelNote,
    hydratePanelCollapse, syncPageControls
} from './panel';
import { createScope, unmountAllSurfaces } from './lifecycle';
import { getEpoch, bumpEpoch, isCurrent } from './epoch';
import { setRowChecker, rebadgeTrendRows, forgetTrendsChoice } from './trends-view';
import { setContextShutdownHandler, isContextAlive } from './context';
import { reportToUser, clearNotices, forgetNotice, forgetRouteNotices, classifyError, shortFailureLabel, verdictText } from './report';
import {
    findGrid, findCards, modLink, extractModId, pageGameDomain, extractGameDomain,
    isSkeletonGrid, checkLayout, findDetailHeader, findDetailTitleTarget,
    findRequirementTables, cardUpdatedAt, cardModName,
    modPageIds, isMixedGamePage, tileGameDomain, findModSection, findDetailActionsRow, classifyRoute, isHandledRoute, detailMountPlan, isolateClicks,
    findDescriptionHeading, findDescriptionTab, findFileHeaders, fileHeaderId, fileHeaderTitle
} from './selectors';
import { t } from '../i18n';
import { authorPostTexts } from '../background/versions';
import type { CompatibilityResult, ModFileVerdicts } from '../types';

const BOOT_DEADLINE_MS = 15000;
const BOOT_POLL_MS = 600;
const HEALTH_CHECK_MS = 1500;
const ROUTE_POLL_MS = 750;
const EPOCH_KEYS = ['targetGameDomain', 'targetVersion', 'targetVersionEnd'];

let rootScope = null;
let routeScope = null;
let routeWatcherScope = null;
let currentRouteSignature = null;
let routeGeneration = 0;
let navHooksRegistered = false;
let nmaRouteToken = '';
let rescanTimer = null;
let sweepScheduled = false;
let modulesWired = false;
let config = {hasApiKey: false, matchesTarget: false, targetDomain: '', targetVersion: '', targetVersionEnd: ''};

console.info('NMA extension: content script booted.');

setContextShutdownHandler(reason => stopExtension(reason));
setFiltersAppliedHandler(report => {
    updateFilterNote(report);
    scheduleVisibilitySweep();
});

waitForHydration().then(async () => {
    const prefs = await chrome.storage.local.get([
        'extensionEnabled',
        'exclusionPhrases',
        'showOldFiles',
        'showUpdateFiles',
        'showOptionalFiles',
        'showMiscFiles',
        'lastUpdatedDays',
        'lastUpdatedStart',
        'lastUpdatedEnd',
        'hideTranslations',
        'panelCollapsed'
    ]);

    hydrateFilterState(prefs);
    wireModules();
    hydratePanelCollapse(prefs.panelCollapsed === true);

    if (prefs.extensionEnabled === false) {
        console.info('NMA extension: disabled via settings.');
        return;
    }

    startExtension();
}).catch(err => console.error('NMA extension: hydration failed', err));

function hydrateFilterState(prefs) {
    if (prefs.exclusionPhrases) {
        setExclusionPhrases(prefs.exclusionPhrases.split(',').map(p => p.trim().toLowerCase()).filter(p => p));
    }

    setShowOldFiles(prefs.showOldFiles === true);
    setShowUpdateFiles(prefs.showUpdateFiles !== false);
    setShowOptionalFiles(prefs.showOptionalFiles !== false);
    setShowMiscFiles(prefs.showMiscFiles !== false);
    // Same default as the popup checkbox, or the two would disagree about what
    // an unset key means and the grid would filter against the opposite of what
    // the popup shows.
    setHideTranslations(prefs.hideTranslations !== false);
    setLastUpdatedStart(prefs.lastUpdatedStart || '');
    setLastUpdatedEnd(prefs.lastUpdatedEnd || '');

    if (!getLastUpdatedStart() && !getLastUpdatedEnd() && (prefs.lastUpdatedDays || 0) > 0) {
        const days = prefs.lastUpdatedDays || 0;
        const end = new Date();
        const start = new Date();
        start.setDate(end.getDate() - days);
        setLastUpdatedStart(nmaToDateInputValue(start));
        setLastUpdatedEnd(nmaToDateInputValue(end));
        chrome.storage.local.set({
            lastUpdatedStart: getLastUpdatedStart(),
            lastUpdatedEnd: getLastUpdatedEnd(),
            lastUpdatedDays: 0
        }).catch(() => console.warn('NMA extension: could not migrate the date filter.'));
    }
}

function wireModules() {
    if (modulesWired) return;
    modulesWired = true;

    initObservers((card, gen) => fetchCompatibility(card, gen, 'HIGH'));

    initDownloads({
        getRouteGeneration: () => routeGeneration,
        getRouteToken: () => nmaRouteToken,
        fetchCompatibility: (card, gen, priority) => fetchCompatibility(card, gen, priority)
    });

    initBadges({
        getModFiles: (key) => getModFilesEntry(key),
        setModFiles: (key, files) => setModFilesEntry(key, files),
        getSelection: () => getSelection(),
        getShowOldFiles: () => getShowOldFiles(),
        getShowUpdateFiles: () => getShowUpdateFiles(),
        getShowOptionalFiles: () => getShowOptionalFiles(),
        getShowMiscFiles: () => getShowMiscFiles(),
        fetchModFilesList,
        getFileCategory,
        syncSelectionCheckbox,
        updateSelectionButton,
        checkAndPromptDependencies,
        runFileDownloads
    });
}

// ── Start / stop ─────────────────────────────────────────────────────

export function startExtension() {
    if (rootScope?.alive) return;
    if (!isContextAlive()) return;

    wireModules();
    restoreSelections();
    const scope = createScope('nma');
    rootScope = scope;

    // The script is on every nexusmods.com page; a page it does not handle gets no port, no heartbeat,
    // no token and no notice, only the cheap route watcher that notices an in-site arrival at one that it does.
    const handled = isHandledRoute(window.location.pathname);
    if (handled) {
        nmaConnectPort();
        nmaRouteToken = nmaGenerateRouteToken();
        nmaNotifyRouteToken(nmaRouteToken);
    }

    // Configuration is read before the first pass, or the first pass runs
    // against defaults and paints every tile as unconfigured.
    (handled ? refreshConfiguration() : Promise.resolve(config))
        .catch(err => console.warn('NMA extension: could not read settings', err))
        .then(() => {
            if (scope !== rootScope || !scope.alive) return;
            try {
                startRouteWatcher();
            } catch (err) {
                console.error('NMA extension: failed to start route watcher', err);
            }
        });
}

// A tick is user work, and a full page load used to throw it away silently.
// It is restored per game domain, and the user is told where the ticks came
// from and given the way out in the same sentence.
function restoreSelections() {
    // A profile lists several games' mods and carries no selection controls, so there is nothing to restore into.
    if (isMixedGamePage() || classifyRoute(window.location.pathname) === 'other') return;
    const restored = restorePersistedSelection(pageGameDomain());
    if (restored === 0) return;
    reportToUser({
        level: 'info',
        code: 'SELECTION_RESTORED',
        message: t(restored === 1 ? 'content_selectionRestoredOne' : 'content_selectionRestoredMany', [String(restored)]),
        detail: t('content_selectionRestoredDetail'),
        action: {
            label: t('content_clearSelectionAction'),
            tooltip: t('content_clearSelectionTooltip'),
            run: () => {
                clearAllSelections();
                forgetNotice('SELECTION_RESTORED');
            }
        }
    });
}

export function stopExtension(reason = 'stopped') {
    if (!rootScope) return;
    console.info('NMA extension: stopping -', reason);

    if (rescanTimer !== null) {
        clearTimeout(rescanTimer);
        rescanTimer = null;
    }

    // Order matters: surfaces first, then the scopes that own everything else.
    // Closing the modal alone would let the batch loop walk on to the next mod.
    abortBatch(reason);
    unmountAllSurfaces();
    resetPanelState();
    routeScope?.dispose();
    routeScope = null;
    routeWatcherScope = null;
    rootScope.dispose();
    rootScope = null;
    forgetTrendsChoice();

    cancelQueued(reason);
    nmaRejectAllPending(reason);
    closePort();
    resetScrollState();
    clearPendingHidden();
    clearSelection();
    clearModFilesCache();
    clearNotices();

    // The page must be left exactly as Nexus rendered it. Filter-hidden mods
    // stay invisible otherwise, with no extension UI left to bring them back.
    purgeCardDecorations();
    unhideAllCards();
    sweepOrphanBadges();
    document.querySelectorAll('.nma-inline-wrapper, .nma-select-anchor, .nma-files-dropdown, .nma-modal-overlay').forEach(el => el.remove());
    document.getElementById('nma-setup-banner')?.remove();
    bumpEpoch();
}

// Registered outside every scope: this is how a switched-off extension learns
// it was switched back on.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;

    if (changes.extensionEnabled) {
        if (changes.extensionEnabled.newValue === false) {
            stopExtension('disabled by user');
        } else {
            // Idempotent restart: no page reload, so scroll position and any
            // ticked selections in other tabs survive.
            startExtension();
        }
        return;
    }

    if (!rootScope?.alive) return;

    if (changes.exclusionPhrases) {
        const val = changes.exclusionPhrases.newValue || '';
        setExclusionPhrases(val.split(',').map(p => p.trim().toLowerCase()).filter(p => p));
        const input = document.getElementById('nma-exclusion-input') as HTMLInputElement | null;
        if (input && input.value !== val) input.value = val;
        applyFilters();
    }

    syncCategoryToggle(changes, 'showOldFiles', setShowOldFiles, getShowOldFiles, 'nma-toggle-old-files', true);
    syncCategoryToggle(changes, 'showUpdateFiles', setShowUpdateFiles, getShowUpdateFiles, 'nma-toggle-update-files', false);
    syncCategoryToggle(changes, 'showOptionalFiles', setShowOptionalFiles, getShowOptionalFiles, 'nma-toggle-optional-files', false);
    syncCategoryToggle(changes, 'showMiscFiles', setShowMiscFiles, getShowMiscFiles, 'nma-toggle-misc-files', false);

    if (changes.downloadMode) {
        const select = document.getElementById('nma-download-mode') as HTMLSelectElement | null;
        if (select && select.value !== changes.downloadMode.newValue) {
            select.value = changes.downloadMode.newValue || 'MANUAL';
        }
    }

    if (changes.hideTranslations) {
        setHideTranslations(changes.hideTranslations.newValue !== false);
        applyFilters();
    }

    if (changes.lastUpdatedStart) {
        setLastUpdatedStart(changes.lastUpdatedStart.newValue || '');
        const input = document.getElementById('nma-last-updated-start') as HTMLInputElement | null;
        if (input && input.value !== String(getLastUpdatedStart())) input.value = String(getLastUpdatedStart());
        applyFilters();
    }

    if (changes.lastUpdatedEnd) {
        setLastUpdatedEnd(changes.lastUpdatedEnd.newValue || '');
        const input = document.getElementById('nma-last-updated-end') as HTMLInputElement | null;
        if (input && input.value !== String(getLastUpdatedEnd())) input.value = String(getLastUpdatedEnd());
        applyFilters();
    }

    if (changes.nexusApiKey || EPOCH_KEYS.some(k => k in changes)) {
        scheduleRescan();
    }
});

function syncCategoryToggle(changes, key, setter, getter, inputId, defaultsOff) {
    if (!changes[key]) return;
    setter(defaultsOff ? changes[key].newValue === true : changes[key].newValue !== false);
    const toggle = document.getElementById(inputId) as HTMLInputElement | null;
    if (toggle && toggle.checked !== getter()) toggle.checked = getter();
    refreshOpenFileLists();
}

// ── Configuration ────────────────────────────────────────────────────

async function refreshConfiguration() {
    const prefs = await chrome.storage.local.get(['nexusApiKey', 'targetGameDomain', 'targetVersion', 'targetVersionEnd']);
    const pageDomain = pageGameDomain();
    // A profile has no game of its own: it matches whenever a target is set, and each tile is held to that game.
    const mixed = isMixedGamePage();

    config = {
        hasApiKey: !!(prefs.nexusApiKey && String(prefs.nexusApiKey).trim()),
        matchesTarget: (mixed ? !!prefs.targetGameDomain : prefs.targetGameDomain === pageDomain) && !!prefs.targetVersion,
        targetDomain: prefs.targetGameDomain || '',
        targetVersion: prefs.targetVersion || '',
        targetVersionEnd: prefs.targetVersionEnd || ''
    };

    bumpEpoch({
        gameDomain: config.matchesTarget ? (mixed ? config.targetDomain : pageDomain) : '',
        versionMin: config.targetVersion,
        versionMax: config.targetVersionEnd || config.targetVersion
    });

    announceConfiguration(pageDomain);
    return config;
}

function announceConfiguration(pageDomain) {
    forgetNotice('NO_API_KEY');
    forgetNotice('NOT_TARGETED');

    if (!config.hasApiKey) {
        reportToUser({
            level: 'info',
            code: 'NO_API_KEY',
            message: t('content_noticeNoApiKey'),
            detail: t('content_noticeNoApiKeyDetail'),
            action: {label: t('content_openSettings'), tooltip: t('content_openSettingsTitle'), run: openSettings}
        });
        return;
    }

    if (!config.matchesTarget) {
        reportToUser({
            level: 'info',
            code: 'NOT_TARGETED',
            message: config.targetDomain && config.targetDomain !== pageDomain
                ? t('content_noticeOtherGame', [config.targetDomain, pageDomain])
                : t('content_noticeNoTarget'),
            detail: t('content_noticeNotTargetedDetail'),
            // On a profile no one game is "this game", so the shortcut is left out.
            action: pageDomain
                ? {label: t('content_useThisGame'), tooltip: t('content_useThisGameTitle'), run: () => promptForTarget(pageDomain)}
                : undefined
        });
    }
}

function openSettings() {
    request({type: 'OPEN_POPUP'}, {timeoutMs: 3000, tries: 1, allowWhileDisabled: true})
        .catch(() => {
            // The background could not open it; a page-initiated open is blocked
            // unless popup.html is web accessible, so say so rather than fail mute.
            reportToUser({
                level: 'warn',
                code: 'OPEN_POPUP_FAILED',
                message: t('content_noticeOpenPopupManually')
            });
        });
}

function promptForTarget(pageDomain) {
    // Any earlier "nothing was saved" warning is about a dialog that is now
    // being reopened, so it stops being true the moment this one appears.
    forgetNotice('TARGET_NOT_SAVED');

    const body = document.createElement('div');
    const label = document.createElement('div');
    label.textContent = t('content_targetPromptQuestion', [pageDomain]);

    const listId = `nma-derived-versions-${Date.now()}`;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'nma-modal-input';
    input.placeholder = t('content_targetVersionPlaceholder');
    input.title = t('content_targetVersionTitle');
    input.value = config.targetVersion || '';
    input.setAttribute('list', listId);

    const options = document.createElement('datalist');
    options.id = listId;

    // The three states this line can be in are different statements: still
    // looking, looked and found nothing, could not look. None may read as any
    // of the others, and none may read as a complete list.
    const status = document.createElement('div');
    status.className = 'nma-modal-note';
    status.textContent = t('content_targetVersionsDeriving');

    body.appendChild(label);
    body.appendChild(input);
    body.appendChild(options);
    body.appendChild(status);

    fillDerivedVersions(pageDomain, options, status, input);

    showNmaModal({
        title: t('content_targetModalTitle'),
        body,
        confirmText: t('content_save'),
        confirmTooltip: t('content_saveTargetTitle'),
        cancelText: t('content_cancel'),
        cancelTooltip: t('content_cancelTargetTitle'),
        onConfirm: async () => {
            const version = input.value.trim();
            if (!version) {
                // Closing on an empty box used to write nothing and say nothing,
                // which reads as a save that happened.
                reportToUser({
                    level: 'warn',
                    code: 'TARGET_NOT_SAVED',
                    message: t('content_targetNotSaved'),
                    detail: t('content_targetNotSavedDetail'),
                    action: {label: t('content_tryAgain'), tooltip: t('content_tryAgainTitle'), run: () => promptForTarget(pageDomain)}
                });
                return;
            }
            // The whole tuple is written, or the previous game's upper bound
            // survives and judges these mods against another game's build.
            await chrome.storage.local.set({
                targetGameDomain: pageDomain,
                targetVersion: version,
                targetVersionEnd: version,
                lastSelectedGame: {name: pageDomain, domain: pageDomain},
                lastVersion: version,
                lastVersionEnd: version
            });
        }
    });
}

/**
 * Fills the target dialog from the background's version harvest. No game is
 * named and nothing is bundled: the same request is made for every domain, and
 * a domain with no public version data says so rather than showing a blank list
 * that would read as a complete one.
 */
async function fillDerivedVersions(pageDomain, options, status, input) {
    try {
        const result = await request<any>({type: 'GET_GAME_VERSIONS', gameDomain: pageDomain}, {timeoutMs: 15000, tries: 2});
        const entries = Array.isArray(result?.versions) ? result.versions
            : Array.isArray(result?.entries) ? result.entries : [];

        const seen = new Set();
        const labels = [];
        entries.forEach(entry => {
            const record = entry && typeof entry === 'object' ? entry : null;
            const value = String(record ? (record.version ?? record.label ?? record.value ?? '') : (entry ?? '')).trim();
            if (!value || seen.has(value)) return;
            seen.add(value);

            const declared = record ? (record.sources ?? record.source ?? record.origin) : null;
            const sources = (Array.isArray(declared) ? declared : declared ? [declared] : [])
                .map(code => String(code).toLowerCase().replace(/_/g, ' '))
                .filter(Boolean);
            labels.push({value, provenance: sources.slice(0, 2).join(' + ')});
        });

        if (labels.length === 0) {
            status.textContent = t('content_targetVersionsNone');
            return;
        }

        labels.forEach(entry => {
            const option = document.createElement('option');
            option.value = entry.value;
            // The browser shows an option's text beside its value, which is where
            // a number that looks wrong becomes traceable to what supplied it.
            if (entry.provenance) option.textContent = entry.provenance;
            options.appendChild(option);
        });

        status.textContent = t(labels.length === 1 ? 'content_targetVersionsFoundOne' : 'content_targetVersionsFoundMany', [String(labels.length)]);
        if (!input.value) input.value = labels[0].value;
    } catch (error) {
        status.textContent = t('content_targetVersionsFailed', [shortFailureLabel(classifyError(error))]);
    }
}

// ── Route lifecycle ──────────────────────────────────────────────────

function startRouteWatcher() {
    currentRouteSignature = getRouteKey();
    routeWatcherScope = rootScope.child('route-watcher');
    routeWatcherScope.interval(handleNavigationChange, ROUTE_POLL_MS);
    registerNavigationHooks();
    beginRoute();
}

function getRouteKey() {
    return `${window.location.pathname}|${window.location.search}|${window.location.hash}`;
}

function withoutPageParam(key: string): string {
    const [path, search = '', hash = ''] = key.split('|');
    const params = new URLSearchParams(search);
    params.delete('page');
    return `${path}|${params.toString()}|${hash}`;
}

function beginRoute() {
    if (!rootScope?.alive) return;
    routeScope?.dispose();
    routeGeneration += 1;
    const generation = routeGeneration;
    const scope = rootScope.child(`route:${generation}`);
    routeScope = scope;

    if (!isHandledRoute(window.location.pathname)) {
        // Leaving a handled page for one that is not: drop the connection and the page's notices, do nothing more.
        closePort();
        forgetNotice('NO_API_KEY');
        forgetNotice('NOT_TARGETED');
        bumpEpoch();
        return;
    }
    nmaConnectPort();
    nmaRouteToken = nmaGenerateRouteToken();
    nmaNotifyRouteToken(nmaRouteToken);
    bumpEpoch();

    // config.matchesTarget is derived from the page's game domain, and an
    // in-site navigation can change that domain. Without this the epoch advances
    // carrying the previous page's game, so tiles on the game the user actually
    // configured paint NOT_CONFIGURED until they reload or touch a setting.
    refreshConfiguration()
        .catch(() => { /* startModProcessing still runs on the last known config */ })
        .then(() => {
            if (generation !== routeGeneration || !scope.alive) return;
            startModProcessing(generation, scope);
            // The panel outlives the route rebuild, so an open ranking list re-badges under the new settings.
            rebadgeTrendRows();
        });
}

function handleNavigationChange() {
    // The navigation hooks are patched into history once and cannot be unpatched,
    // so a stopped extension must refuse the work rather than rebuild itself.
    if (!rootScope?.alive) return;
    const nextKey = getRouteKey();
    if (nextKey === currentRouteSignature) return;
    // NexusMods Advance rewrites ?page= each time its infinite scroll appends tiles, while the
    // list stays on screen; the grid observer already handles those tiles, so a reset would only
    // strip every badge and cancel running downloads.
    const pageOnly = withoutPageParam(nextKey) === withoutPageParam(currentRouteSignature);
    currentRouteSignature = nextKey;
    if (pageOnly && findGrid()?.isConnected) {
        syncPageControls();
        return;
    }
    resetForNewRoute();
    beginRoute();
}

function registerNavigationHooks() {
    if (navHooksRegistered) return;
    navHooksRegistered = true;
    const navigationEvent = () => {
        // Defer past React's commit: a synchronous pass reads the previous list.
        requestAnimationFrame(() => requestAnimationFrame(() => handleNavigationChange()));
    };
    window.addEventListener('popstate', navigationEvent);
    window.addEventListener('hashchange', navigationEvent);
    window.addEventListener('nma:navigate', navigationEvent);

    ['pushState', 'replaceState'].forEach(method => {
        const original = history[method];
        if (typeof original === 'function') {
            history[method] = function patchedHistory(...args) {
                const result = original.apply(this, args);
                window.dispatchEvent(new Event('nma:navigate'));
                return result;
            };
        }
    });
}

function resetForNewRoute() {
    // "No mods on this page." and the layout warnings describe the page the user
    // just left. Kept, they assert something untrue and cannot re-fire on a page
    // where they are true. The configuration notices are not page-scoped and stay.
    forgetRouteNotices();
    cancelQueued('Navigation changed');
    nmaRejectAllPending('Navigation changed');
    clearPendingHidden();
    clearModFilesCache();

    // Selections survive pagination inside one game; entries from another game
    // cannot be honoured and are dropped with a word about it.
    const dropped = isMixedGamePage() || classifyRoute(window.location.pathname) === 'other' ? 0 : dropSelectionsOutsideDomain(pageGameDomain());
    if (dropped > 0) {
        reportToUser({
            level: 'info',
            code: 'SELECTION_DROPPED',
            message: t(dropped === 1 ? 'content_selectionDroppedOne' : 'content_selectionDroppedMany', [String(dropped)])
        });
    }
    updateSelectionButton();

    const statusList = getStatusListElement();
    if (statusList) statusList.innerHTML = '';
    resetPanelState();
    purgeCardDecorations();
    sweepOrphanBadges();
}

export function purgeCardDecorations(scoped = null) {
    if (!scoped) {
        document.querySelectorAll('.nma-description-badge, .nma-file-verdict').forEach(node => node.remove());
        document.querySelectorAll('[data-nma-file-mark]').forEach(node => delete (node as HTMLElement).dataset.nmaFileMark);
    }
    const cards = scoped ? [scoped] : Array.from(document.querySelectorAll('[data-nma-processed]'));
    cards.forEach(card => {
        card.removeAttribute('data-nma-processed');
        card.removeAttribute('data-nma-epoch');
        card.removeAttribute('data-mod-id');
        card.removeAttribute('data-game-domain');
        card.removeAttribute('data-nma-status');
        card.removeAttribute('data-nma-file-id');
        card.removeAttribute('data-nma-mod-name');
        card.removeAttribute('data-nma-updated-at');
        card.classList.remove('nma-filter-hidden');
        card.querySelector('.nma-inline-wrapper')?.remove();
        const selectAnchor = card.querySelector('.nma-select-anchor');
        if (selectAnchor) {
            const host = selectAnchor.parentElement;
            selectAnchor.remove();
            host?.classList?.remove('nma-select-host');
        }
    });
}

// ── Grid discovery, bounded ──────────────────────────────────────────

function startModProcessing(generation, scope) {
    let observedGrid = null;
    let gridObserver = null;
    let hydrationObserver = null;
    let bootTimer = null;
    let healthCheckStarted = false;

    const cancelBoot = () => {
        if (bootTimer === null) return;
        clearTimeout(bootTimer);
        bootTimer = null;
    };
    scope.own(cancelBoot);
    scope.own(() => {
        gridObserver?.disconnect();
        gridObserver = null;
        observedGrid = null;
    });

    const scheduleBoot = (startedAt) => {
        cancelBoot();
        bootTimer = setTimeout(() => {
            bootTimer = null;
            attemptBoot(startedAt);
        }, BOOT_POLL_MS);
    };

    const attachToGrid = (grid) => {
        // The hydration observer and the fallback poll can both arrive here.
        // Canceling the loser is what stops the double injection.
        cancelBoot();
        if (hydrationObserver) {
            hydrationObserver.disconnect();
            hydrationObserver = null;
        }
        if (isSkeletonGrid(grid)) {
            watchForHydration(grid);
            return;
        }

        // Re-attaching must replace the previous observer, not stack another.
        gridObserver?.disconnect();
        observedGrid = grid;
        // No key or no target means no tile can ever carry a status, so the five
        // status checkboxes and the tally would tick and change nothing.
        injectFilterBar(grid, scope, config.hasApiKey && config.matchesTarget);
        processCards(grid, generation);

        gridObserver = new MutationObserver(() => scheduleCardProcessing(grid, generation, scope));
        gridObserver.observe(grid, {childList: true, subtree: true});
        ensureScrollAcceleration(scope);
        startHealthCheck();
        console.info('NMA extension: observing mod grid.');
    };

    const watchForHydration = (grid) => {
        if (hydrationObserver) return;
        hydrationObserver = new MutationObserver(() => {
            const g = findGrid();
            if (!g || isSkeletonGrid(g)) return;
            attachToGrid(g);
        });
        hydrationObserver.observe(grid.parentElement || grid, {childList: true, subtree: true});
        scope.observe(hydrationObserver);
        console.info('NMA extension: grid found (skeleton), waiting for React hydration...');
    };

    const startHealthCheck = () => {
        if (healthCheckStarted) return;
        healthCheckStarted = true;
        scope.interval(() => {
            const gridAlive = observedGrid?.isConnected;
            const panelAlive = isPanelMounted();
            if (gridAlive && panelAlive) return;

            const newGrid = gridAlive ? observedGrid : findGrid();
            // Never tear down before a replacement exists: a null grid in the
            // gap used to leave the extension dead for the rest of the session.
            if (!newGrid) return;
            if (isSkeletonGrid(newGrid)) return;

            console.info('NMA extension: re-attaching (grid or panel detached).');
            resetPanelState();
            observedGrid = null;
            attachToGrid(newGrid);
        }, HEALTH_CHECK_MS);
    };

    const attemptBoot = (startedAt = Date.now()) => {
        if (!scope.alive) return;

        // The script is injected on every nexusmods.com page so an in-site arrival at a mod list is never missed;
        // a page that is neither list nor mod page has nothing for it to do until the route changes.
        if (classifyRoute(window.location.pathname) === 'other') return;

        // A mod's own page is routed before the grid search: its related-mods lists are not its subject.
        const ids = modPageIds(window.location.pathname, findModSection());
        if (ids) {
            processModDetailPage(ids.gameDomain, ids.modId, generation, scope);
            return;
        }

        const grid = findGrid();
        if (grid && !isSkeletonGrid(grid)) {
            attachToGrid(grid);
            return;
        }

        if (grid) watchForHydration(grid);

        // Bounded: three polls used to run forever on any matched URL with no
        // grid, saying nothing to anyone.
        if (Date.now() - startedAt > BOOT_DEADLINE_MS) {
            reportBootFailure(grid);
            return;
        }

        scheduleBoot(startedAt);
    };

    attemptBoot();
}

function reportBootFailure(grid) {
    // Cloudflare's human check stands in for the page until it passes, then the real page loads
    // and this script runs again, so a missing mod list here says nothing about Nexus's layout.
    if (document.querySelector('script[src*="/cdn-cgi/challenge-platform/"], script[src*="challenges.cloudflare.com"], iframe[src*="challenges.cloudflare.com"], #challenge-form, #challenge-running')) return;
    const report = checkLayout(grid);
    if (grid && report.brokenRequired.length === 0) {
        // Zero results is not a layout change. Saying so would be a lie.
        reportToUser({level: 'info', code: 'EMPTY_RESULTS', message: t('content_noModsOnPage')});
        return;
    }
    // A grid that is still a skeleton is either a slow page or changed markup,
    // and the extension cannot tell which, so it says both. The hydration
    // observer stays armed either way.
    reportToUser({
        level: 'warn',
        code: 'LAYOUT_CHANGED',
        message: grid
            ? t('content_layoutStillLoading')
            : t('content_layoutNotFound'),
        detail: t('content_layoutBrokenSelectors', [report.brokenRequired.join(', ') || t('content_layoutSelectorGrid')]),
        action: {label: t('content_reloadPage'), tooltip: t('content_reloadPageTitle'), run: () => window.location.reload()}
    });
}

// ── Mod detail page ──────────────────────────────────────────────────

/** A mod page's own badge, not a catalog tile: selection belongs to tiles, so these carry no Select checkbox. */
function isModPageCard(card: Element): boolean {
    return !!card.parentElement?.matches('.nma-detail-badge-container, .nma-description-badge');
}

function processModDetailPage(gameDomain, modId, generation, scope, startedAt = Date.now()) {
    if (!scope.alive || generation !== routeGeneration) return;

    const header = findDetailHeader();
    if (!header) {
        if (Date.now() - startedAt > BOOT_DEADLINE_MS) {
            reportToUser({
                level: 'info',
                code: 'DETAIL_LAYOUT',
                message: t('content_detailLayoutUnrecognized')
            });
            return;
        }
        scope.timeout(() => processModDetailPage(gameDomain, modId, generation, scope, startedAt), 500);
        return;
    }

    if (header.dataset.nmaProcessed === String(generation)) return;

    // The header can render before its actions row hydrates; wait a bounded time for the row so the badge
    // joins it instead of settling under the title for good.
    const plan = detailMountPlan(!!findDetailActionsRow(), Date.now() - startedAt);
    if (plan === 'wait') {
        scope.timeout(() => processModDetailPage(gameDomain, modId, generation, scope, startedAt), 250);
        return;
    }
    header.dataset.nmaProcessed = String(generation);

    const virtualCard = document.createElement('div');
    virtualCard.dataset.modId = modId;
    virtualCard.dataset.gameDomain = gameDomain;
    virtualCard.dataset.nmaProcessed = String(generation);

    // One item in the page's own actions row (Download, Track, Endorse), so it reads as a native button;
    // a page without that row keeps the badge under the title.
    const actionsRow = findDetailActionsRow();
    const badgeContainer = document.createElement(actionsRow ? 'li' : 'div');
    badgeContainer.className = 'nma-detail-badge-container';
    badgeContainer.dataset.nmaGen = String(generation);
    badgeContainer.appendChild(virtualCard);
    scope.mount(badgeContainer);
    isolateClicks(badgeContainer);

    const targetParent = actionsRow || findDetailTitleTarget() || header;
    if (targetParent === header) header.prepend(badgeContainer);
    else targetParent.appendChild(badgeContainer);

    if (!config.hasApiKey || !config.matchesTarget) {
        attachInlineIndicator(virtualCard, t('content_badgeNotConfigured', [STATUS_CONFIG.NOT_CONFIGURED.label]), 'muted', false,
            t('content_setVersionInPopup'), false, 'NOT_CONFIGURED');
    } else {
        fetchCompatibility(virtualCard, generation, 'HIGH');
    }

    supplyAuthorPosts(gameDomain, modId, generation, scope);
    enhanceRequirementsTables(gameDomain, generation, scope);
    watchModPageTabs(gameDomain, modId, generation, scope);
}

/**
 * The mod's Posts tab read from the page itself (same origin, the user's own clearance), because the service
 * worker's copy of that request meets Cloudflare's challenge. Only on a mod's own page, one request at most
 * (none when this is the Posts tab); the background validates and caches the parsed author replies.
 */
const AUTHOR_POSTS_SUPPLY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const authorPostsSuppliedAt = new Map<string, number>();

function supplyAuthorPosts(gameDomain, modId, generation, scope) {
    if (!config.hasApiKey || !config.matchesTarget) return;
    const key = `${gameDomain}/${modId}`;
    const last = authorPostsSuppliedAt.get(key);
    if (last !== undefined && Date.now() - last < AUTHOR_POSTS_SUPPLY_COOLDOWN_MS) return;
    const send = (html: string) => {
        if (!scope.alive || generation !== routeGeneration) return;
        const texts = authorPostTexts(html);
        // An empty read waits a few minutes before the next try; a good one holds for the full cooldown.
        authorPostsSuppliedAt.set(key, texts.length === 0 ? Date.now() - AUTHOR_POSTS_SUPPLY_COOLDOWN_MS + 5 * 60 * 1000 : Date.now());
        if (texts.length === 0) return;
        if (authorPostsSuppliedAt.size > 200) authorPostsSuppliedAt.delete(authorPostsSuppliedAt.keys().next().value as string);
        request<{changed?: boolean}>({type: 'SUPPLY_AUTHOR_POSTS', gameDomain, modId, texts}, {timeoutMs: 15000, signal: scope.signal})
            .then(result => { if (result?.changed) recheckModPage(gameDomain, modId, generation, scope); })
            .catch(() => undefined);
    };
    if (new URLSearchParams(window.location.search).get('tab') === 'posts') {
        scope.timeout(() => send(document.documentElement.outerHTML), 1500);
        return;
    }
    fetch(`${window.location.origin}/${gameDomain}/mods/${modId}?tab=posts`, {credentials: 'same-origin', signal: scope.signal})
        .then(response => response.ok ? response.text() : '')
        .then(html => { if (html) send(html); })
        .catch(() => undefined);
}

/** Author posts arrived after the first check: read the header and description badges again, and the Files tab if it shows. */
function recheckModPage(gameDomain, modId, generation, scope) {
    if (!scope.alive || generation !== routeGeneration) return;
    const cards = document.querySelectorAll<HTMLElement>('.nma-detail-badge-container > [data-nma-processed], .nma-description-badge > [data-nma-processed]');
    cards.forEach(card => { if (card.dataset.modId === String(modId)) fetchCompatibility(card, generation, 'HIGH'); });
    if (findFileHeaders().length > 0) {
        document.querySelectorAll('[data-nma-file-mark]').forEach(node => delete (node as HTMLElement).dataset.nmaFileMark);
        document.querySelectorAll('.nma-file-verdict').forEach(node => node.remove());
        placeFileVerdicts(gameDomain, modId, generation);
    }
}

// ── Mod page tabs: Description and Files ─────────────────────────────

// Nexus swaps the tab content in place, so the placements are re-checked on every change to the page.
// Each is idempotent (a mark per route generation), so our own insertions settle after one extra pass.
function watchModPageTabs(gameDomain, modId, generation, scope) {
    const sync = () => {
        if (!scope.alive || generation !== routeGeneration) return;
        keepBadgeInActionsRow(generation, scope);
        placeDescriptionBadge(gameDomain, modId, generation, scope);
        placeFileVerdicts(gameDomain, modId, generation);
    };
    sync();
    const root = findModSection() || document.body;
    let queued = false;
    const observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        scope.frame(() => {
            queued = false;
            sync();
        });
    });
    observer.observe(root, {childList: true, subtree: true});
    scope.observe(observer);
}

/** Nexus re-renders its actions row; put this route's badge back into it, or move it there once the row exists. */
function keepBadgeInActionsRow(generation, scope) {
    const container = document.querySelector<HTMLElement>(`.nma-detail-badge-container[data-nma-gen="${generation}"]`);
    const row = findDetailActionsRow();
    if (!container || !row || container.parentElement === row) return;
    let item = container;
    if (container.tagName !== 'LI') {
        item = document.createElement('li');
        item.className = container.className;
        item.dataset.nmaGen = container.dataset.nmaGen;
        while (container.firstChild) item.appendChild(container.firstChild);
        container.remove();
        scope.mount(item);
        isolateClicks(item);
    }
    row.appendChild(item);
}

function placeDescriptionBadge(gameDomain, modId, generation, scope) {
    const heading = findDescriptionHeading();
    const tab = findDescriptionTab();
    if (!heading || !tab) return;
    if (tab.querySelector('.nma-description-badge')) return;
    // One badge per mod: the header's stands unless it is missing.
    // Only this route's own container counts: a stale one from an earlier mod must not suppress this badge.
    if (document.querySelector(`.nma-detail-badge-container[data-nma-gen="${generation}"]`)) return;

    const virtualCard = document.createElement('div');
    virtualCard.dataset.modId = String(heading.dataset.modId || modId);
    virtualCard.dataset.gameDomain = gameDomain;
    virtualCard.dataset.nmaProcessed = String(generation);

    const holder = document.createElement('div');
    holder.className = 'nma-description-badge';
    holder.appendChild(virtualCard);
    heading.after(holder);
    scope.mount(holder);

    if (!config.hasApiKey || !config.matchesTarget) {
        attachInlineIndicator(virtualCard, t('content_badgeNotConfigured', [STATUS_CONFIG.NOT_CONFIGURED.label]), 'muted', false,
            t('content_setVersionInPopup'), false, 'NOT_CONFIGURED');
    } else {
        fetchCompatibility(virtualCard, generation, 'HIGH');
    }
}

let fileVerdictRun: {key: string; promise: Promise<ModFileVerdicts>} | null = null;

function placeFileVerdicts(gameDomain, modId, generation) {
    // Per-file verdicts exist only against a configured target; a "not set up" badge on every file would be
    // noise, and the mod's own badge already says it.
    if (!config.hasApiKey || !config.matchesTarget) return;
    const epoch = getEpoch();
    const mark = `${generation}:${epoch.id}`;
    const pending = findFileHeaders().filter(header => header.dataset.nmaFileMark !== mark && fileHeaderId(header));
    if (pending.length === 0) return;

    for (const header of pending) {
        header.dataset.nmaFileMark = mark;
        attachFileVerdict(header, fileHeaderTitle(header), null, t('content_checkingCompatibility'), 'muted', true);
    }

    const key = `${mark}:${gameDomain}:${modId}`;
    if (!fileVerdictRun || fileVerdictRun.key !== key) {
        const promise = runLimited(
            `files:${key}`,
            () => request<ModFileVerdicts>({type: 'CHECK_MOD_FILES', modId, gameDomain, routeToken: nmaRouteToken},
                {timeoutMs: 180000, signal: routeScope?.signal})
        );
        fileVerdictRun = {key, promise};
    }
    const run = fileVerdictRun;
    run.promise.then(result => {
        if (!isCurrent(epoch) || generation !== routeGeneration) return;
        for (const header of pending) {
            if (!header.isConnected) continue;
            const id = fileHeaderId(header);
            const verdict = id && !result?.unavailable ? result?.perFile?.[id] : null;
            if (!verdict) {
                // A file the API does not list, or a check that could not run, shows nothing rather than a guess.
                header.querySelector('.nma-file-verdict')?.remove();
                continue;
            }
            const label = STATUS_CONFIG[verdict.status]?.label || t('content_statusFallbackUnknown');
            attachFileVerdict(header, fileHeaderTitle(header), verdict, verdictText(label, verdict.status, verdict.detectedVersion),
                STATUS_CONFIG[verdict.status]?.tone || 'muted');
        }
    }).catch(() => {
        if (fileVerdictRun === run) fileVerdictRun = null;
        for (const header of pending) {
            header.querySelector('.nma-file-verdict')?.remove();
            // Unmarked, so a later change to the page asks again.
            delete header.dataset.nmaFileMark;
        }
    });
}

function enhanceRequirementsTables(gameDomain, generation, scope) {
    if (!scope.alive || generation !== routeGeneration) return;

    const tables = findRequirementTables();
    if (tables.length === 0) return;

    for (const table of tables) {
        const tbody = table.querySelector('tbody');
        if (!tbody || tbody.dataset.nmaEnhanced === String(generation)) continue;
        tbody.dataset.nmaEnhanced = String(generation);

        const thead = table.querySelector('thead tr');
        if (thead && !thead.querySelector('.table-require-compat')) {
            const compatHeader = document.createElement('th');
            compatHeader.className = 'table-require-compat';
            const headerLabel = document.createElement('span');
            headerLabel.className = 'table-header';
            headerLabel.textContent = t('content_compatibilityColumn');
            compatHeader.appendChild(headerLabel);
            thead.appendChild(compatHeader);
            scope.mount(compatHeader);
        }

        const rows = tbody.querySelectorAll('tr');
        for (const row of Array.from(rows)) {
            if (row.dataset.nmaCompatProcessed === String(generation)) continue;
            row.dataset.nmaCompatProcessed = String(generation);

            const link = row.querySelector<HTMLAnchorElement>('a[href*="/mods/"]');
            if (!link) continue;

            const reqModId = extractModId(link.href);
            if (!reqModId) continue;
            const reqGameDomain = extractGameDomain(link.href) || gameDomain;

            const compatCell = document.createElement('td');
            compatCell.className = 'table-require-compat';
            compatCell.dataset.nmaReqModId = reqModId;
            compatCell.dataset.gameDomain = reqGameDomain;

            const wrapper = document.createElement('div');
            wrapper.className = 'nma-inline-wrapper';
            compatCell.appendChild(wrapper);
            row.appendChild(compatCell);
            scope.mount(compatCell);

            renderRequirementCell(compatCell, t('content_checking'), 'muted', true);
            fetchRequirementCompatibility(compatCell, reqModId, reqGameDomain, generation);
        }
    }
}

function renderRequirementCell(cell, text, tone, loading, statusKey = undefined, detail = '') {
    const wrapper = cell.querySelector('.nma-inline-wrapper') || cell;
    wrapper.innerHTML = '';

    const flag = document.createElement('div');
    flag.className = `nma-inline-flag tone-${tone}`;
    if (statusKey) flag.classList.add(`nma-status-${statusKey}`);
    flag.classList.toggle('nma-inline-loading', !!loading);

    const header = document.createElement('div');
    header.className = 'nma-flag-text';
    if (!loading && statusKey) {
        const dot = document.createElement('span');
        dot.className = 'nma-dot';
        header.appendChild(dot);
    }
    const textNode = document.createElement('span');
    textNode.textContent = text;
    header.appendChild(textNode);
    flag.appendChild(header);

    if (detail) {
        const tooltip = document.createElement('div');
        tooltip.className = 'nma-badge-tooltip';
        tooltip.textContent = detail;
        flag.appendChild(tooltip);
    }

    wrapper.appendChild(flag);
    return flag;
}

async function fetchRequirementCompatibility(cell, modId, gameDomain, generation) {
    const epoch = getEpoch();
    if (generation !== routeGeneration) return;

    try {
        if (!config.hasApiKey || !config.matchesTarget) {
            renderRequirementCell(cell, STATUS_CONFIG.NOT_CONFIGURED.label, 'muted', false, 'NOT_CONFIGURED',
                t('content_setVersionInPopup'));
            return;
        }

        const result = await runLimited(
            `check:${gameDomain}:${modId}:${epoch.id}`,
            () => request<CompatibilityResult>({type: 'CHECK_MOD', modId, gameDomain, priority: 'NORMAL', routeToken: nmaRouteToken, epochId: epoch.id},
                {timeoutMs: 180000, signal: routeScope?.signal}),
            REQUIREMENTS_LANE
        );

        if (!isCurrent(epoch) || generation !== routeGeneration || !cell.isConnected) return;

        const status = result?.status || 'UNKNOWN';
        const tone = STATUS_CONFIG[status]?.tone || 'muted';
        const label = STATUS_CONFIG[status]?.label || t('content_statusFallbackUnknown');
        const detail = result?.message || result?.reason || '';

        cell.dataset.nmaStatus = status;
        cell.dataset.nmaFileId = result?.fileId ? String(result.fileId) : '';
        if (result?.modName) cell.dataset.nmaModName = result.modName;

        const flag = renderRequirementCell(cell, verdictText(label, status, result?.detectedVersion), tone, false, status, detail);

        const filesBtn = document.createElement('button');
        filesBtn.type = 'button';
        filesBtn.className = 'nma-files-button';
        filesBtn.textContent = t('content_filesButton');
        filesBtn.title = t('content_filesButtonTitle');
        filesBtn.setAttribute('aria-label', result?.modName ? t('content_filesButtonForMod', [result.modName]) : t('content_filesButtonForRequiredMod'));
        filesBtn.setAttribute('aria-expanded', 'false');
        filesBtn.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            toggleRequirementFilesDropdown(cell, flag, modId, gameDomain);
        });
        flag.appendChild(filesBtn);
    } catch (err) {
        // The same guard the resolve path has. An epoch bump does not dispose the
        // route scope, so a connected cell is not on its own proof of freshness.
        if (!isCurrent(epoch) || generation !== routeGeneration || !cell.isConnected) return;
        const failure = classifyError(err);
        // A requirement cell left on "Checking..." forever is the same lie as a
        // spinner with no request behind it.
        renderRequirementCell(cell, t('content_badgeStatusReason', [STATUS_CONFIG.FAILED.label, shortFailureLabel(failure)]), 'muted', false, 'FAILED', failure.message);
    }
}

// ── Card processing ──────────────────────────────────────────────────

function scheduleCardProcessing(grid, generation, scope) {
    if (!scope.alive || generation !== routeGeneration) return;
    scope.frame(() => processCards(grid, generation));
}

function processCards(grid, generation) {
    if (!rootScope?.alive || generation !== routeGeneration) return;

    const epoch = getEpoch();
    const cards = findCards(grid);
    const genKey = String(generation);
    const domain = pageGameDomain();
    const mixed = isMixedGamePage();

    cards.forEach(card => {
        // Identity is read before the early return: a node React recycled for a
        // different mod would otherwise keep the previous mod's badge forever.
        const link = modLink(card);
        if (!link) return;
        const modId = extractModId(link.getAttribute('href') || link.href);
        if (!modId) return;

        const alreadyDone = card.dataset.nmaProcessed === genKey
            && card.dataset.modId === modId
            && card.dataset.nmaEpoch === String(epoch.id);
        if (alreadyDone) return;

        if (card.dataset.modId && card.dataset.modId !== modId) {
            purgeCardDecorations(card);
        }

        card.dataset.nmaProcessed = genKey;
        card.dataset.nmaEpoch = String(epoch.id);
        card.dataset.modId = modId;
        // A profile mixes games: each tile names its own, read from its mod link.
        const tileDomain = mixed ? tileGameDomain(card) : domain;
        card.dataset.gameDomain = tileDomain;
        card.dataset.nmaModName = cardModName(card);

        const updatedAt = cardUpdatedAt(card);
        if (updatedAt !== null) {
            card.dataset.nmaUpdatedAt = String(updatedAt);
        } else {
            // NaN never reaches the dataset; an absent value is recorded as absent.
            card.removeAttribute('data-nma-updated-at');
        }

        // Selections are keyed by mod id alone, which two games' mods can share, so a profile has none.
        if (!mixed && !isModPageCard(card)) ensureSelectionControl(card);

        if (!config.hasApiKey) {
            // Optional means absent: no badge, no spinner, no wall of red.
            card.querySelector('.nma-inline-wrapper')?.remove();
            return;
        }
        if (mixed && config.matchesTarget && tileDomain !== config.targetDomain) {
            // The configured version range belongs to one game; a tile from another is left unbadged, not judged.
            card.removeAttribute('data-nma-status');
            card.querySelector('.nma-inline-wrapper')?.remove();
            return;
        }
        if (!config.matchesTarget) {
            card.dataset.nmaStatus = 'NOT_CONFIGURED';
            attachInlineIndicator(card, t('content_badgeNotConfigured', [STATUS_CONFIG.NOT_CONFIGURED.label]), 'muted', false,
                t('content_pickVersionInPopup'), false, 'NOT_CONFIGURED');
            return;
        }

        if (isCardVisible(card)) {
            attachInlineIndicator(card, t('content_checkingCompatibility'), 'muted', true);
            fetchCompatibility(card, generation, 'HIGH');
        } else {
            // Honest deferred state: no pulse for a request that does not exist.
            attachInlineIndicator(card, t('content_scrollToCheck'), 'muted', false, t('content_scrollToCheckDetail'), false, undefined);
            addPendingHidden(card);
            clearPendingLowTimer(card);
        }
    });

    applyFilters();
    syncAllSelectionCheckboxes();
    updateSelectionButton();
    sweepOrphanBadges();
    accelerateVisibleHidden();
}

function scheduleVisibilitySweep() {
    if (sweepScheduled || !rootScope?.alive) return;
    sweepScheduled = true;
    requestAnimationFrame(() => {
        sweepScheduled = false;
        accelerateVisibleHidden();
    });
}

function updateFilterNote(report) {
    if (!report) return;

    const translations = getTranslationFilterReport();
    if (translations.signalUnavailable) {
        reportToUser({
            level: 'warn',
            code: 'TRANSLATION_SIGNAL_MISSING',
            message: t('content_translationSignalMissing'),
            detail: t('content_translationSignalMissingDetail')
        });
    } else {
        forgetNotice('TRANSLATION_SIGNAL_MISSING');
    }

    const notes: string[] = [];
    if (report.selectorLikelyBroken) {
        notes.push(t('content_dateFilterNotApplied'));
        reportToUser({
            level: 'warn',
            code: 'DATE_SELECTOR_BROKEN',
            message: t('content_dateSelectorBroken'),
            detail: t('content_dateSelectorBrokenDetail')
        });
    } else if (report.active && report.undatedHidden > 0) {
        notes.push(t(report.undatedHidden === 1 ? 'content_undatedHiddenOne' : 'content_undatedHiddenMany', [String(report.undatedHidden)]));
    }

    if (translations.hidden > 0) {
        notes.push(t(translations.hidden === 1 ? 'content_translationsHiddenOne' : 'content_translationsHiddenMany', [String(translations.hidden)]));
    }

    setPanelNote(notes.join(' '));
}

// ── Compatibility ────────────────────────────────────────────────────

function fetchCompatibility(card, generation, priority = 'NORMAL', attempt = 0) {
    if (!rootScope?.alive || generation !== routeGeneration) return;
    if (!config.hasApiKey || !config.matchesTarget) return;

    const epoch = getEpoch();
    const modId = card.dataset.modId;
    const gameDomain = card.dataset.gameDomain || pageGameDomain();
    if (!modId) return;

    attachInlineIndicator(card, t('content_checkingCompatibility'), 'muted', true);

    const timeoutMs = priority === 'HIGH' ? 60000 : 180000;
    runLimited(
        `check:${gameDomain}:${modId}:${epoch.id}`,
        () => request<CompatibilityResult>({type: 'CHECK_MOD', modId, gameDomain, priority, routeToken: nmaRouteToken, epochId: epoch.id},
            {timeoutMs, signal: routeScope?.signal})
    )
        .then(result => {
            if (!isCurrent(epoch) || generation !== routeGeneration || !card.isConnected) return;
            if (card.dataset.modId !== modId) return;
            // Failure payloads legitimately carry no modId, so the guard is on presence.
            if (result?.modId && String(result.modId) !== modId) return;
            if (result?.gameDomain && result.gameDomain !== gameDomain) return;
            renderStatus(card, result || {status: 'UNKNOWN', reason: t('content_noResponse')}, generation);
        })
        .catch(error => {
            if (!isCurrent(epoch) || generation !== routeGeneration || !card.isConnected) return;
            if (card.dataset.modId !== modId) return;

            const failure = classifyError(error);
            renderFailure(card, failure, generation);

            // One retry, on a deadline strictly above the transport timeout it
            // supervises, owned by the route scope so navigation cancels it.
            if (attempt === 0 && failure.retryable) {
                routeScope?.timeout(() => fetchCompatibility(card, generation, priority, 1), timeoutMs + 10000);
            }
        });
}

// Ranking rows ask the tiles' own check: same request, same lane, same dedup key, so the worker's cache answers.
setRowChecker({
    enabled: domain => !!domain && config.hasApiKey && config.matchesTarget && !isMixedGamePage(),
    check: (modId, gameDomain) => {
        const epoch = getEpoch();
        return runLimited(
            `check:${gameDomain}:${modId}:${epoch.id}`,
            () => request<CompatibilityResult>({type: 'CHECK_MOD', modId, gameDomain, priority: 'NORMAL', routeToken: nmaRouteToken, epochId: epoch.id},
                {timeoutMs: 180000, signal: routeScope?.signal})
        );
    }
});

function renderFailure(card, failure, generation) {
    if (card.dataset.nmaProcessed !== String(generation)) return;
    card.dataset.nmaStatus = 'FAILED';
    attachInlineIndicator(
        card,
        t('content_badgeStatusReason', [STATUS_CONFIG.FAILED.label, shortFailureLabel(failure)]),
        STATUS_CONFIG.FAILED.tone,
        false,
        failure.message,
        !!card.dataset.nmaFileId,
        'FAILED'
    );
    applyFilters();
    updateControlPanelSummary('FAILED');
    reportToUser({level: 'warn', code: failure.code, message: failure.message});
}

function renderStatus(card, payload, generation) {
    if (card.dataset.nmaProcessed !== String(generation)) return;
    if (payload.gameDomain && card.dataset.gameDomain && payload.gameDomain !== card.dataset.gameDomain) return;
    if (payload.modId && card.dataset.modId && String(payload.modId) !== card.dataset.modId) return;

    const status = payload.status || 'UNKNOWN';
    card.dataset.nmaStatus = status;
    card.dataset.nmaFileId = payload.fileId ? String(payload.fileId) : '';
    if (payload.modName) card.dataset.nmaModName = payload.modName;

    const tone = STATUS_CONFIG[status]?.tone || 'muted';
    const label = STATUS_CONFIG[status]?.label || t('content_statusFallbackUnknown');
    const text = verdictText(label, status, payload.detectedVersion);

    attachInlineIndicator(
        card,
        text,
        tone,
        false,
        payload.message || payload.reason || '',
        !!payload.fileId,
        status,
        {
            detectedVersion: payload.detectedVersion,
            confidence: payload.confidence,
            evidenceSource: payload.evidenceSource,
            evidenceText: payload.evidenceText
        }
    );
    if (!isMixedGamePage() && !isModPageCard(card)) ensureSelectionControl(card);

    if (payload.fileId && getSelection().has(card.dataset.modId)) {
        const entry = getSelection().get(card.dataset.modId);
        if (entry && (!entry.fileIds || entry.fileIds.size === 0)) {
            if (!entry.fileIds) entry.fileIds = new Set();
            entry.fileIds.add(payload.fileId);
            updateSelectionButton();
        }
    }

    applyFilters();
    updateControlPanelSummary(status);
}

// ── Rescan on settings change ────────────────────────────────────────

function scheduleRescan() {
    if (rescanTimer !== null) clearTimeout(rescanTimer);
    // Debounced: the popup can write target keys per keystroke, and every write
    // reaches every open tab.
    rescanTimer = setTimeout(async () => {
        rescanTimer = null;
        if (!rootScope?.alive) return;

        // Never rescan across a batch or an open modal: it would cancel work the
        // user is in the middle of answering.
        if (document.querySelector('.nma-modal-overlay') || isBatchInFlight()) {
            reportToUser({
                level: 'info',
                code: 'RESCAN_DEFERRED',
                message: t('content_rescanDeferred')
            });
            // Deferred, not dropped: it re-arms until the run is over.
            rescanTimer = setTimeout(() => { rescanTimer = null; forgetNotice('RESCAN_DEFERRED'); scheduleRescan(); }, 3000);
            return;
        }

        // A settings change invalidates every verdict on the page, and the route
        // scope is what owns them: the detail badge, the injected Compatibility
        // column and the filter bar as well as the tiles. Repainting the grid by
        // hand rebuilt one of those and left the rest stale or missing until a
        // reload, so the whole route is rebuilt instead.
        purgeCardDecorations();
        sweepOrphanBadges();
        beginRoute();
    }, 500);
}

// The load event waits for every ad on the page, measured at 56 to 136 seconds
// on a catalog without an ad blocker, so a rendered mod grid starts the work
// as soon as the document is parsed; a page without one still waits for load.
function waitForHydration() {
    return new Promise<void>(resolve => {
        if (document.readyState === 'complete') {
            resolve();
            return;
        }
        let observer: MutationObserver | null = null;
        const finish = () => {
            observer?.disconnect();
            observer = null;
            resolve();
        };
        const gridReady = () => {
            if (document.readyState === 'loading') return false;
            const grid = findGrid();
            return !!grid && findCards(grid).length > 0;
        };
        window.addEventListener('load', finish, {once: true});
        if (gridReady()) {
            finish();
            return;
        }
        observer = new MutationObserver(() => {
            if (gridReady()) finish();
        });
        observer.observe(document.documentElement, {childList: true, subtree: true});
        document.addEventListener('DOMContentLoaded', () => {
            if (gridReady()) finish();
        }, {once: true});
    });
}
