// Every Nexus DOM selector lives here. When Nexus ships a layout change this is
// the only file that needs editing, and checkLayout() is what turns "the site
// changed" into something the user can be told instead of silence.
//
// Verified against .REFERENCE/"Mount & Blade II_ Bannerlord Mods - Nexus Mods.html":
// that capture is pre-hydration, so 'grid', 'pageHeader' and the skeleton test are
// confirmed against real markup; the per-card selectors could not be, because the
// capture contains no rendered tiles.

const SPECS = {
    grid: {
        name: 'grid',
        candidates: ['div.mods-grid', 'main .mods-grid', '[data-testid="mods-grid"]'],
        required: true
    },
    card: {
        name: 'card',
        candidates: ['[data-e2eid="mod-tile"]', '[data-testid="mod-tile"]', 'div[class*="mod-tile"]', ':scope > div'],
        required: true
    },
    modLink: {
        name: 'modLink',
        candidates: ['a[href*="/mods/"]'],
        required: true
    },
    cardTitle: {
        name: 'cardTitle',
        candidates: ['[data-e2eid="mod-tile-title"]'],
        required: false
    },
    cardCategory: {
        name: 'cardCategory',
        candidates: ['[data-e2eid="mod-tile-category"]'],
        required: false
    },
    cardUpdated: {
        name: 'cardUpdated',
        candidates: ['[data-e2eid="mod-tile-updated"] time[datetime]', 'time[datetime]'],
        required: false
    },
    cardHero: {
        name: 'cardHero',
        candidates: [':scope > div.relative'],
        required: false
    },
    pageHeader: {
        name: 'pageHeader',
        candidates: ['header.sticky', 'header'],
        required: false
    },
    // Mod page (/<domain>/mods/<id>), legacy server-rendered markup, checked on live pages.
    // The old .primary-info candidates are kept behind the real ones for the /games/ detail shape.
    detailHeader: {
        name: 'detailHeader',
        candidates: ['section#section.modpage #featured', '#featured', '#pagetitle', '.modpage .primary-info', '#content'],
        required: false
    },
    detailTitleTarget: {
        name: 'detailTitleTarget',
        candidates: ['#pagetitle', '#featured', '.modpage .primary-info', '.page-title'],
        required: false
    },
    // The native stats-and-actions row (Download, Track, Endorse, Vote): the badge joins it as one more item.
    detailActionsRow: {
        name: 'detailActionsRow',
        candidates: ['#pagetitle ul.modactions', '#featured ul.modactions', 'section.modpage ul.modactions'],
        required: false
    },
    modSection: {
        name: 'modSection',
        candidates: ['section#section.modpage', 'section.modpage'],
        required: false
    },
    descriptionTab: {
        name: 'descriptionTab',
        candidates: ['div.container.tab-description', '.tab-description'],
        required: false
    },
    descriptionHeading: {
        name: 'descriptionHeading',
        candidates: ['h2#description_tab_h2', 'h2[id*="description"]'],
        required: false
    },
    filesTab: {
        name: 'filesTab',
        candidates: ['#mod_files.tab-files', '#mod_files'],
        required: false
    },
    fileHeader: {
        name: 'fileHeader',
        candidates: ['dt.file-expander-header[data-id]', 'dt.file-expander-header'],
        required: false
    },
    fileTitle: {
        name: 'fileTitle',
        candidates: [':scope > div > p', ':scope > p', ':scope > .file-title', ':scope > p.file-name'],
        required: false
    },
    requirementTable: {
        name: 'requirementTable',
        candidates: ['.accordion .desc-table'],
        required: false
    }
} as const;

type SpecKey = keyof typeof SPECS;

const health = new Map<string, boolean>();

function queryOne(root: ParentNode, key: SpecKey): Element | null {
    for (const candidate of SPECS[key].candidates) {
        const found = root.querySelector(candidate);
        if (found) {
            health.set(key, true);
            return found;
        }
    }
    health.set(key, false);
    return null;
}

