/**
 * The one file Download Selected may pick without asking: the single candidate whose own text names a
 * build inside the target range. Several fitting candidates, or none that say, return null so the
 * choice stays with the user.
 */
export function soleFittingFile(candidateIds: number[], fittingIds: number[]): number | null {
    const fitting = (candidateIds || []).filter(id => (fittingIds || []).includes(id));
    return fitting.length === 1 ? fitting[0] : null;
}
