import type { HitEvidenceSource } from '../types';

/**
 * Pure version algebra and evidence extraction. No chrome.* access on purpose:
 * these are the functions a test runner can exercise directly, and they carry
 * the verdict the user acts on.
 */

export interface ParsedVersion {
    numbers: number[];
    /**
     * The components exactly as the author spelled them, zero padding included.
     * `numbers` drops the padding, so '2.01' and '2.1' are indistinguishable
     * there; every ordering decision reads these instead.
     */
    components: string[];
    wildcard: boolean;
    open: boolean;
    prerelease: string | null;
    /** The letter the author put before the number: 'e' (early access), 'v' or ''. */
    prefix: string;
    /**
     * A hotfix letter attached to the last component with no separator, as CD
     * Projekt spells Cyberpunk 2.12a. It follows its bare build rather than
     * preceding it, which is the opposite of a pre-release suffix.
     */
    revision: string | null;
}

/**
 * `max: null` means unbounded above. A non-null `max` is a PREFIX and is
 * inclusive of everything that extends it, so `1.6` as an upper bound admits
 * `1.6.1170`. That is what kills the old synthetic `.999` ceiling.
 *
 * The `*Components` fields carry the same bounds with their zero padding intact.
 * They are optional: a spec built from numbers alone has no padding to preserve
 * and is compared exactly as before.
 */
export interface VersionRangeSpec {
    min: number[];
    max: number[] | null;
    minComponents?: string[];
    maxComponents?: string[] | null;
}

export interface VersionToken {
    text: string;
    token: string;
    source: HitEvidenceSource;
    cued: boolean;
    /** The author named the build outright: the game's name or "for" sits right before it ("Bannerlord 1.4.8"). */
    stated?: boolean;
}

export interface ExtractOptions {
    source: HitEvidenceSource;
    requireCue?: boolean;
    exclude?: Set<string>;
    cueLookBehind?: number;
    cueLookAhead?: number;
    /**
     * Accept tokens no known build confirms. This is the fail-open door and it
     * exists for version DISCOVERY only, never for a verdict: a caller using it
     * must apply its own corroboration before trusting the result.
     */
    allowUnknownBuilds?: boolean;
    /** With allowUnknownBuilds: still refuse a number whose major no known build opens with. */
    requireKnownMajor?: boolean;
    /**
     * The game's name cues (buildGameNameCues). With them, a number right after the game's name is a
     * stated build ("Bannerlord 1.4.8"), and a number right after any other proper name is that
     * product's version ("Companion Smithing 1.0.3 or later", "Harmony 2.2"), never the game's.
     */
    gameCues?: string[];
}

const RANGE_SEPARATOR = '(?:-|\\u2013|\\u2014|to|through)';
const CANDIDATE_PATTERN = '[ve]?\\d+(?:\\.\\d+){1,6}(?:[-_][a-z0-9][a-z0-9._-]*)?(?:\\.[x*]|[x*]|\\+)?';
const CANDIDATE_RE = new RegExp(`\\b${CANDIDATE_PATTERN}`, 'gi');
const RANGE_RE = new RegExp(`\\b[ve]?(\\d+(?:\\.\\d+){1,6})\\s*${RANGE_SEPARATOR}\\s*[ve]?(\\d+(?:\\.\\d+){1,6})\\b`, 'gi');
// Both ends carry at least two components, as RANGE_RE requires of the text this
// token was harvested from. A bare integer after the separator is a revision
// suffix - '1.5.97-1' is the first rebuild of 1.5.97 - and reading it as a range
// end inverted the range and made the token cover everything below 1.5.97.
const SINGLE_RANGE_RE = new RegExp(`^[ve]?(\\d+(?:\\.\\d+){1,6})\\s*${RANGE_SEPARATOR}\\s*[ve]?(\\d+(?:\\.\\d+){1,6})$`, 'i');

const CUE_RE = /(?:game\s*(?:version|build|patch|update)|runtime|for\s+(?:the\s+)?(?:game|patch|update|version)|requires?|required|compatible|compatibility|works\s+(?:with|on|for)|tested\s+(?:on|with|against)|built\s+(?:for|against)|supports?|patch\s*\d|update\s*\d|\be1\.|\bse\b|\bae\b|\bnext-?gen\b)/i;

