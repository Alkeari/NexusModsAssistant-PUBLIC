import type { ModRequirement } from '../types';

/**
 * Reading a mod page's requirements out of its HTML. No chrome.* access on purpose,
 * so the suite can run it against recorded page markup.
 *
 * Nexus pages carry requirements in one of two shapes. A page with mod-level
 * requirements (legacy-mod-requirements-enabled="true") renders them as the
 * "Nexus requirements" and "Off-site requirements" tables. A page whose author set
 * requirements per file renders no table at all: the main file's dependencies live
 * only as JSON in the `dependencies` attribute of the page's <mod-download-modal>.
 */

/**
 * A page NMA can parse carries at least one of these anchors. Without one,
 * an empty parse is a parser failure and not a fact about the mod.
 */
export function hasRecognisedRequirementsLayout(html: string): boolean {
    if (!html) return false;
    return /table-require-name/i.test(html)
        || /<h3>\s*(?:Nexus|Off-site)\s+requirements\s*<\/h3>/i.test(html)
        || /id="mod_dependencies"/i.test(html)
        || /\bmods?\s+requiring\s+this\s+file\b/i.test(html)
        || /\bRequirements\s*<\/h[23]>/i.test(html)
        || /<mod-download-modal\b[^>]*\sdependencies="/i.test(html);
}

export function parseRequirementsFromHTML(html: string): ModRequirement[] {
    const requirements = parseRequirementTables(html);
    return requirements.length > 0 ? requirements : parseFileDependencies(html);
}

function parseRequirementTables(html: string): ModRequirement[] {
    const requirements: ModRequirement[] = [];
    // Deliberately wider than hasRecognisedRequirementsLayout's h3 anchor, which
    // still spells a bare `<h3>`. A bare `<h3>` with one hard-coded space made an
    // attribute or a line break enough to return zero rows while the guard still
    // recognized the page by one of its other anchors, and the empty parse then
    // reported itself as "this mod has no requirements". Widening the parser is
    // the safe direction; widening the guard would only hide more parse failures.
    const sectionRegex = /<h3[^>]*>\s*(?:Nexus|Off-site)\s+requirements\s*<\/h3>[\s\S]*?<table[^>]*>([\s\S]*?)<\/table>/gi;
    let sectionMatch;

    while ((sectionMatch = sectionRegex.exec(html)) !== null) {
        const tableContent = sectionMatch[1];
        const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
        let rowMatch;
        while ((rowMatch = rowRegex.exec(tableContent)) !== null) {
            const rowHtml = rowMatch[1];
            if (rowHtml.includes('<th')) continue;

            const nameMatch = rowHtml.match(/<td[^>]*class="table-require-name"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
            const notesMatch = rowHtml.match(/<td[^>]*class="table-require-notes"[^>]*>([\s\S]*?)<\/td>/i);

            if (nameMatch) {
                let link = nameMatch[1].trim();
                if (link.startsWith('/')) {
                    link = 'https://www.nexusmods.com' + link;
                }
                requirements.push({
                    link_name: cellText(nameMatch[2]),
                    link: link,
                    notes: notesMatch ? cellText(notesMatch[1]) : ''
                });
            }
        }
    }
    return requirements;
}

/** One required mod per distinct mod page, in the order the page lists its files. */
function parseFileDependencies(html: string): ModRequirement[] {
    const attribute = html.match(/<mod-download-modal\b[^>]*\sdependencies="([^"]*)"/i);
    if (!attribute) return [];

    let groups: unknown;
    try {
        groups = JSON.parse(decodeHtmlEntities(attribute[1]));
    } catch {
        return [];
    }
    if (!Array.isArray(groups)) return [];

    const requirements: ModRequirement[] = [];
    const seen = new Set<string>();
    for (const group of groups) {
        const files = Array.isArray(group?.files) ? group.files : [];
        for (const file of files) {
            const name = typeof file?.mod?.name === 'string' ? file.mod.name.trim() : '';
            const link = typeof file?.mod?.url === 'string' ? file.mod.url.trim() : '';
            if (!name || !link || seen.has(link)) continue;
            seen.add(link);
            requirements.push({link_name: name, link, notes: ''});
        }
    }
    return requirements;
}

function cellText(cellHtml: string): string {
    return decodeHtmlEntities(cellHtml.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(value: string): string {
    const named: Record<string, string> = {quot: '"', amp: '&', lt: '<', gt: '>', apos: "'"};
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, body: string) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
        }
        return named[body.toLowerCase()] ?? entity;
    });
}