function queryAll(root: ParentNode, key: SpecKey): Element[] {
    for (const candidate of SPECS[key].candidates) {
        const found = Array.from(root.querySelectorAll(candidate));
        if (found.length > 0) {
            health.set(key, true);
            return found;
        }
    }
    health.set(key, false);
    return [];
}

export const GRID_SELECTORS = SPECS.grid.candidates;
export const CARD_SELECTORS = SPECS.card.candidates;

export function findGrid(): HTMLElement | null {
    return queryOne(document, 'grid') as HTMLElement | null;
}

export function findCards(grid: ParentNode): HTMLElement[] {
    return queryAll(grid, 'card') as HTMLElement[];
}

export function modLink(card: ParentNode): HTMLAnchorElement | null {
    return queryOne(card, 'modLink') as HTMLAnchorElement | null;
}

// The first mod link in a tile is its picture, which holds no text, so the name comes from the title.
export function cardModName(card: ParentNode): string {
    const title = queryOne(card, 'cardTitle');
    const image = card.querySelector('a[href*="/mods/"] img') as HTMLImageElement | null;
    return (title?.textContent || image?.alt || modLink(card)?.textContent || '').trim();
}

export function extractModId(href: string | null): string | null {
    const match = (href || '').match(/\/mods\/(\d+)/);
    return match ? match[1] : null;
}

export type RouteKind = 'catalog' | 'mod' | 'profile' | 'other';

/**
 * Which kind of page a path is. Catalog is the mod list /games/<domain>/mods, mod is a mod's own page
 * (/<domain>/mods/<id> or /games/<domain>/mods/<id>), profile is a user's mods list /profile/<user>/mods.
 */
export function classifyRoute(pathname: string): RouteKind {
    const parts = String(pathname || '').split('/').filter(Boolean);
    if (parts[0] === 'profile') return parts.length >= 3 && parts[2] === 'mods' ? 'profile' : 'other';
    if (parts[0] === 'games') {
        if (parts.length >= 4 && parts[2] === 'mods' && /^\d+$/.test(parts[3])) return 'mod';
        return parts.length >= 3 && parts[2] === 'mods' ? 'catalog' : 'other';
    }
    if (parts.length >= 3 && parts[1] === 'mods' && /^\d+$/.test(parts[2])) return 'mod';
    return 'other';
}

/** True on the routes the extension works on; every other nexusmods.com page is left entirely alone. */
export function isHandledRoute(pathname: string): boolean {
    return classifyRoute(pathname) !== 'other';
}

/** How long a mod page's header may wait for its actions row to hydrate before the badge goes under the title. */
export const ACTIONS_ROW_WAIT_MS = 3000;

/** Where a mod page's badge mounts: the actions row when it exists, else wait for it a bounded time, else the title. */
export function detailMountPlan(hasActionsRow: boolean, waitedMs: number, maxWaitMs: number = ACTIONS_ROW_WAIT_MS): 'row' | 'wait' | 'title' {
    if (hasActionsRow) return 'row';
    return waitedMs < maxWaitMs ? 'wait' : 'title';
}

/** A badge sits inside Nexus's own action row, so a click on it must not reach that row's handlers. */
export function isolateClicks(node: {addEventListener(type: string, fn: (event: {stopPropagation(): void}) => void): void}): void {
    node.addEventListener('click', event => event.stopPropagation());
}

export interface ModPageIds {
    readonly gameDomain: string;
    readonly modId: string;
    /** Nexus's numeric game id, from the page's own markup; null when the page has not said. */
    readonly gameId: string | null;
}

/** The game domain and mod id of a mod page: from its path, with the page's own data-mod-id preferred. */
export function modPageIds(pathname: string, section?: {dataset?: Record<string, string | undefined>} | null): ModPageIds | null {
    if (classifyRoute(pathname) !== 'mod') return null;
    const match = String(pathname).match(/^\/(?:games\/)?([^/]+)\/mods\/(\d+)/);
    if (!match) return null;
    const dataModId = section?.dataset?.modId;
    return {
        gameDomain: match[1],
        modId: dataModId && /^\d+$/.test(dataModId) ? dataModId : match[2],
        gameId: section?.dataset?.gameId || null
    };
}