// "For v1.0.x/v1.5.x" is how many authors state support, and CUE_RE's
// "for version" never sees it because the version word is the prefix itself.
// Up to three words may name the game between "for" and "Version".
const FOR_BUILD_RE = /\bfor\s+(?:(?:the\s+)?(?:[a-z][\w:'&-]*\s+){0,3}(?:version|build)\s*)?[ve]?$/i;
// Words that make the next number a game build even when it equals the mod's
// own release number: a mod at 1.5.4 "adapted for the v1.5.4 game version".
// "game version" alone stays out: a mod's own "Version 1.6.640" reads the same.
const STATED_BUILD_BEFORE_RE = /(?:\bfor|compatible\s+with|supports?|tested\s+(?:on|with))\s+(?:(?:the|game|version|build|patch)\s+)*$/i;
// Only these may sit between two versions for the second to share the first's
// cue, so a list keeps its cue past the look-behind window.
const LIST_JOIN_RE = /^[\s,/&;]*(?:(?:and|or)[\s,/&;]*)?$/i;
const OPEN_RANGE_RE = /^(?:\+|\s*(?:and newer|or newer|or higher|or later|and later|and above|or above|or greater|and greater|and up|onwards?))/;

// The same range stated ahead of its number: "Works with every version past v1.0.0".
const OPEN_RANGE_BEFORE_RE = /\b(?:every|any|all)\s+(?:game\s+)?(?:versions?|builds?)\s+(?:past|since|after|above|from|(?:newer|later|higher|greater)\s+than)\s+$/i;
/** A negation anywhere ahead of that phrase, or a sentence about saves or updating: no statement that later builds work. */
const OPEN_RANGE_DENIED_RE = /\b(?:not|no|never|cannot|incompatible|unsupported|broken|breaks?|crash\w*|untested|sav\w+|updat\w+|upgrad\w+)\b|n't\b/i;
/** Another number the sentence opens the same way ("and past v1.2.7"): the one second version that is no upper end. */
const ALSO_OPENED_RE = /(?:\b(?:and|or)|[,&])\s+(?:past|since|after|above|from|(?:newer|later|higher|greater)\s+than)\s+[ve]?\d+(?:\.\d+)+/gi;

/**
 * True when the words ahead of the number state every later build too. after is the rest of its sentence: a second
 * version there is read as an upper end or an exception however it is worded ("to 1.2.12", "~ 1.2.12", "but not 1.3.0"),
 * which leaves the number exact. So does an exception with no number ("but breaks with War Sails").
 */
function openedBefore(before: string, after: string): boolean {
    const rest = plainBefore(after).replace(ALSO_OPENED_RE, ' ');
    return OPEN_RANGE_BEFORE_RE.test(before) && !OPEN_RANGE_DENIED_RE.test(before)
        && !/\b(?:not|except|excluding|broken|breaks?|crash\w*|fail\w*|unsupported|incompatible|considered)\b|n['\u2019]t\b/i.test(rest)
        && !/\d\.(?:\d|x)/i.test(rest) && !/^\s*of\s+(?:this|the|my)\s+mod\b/i.test(rest);
}

const DEFAULT_CUE_LOOK_BEHIND = 60;
// Folded characters allowed between the game's name and the number: "Bannerlord version 1.4.8".
const GAME_NAME_GAP = 8;
// Capitalized words that introduce a build rather than name another product.
const BUILD_WORDS = new Set(['all', 'every', 'any', 'version', 'ver', 'build', 'patch', 'update', 'updated', 'hotfix', 'release', 'game', 'beta', 'stable', 'live', 'main', 'branch',
    'for', 'to', 'with', 'on', 'and', 'or', 'requires', 'required', 'require', 'supports', 'support', 'supported', 'compatible', 'compatibility', 'tested', 'built',
    'works', 'working', 'from', 'since', 'up', 'until', 'at', 'in', 'the', 'se', 'ae', 'vr', 'le', 'ce', 'ee', 'gog', 'next', 'gen', 'nextgen', 'early', 'access', 'anniversary', 'og', 'ng', 'remastered', 'definitive', 'goty', 'classic', 'legacy', 'enhanced', 'steam', 'epic', 'xbox', 'gamepass', 'v', 'e']);

const VERSION_WORDS = new Set(['version', 'ver', 'build', 'release', 'v']);

/** The text before a number with BBCode tags dropped, so "[b]Harmony[/b] 2.2" reads as "Harmony 2.2". */
function plainBefore(text: string): string {
    return text.replace(/\[\/?[a-z*]+(?:=[^\]]*)?\]/gi, ' ');
}

/** True when the word right before the number is a proper name other than the game's: that product's version. */
/** True when the words right after a number name the game it belongs to: "1.4.8 version of Bannerlord", "1.4.8 of the game". */
function gameNamedAfter(rawAfter: string, gameCues: string[]): boolean {
    const after = plainBefore(rawAfter).toLowerCase();
    const lead = /^\s*(?:(?:version|ver|build|patch|release|update)\s+)?(?:of|for|in)\s+(?:the\s+)?(?:game\b|([a-z0-9][a-z0-9 ]*))/.exec(after);
    if (!lead) return false;
    if (!lead[1]) return true;
    // Whole words only: "Bannerlords" or a cue cut mid-word is not the game.
    const words = lead[1].trim().split(/\s+/);
    const cues = new Set(gameCues.map(foldName).filter(cue => cue.length >= MIN_CUE_LENGTH));
    return words.some((_, n) => cues.has(foldName(words.slice(0, n + 1).join(' '))));
}

/** "1.5.7 version of": the number is called a version of what follows, not just written next to it. */
function versionWordAfter(rawAfter: string): boolean {
    return /^\s*(?:version|ver|build|patch|release|update)\s+(?:of|for)\b/i.test(plainBefore(rawAfter));
}

/** Negation or a future cue just before the number ("not for 1.5.7", "will update to 1.5.7"). "broken" counts only as "broken on". */
const DENIED_BEFORE_RE = /\b(?:not|no longer|never|doesn'?t|isn'?t|aren'?t|won'?t|can'?t|cannot|incompatible|unsupported|broken\s+(?:on|in|with|for)|will (?:be )?(?:updat|port|add|support|releas)\w*|going to|plan(?:ning)? to|wait(?:ing)? for|working on)\b|n't\b/i;
/** Versions or ranges joined to the number by and/or/comma: "1.4.8 and 1.5.0 are not supported", "1.4.8 and below are ...". */
const JOINED_VERSIONS_RE = /^(?:\s*(?:,|and|or|&)?\s*(?:v?\d+(?:\.\d+)+|below|above|earlier|older|newer|later|lower|higher|up)\b)+/i;
/** Where the after side's clause ends: a new clause, a dash, a sentence stop. */
const AFTER_STOP_RE = /,| [-–—] |;| but | and | while |\.\s|\.$/i;
/** A negation about working or support, a few words apart ("does not work", "is not yet supported"). */
const DENIED_AFTER_NEG_RE = /\b(?:not|n't|no longer|never|cannot)\s+(?:\w+\s+){0,2}?(?:work\w*|support\w*|compatible|function\w*|broken|load\w*|start\w*|launch\w*|run\w*|boot\w*|use\b)\b/i;
/** A cue that is a denial by itself. */
/** A cue that is a denial by itself, only where it opens the words after the number ("1.5.7 is currently broken", not "1.5.7 fixes broken menus"). */
const DENIED_AFTER_WORD_RE = /^\(?\s*(?:(?:is|are|still|currently|now|seems|appears|will|would|always)\s+)*(?:broken|breaks|unsupported|incompatible|pending|untested|unplayable|crash(?:es|ing)?|fail\w*)\b/i;
const DENIED_WORDS_AFTER = 8;
const CLAUSE_CUT_RE = /[,(]| [-–—] | but | and | while /i;
const DENIED_WORDS_BEFORE = 4;

/** The clause around text[start, end) governs the number: true when a negation or future cue applies to it. */
function deniedAround(before: string, after: string): boolean {
    // "not compatible with every version above 1.3.0": the phrase must not push the negation out of the window.
    const clauseBefore = plainBefore(before).replace(OPEN_RANGE_BEFORE_RE, ' ').split(CLAUSE_CUT_RE).pop() || '';
    const words = clauseBefore.trim().split(/\s+/).slice(-DENIED_WORDS_BEFORE).join(' ');
    if (DENIED_BEFORE_RE.test(words)) return true;
    let rest = plainBefore(after).replace(JOINED_VERSIONS_RE, ' ');
    const nextVersion = /\bv?\d+(?:\.\d+)+/.exec(rest);
    if (nextVersion) rest = rest.slice(0, nextVersion.index);
    const stop = AFTER_STOP_RE.exec(rest.replace(/\(/g, ' ('));
    // A "(" opens an aside about this number ("(not supported)"), so only the other stops end the clause.
    const clauseAfter = (stop ? rest.slice(0, stop.index) : rest).trim().split(/\s+/).slice(0, DENIED_WORDS_AFTER).join(' ');
    return DENIED_AFTER_NEG_RE.test(clauseAfter) || DENIED_AFTER_WORD_RE.test(clauseAfter);
}

const SENTENCE_SCAN = 300;

/** The sentence holding text[start, end): what comes before and after it, and whether it is a question. */
function sentenceAround(text: string, start: number, end: number): {before: string; after: string; question: boolean} {
    const from = Math.max(0, start - SENTENCE_SCAN);
    let cut = from;
    for (let i = start - 1; i >= from; i--) {
        const ch = text[i];
        // A dot inside a number ("1.5.7") is not a sentence end.
        if (ch === '!' || ch === '?' || ch === '\n' || ch === ';' || (ch === '.' && !/\d/.test(text[i + 1] || ''))) { cut = i + 1; break; }
    }
    const before = text.slice(cut, start);
    const rest = text.slice(end, end + SENTENCE_SCAN);
    const stop = /[!?\n;]|\.(?!\d)/.exec(rest);
    return {before, after: stop ? rest.slice(0, stop.index) : rest, question: !!stop && stop[0] === '?'};
}

function namesOtherProduct(rawBefore: string): boolean {
    if (/\[\/url\]\s*$/i.test(rawBefore)) return true;
    // "every Harmony version past 1.2.0" is Harmony's version, as "Harmony version 1.2.0" is.
    const plain = plainBefore(rawBefore).replace(/\b(version|build)s?\s+(?:past|since|after|above|from|(?:newer|later|higher|greater)\s+than)\s+$/i, '$1 ')
        .replace(/\bminimum\s+/gi, '');
    const word = /([A-Za-z][A-Za-z0-9'&-]*)[\s,]+$/.exec(plain);
    if (!word) return false;
    const lower = word[1].toLowerCase();
    // "Harmony version 1.2.2", "MCM, version 1.0.3": a version word after a name is still that name's version.
    if (VERSION_WORDS.has(lower)) {
        const owner = /([A-Za-z][A-Za-z0-9'&-]*)[\s,]+(?:library\s+|module\s+|mod\s+)?$/.exec(plain.slice(0, word.index));
        return !!owner && /^[A-Z]/.test(owner[1]) && !BUILD_WORDS.has(owner[1].toLowerCase());
    }
    return /^[A-Z]/.test(word[1]) && !BUILD_WORDS.has(lower);
}
const DEFAULT_CUE_LOOK_AHEAD = 40;

export function parseVersion(raw: string | null | undefined): ParsedVersion | null {
    if (!raw) return null;
    let text = String(raw).trim().toLowerCase();
    if (!text) return null;

    let open = false;
    if (text.endsWith('+')) {
        open = true;
        text = text.slice(0, -1).trim();
    }

    const prefixMatch = text.match(/^[ve](?=\d)/);
    const prefix = prefixMatch ? prefixMatch[0] : '';
    text = text.slice(prefix.length);

    let wildcard = false;
    const wildcardMatch = text.match(/\.?[x*]$/);
    if (wildcardMatch) {
        wildcard = true;
        text = text.slice(0, text.length - wildcardMatch[0].length);
    }

    // A build or pre-release suffix starts at the first separator and is never
    // numeric payload: '2.0.1-rc2' is 2.0.1, not 2.0.12.
    let prerelease: string | null = null;
    const separatorIndex = text.search(/[-_]/);
    if (separatorIndex >= 0) {
        prerelease = text.slice(separatorIndex + 1) || null;
        text = text.slice(0, separatorIndex);
    }

    if (text.endsWith('.')) text = text.slice(0, -1);

    let revision: string | null = null;
    const revisionMatch = text.match(/^(\d+(?:\.\d+)*?)([a-z])$/);
    if (revisionMatch) {
        text = revisionMatch[1];
        revision = revisionMatch[2];
    }

    if (!/^\d+(?:\.\d+)*$/.test(text)) return null;

    const components = text.split('.');
    const numbers = components.map(part => parseInt(part, 10));
    if (numbers.some(n => !Number.isFinite(n))) return null;

    return { numbers, components, wildcard, open, prerelease, revision, prefix };
}

export function formatVersionToken(parsed: ParsedVersion): string {
    // Only early access keeps its letter: a token is a release build unless it says otherwise.
    let out = (parsed.prefix === 'e' ? 'e' : '') + parsed.components.join('.');
    if (parsed.revision) out += parsed.revision;
    if (parsed.wildcard) out += '.x';
    if (parsed.open) out += '+';
    return out;
}

const PADDED_COMPONENT_RE = /^0\d/;

/**
 * Order two components of a version, the padding treated as meaning.
 *
 * Cyberpunk 2077 shipped 2.0, then 2.01, then 2.02, then 2.1. The padding is
 * what separates 2.01 from 2.1, so a padded component is a fixed-width
 * subdivision of the position it sits in, not an integer: read as decimal
 * fractions, .01 < .02 < .1 and the shipped order holds. Two unpadded
 * components stay integers, because 1.6.1170 really is a later Skyrim build
 * than 1.6.640 and .1170 < .640 would invert it. Only the mixed and padded
 * cases change, and the result is a total order: '0' below every padded
 * component, every padded component below every unpadded non-zero one.
 */
function compareComponent(a: string, b: string): number {
    if (!PADDED_COMPONENT_RE.test(a) && !PADDED_COMPONENT_RE.test(b)) {
        const left = parseInt(a, 10);
        const right = parseInt(b, 10);
        if (left > right) return 1;
        if (left < right) return -1;
        return 0;
    }

    const width = Math.max(a.length, b.length);
    const left = a.padEnd(width, '0');
    const right = b.padEnd(width, '0');
    if (left > right) return 1;
    if (left < right) return -1;
    return 0;
}

function compareComponentArrays(a: string[], b: string[]): number {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const result = compareComponent(a[i] ?? '0', b[i] ?? '0');
        if (result !== 0) return result;
    }
    return 0;
}

function minComponentsOf(range: VersionRangeSpec): string[] {
    return range.minComponents ?? range.min.map(n => String(n));
}

function maxComponentsOf(range: VersionRangeSpec): string[] | null {
    if (range.max === null) return null;
    return range.maxComponents ?? range.max.map(n => String(n));
}

export function compareNumberArrays(a: number[], b: number[]): number {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const left = a[i] ?? 0;
        const right = b[i] ?? 0;
        if (left > right) return 1;
        if (left < right) return -1;
    }
    return 0;
}

export function compareVersions(v1: string, v2: string): number {
    const a = parseVersion(v1);
    const b = parseVersion(v2);
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;

    // Early access came before the first release, whatever its numbers say:
    // e1.9.0 is older than v1.0.0.
    if (a.prefix === 'e' && b.prefix !== 'e') return -1;
    if (a.prefix !== 'e' && b.prefix === 'e') return 1;

    const numeric = compareComponentArrays(a.components, b.components);
    if (numeric !== 0) return numeric;

    // A hotfix letter follows its bare build: 2.12a is newer than 2.12.
    if (a.revision && !b.revision) return 1;
    if (!a.revision && b.revision) return -1;
    if (a.revision && b.revision && a.revision !== b.revision) {
        return a.revision > b.revision ? 1 : -1;
    }

    // A release outranks a pre-release of the same build: 1.5.97 > 1.5.97-beta.
    if (!a.prerelease && b.prerelease) return 1;
    if (a.prerelease && !b.prerelease) return -1;
    if (a.prerelease && b.prerelease) {
        if (a.prerelease > b.prerelease) return 1;
        if (a.prerelease < b.prerelease) return -1;
    }
    return 0;
}

export function versionRangeFromToken(token: string | null | undefined): VersionRangeSpec | null {
    if (!token) return null;
    const text = String(token).trim().toLowerCase();
    if (!text) return null;

    const rangeMatch = SINGLE_RANGE_RE.exec(text);
    if (rangeMatch) {
        const low = parseVersion(rangeMatch[1]);
        const high = parseVersion(rangeMatch[2]);
        if (!low || !high) return null;
        return {
            min: low.numbers,
            max: high.numbers,
            minComponents: low.components,
            maxComponents: high.components
        };
    }

    const parsed = parseVersion(text);
    if (!parsed) return null;
    if (parsed.open) {
        return { min: parsed.numbers, max: null, minComponents: parsed.components, maxComponents: null };
    }
    return {
        min: parsed.numbers,
        max: parsed.numbers,
        minComponents: parsed.components,
        maxComponents: parsed.components
    };
}

function comparePrefix(prefix: string[], full: string[]): number {
    return compareComponentArrays(prefix, full.slice(0, prefix.length));
}

export function rangesOverlap(a: VersionRangeSpec, b: VersionRangeSpec): boolean {
    const aMin = minComponentsOf(a);
    const bMin = minComponentsOf(b);
    const aMax = maxComponentsOf(a);
    const bMax = maxComponentsOf(b);

    // An end below its own start is not a range. Overlap is the permissive
    // answer, so answering it for an inverted range turns a typo or a misread
    // token into a green badge rather than a refusal.
    if (aMax !== null && comparePrefix(aMax, aMin) < 0) return false;
    if (bMax !== null && comparePrefix(bMax, bMin) < 0) return false;

    const aStartsBelowBTop = bMax === null || comparePrefix(bMax, aMin) >= 0;
    const bStartsBelowATop = aMax === null || comparePrefix(aMax, bMin) >= 0;
    return aStartsBelowBTop && bStartsBelowATop;
}

export function isCompatible(modVersion: string, userMin: string, userMax: string): boolean {
    const modRange = versionRangeFromToken(modVersion);
    if (!modRange) return false;
    // Early-access text never stands for a release build, nor the reverse.
    if (isEarlyAccessToken(modVersion) !== isEarlyAccessToken(userMin)) return false;

    const lower = versionRangeFromToken(userMin);
    const upper = versionRangeFromToken(userMax || userMin);
    if (!lower || !upper) return false;

    return rangesOverlap(modRange, {
        min: lower.min,
        max: upper.max,
        minComponents: lower.minComponents,
        maxComponents: upper.maxComponents
    });
}

/**
 * Fail CLOSED. An empty allow-list means NMA has no version data for this game,
 * which is not the same as every number being a game version.
 */
export function isKnownGameVersion(token: string, allowedVersions: string[]): boolean {
    return knownLinesOf(token, allowedVersions).size > 0;
}

function isEarlyAccessToken(token: string | null | undefined): boolean {
    return /^\s*e\d/i.test(String(token || ''));
}

/**
 * The line ('e' early access, 'v' release) of every allowed build. An entry
 * carries its own prefix; an unprefixed one takes the line whose prefixed
 * entries span it, when exactly one does, since a harvest can record an
 * early-access build without its letter.
 */
function allowedLines(allowedVersions: string[]): Array<{known: ParsedVersion; line: string}> {
    const parsed = allowedVersions.map(candidate => parseVersion(candidate)).filter((known): known is ParsedVersion => !!known);
    const span = (line: string) => {
        const members = parsed.filter(known => known.prefix === line);
        if (members.length === 0) return null;
        const sorted = members.map(known => known.components).sort(compareComponentArrays);
        return {low: sorted[0], high: sorted[sorted.length - 1]};
    };
    const spans = {e: span('e'), v: span('v')};
    const within = (components: string[], range: {low: string[]; high: string[]} | null) =>
        !!range && compareComponentArrays(components, range.low) >= 0 && compareComponentArrays(components, range.high) <= 0;
    return parsed.map(known => {
        if (known.prefix) return {known, line: known.prefix};
        const inE = within(known.components, spans.e);
        const inV = within(known.components, spans.v);
        return {known, line: inE && !inV ? 'e' : inV && !inE ? 'v' : ''};
    });
}

/**
 * The lines of the allowed builds a token names. A prefixed token names only
 * builds of its own line or of no known line; an unprefixed one names either.
 */
function knownLinesOf(token: string, allowedVersions: string[]): Set<string> {
    const lines = new Set<string>();
    if (!allowedVersions || allowedVersions.length === 0) return lines;

    const parsed = parseVersion(token);
    if (!parsed) return lines;
    if (parsed.numbers.length < 2) return lines;

    for (const {known, line} of allowedLines(allowedVersions)) {
        if (parsed.prefix && line && parsed.prefix !== line) continue;
        if (matchesKnown(parsed, known)) lines.add(line);
    }
    return lines;
}

/** 'e' when a token names early-access builds and nothing else, '' otherwise. */
function lineOfToken(token: string, allowedVersions: string[]): string {
    const parsed = parseVersion(token);
    if (parsed?.prefix === 'e') return 'e';
    if (parsed?.prefix === 'v') return '';
    const lines = knownLinesOf(token, allowedVersions);
    return lines.size === 1 && lines.has('e') ? 'e' : '';
}

function matchesKnown(parsed: ParsedVersion, known: ParsedVersion): boolean {
    if (parsed.components.length > known.components.length) {
        // A four-part "1.7.104.0" names the three-part build 1.7.104. A two-part
        // entry such as "1.6" is a line, not a build, so "1.6.0" stays unmatched.
        return known.components.length >= 3
            && parsed.components.slice(known.components.length).every(component => component === '0')
            && compareComponentArrays(parsed.components.slice(0, known.components.length), known.components) === 0;
    }
    return compareComponentArrays(parsed.components, known.components.slice(0, parsed.components.length)) === 0;
}

function hasCue(text: string, start: number, end: number, lookBehind: number, lookAhead: number): boolean {
    const before = text.slice(Math.max(0, start - lookBehind), start);
    const after = text.slice(end, end + lookAhead);
    return CUE_RE.test(before) || CUE_RE.test(after);
}

/**
 * Harvest game-version candidates from one blob of text. Every candidate must
 * carry at least two numeric components and match a known build, so bare
 * integers, prose ranges ("1 to 5 minutes") and dates cannot become verdicts.
 */
export function extractVersionTokens(text: string | null | undefined, allowedVersions: string[], options: ExtractOptions): VersionToken[] {
    if (!text) return [];

    const sanitized = String(text).replace(/<[^>]+>/g, ' ');
    const requireCue = options.requireCue === true;
    const allowUnknownBuilds = options.allowUnknownBuilds === true;
    const exclude = options.exclude;
    const lookBehind = options.cueLookBehind ?? DEFAULT_CUE_LOOK_BEHIND;
    const lookAhead = options.cueLookAhead ?? DEFAULT_CUE_LOOK_AHEAD;

    const byToken = new Map<string, VersionToken>();

    // The cores are the mod's own release numbers as ownVersionExclusions() in
    // background.ts spells them, which is parseVersion().numbers joined, so they
    // stay spelled that way here. A hit is the mod talking about itself only when
    // EVERY number in it is one of them: a range with one foreign endpoint still
    // says something about the game.
    const accept = (raw: string, normalized: string, numericCores: string[], cued: boolean, stated = false): void => {
        if (!stated && exclude && numericCores.length > 0 && numericCores.every(core => exclude.has(core))) return;
        const existing = byToken.get(normalized);
        if (existing && stated) existing.stated = true;
        if (existing && (existing.cued || !cued)) return;
        byToken.set(normalized, { text: raw.trim(), token: normalized, source: options.source, cued, ...(stated || existing?.stated ? {stated: true} : {}) });
    };

    RANGE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = RANGE_RE.exec(sanitized)) !== null) {
        const low = parseVersion(match[1]);
        const high = parseVersion(match[2]);
        if (!low || !high) continue;
        const lowText = (/^[ve]/i.test(match[0]) ? match[0][0] : '') + match[1];
        const highStart = match[0].lastIndexOf(match[2]);
        const highText = (/[ve]/i.test(match[0][highStart - 1] || '') ? match[0][highStart - 1] : '') + match[2];
        if (!allowUnknownBuilds && (!isKnownGameVersion(lowText, allowedVersions) || !isKnownGameVersion(highText, allowedVersions))) continue;
        const cued = hasCue(sanitized, match.index, match.index + match[0].length, lookBehind, lookAhead);
        if (requireCue && !cued) continue;
        const early = lineOfToken(lowText, allowedVersions) === 'e' ? 'e' : '';
        accept(
            match[0],
            `${early}${low.components.join('.')}-${early}${high.components.join('.')}`,
            [low.numbers.join('.'), high.numbers.join('.')],
            cued
        );
    }

    let previousEnd = -1;
    let previousCued = false;
    CANDIDATE_RE.lastIndex = 0;
    while ((match = CANDIDATE_RE.exec(sanitized)) !== null) {
        const raw = match[0];
        const parsed = parseVersion(raw);
        if (!parsed) continue;
        const end = match.index + raw.length;
        const before = sanitized.slice(Math.max(0, match.index - 40), match.index);
        // "played on the 1.4.8 version of Bannerlord": the game named right after the number owns it too.
        const afterText = sanitized.slice(end, end + 60);
        // "Harmony 1.2.2 for Bannerlord" is Harmony's version; "1.2.2 version of Bannerlord" is the game's.
        const namedAfter = !!options.gameCues && gameNamedAfter(afterText, options.gameCues)
            && (versionWordAfter(afterText) || !namesOtherProduct(sanitized.slice(Math.max(0, match.index - 80), match.index)));
        const sentence = sentenceAround(sanitized, match.index, end);
        const denied = deniedAround(sentence.before, sentence.after);
        const gameNamed = namedAfter || !!options.gameCues && options.gameCues.length > 0
            && windowCarriesCue(plainBefore(sanitized.slice(Math.max(0, match.index - lookBehind), match.index + (/^[ve]/i.test(raw) ? 1 : 0))), options.gameCues.map(foldName).filter(cue => cue.length >= MIN_CUE_LENGTH), GAME_NAME_GAP);
        // "Fallout 4 Anniversary Edition 1.11.137": the game's name earlier in the same clause owns the number.
        const clause = plainBefore(sanitized.slice(Math.max(0, match.index - 40), match.index)).split(/[.;,()\n]|\band\b/i).pop() || '';
        const gameInClause = !!options.gameCues && windowCarriesCue(clause, options.gameCues.map(foldName).filter(cue => cue.length >= MIN_CUE_LENGTH), 40);
        const otherProduct = !gameNamed && !gameInClause && !!options.gameCues && namesOtherProduct(sanitized.slice(Math.max(0, match.index - 80), match.index));
        const ownCue = gameNamed || hasCue(sanitized, match.index, end, lookBehind, lookAhead)
            || FOR_BUILD_RE.test(sanitized.slice(Math.max(0, match.index - 30), match.index + (/^[ve]/i.test(raw) ? 1 : 0)));
        const inherited = previousCued && previousEnd >= 0 && LIST_JOIN_RE.test(sanitized.slice(previousEnd, match.index));
        const cued = ownCue || inherited;
        previousEnd = end;
        previousCued = cued;

        if (!allowUnknownBuilds && !isKnownGameVersion(raw, allowedVersions)) continue;
        if (allowUnknownBuilds && options.requireKnownMajor && !sharesKnownMajor(parsed.numbers, allowedVersions) && !isKnownGameVersion(raw, allowedVersions)) continue;
        if (requireCue && !cued) continue;
        if (otherProduct) continue;
        // A build the author says it does not, or does not yet, run on is no evidence that it runs there.
        if (denied && options.gameCues) continue;

        // "1.6.640 or later" is an open range the author stated in prose. A "+"
        // only counts attached: "v1.3.X + War Sails DLC" adds a DLC, not builds.
        const following = sanitized.slice(end, end + 24).toLowerCase();
        const open = parsed.open || OPEN_RANGE_RE.test(following)
            || openedBefore(sentence.before, /-/.test(raw) ? raw : sentence.after);

        const prefix = allowUnknownBuilds ? (parsed.prefix === 'e' ? 'e' : '') : lineOfToken(raw, allowedVersions);
        // A question ("does it work on 1.5.7?") names a build without stating it.
        const stated = !sentence.question && (gameNamed || STATED_BUILD_BEFORE_RE.test(before));
        accept(raw, formatVersionToken({ ...parsed, open, prefix }), [parsed.numbers.join('.')], cued, stated);
    }

    return Array.from(byToken.values());
}

export function ownVersionExclusions(...values: Array<string | null | undefined>): Set<string> {
    const set = new Set<string>();
    for (const value of values) {
        const parsed = parseVersion(value);
        if (parsed) {
            set.add(parsed.numbers.join('.'));
            continue;
        }
        // "3.4.1SE" is still release 3.4.1: a tag run on the number does not make it another number.
        const leading = String(value ?? '').trim().toLowerCase().match(/^[ve]?(\d+(?:\.\d+)*)(?=[a-z]{2,}|[-_ ])/);
        const tagged = leading ? parseVersion(leading[1]) : null;
        if (tagged) set.add(tagged.numbers.join('.'));
    }
    return set;
}

/**
 * True when a number could be a build of this game's line at all: it opens with a major number that
 * some known build opens with. "ENB 0.502" and "Frostfall 3.4.1" share no major with Skyrim's 1.x and
 * 2.x builds, so a file name that merely sits beside the game's name cannot make them one.
 */
export function sharesKnownMajor(numbers: number[], allowedVersions: string[]): boolean {
    if (allowedVersions.length === 0) return true;
    return allowedVersions.some(candidate => parseVersion(candidate)?.numbers[0] === numbers[0]);
}

/** The count of numbers most known builds carry (the larger on a tie); a build is named in full only at that length. */
export function typicalBuildLength(allowedVersions: string[]): number {
    const tally = new Map<number, number>();
    for (const candidate of allowedVersions) {
        const length = parseVersion(candidate)?.numbers.length;
        if (length) tally.set(length, (tally.get(length) || 0) + 1);
    }
    let best = 0, bestCount = 0;
    for (const [length, count] of tally) {
        if (count > bestCount || (count === bestCount && length > best)) { best = length; bestCount = count; }
    }
    return best;
}

/**
 * True only when the token names every component of a known build, trailing
 * zeros aside. The allow-list accepts component-wise PREFIXES, so "2.0" passes
 * against build 2.02 - and "2.0" is one of the most common mod release numbers.
 */
export function namesFullBuild(token: string, allowedVersions: string[]): boolean {
    const parsed = parseVersion(token);
    if (!parsed) return false;
    // A two-number "2.0" is a release number far more often than a build of a game whose builds carry three.
    if (parsed.numbers.length < typicalBuildLength(allowedVersions)) return false;
    return allowedVersions.some(candidate => {
        const known = parseVersion(candidate);
        if (!known || parsed.numbers.length < known.numbers.length) return false;
        if (parsed.numbers.length > known.numbers.length && known.numbers.length < 3) return false;
        return compareNumberArrays(parsed.numbers.slice(0, known.numbers.length), known.numbers) === 0
            && parsed.numbers.slice(known.numbers.length).every(n => n === 0);
    });
}

/**
 * How firmly one piece of evidence settles a verdict. A file's version field naming a whole build is
 * exact. So is a file NAME that cues a whole build outright ("for 1.6.1170"): the author saying which
 * build the file was made for is as direct as the version field, and leaving it "likely" kept
 * Compatible from ever appearing for mods that say plainly what they were built for. An open range
 * ("1.7.99+"), a wildcard line ("1.4.x") and every prose mention stay inferred.
 */
export function evidenceConfidence(source: string, token: string, cued: boolean, allowedVersions: string[], stated = false): 'EXACT' | 'INFERRED' | 'NONE' {
    if (source === 'FILE_VERSION') return 'EXACT';
    // "For Bannerlord 1.5.7" or "the 1.4.8 version of Bannerlord": the author names the whole build outright, wherever it is written.
    if (stated && source !== 'CHANGELOG' && !token.endsWith('+') && !/[x*]$/i.test(token) && !token.includes('-') && namesFullBuild(token, allowedVersions)) return 'EXACT';
    if (source === 'FILE_NAME' && cued && !token.endsWith('+') && !/[x*]$/i.test(token) && namesFullBuild(token, allowedVersions)) return 'EXACT';
    return source === 'NONE' ? 'NONE' : 'INFERRED';
}

export interface FileText {
    version?: string | null;
    name?: string | null;
    description?: string | null;
}

/**
 * Every game-version token one mod file carries. Its version field counts only
 * when it names a whole build, since a partial one ("1.4" against build 1.4.2)
 * is the mod's own number far more often than a game build, and only when the
 * file states no other build it was made for: a file versioned 1.5.4 and named
 * "... 1.5.4 for <game> Version 1.5.9" is the mod's 1.5.4 for game 1.5.9.
 */
export function fileEvidence(file: FileText, allowedVersions: string[], modVersion: string | null | undefined, gameCues?: string[]): VersionToken[] {
    // Deliberately the mod's exclusions and not the file's for the version
    // field: authors do publish a file whose version IS the build it targets.
    const exclude = ownVersionExclusions(modVersion);
    const fileExclude = ownVersionExclusions(modVersion, file.version);
    const named = extractVersionTokens(file.name, allowedVersions, {source: 'FILE_NAME', exclude: fileExclude});
    // A build the file name states outright ("for Skyrim AE 1.7.99") counts even when no other source has
    // seen that build, since it is the author saying which build the file was made for. Only for a game with
    // one line of builds: where builds carry a line letter (Bannerlord's e and v), an unseen build cannot be
    // placed on a line, and "for Bannerlord Version 1.5.9" names an early-access build.
    if (!allowedVersions.some(build => /^[a-z]/i.test(build))) {
        const namedKnown = new Set(named.map(token => token.token));
        named.push(...extractVersionTokens(file.name, allowedVersions, {source: 'FILE_NAME', exclude: fileExclude, allowUnknownBuilds: true, requireKnownMajor: true})
            .filter(token => token.cued && !namedKnown.has(token.token)));
    }
    const described = extractVersionTokens(file.description, allowedVersions, {source: 'DESCRIPTION', requireCue: true, exclude: fileExclude, gameCues});
    const stated = [...named, ...described].filter(token => token.cued);
    const versioned = extractVersionTokens(file.version, allowedVersions, {source: 'FILE_VERSION', exclude})
        .filter(token => namesFullBuild(token.token, allowedVersions))
        .filter(token => stated.length === 0 || stated.some(other => isCompatible(other.token, token.token, token.token)))
        // A mod numbered on its own line (Living Wanderers 2.1.15) left older files versioned 1.0.0 and 1.5.0:
        // those are its own releases, so with nothing else stating it, the version field is not a game build.
        .filter(token => stated.length > 0 || !earlierOwnRelease(token.token, modVersion, allowedVersions));
    return [...versioned, ...named, ...described];
}

/**
 * True when a file's version reads as an earlier release of the mod itself: the mod numbers its releases
 * on its own line (its current number is no game build), and this one is lower and written the same way.
 */
function earlierOwnRelease(token: string, modVersion: string | null | undefined, allowedVersions: string[]): boolean {
    const mod = parseVersion(modVersion);
    const file = parseVersion(token);
    if (!mod || !file || namesFullBuild(String(modVersion), allowedVersions)) return false;
    return mod.numbers.length === file.numbers.length && compareVersions(token, String(modVersion)) < 0;
}

/**
 * The ids of the files whose own text or version names a build inside the
 * user's range. A file that names no build is left out rather than guessed at,
 * so the caller can tell "this file fits" from "nothing says".
 */
export function filesFittingRange(
    files: Array<FileText & { file_id?: number | null }>,
    allowedVersions: string[],
    modVersion: string | null | undefined,
    userMin: string,
    userMax: string
): number[] {
    const fitting: number[] = [];
    for (const file of files || []) {
        if (typeof file?.file_id !== 'number') continue;
        const tokens = fileEvidence(file, allowedVersions, modVersion);
        if (tokens.some(token => isCompatible(token.token, userMin, userMax))) fitting.push(file.file_id);
    }
    return fitting;
}

// ── Harvest algebra ──────────────────────────────────────────────────
//
// Everything below is derivation, not authorship. Each function takes text that
// arrived from a public endpoint and decides what, if anything, it says about a
// game build. Nothing here names a game, and nothing here has a table of games
// in it, so every installation reaches the same answer from the same inputs.

/**
 * Where one observation of a build came from. STEAM_NEWS is the body of an
 * article rather than its title and corroborates nothing on its own, which is
 * why it is the only origin excluded from `isCorroboratedOrigin`.
 */
export type VersionOrigin =
    | 'STEAM_BRANCH'
    | 'STEAM_ANNOUNCEMENT'
    | 'STEAM_NEWS'
    | 'COLLECTION'
    | 'MOD_TEXT';

export interface VersionObservation {
    label: string;
    core: string;
    prefix: string;
    /** Seconds, matching Steam's own branch and news timestamps. 0 when unknown. */
    time: number;
    origin: VersionOrigin;
    /** How many independent things said this, for sources that can count. */
    corroboration: number;
}

export interface DerivedVersionEntry {
    label: string;
    core: string;
    key: string;
    prefix: string;
    time: number;
    origin: VersionOrigin;
    sources: VersionOrigin[];
    corroboration: number;
}

const ORIGIN_TRUST: Record<VersionOrigin, number> = {
    STEAM_BRANCH: 3,
    STEAM_ANNOUNCEMENT: 3,
    COLLECTION: 2,
    MOD_TEXT: 2,
    STEAM_NEWS: 0
};

/** A build the extension may judge a mod against, as opposed to merely offer. */
export function isCorroboratedOrigin(origin: VersionOrigin): boolean {
    return (ORIGIN_TRUST[origin] ?? 0) > 0;
}

const OBSERVATION_RE = /^([a-z])?(\d+(?:\.\d+){1,4})$/i;
const MAX_COMPONENT_DIGITS = 8;

/**
 * The structural gate every harvested string passes through, driven by the
 * values these endpoints really carry.
 *
 * Rejected: '' and anything with no dot; '0.0.1.3' and its family, because a
 * build whose major and minor are both zero names no release in any scheme seen
 * and is a revision counter typed into a version field; '1.4.15.0-VR' and
 * '1.2.72.0-VR', because a suffix bound into the token with a hyphen names a
 * platform variant, not the build the game ships under; anything past five
 * components or eight digits in a component, which is an id rather than a build.
 *
 * Normalized: '1.3.3389 rev40' keeps '1.3.3389', because whitespace separates a
 * version from its annotation. A second version-shaped word rejects the whole
 * value instead: that field holds a range or a list and cannot be read as one
 * build without guessing which end is meant.
 */
export function readVersionCore(raw: string | null | undefined): {prefix: string; core: string; label: string} | null {
    if (raw === null || raw === undefined) return null;
    const text = String(raw).replace(/\s+/g, ' ').trim();
    if (!text) return null;

    const words = text.split(' ');
    for (const word of words.slice(1)) {
        if (/\d+\.\d/.test(word)) return null;
    }

    const shaped = OBSERVATION_RE.exec(words[0]);
    if (!shaped) return null;

    const core = shaped[2];
    const components = core.split('.');
    if (components.length > 5) return null;
    if (components.some(part => part.length > MAX_COMPONENT_DIGITS)) return null;
    if (Number(components[0]) === 0 && Number(components[1]) === 0) return null;

    const prefix = (shaped[1] || '').toLowerCase();
    return {prefix, core, label: prefix ? `${prefix}${core}` : core};
}

/**
 * The identity two spellings of one build share.
 *
 * A trailing all-zero component is dropped, down to a floor of two, so the
 * '1.6.640.0' a collection records and the '1.6.640' a publisher announces are
 * one build rather than two rows in the same list. Zero is what a fixed-width
 * field is padded with; it is not a build number in any scheme observed. The
 * floor keeps '2.0' whole, and a terminal component that is not zero is never
 * touched, so '4.1.1.7398727' keys as itself and merges with nothing.
 */
export function canonicalVersionKey(core: string): string {
    const parts = String(core || '').split('.');
    while (parts.length > 2 && /^0+$/.test(parts[parts.length - 1])) parts.pop();
    return parts.join('.').toLowerCase();
}

export function makeVersionObservation(
    raw: string | null | undefined,
    origin: VersionOrigin,
    time: number = 0,
    corroboration: number = 1
): VersionObservation | null {
    const read = readVersionCore(raw);
    if (!read) return null;
    return {
        label: read.label,
        core: read.core,
        prefix: read.prefix,
        time: Number.isFinite(time) && time > 0 ? time : 0,
        origin,
        corroboration: Number.isFinite(corroboration) && corroboration > 0 ? corroboration : 1
    };
}

/**
 * Collapse every observation of one build into a single row, then order the
 * rows. Both halves are the behavior the Steam extractor already had, kept
 * exactly: one build cannot appear twice under two spellings, the spelling the
 * publisher used as a branch name wins, an article body never displaces a
 * published build, and the ordering groups version lines, puts the line that is
 * still being updated first, and runs newest-first inside each line.
 */
export function mergeVersionObservations(observations: VersionObservation[]): DerivedVersionEntry[] {
    const byKey = new Map<string, DerivedVersionEntry>();

    for (const item of observations) {
        if (!item) continue;
        const key = canonicalVersionKey(item.core);
        const prev = byKey.get(key);
        if (!prev) {
            byKey.set(key, {
                label: item.label,
                core: item.core,
                key,
                prefix: item.prefix,
                time: item.time,
                origin: item.origin,
                sources: [item.origin],
                corroboration: item.corroboration
            });
            continue;
        }

        if (!prev.sources.includes(item.origin)) prev.sources.push(item.origin);
        prev.corroboration += item.corroboration;

        const takesOver = (!prev.prefix && !!item.prefix)
            || (ORIGIN_TRUST[item.origin] > ORIGIN_TRUST[prev.origin])
            || (prev.origin === item.origin && item.time > prev.time);
        if (!takesOver) continue;

        prev.label = item.label;
        prev.core = item.core;
        prev.prefix = item.prefix;
        prev.time = item.time;
        prev.origin = item.origin;
    }

    const entries = Array.from(byKey.values());
    for (const entry of entries) {
        entry.sources.sort((a, b) => (ORIGIN_TRUST[b] - ORIGIN_TRUST[a]) || (a < b ? -1 : a > b ? 1 : 0));
    }

    const lineRecency = new Map<string, number>();
    const lines = new Map<string, DerivedVersionEntry[]>();
    for (const entry of entries) {
        const line = entry.prefix || '';
        lineRecency.set(line, Math.max(lineRecency.get(line) ?? 0, entry.time));
        lines.set(line, [...(lines.get(line) ?? []), entry]);
    }
    const decimalLines = new Set(Array.from(lines).filter(([, members]) => datesReadDecimalMinor(members)).map(([line]) => line));

    entries.sort((a, b) => {
        // A row nothing corroborates sorts below every row something does, whatever
        // its number. Consumers read this list top-down and the first readable row
        // becomes the version the user is judged against, so a number lifted from an
        // article body outranking a published build turns prose into a verdict: an
        // announcement body naming 2021.12.22 or 2.7.5 sorts above every real build
        // of those two games and grades every mod on the page against it.
        const trustedA = isCorroboratedOrigin(a.origin) ? 1 : 0;
        const trustedB = isCorroboratedOrigin(b.origin) ? 1 : 0;
        if (trustedA !== trustedB) return trustedB - trustedA;

        const lineA = a.prefix || '';
        const lineB = b.prefix || '';
        if (lineA !== lineB) {
            const recencyA = lineRecency.get(lineA) ?? 0;
            const recencyB = lineRecency.get(lineB) ?? 0;
            // Only when both lines are dated. Undated lines fall through to the
            // version comparison rather than being ranked on a missing zero.
            if (recencyA !== recencyB && recencyA > 0 && recencyB > 0) {
                return recencyB - recencyA;
            }
        }
        const byVersion = lineA === lineB && decimalLines.has(lineA)
            ? compareDecimalMinor(b.core, a.core)
            : compareVersions(b.core, a.core);
        if (byVersion !== 0) return byVersion;
        return b.time - a.time;
    });

    return entries;
}

/**
 * Some publishers number the minor as a decimal fraction: Cyberpunk 2077 went
 * 2.0, 2.01, 2.02, 2.1, ..., 2.21, 2.3, 2.31, so 2.3 is newer than 2.21, where
 * Minecraft's 1.21 is newer than 1.9. The digits alone cannot tell the two apart.
 */
export function compareDecimalMinor(v1: string, v2: string): number {
    const [majorA, minorA = '', ...restA] = String(v1).split('.');
    const [majorB, minorB = '', ...restB] = String(v2).split('.');
    const major = compareNumberArrays([Number(majorA)], [Number(majorB)]);
    if (major !== 0) return major;
    const width = Math.max(minorA.length, minorB.length);
    const fractionA = minorA.padEnd(width, '0');
    const fractionB = minorB.padEnd(width, '0');
    if (fractionA !== fractionB) return fractionA > fractionB ? 1 : -1;
    const rest = compareNumberArrays(restA.map(Number), restB.map(Number));
    return rest !== 0 ? rest : compareVersions(v1, v2);
}

/**
 * A line reads as decimal-minor only when the publisher's own dates say so: some
 * dated pair is backwards under the integer reading and no dated pair is
 * backwards under the decimal one. Undated or consistent lines keep the integer
 * reading.
 */
function datesReadDecimalMinor(entries: DerivedVersionEntry[]): boolean {
    const dated = entries.filter(entry => entry.time > 0);
    let integerBackwards = false;
    for (let i = 0; i < dated.length; i++) {
        for (let j = i + 1; j < dated.length; j++) {
            if (dated[i].time === dated[j].time) continue;
            const [newer, older] = dated[i].time > dated[j].time ? [dated[i], dated[j]] : [dated[j], dated[i]];
            if (compareDecimalMinor(newer.core, older.core) < 0) return false;
            if (compareVersions(newer.core, older.core) < 0) integerBackwards = true;
        }
    }
    return integerBackwards;
}

// U+0300 to U+036F, built from code points so no combining character has to be
// written into this file to be matched.
const COMBINING_MARKS = new RegExp('[' + String.fromCharCode(0x300) + '-' + String.fromCharCode(0x36f) + ']', 'g');

/** Lowercase, accent-folded, separator-free. Both sides of every name test use it. */
function foldName(value: string | null | undefined): string {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(COMBINING_MARKS, '')
        .replace(/&/g, 'and')
        .replace(/[^a-z0-9]+/g, '');
}

function titleTokens(value: string | null | undefined): string[] {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(COMBINING_MARKS, '')
        .replace(/&/g, ' and ')
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}

const MIN_CUE_LENGTH = 4;
const DEFAULT_CUE_GAP = 12;
const DEFAULT_NAME_CUE_LOOK_BEHIND = 64;

/**
 * The cue a mod author writes before a game version, derived from the game's own
 * catalog entry: "MOD BMW XM FOR RIMWORLD 1.6" states a build only because the
 * game's name sits in front of the number.
 *
 * The first word of the name is added as well, but only when the domain agrees
 * that the name opens with it, because a series title carries its distinctive
 * word first and mod authors write that word alone: "Skyrim 1.6.1170" for a game
 * catalogued as "Skyrim Special Edition". Nothing here is written down per game;
 * both inputs arrive from the same public query.
 */
export function buildGameNameCues(name: string | null | undefined, domain: string | null | undefined): string[] {
    const cues = new Set<string>();
    const add = (value: string): void => {
        const cue = foldName(value);
        if (cue.length >= MIN_CUE_LENGTH) cues.add(cue);
    };

    add(name);
    add(domain);

    const tokens = titleTokens(name);
    const foldedDomain = foldName(domain);
    if (tokens.length > 1 && tokens[0].length >= 5 && foldedDomain.startsWith(tokens[0])) {
        add(tokens[0]);
    }
    // A subtitle after a colon carries the distinctive word, and authors write it alone: "Bannerlord 1.4.8"
    // for "Mount & Blade II: Bannerlord". A title with no subtitle keeps its generic last word out.
    const subtitle = /:\s*([^:]+)$/.exec(String(name || ''));
    const subtitleTokens = subtitle ? titleTokens(subtitle[1]) : [];
    const last = subtitleTokens.length === 1 ? subtitleTokens[0] : '';
    if (last && last.length >= 5 && foldedDomain.endsWith(last)) {
        add(last);
    }

    return Array.from(cues);
}

export interface CuedScanOptions {
    cues: string[];
    /** Numeric cores the caller already knows are not game versions. */
    exclude?: Set<string>;
    lookBehind?: number;
    /** Folded characters allowed between the end of a cue and the number. */
    maxGap?: number;
    /** Whether the generic phrasing cues ("requires", "game version") also count. */
    allowGenericCue?: boolean;
}

function windowCarriesCue(before: string, cues: string[], maxGap: number): boolean {
    const folded = foldName(before);
    if (!folded) return false;
    for (const cue of cues) {
        const at = folded.lastIndexOf(cue);
        if (at >= 0 && folded.length - (at + cue.length) <= maxGap) return true;
    }
    return false;
}

/**
 * Harvest build numbers out of free mod text.
 *
 * The text is scanned WHOLE. Splitting it into sentences first is the trap that
 * cost a full pass of this work: a version contains '.', so splitting on '.'
 * tears "1.6" into "1" and "6" and every game yields nothing. Each match instead
 * takes a sliding window of the characters in front of it and asks whether a cue
 * ends inside that window.
 */
export function extractCuedVersionCandidates(text: string | null | undefined, options: CuedScanOptions): string[] {
    if (!text) return [];

    const sanitized = String(text).replace(/<[^>]+>/g, ' ');
    const cues = (options.cues || []).map(foldName).filter(cue => cue.length >= MIN_CUE_LENGTH);
    const lookBehind = options.lookBehind ?? DEFAULT_NAME_CUE_LOOK_BEHIND;
    const maxGap = options.maxGap ?? DEFAULT_CUE_GAP;
    const allowGenericCue = options.allowGenericCue !== false;

    const found = new Set<string>();

    CANDIDATE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CANDIDATE_RE.exec(sanitized)) !== null) {
        const cleaned = match[0].replace(/(?:\.[x*]|[x*]|\+)$/i, '');
        const read = readVersionCore(cleaned);
        if (!read) continue;

        const parsed = parseVersion(cleaned);
        if (parsed && options.exclude && options.exclude.has(parsed.numbers.join('.'))) continue;

        const before = sanitized.slice(Math.max(0, match.index - lookBehind), match.index);
        if (!windowCarriesCue(before, cues, maxGap) && !(allowGenericCue && CUE_RE.test(before))) continue;

        found.add(read.label);
    }

    return Array.from(found);
}

export interface StoreTitleMatch {
    /** How many words the longer title carries in front of the shorter one. */
    extras: number;
}

/**
 * Decide whether a store listing and a catalog entry name the same product.
 *
 * Two conditions, both structural. The shorter word list must be the TAIL of the
 * longer one: a store prefixes a franchise ("The Elder Scrolls V: Skyrim Special
 * Edition" for "Skyrim Special Edition"), while a trailing qualifier is a
 * different product every time, which is what keeps "RimWorld - Odyssey" and
 * "Skyrim Special Edition: Creation Kit" out. And both titles must carry the
 * same numbers, which is what refuses "DiRT 2" against "DiRT Rally 2.0" and
 * "DiRT 3" - the bind that harvested another game's version list.
 */
export function matchStoreTitle(gameName: string | null | undefined, storeName: string | null | undefined): StoreTitleMatch | null {
    const a = titleTokens(gameName);
    const b = titleTokens(storeName);
    if (a.length === 0 || b.length === 0) return null;

    const numerals = (tokens: string[]): string => tokens.filter(token => /^\d+$/.test(token)).sort().join('.');
    if (numerals(a) !== numerals(b)) return null;

    const short = a.length <= b.length ? a : b;
    const long = a.length <= b.length ? b : a;
    const offset = long.length - short.length;
    for (let i = 0; i < short.length; i++) {
        if (short[i] !== long[offset + i]) return null;
    }

    return {extras: offset};
}

/**
 * The one store listing that names this game, or null.
 *
 * Only entries the store itself calls an app are considered, the closest match
 * wins, and a tie at the closest distance is refused rather than broken: two
 * listings equally close is ambiguity, and a wrong bind produces a complete,
 * plausible, entirely wrong version list, which is far worse than none.
 */
export function pickStoreApp<T extends {name?: string; type?: string}>(gameName: string | null | undefined, candidates: T[]): T | null {
    const scored: Array<{item: T; extras: number}> = [];
    for (const candidate of candidates || []) {
        const type = String((candidate as any)?.type || 'app').toLowerCase();
        if (type !== 'app') continue;
        const match = matchStoreTitle(gameName, (candidate as any)?.name);
        if (match) scored.push({item: candidate, extras: match.extras});
    }
    if (scored.length === 0) return null;

    let best = scored[0];
    let tied = false;
    for (const entry of scored.slice(1)) {
        if (entry.extras < best.extras) {
            best = entry;
            tied = false;
        } else if (entry.extras === best.extras) {
            tied = true;
        }
    }
    return tied ? null : best.item;
}

export function normalizeVersionForDisplay(version: string | null | undefined): string | null {
    if (!version) return null;
    // Collapse a repeated prefix letter before anything else. A build that has
    // been through both a source that spells it "v1.4.0" and one that prepends
    // its own "v" arrives here as "vv1.4.0", and displaying that as a distinct
    // version is how one build came to appear twice in the list.
    const trimmed = String(version).replace(/\s+/g, '').replace(/^([ve])\1+/i, '$1');
    if (!trimmed) return null;
    const low = trimmed.toLowerCase();
    return (low.startsWith('v') || low.startsWith('e')) ? trimmed : `v${trimmed}`;
}

/**
 * Drops a harvested build with fewer numbers than the game's builds usually carry: a stray "2.0"
 * among Skyrim's three-number builds is a mod release number the harvest mistook for a build.
 */
export function withoutShortBuilds(versions: string[]): string[] {
    const typical = typicalBuildLength(versions);
    if (typical < 3) return versions;
    return versions.filter(version => (parseVersion(version)?.numbers.length ?? typical) >= typical);
}

/**
 * Drops each open range ("1.0.3+") whose start is older than a closed build the author states outright
 * or a file's version field names: the newest build named is the one the mod was made for.
 */
export function supersedeOpenRanges<T extends {token: string; stated: boolean; source: string}>(hits: T[]): T[] {
    // A changelog naming an old build ("fixed a crash on 1.2.2") is history, not the target.
    const firm = hits.filter(hit => ((hit.stated && hit.source !== 'CHANGELOG') || hit.source === 'FILE_VERSION') && !hit.token.endsWith('+') && !/[x*]$/i.test(hit.token) && !hit.token.includes('-'));
    if (firm.length === 0) return hits;
    return hits.filter(hit => !hit.token.endsWith('+') || hit.stated
        || !firm.some(other => compareVersions(other.token, hit.token.slice(0, -1)) > 0));
}

/**
 * The text of every comment the mod's own author wrote on its Posts tab. Nexus renders each comment as
 * li.comment, and the author's carry the extra class comment-author; the body is div.comment-content-text.
 */
export function authorPostTexts(html: string): string[] {
    const texts: string[] = [];
    const source = String(html || '');
    const LI_RE = /<li\b[^>]*\bclass\s*=\s*["']([^"']*)["'][^>]*>/gi;
    let li: RegExpExecArray | null;
    while ((li = LI_RE.exec(source)) !== null) {
        const classes = li[1].toLowerCase().split(/\s+/);
        if (!classes.includes('comment') || !classes.includes('comment-author')) continue;
        // Only this comment's own markup: a deleted one must not read the next member's.
        const nextLi = /<li\b[^>]*\bclass\s*=\s*["'][^"']*\bcomment\b/i.exec(source.slice(li.index + li[0].length));
        const scope = source.slice(li.index, nextLi ? li.index + li[0].length + nextLi.index : undefined);
        const open = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bcomment-content-text\b[^"']*["'][^>]*>/i.exec(scope);
        if (!open) continue;
        const start = li.index + open.index + open[0].length;
        const inner = balancedDiv(source, start);
        // A quote of another member inside the author's reply is that member's words, not the author's.
        const own = dropQuotes(inner);
        const text = own.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
            .replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/\s+/g, ' ').trim();
        if (text) texts.push(text);
    }
    return texts;
}

/** The inside of the div whose content starts at `start`, counting nested divs so an inner one does not end it. */
function balancedDiv(html: string, start: number): string {
    const TAG_RE = /<(\/?)div\b[^>]*>/gi;
    TAG_RE.lastIndex = start;
    let depth = 1;
    let tag: RegExpExecArray | null;
    while ((tag = TAG_RE.exec(html)) !== null) {
        depth += tag[1] ? -1 : 1;
        if (depth === 0) return html.slice(start, tag.index);
    }
    return html.slice(start);
}

/** Removes every blockquote, counting nesting so an inner one does not end the outer one. */
function dropBlockquotes(html: string): string {
    const TAG_RE = /<(\/?)blockquote\b[^>]*>/gi;
    let out = '';
    let last = 0;
    let depth = 0;
    let tag: RegExpExecArray | null;
    while ((tag = TAG_RE.exec(html)) !== null) {
        if (!tag[1]) {
            if (depth === 0) { out += html.slice(last, tag.index) + ' '; }
            depth++;
        } else if (depth > 0) {
            depth--;
            if (depth === 0) last = tag.index + tag[0].length;
        }
    }
    // An unclosed blockquote swallows the rest.
    return depth > 0 ? out : out + html.slice(last);
}

/** Removes quoted and spoilered blocks (blockquote, or a div classed quote or spoiler) with everything inside them. */
function dropQuotes(input: string): string {
    let out = dropBlockquotes(input);
    for (;;) {
        const open = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:quote|spoiler|bbc_quote)\b[^"']*["'][^>]*>/i.exec(out);
        if (!open) return out;
        const start = open.index + open[0].length;
        const inner = balancedDiv(out, start);
        const close = out.indexOf('>', start + inner.length) + 1;
        out = out.slice(0, open.index) + ' ' + out.slice(close);
    }
}
