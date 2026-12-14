# Nexus Mods Assistant

Every mod tile on Nexus Mods shows whether the mod works with the game version you play. Filter a catalog page down to what will run, then download them all in one go instead of one tab at a time.

## Availability

- [Nexus Mods](https://www.nexusmods.com/site/mods/1588)
- [Chrome Web Store](https://chromewebstore.google.com/detail/hflkcljgifgjdlpgibmldlpkpjhjdddf)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/nexus-mods-assistant/)

## AI Disclosure

Nexus Mods Assistant is made by Alkeari.

AI is solely used for the following items:

- Minimal assistance with code: bug fixes and updates
- Restructuring code for organization and clarity
- README
- Changelog
- Translations

## What It Does

- **A compatibility verdict on every mod tile** - on a mod's own page, on each file of its Files tab, on profile mod lists and on each requirement in its table.
  - **Six verdicts** Compatible, Likely compatible, Incompatible, No version info, Couldn't check, and Not set up.
  - **The evidence, in the tooltip** what the verdict matched on, and whether the match was exact or inferred.
  - **Worked out, not looked up** Nexus publishes no supported-version field, so it reads the mod's version, summary, description, changelogs, file names and upload dates.
- **Filter the grid down to what will run** - a toggle per verdict hides the rest. "Not set up" has no toggle on purpose: a tile the extension has not judged is never hidden by a filter.
- **And filter it by everything else** - a keyword exclusion box, a Last Updated range, file category toggles, pagination, refresh and a download mode selector. Keywords, dates and collapsed state persist.
- **A file list per mod without leaving the page** - grouped by Main, Update, Optional, Miscellaneous and Old, each entry showing version, size and upload date. Your selection survives a reload.
- **Rankings of what is moving** - pick Top downloads or Most endorsed over the days you choose, Rising now or Revived classics, each mod with its compatibility badge.
- **Bulk download** - take the mods you ticked, or every tile left after filtering. The button becomes Stop mid-run, though files already started finish.
- **Requirements handled before the download, not after it** - a mod's requirements are shown with their own verdicts, and you install with them, without them, or skip the mod.
- **Two download modes** - Manual resolves a direct link through the Nexus API or your logged-in session and hands it to the browser. Vortex emits an `nxm://` link for whatever mod manager registered it.
- **Game version lists are derived, never shipped** - built at run time from the publisher's Steam patch notes and branches (through SteamCMD.net), and the versions authors and collections state on Nexus itself.
- **Nothing phones home** - no telemetry, no analytics. It talks only to Nexus Mods, Steam, SteamCMD.net and alkeari.com (the update check, and a game's saved counts when you pick a ranking).
- **Says when a new version is out** - once a day it checks for a newer release and shows a notice only when one exists. You can turn this off.

---

## Requirements

- Chrome, Edge or another Chromium browser at version 102 or later, or Firefox 140 or later.
- A Nexus Mods account, to generate a key and to download anything.
- A Nexus Mods Personal API Key, optional: it is what unlocks the verdicts, file lists, requirement lookups and downloads.
- Vortex or Mod Organizer 2, optional, and only if you use the Vortex download mode.

Without a key you can still enable the extension, set a target game and version, use the filter bar, and target the game whose page you already have open. On Firefox the add-on declares that it handles sign-in data, meaning your API key, which Firefox shows you at install.

## Installation

1. Open the extension, set your target game and its version range, and add your Nexus API key if you have one.
2. Open any Nexus Mods game's mods page. The filter bar appears above the grid and every tile gets a verdict.

## Configuration

Everything lives in the popup. There is no separate options page and no keyboard shortcuts, and a change applies at once to every open Nexus mods page.

- **Power toggle** in the header switches the whole extension off: no bars, no badges, no requests.
- **Target game and version range**, with an optional end version, plus a one-click suggestion from the page you have open.
- **Nexus API key**: paste one or press Authorize SSO, then Show, Replace key or Disconnect it.
- **Download mode**, Manual or Vortex, kept in step with the on-page selector.
- **File list toggles** for Old, Update, Optional and Miscellaneous, also kept in step with the on-page panel.
- **Exclude mods containing**, the same keyword list as the on-page box.
- **Open the listing with translations excluded**, on by default, which adds Nexus's own translation filter when the popup opens a listing and hides translation mods on the page.
- **Refresh versions** re-fetches build numbers for the selected game and ignores the cache.
- **Check for Updates**, on by default: once a day it reads the public release list at [alkeari.com](https://alkeari.com/updates/nexus-mods-assistant.json) and shows a notice only when a newer version is out. Nothing else is sent.
- **Verbose console logging**, off by default, and **Clear cached Nexus data**, which purges the stored game list and cached responses.

## Compatibility

- **Where it runs.** Only on Nexus Mods: the catalog listing at `nexusmods.com/games/<game>/mods`, an individual mod's own page and mod lists in user profiles.
- **Every game, no allowlist.** A game with no publicly stated version anywhere gets no derived list, and the extension says so rather than inventing one.
- **What it talks to.** Nexus Mods, Steam's public endpoints, SteamCMD.net and alkeari.com (the update file, unless you turn that check off, and a game's saved counts when you pick a ranking). Nothing else.
- **Vortex mode needs a mod manager.** Vortex or Mod Organizer 2 must already be registered for `nxm://` links, or the link goes nowhere.
- **Free accounts still work.** Nexus limits API-generated download links to Premium members. Without one the extension takes the link from the download window Nexus shows on the mod's Files tab, and tells you when that fails.
- **Upgrading from 2.x.** Your target game, version range and date filter carry over the first time the popup opens.
- Not affiliated with, endorsed by, or connected to Nexus Mods, Valve, or any game publisher.

## Support

- Send bugs, ideas, praise and questions straight to Alkeari from the [Send Feedback form](https://alkeari.com/projects/nexus-mods-assistant/#send-feedback) on its alkeari.com page, with no account needed.
- Include the version from the popup header, your browser and its version, the exact page URL, and what you expected against what happened.

A layout report is far more useful with the URL: Nexus serves different markup to different pages and accounts.

## License

License terms are in the [Alkeari License Agreement](https://alkeari.com/license/).
