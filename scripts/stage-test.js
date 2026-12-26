// Keeps the one test copy of the Chrome build at a fixed folder, so a browser that loaded it unpacked
// only needs Reload. Runs after every build:chrome; skipped off this machine or when the root is absent.
const fs = require('fs');
const path = require('path');
const ROOT = 'D:/Game Tools/NMA Test';
const TARGET = path.join(ROOT, 'Nexus Mods Assistant');
const SRC = path.join(__dirname, '..', 'dist-chrome');
if (process.platform !== 'win32' || !fs.existsSync(ROOT) || !fs.existsSync(SRC)) process.exit(0);
for (const name of fs.readdirSync(ROOT)) {
    if (/^Nexus Mods Assistant \d+\.\d+\.\d+$/.test(name)) fs.rmSync(path.join(ROOT, name), {recursive: true, force: true});
}
fs.rmSync(TARGET, {recursive: true, force: true});
fs.cpSync(SRC, TARGET, {recursive: true});
const version = JSON.parse(fs.readFileSync(path.join(TARGET, 'manifest.json'), 'utf8')).version;
console.log(`Test copy ${version} staged at ${TARGET}`);