/** True on a page that lists mods of several games, where no one page-level game domain exists. */
export function isMixedGamePage(pathname: string = window.location.pathname): boolean {
    return classifyRoute(pathname) === 'profile';
}

// Route aware: /games/<domain>/mods, /<domain>/mods/<id>. On a profile the segment is the username,
// so there is no page-level game and each tile names its own (tileGameDomain).
export function pageGameDomain(pathname: string = window.location.pathname): string {
    const route = classifyRoute(pathname);
    const parts = pathname.split('/');
    if (route === 'catalog') return parts[2] || '';
    if (route === 'mod') return (parts[1] === 'games' ? parts[2] : parts[1]) || '';
    return '';
}

/** A tile's own game: from its mod link, which is absolute (/<domain>/mods/<id>) on a profile. */
export function tileGameDomain(card: ParentNode): string {
    const link = modLink(card);
    const fromLink = link ? extractGameDomain(link.getAttribute('href') || link.href) : null;
    if (fromLink) return fromLink;
    const game = card.querySelector('[data-e2eid="mod-tile-game"]');
    const slug = game?.closest('a')?.getAttribute('href') || '';
    return extractGameDomain(slug + '/mods/0') || pageGameDomain();
}

// Both URL shapes are live: /games/<domain>/mods/<id> is what this extension is
// injected into, and /<domain>/mods/<id> is the legacy one still used by links
// inside mod descriptions. Splitting on '/' answered "games" for the first.
export function extractGameDomain(href: string | null): string | null {
    if (!href) return null;
    let pathname = String(href);
    try {
        pathname = new URL(href, window.location.href).pathname;
    } catch (_) {
        // Not parseable as a URL; the raw string is matched instead.
    }
    const match = pathname.match(/^\/(?:games\/)?([^/]+)\/mods\/\d+/);
    return match ? match[1] : null;
}

export function isSkeletonGrid(grid: Element): boolean {
    // SSR skeleton cards carry no mod links; real cards always do.
    return !grid.querySelector(SPECS.modLink.candidates[0]);
}

export function pageHeaderOffset(): number {
    const header = queryOne(document, 'pageHeader') as HTMLElement | null;
    return header?.offsetHeight || 56;
}

// Bars other extensions pin to the bottom of a list page, which the action bar
// must not cover: Nexus Batch Download (Listing Pages) 2.4.0 puts #nbd-bar at
// bottom 16px.
const FOREIGN_BOTTOM_BARS = ['#nbd-bar'];

/** Viewport top of the highest such bar near the bottom edge, or null when none shows. */
export function foreignBottomBarTop(): number | null {
    let top: number | null = null;
    for (const bar of Array.from(document.querySelectorAll<HTMLElement>(FOREIGN_BOTTOM_BARS.join(',')))) {
        const rect = bar.getBoundingClientRect();
        if (rect.height === 0 || rect.bottom < window.innerHeight - 200) continue;
        top = top === null ? rect.top : Math.min(top, rect.top);
    }
    return top;
}

export function cardUpdatedAt(card: ParentNode): number | null {
    const raw = queryOne(card, 'cardUpdated')?.getAttribute('datetime');
    if (!raw) return null;
    const ms = new Date(raw).getTime();
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
    return relativeAgoSeconds(raw);
}

const AGO_UNIT_SECONDS: Record<string, number> = {minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000};

// NexusMods Advance's appended tiles carry "3 days ago" or "just now" in the datetime attribute instead
// of a timestamp; reading it approximately keeps them under the Last Updated filter rather than hiding them.
export function relativeAgoSeconds(text: string, nowMs: number = Date.now()): number | null {
    const now = Math.floor(nowMs / 1000);
    const trimmed = text.trim().toLowerCase();
    if (trimmed === 'just now') return now;
    const match = trimmed.match(/^(\d+) (minute|hour|day|week|month|year)s? ago$/);
    return match ? now - Number(match[1]) * AGO_UNIT_SECONDS[match[2]] : null;
}

