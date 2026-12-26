# Changelog

What changed in Nexus Mods Assistant, newest first. Only changes you can actually notice are
listed. This file is the source for the release notes published on the Nexus Mods page and the
store listings.

## v3.7.1 - 2026-12-25

- Fixed: A file whose author writes that it works with every version past a given one, such as "Works with every version past v1.0.0", no longer shows Incompatible for newer game versions. It now shows Likely compatible.
- Fixed: A mod described as not compatible with every version above a given one no longer counts as compatible with that version.
- Fixed: The version of another mod, as in "Works with every Harmony version past 1.2.0", is no longer read as a game version.

## v3.7.0 - 2026-12-13

- Added: A ranking picker in the panel: Top downloads and Most endorsed over the days you choose, Rising now, and Revived classics, each mod with its compatibility badge.
- Added: A mod's own page now shows its compatibility badge, each file on its Files tab shows its own verdict, and a user's mods list on their profile shows a badge on each mod of your game.
- Added: The mod author's own replies on the Posts tab count as a source, so a mod whose author writes which game version it runs on shows that instead of No version info.
- Added: A mod whose page states no matching game version shows Likely compatible when players have published Nexus Mods collections for your game version that include it, and its tooltip says how many players did.
- Added: A Fits my target only switch in the filter bar.
- Added: The extension tells you when a newer version is out, with a mark on its toolbar icon and a notice at the top of the popup, and says nothing when you are up to date. A Check for Updates switch in the popup turns it off.
- Fixed: A mod whose file name or file says outright which game version it is for, such as "for v1.4.8" or "For Bannerlord 1.5.7", now shows Compatible instead of Likely compatible.
- Fixed: Many more mods get the right verdict. A game version written with the game's name after it, a build such as e1.8.0, "1.7.99 or greater", another mod's version on the page and an old file numbered with the mod's own release are no longer misread. Badges on mod lists read each mod's files, so far fewer mods show No version info or Incompatible.
- Fixed: Badges stay put: loading more mods by infinite scroll no longer clears them, mod lists show them when you reach them by clicking through nexusmods.com, and the first list after installing no longer shows No version info while game versions are still loading.
- Fixed: Downloads: every file you ticked is downloaded, a download shows as finished only once the whole file has arrived, one the browser stopped or cut short shows as failed with the reason, and a required mod you already downloaded is no longer offered again.
- Fixed: Downloads find the required mods of a mod whose author set requirements per file, and requirement notes show apostrophes and other symbols as the author wrote them.
- Fixed: The action bar no longer covers the download bar, and the exclude box hides matches as soon as the list loads. The file picker no longer lets the list show through its button, and file versions no longer show "vv". Nexus's "verify you are human" page no longer brings up a false layout notice.
- Changed: Chrome and other Chromium browsers need version 102 or later.
- Changed: Every line of text in the popup and on the panels now comes from the translations, so all 22 languages show it in your language.

## v3.4.2 - 2026-10-14

- Added: Every button, box, switch and link in the popup and on Nexus pages has a tooltip saying what it does.
- Changed: Text in the popup and on the injected panels uses one set of sizes, and spacing sits on a 4 px grid.
- Changed: Animations are quicker, the loading badge no longer pulses, and every animation turns off when your system asks for reduced motion.
- Changed: Links in the required mods dialog and the reload notice show the gold focus outline when reached by keyboard.
- Fixed: The Download All button keeps its tooltip after a download run ends.

## v3.4.1 - 2026-10-14

- Changed: The popup's subtitle, the bundled install notes and the privacy policy name the publisher as Alkeari.
- Changed: Borders and washes on the injected panels use the palette's own translucent values, so a border no longer reads brighter than the one beside it.

## v3.4.0 - 2026-09-06

- Added: The extension speaks 21 languages besides English and follows the one your browser is set to: Czech, Danish, Dutch, Finnish, French, German, Hungarian, Italian, Japanese, Korean, Norwegian, Polish, Portuguese (Brazil and Portugal), Russian, Simplified and Traditional Chinese, Spanish, Swedish, Turkish and Ukrainian.
- Changed: Nexus's own file category names stay in English in every language, so they still match the headings on the page you are reading them beside.
- Fixed: Counts that could be one no longer read "Loaded 1 titles" or "Cleared 1 cached entries".
- Fixed: The amount of space freed is now shown when clearing a single cached entry, where it was blank.

## v3.3.0 - 2026-09-04

- Changed: The popup and the on-page panels have square corners and no drop shadows.
- Changed: Borders and fills are solid grays instead of see-through white, so edges read cleanly on any page.
- Changed: Text falls back to a monospace font rather than a sans-serif one.

## v3.2.9 - 2026-08-14

- Added: Compatibility verdicts now show how confident they are and what evidence they were based on
- Added: A "likely compatible" verdict, so an inferred match no longer looks like a confirmed one
- Added: A "not set up" state, so a fresh install no longer reports every mod as failed
- Changed: Version lists are worked out automatically for every game on Nexus Mods, not just a handful, and come out the same on any machine
- Changed: The Nexus API key is now optional. Browsing, filtering, and choosing a game and version all work without one
- Changed: Versions are listed newest first in true release order, with duplicate and near-duplicate builds merged
- Changed: The popup can show, replace or disconnect your API key, and reports how much space clearing the cache reclaimed
- Changed: File selections survive a page reload, and download mode is reachable from the popup
- Fixed: Compatibility is judged against the game you are viewing, not whichever one was last set in the popup
- Fixed: The Update, Optional and Miscellaneous toggles now actually filter the file list
- Fixed: Saving your game and version no longer fails silently when browser storage is full
- Fixed: Refreshing a page no longer leaves duplicate panels behind, and the panel no longer vanishes for the rest of the session
- Fixed: A failed download now says so, and turning the extension off fully stops it and restores the page
- Removed: An unused host permission

## v3.1.0 - 2026-08-13

- Added: Compatibility verdicts gained confidence levels and evidence sources
- Changed: The Nexus API key became optional
- Fixed: Compatibility is judged against the game on screen, not the last one set
- Fixed: Settings no longer break when browser storage is full
