'use strict';

/**
 * Renders the translated store listings and checks that none has gone stale.
 *
 * Each locale the extension ships has one source, `docs/store-listings/<locale>.md`: the AMO
 * listing (`out/listing/amo.md`, rendered from README.md by Mod Publisher's render_listing.py)
 * translated line for line. A line true on only one store ends with `<!-- site:amo -->` or
 * `<!-- site:chromestore -->`, as in README.md. Its first line records the hash of the English
 * listing it was translated from, so an English change shows up here instead of shipping a
 * translation of text the extension no longer has.
 *
 *   node scripts/store-listings.js           render out/listing/<locale>/, then check
 *   node scripts/store-listings.js --check   check only, and exit 1 on any problem
 *   node scripts/store-listings.js --hash    print the English listing's hash for a new translation
 *
 * Rendered per locale: `amo.md` and `summary.txt` (its first paragraph, the AMO Summary field) for
 * every locale AMO accepts, and `chromestore.txt`, the plain text Chrome's Description field takes.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const nma = require('./lib/nma');

const started = Date.now();
if (require.main === module) nma.guard('store-listings', started);

const args = nma.parseArgs(process.argv.slice(2));

const LOCALES = path.join(nma.ROOT, 'src', '_locales');
const SOURCES = path.join(nma.ROOT, 'docs', 'store-listings');
const ENGLISH = path.join(nma.ROOT, 'out', 'listing');
const OUT = ENGLISH;

// AMO's own listing guide caps the summary at 250 characters.
const SUMMARY_LIMIT = 250;
// AMO accepts listing text only in its PROD_LANGUAGES, which has no Danish, so the
// Danish listing goes to the Chrome Web Store alone.
const NOT_ON_AMO = new Set(['da']);

const HASH_LINE = /^<!-- english-source sha256:([0-9a-f]{64}) -->$/;
const SITE_MARKER = /\s*<!--\s*site:([a-z,]+)\s*-->\s*$/;

function englishHash() {
    const files = ['amo.md', 'chromestore.txt'].map((name) => path.join(ENGLISH, name));
    const missing = files.filter((file) => !fs.existsSync(file));
    if (missing.length) {
        throw Object.assign(new Error('The English listing is not rendered: run python "D:\\Projects\\.Tooling\\Mod Publisher\\render_listing.py" . first.'),
            { exitCode: nma.EXIT.FAILED });
    }
    const hash = crypto.createHash('sha256');
    for (const file of files) hash.update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).update('\0');
    return hash.digest('hex');
}

// The lines one store shows, its markers removed.
function forSite(lines, site) {
    const kept = [];
    for (const line of lines) {
        const marker = line.match(SITE_MARKER);
        if (marker && !marker[1].split(',').includes(site)) continue;
        kept.push(marker ? line.slice(0, marker.index) : line);
    }
    return kept;
}

// Chrome's description renders no markup: a heading becomes an upper-case line without its glyph,
// emphasis and code marks are dropped, and a link becomes `text (url)`, as render_listing.py
// writes the English chromestore.txt.
function toPlainText(lines, locale) {
    const language = locale.replace('_', '-');
    return lines.map((line) => {
        const quote = line.match(/^>\s*(.*)$/);
        if (quote) line = quote[1];
        const heading = line.match(/^\*\*([^*]+)\*\*$/);
        if (heading && !quote) return heading[1].replace(/^[^\p{L}\p{N}]+/u, '').toLocaleUpperCase(language);
        return line
            .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/`([^`]+)`/g, '$1');
    });
}

function urls(text) {
    return [...new Set(text.match(/https?:\/\/[^\s)]+/g) || [])].sort();
}

function locales() {
    return fs.readdirSync(LOCALES).filter((name) => name !== 'en' && fs.existsSync(path.join(LOCALES, name, 'messages.json'))).sort();
}

function check(hash) {
    const english = {
        amo: urls(fs.readFileSync(path.join(ENGLISH, 'amo.md'), 'utf8')),
        chromestore: urls(fs.readFileSync(path.join(ENGLISH, 'chromestore.txt'), 'utf8')),
    };
    const failed = [];
    for (const locale of locales()) {
        const problems = [];
        const file = path.join(SOURCES, locale + '.md');
        if (!fs.existsSync(file)) {
            problems.push('no translation');
        } else {
            const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
            const recorded = (lines[0] || '').match(HASH_LINE);
            if (!recorded) problems.push('no english-source hash on its first line');
            else if (recorded[1] !== hash) problems.push('translated from an older English listing; translate the change, then record the new hash (--hash)');
            const body = lines.slice(1).join('\n');
            if (/\u2014/.test(body)) problems.push('an em dash');
            const sites = NOT_ON_AMO.has(locale) ? ['chromestore'] : ['amo', 'chromestore'];
            for (const site of sites) {
                const text = forSite(lines.slice(1), site).join('\n');
                const lost = english[site].filter((url) => !urls(text).includes(url));
                const added = urls(text).filter((url) => !english[site].includes(url));
                if (lost.length) problems.push(site + ' lost ' + lost.join(', '));
                if (added.length) problems.push(site + ' has links English does not: ' + added.join(', '));
            }
            const summary = summaryOf(forSite(lines.slice(1), 'amo'));
            if (!NOT_ON_AMO.has(locale) && summary.length > SUMMARY_LIMIT) {
                problems.push('summary is ' + summary.length + ' characters, over the ' + SUMMARY_LIMIT + ' limit');
            }
        }
        if (problems.length) {
            failed.push(locale);
            nma.errline('  ' + locale.padEnd(8) + problems.join('; '));
        } else {
            nma.log('  ' + locale.padEnd(8) + 'current');
        }
    }
    return failed;
}

function summaryOf(lines) {
    const first = lines.findIndex((line) => line.trim() !== '');
    const end = lines.findIndex((line, i) => i > first && line.trim() === '');
    return lines.slice(first, end < 0 ? undefined : end).join(' ').trim();
}

function render() {
    for (const locale of locales()) {
        const file = path.join(SOURCES, locale + '.md');
        if (!fs.existsSync(file)) continue;
        const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n').slice(1);
        const target = path.join(OUT, locale);
        fs.rmSync(target, { recursive: true, force: true });
        fs.mkdirSync(target, { recursive: true });
        if (!NOT_ON_AMO.has(locale)) {
            const amo = forSite(lines, 'amo');
            fs.writeFileSync(path.join(target, 'amo.md'), amo.join('\n'));
            fs.writeFileSync(path.join(target, 'summary.txt'), summaryOf(amo) + '\n');
        }
        fs.writeFileSync(path.join(target, 'chromestore.txt'), toPlainText(forSite(lines, 'chromestore'), locale).join('\n'));
    }
}

function main() {
    const hash = englishHash();
    if (args.hash) {
        console.log('<!-- english-source sha256:' + hash + ' -->');
        return;
    }
    if (!args.check) {
        nma.step('Render');
        render();
        nma.log('  out/listing/<locale>/');
    }
    nma.step('Translated store listings');
    const failed = check(hash);
    nma.finish({
    schema: 1, script: 'store-listings', ok: failed.length === 0, target: null, version: null,
    action: args.check ? 'check' : 'render', artifact: args.check ? null : OUT,
    changed: [], store: null, state: failed.length ? 'stale' : 'current', url: null,
    durationMs: Date.now() - started, warnings: [],
    errors: failed.map((locale) => locale + ' is missing or stale'),
        nextStep: failed.length ? 'Translate what the English listing changed, then record the new hash.' : null
    });
    if (failed.length) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = { forSite, toPlainText, summaryOf };
