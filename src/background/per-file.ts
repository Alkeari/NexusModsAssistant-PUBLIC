// One verdict per file of a mod, for the Files tab. Pure: the ranking helpers are passed in, so this
// module owns only how a file's own evidence and the mod-wide evidence combine, and the overall
// verdict in background.ts stays decided where it is.

import type { Confidence, EvidenceSource, FileVerdict } from '../types';

export interface HitLike {
    token: string;
    text: string;
    source: string;
}

export interface FileVerdictDeps<H extends HitLike> {
    isInRange: (token: string) => boolean;
    strongest: (hits: H[]) => H | null;
    newest: (hits: H[]) => H | null;
    confidence: (hit: H) => Confidence;
    display: (token: string) => string | null;
    /** Drops an open range an exact newer build supersedes; optional so a caller without it keeps every hit. */
    supersede?: (hits: H[]) => H[];
}

function verdictFrom<H extends HitLike>(status: FileVerdict['status'], hit: H, deps: FileVerdictDeps<H>): FileVerdict {
    return {
        status,
        detectedVersion: deps.display(hit.token),
        confidence: deps.confidence(hit),
        evidenceSource: hit.source as EvidenceSource,
        evidenceText: hit.text
    };
}

/**
 * A file's verdict from its own hits, or the hits every file shares (the mod's description and its
 * author's posts) when it has none.
 * Same shape as the mod-level decision: a build in range wins, a build out of range is incompatible,
 * and no build at all is unknown. Nothing is guessed from an upload date.
 */
export function reduceFileVerdict<H extends HitLike>(own: H[], shared: H[], deps: FileVerdictDeps<H>): FileVerdict {
    // A file with evidence of its own is decided from that alone; the mod-wide hits speak only for a file with none.
    const ownHits = own.filter(hit => hit.source !== 'UPLOAD_DATE');
    const pool = ownHits.length > 0 ? ownHits : shared.filter(hit => hit.source !== 'UPLOAD_DATE');
    const hits = deps.supersede ? deps.supersede(pool) : pool;
    const best = deps.strongest(hits.filter(hit => deps.isInRange(hit.token)));
    if (best) {
        return verdictFrom(deps.confidence(best) === 'EXACT' ? 'COMPATIBLE' : 'LIKELY_COMPATIBLE', best, deps);
    }
    const newest = deps.newest(hits);
    if (newest) return verdictFrom('INCOMPATIBLE', newest, deps);
    return {status: 'UNKNOWN', detectedVersion: null, confidence: 'NONE', evidenceSource: 'NONE', evidenceText: null};
}
