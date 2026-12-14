import {isCompatible, normalizeVersionForDisplay} from './versions';

/**
 * A published collection is a player saying "I run these mods on this game version": its revision
 * records the game version it was built for and the exact mod files it installs. That makes the
 * collections that include a mod the one public record of where players actually use it, which is
 * evidence the mod's own page often lacks.
 */
export interface CollectionUse {
    curator: string;
    gameVersions: string[];
}

export interface CommunityReport {
    curators: number;
    version: string;
}

// The newest collections first: they are the ones built on the builds people are playing now.
export const COLLECTION_SAMPLE_SIZE = 50;

/** Nexus keys a mod across games as its game id in the high 32 bits and its mod id in the low. */
export function modUid(gameId: number, modId: number): string | null {
    if (!Number.isSafeInteger(gameId) || !Number.isSafeInteger(modId) || gameId <= 0 || modId <= 0) return null;
    return (BigInt(gameId) * BigInt(2 ** 32) + BigInt(modId)).toString();
}

export function collectionsQuery(uid: string): string {
    if (!/^\d+$/.test(uid)) throw new Error('modUid must be digits');
    return `{ collectionsV2(filter:{modUid:[{value:"${uid}",op:EQUALS}]}, count:${COLLECTION_SAMPLE_SIZE}, sort:[{updatedAt:{direction:DESC}}]) `
        + '{ nodes { user { name } latestPublishedRevision { gameVersions { reference } } } } }';
}

/**
 * The game-version harvest's query: the newest collections of one game and the game versions of each one's
 * latest published revision. `Collection.currentRevision` is deprecated by Nexus; `latestPublishedRevision`
 * is its live replacement and answers in the same single request.
 */
export function gameCollectionsQuery(domain: string): string {
    return `{ collectionsV2(filter:{gameDomain:{value:"${domain}",op:EQUALS}}, count:${COLLECTION_SAMPLE_SIZE}){ nodes { latestPublishedRevision { gameVersions { reference } } } } }`;
}

/** Every game-version reference a gameCollectionsQuery response holds, blanks and non-strings dropped. */
export function parseCollectionGameVersions(data: any): string[] {
    const nodes = data?.collectionsV2?.nodes;
    if (!Array.isArray(nodes)) return [];
    const references: string[] = [];
    for (const node of nodes) {
        const versions = node?.latestPublishedRevision?.gameVersions;
        if (!Array.isArray(versions)) continue;
        for (const version of versions) {
            if (typeof version?.reference === 'string' && version.reference.trim()) references.push(version.reference);
        }
    }
    return references;
}

export function parseCollectionUses(data: any): CollectionUse[] {
    const nodes = data?.collectionsV2?.nodes;
    if (!Array.isArray(nodes)) return [];
    const uses: CollectionUse[] = [];
    for (const node of nodes) {
        const curator = typeof node?.user?.name === 'string' ? node.user.name : '';
        const versions = node?.latestPublishedRevision?.gameVersions;
        const gameVersions = Array.isArray(versions)
            ? versions.map((v: any) => v?.reference).filter((r: any): r is string => typeof r === 'string' && r.trim() !== '')
            : [];
        if (curator && gameVersions.length) uses.push({curator, gameVersions});
    }
    return uses;
}

/**
 * How many different players publish a collection for a game version inside the user's range that
 * includes the mod. Curators are counted once each, so one player's many collections are one report.
 */
export function communityReport(uses: CollectionUse[], userMin: string, userMax: string): CommunityReport | null {
    const curators = new Set<string>();
    let version: string | null = null;
    for (const use of uses) {
        const hit = use.gameVersions.find(v => isCompatible(v, userMin, userMax || userMin));
        if (!hit) continue;
        curators.add(use.curator.toLowerCase());
        version ??= normalizeVersionForDisplay(hit) ?? hit;
    }
    return version ? {curators: curators.size, version} : null;
}

/**
 * How many curators it takes for players' collections to decide a verdict, or null when they may not.
 * A file whose own name or version field names other game versions is the author stating where it runs
 * (Engine Fixes "for 1.7.99 only"), and a collection, which records what a player installed rather than
 * what worked, never overrules that.
 */
export function curatorsNeeded(ownEvidenceOutOfRange: 'FILE' | 'TEXT' | null): number | null {
    if (ownEvidenceOutOfRange === 'FILE') return null;
    return ownEvidenceOutOfRange === 'TEXT' ? 2 : 1;
}

export type VerdictBasis = 'TEXT' | 'COMMUNITY' | 'UPLOAD_DATE' | null;

/**
 * Which evidence carries a compatible verdict, strongest first: a build the mod's own files or text
 * name, then players' collections, and only then the upload date, which says when a file appeared and
 * never what it runs on. Upload-date inference therefore never hides a players' report.
 */
export function verdictBasis(hasTextHit: boolean, community: CommunityReport | null, hasUploadDateHit: boolean): VerdictBasis {
    if (hasTextHit) return 'TEXT';
    if (community) return 'COMMUNITY';
    // The upload date alone never decides a badge (his answer to 95dd4fce): the caller shows No version info.
    void hasUploadDateHit;
    return null;
}
