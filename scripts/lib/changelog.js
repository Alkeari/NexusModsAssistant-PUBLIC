'use strict';

const MAX_LINES = 12;

function withReleaseSection(existing, version, noteLines, date) {
    const heading = new RegExp('\\n## v' + version.replace(/\./g, '\\.') + '(?: - \\d{4}-\\d{2}-\\d{2})?\\r?\\n');
    if (heading.test(existing)) {
        return null;
    }
    const entries = noteLines.filter((line) => line.startsWith('- '));
    if (entries.length > MAX_LINES) {
        throw new Error('Release notes hold ' + entries.length + ' lines; a CHANGELOG.md release holds at most twelve.');
    }
    const shipped = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
    const repeated = entries.filter((line) => shipped.has(line));
    if (repeated.length) {
        throw new Error('These release notes are already in CHANGELOG.md under an earlier release, so RELEASE_NOTES.md is probably stale:\n    ' + repeated.join('\n    '));
    }
    const section = '## v' + version + ' - ' + date + '\n\n' + noteLines.join('\n') + '\n';
    const marker = existing.indexOf('\n## v');
    return marker < 0
        ? existing.trimEnd() + '\n\n' + section
        : existing.slice(0, marker + 1) + section + '\n' + existing.slice(marker + 1);
}

module.exports = { withReleaseSection };