// null means the tile exposes no category element at all, which is a different
// statement from "the category is not a translation" and has to stay tellable:
// the translation filter refuses to act on the first rather than guessing.
export function cardCategoryText(card: ParentNode): string | null {
    const element = queryOne(card, 'cardCategory');
    if (!element) return null;
    return (element.textContent || '').trim();
}

export function badgeMountPoint(card: HTMLElement): HTMLElement {
    const block = queryOne(card, 'cardCategory')?.closest('div') as HTMLElement | null;
    const parent = block?.parentElement as HTMLElement | null;
    // The dedup query is card-scoped, so the mount must be provably inside the card.
    if (parent && card.contains(parent) && parent !== card) return parent;
    return card;
}

export function badgeAnchorSibling(card: HTMLElement): HTMLElement | null {
    const block = queryOne(card, 'cardCategory')?.closest('div') as HTMLElement | null;
    if (!block || !card.contains(block)) return null;
    return block;
}

export function selectionMountPoint(card: HTMLElement): HTMLElement {
    return (queryOne(card, 'cardHero') as HTMLElement | null) || card;
}

export function findDetailHeader(): HTMLElement | null {
    return queryOne(document, 'detailHeader') as HTMLElement | null;
}

export function findDetailActionsRow(): HTMLElement | null {
    return queryOne(document, 'detailActionsRow') as HTMLElement | null;
}

export function findDetailTitleTarget(): HTMLElement | null {
    return queryOne(document, 'detailTitleTarget') as HTMLElement | null;
}

export function findModSection(): HTMLElement | null {
    return queryOne(document, 'modSection') as HTMLElement | null;
}

export function findDescriptionTab(): HTMLElement | null {
    return queryOne(document, 'descriptionTab') as HTMLElement | null;
}

export function findDescriptionHeading(): HTMLElement | null {
    return queryOne(document, 'descriptionHeading') as HTMLElement | null;
}

export function findFilesTab(): HTMLElement | null {
    return queryOne(document, 'filesTab') as HTMLElement | null;
}

/** Every file's accordion header on the Files tab, current and old files alike. */
export function findFileHeaders(root: ParentNode = document): HTMLElement[] {
    return queryAll(root, 'fileHeader') as HTMLElement[];
}

export function fileHeaderId(header: HTMLElement): string | null {
    const id = header.dataset.id || (header.id || '').replace(/^file-expander-header-/, '');
    return /^\d+$/.test(id || '') ? id : null;
}

export function fileHeaderTitle(header: HTMLElement): HTMLElement | null {
    return queryOne(header, 'fileTitle') as HTMLElement | null;
}

export function findRequirementTables(): HTMLElement[] {
    return queryAll(document, 'requirementTable') as HTMLElement[];
}

export interface LayoutReport {
    readonly ok: boolean;
    readonly brokenRequired: string[];
    readonly brokenOptional: string[];
}

export function checkLayout(grid: HTMLElement | null): LayoutReport {
    const brokenRequired: string[] = [];
    const brokenOptional: string[] = [];

    if (!grid) return {ok: false, brokenRequired: ['grid'], brokenOptional};

    const cards = findCards(grid);
    if (cards.length === 0) return {ok: false, brokenRequired: ['card'], brokenOptional};

    const sample = cards[0];
    modLink(sample);
    cardUpdatedAt(sample);
    queryOne(sample, 'cardCategory');
    queryOne(sample, 'cardTitle');

    for (const key of Object.keys(SPECS) as SpecKey[]) {
        if (health.get(key) !== false) continue;
        if (SPECS[key].required) brokenRequired.push(key);
        else brokenOptional.push(key);
    }
    return {ok: brokenRequired.length === 0, brokenRequired, brokenOptional};
}
