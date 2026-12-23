# CrossNotes

A note-taking plugin for [CrossPoint](https://github.com/crosspoint-reader/crosspoint-reader) readers.

Write a short note in your browser, and it shows on the reader's plugin page. You can also turn the note into a sleep screen image.

## Requirements

- A CrossPoint reader with plugins enabled (plugin API 1 or newer).
- A PC or phone on the same network, to open the reader's WebUI.

## Install

Copy the contents of `crossnotes.crosspoint-plugin/` to `/plugins/crossnotes/` on the reader's SD card (`/.crosspoint/plugins/crossnotes/` also works). The folder needs `manifest.json`, `plugin.js`, `README.md` and `icon.svg` at its top level.

When you update by hand, copy the new files over the old ones. Do not delete the folder first, because your note is saved inside it. Removing the plugin deletes the note too.

## How to use

- Open the reader's WebUI and find CrossNotes in the Plugins tab.
- Scroll to the CrossNotes card, type your note, and press **Save Note**.
- Your note is saved in `config.json` in the plugin's own folder, created the first time you save. Keep it short, up to about 15 KB.
- The plugin page on the reader shows your latest note. If the note is empty, it shows the plugin's usage text instead.
- Your sleep image choices (the box and the screen) are saved with the note and come back next time.
- Nothing is written until you press **Save Note**. If the reader page shows the usage text after an update, open CrossNotes in the WebUI and press **Save Note** to put your note back.

## Sleep image (optional)

- To also use the note as a sleep image, tick "Also save as a sleep image", choose your screen (X4 or X3), then press **Save Note**.
- The note is drawn as a notebook page and saved to `/sleep.bmp`. To show it, set Sleep Screen to Custom on the reader.
- **Warning:** this overwrites `/sleep.bmp`, so move your own sleep image into the `/sleep` folder before pressing **Save Note**.
- Saving with the box unticked, or with an empty note, removes `/sleep.bmp`.

## Limits

- One note, so each save replaces the whole note, and it is at most 15,000 bytes.
- A note longer than one screen is cut off with `...` in the image, but the saved note keeps all of it.
- Editing works from the browser WebUI only.
- If `config.json` exists but cannot be read, Save is turned off so an empty box cannot overwrite it.

## Privacy

Anyone who can open the reader's WebUI can read and change your note, so do not store secrets in it.

## Development

This repository holds the plugin and its tooling. The installable payload is only `crossnotes.crosspoint-plugin/`; everything else is for development.

    python -m unittest discover -s tests -v
    node --test tests/test_plugin_js.mjs
    python tools/validate_plugin.py --repository . --tag v0.2.0 --output dist

### Release (owner-authorized only)

1. Bump `version` in the manifest; commit.
2. Tag `vMAJOR.MINOR.PATCH` matching the manifest. Never move or reuse a tag.
3. Create a draft Release, attach the validated ZIP, then publish it as a stable (non-draft, non-prerelease) Release. Enable release immutability in repo settings.
4. Make the repo public with the topic `crosspoint-plugin`.
