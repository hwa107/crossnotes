# CrossNotes

A note-taking plugin for [CrossPoint](https://github.com/crosspoint-reader/crosspoint-reader) readers.

Write a short note in your browser, and it shows on the reader's plugin page. You can also turn the note into a sleep image, or set a random quote as your sleep image.

## Requirements

- A CrossPoint reader version 2.0.0 or later, with the Plugin System enabled.
- A PC or phone on the same network, to open the reader's WebUI.

## Install

Install CrossNotes through the [Plugin Hub](https://github.com/crosspoint-reader/crosspoint-plugin-hub):

1. On the reader, open Home, then Plugins, and install Plugin Hub if it is offered.
2. Open the Plugin Hub in your browser, find CrossNotes in the Community Plugins list, and press Install.

To update, open the Plugin Hub again and press Update. Removing the plugin will delete the note, so copy it somewhere first if you want to keep it.

## How to use

1. On the reader, open File Transfer and visit the URL it shows in a browser on your PC.
2. Go to the Plugins tab and scroll down to the CrossNotes section.
3. Type your note and press **Save Note**.

After you save:
- The note is stored in `config.json` in the plugin's own folder.
- The reader's plugin page for CrossNotes shows your latest note. If you save an empty note, it shows the plugin's usage text again.
- Your note and settings stay saved after you reload the page or update the plugin.

Missing note after an update? Go to the CrossNotes section in the Plugins tab and press **Save Note** to restore the note on the reader's plugin page.

## Settings

Below the note is a Settings box with its own **Save Settings** button. Saving settings only stores the settings, and never changes your note, the plugin page or `/sleep.bmp`. Likewise, **Save Note** never stores the settings, and it uses the settings you last saved.

- **Screen Size:** Your reader's screen, so please choose X4 (480 x 800) or X3 (528 x 792). This option is required if you want CrossNotes to set sleep images.
- **Sleep Image:** Turns your note into the sleep image.
- **Random Quotes:** Sets a random quote as the sleep image.
- **Invert Quote Image:** Draws the quote in white on a black page.

**Tip:** To show your own sleep images, put them in the `/sleep` folder and set Sleep Screen to Custom in the reader's settings, then turn off both **Sleep Image** and **Random Quotes** in the CrossNotes settings.

## Sleep Image (Optional)

Draws your note as a notebook page and uses it as the sleep image.

1. Choose your **Screen Size** and turn on **Sleep Image**, then press **Save Settings**.
2. Type a note and press **Save Note**.

The image is saved as `/sleep.bmp` at the root of the SD card. To show it, set Sleep Screen to Custom on the reader.

- **Warning:** This overwrites `/sleep.bmp`. If you use your own sleep image, move it into the `/sleep` folder before you press **Save Note**.
- Saving with both Sleep Image and Random Quotes off removes `/sleep.bmp`, and so does saving an empty note with only Sleep Image on.

## Random Quotes (Optional)

Draws a random quote on a framed page, with its author below, and uses it as the sleep image.

1. Choose your **Screen Size** and turn on **Random Quotes**, then press **Save Settings**.
2. Press **Save Note**, with or without a note. Save an empty note whenever you want a new quote.

The image is saved as `/sleep.bmp` at the root of the SD card. To show it, set Sleep Screen to Custom on the reader.

- **Warning:** This overwrites `/sleep.bmp`. If you use your own sleep image, move it into the `/sleep` folder before you press **Save Note**.
- If Sleep Image is on too, a note with text takes priority and is drawn as the notebook page, and a quote is used only when the note is empty.

## Limits

- There is one note. Each save replaces the whole note, and it can hold about 2,500 English words, so keep it short. Other languages and emoji take more space per character, so they fit fewer words.
- A note that is longer than one screen is cut off with an ellipsis in the sleep image. The saved note still keeps all of it.
- Editing works from the browser WebUI only, not on the reader itself.
- If `config.json` exists but cannot be read, Save is turned off, so an empty box can never overwrite your note.

## Privacy

The note is stored as plain text on the reader's SD card. Anyone who can open the reader's WebUI, or who has the SD card, can read and change it, so do not store passwords or other secrets in it.

## AI disclosure

This project was written with AI. The code, tests and documentation were produced with Claude Code, an AI coding assistant from Anthropic. The author directed the work, reviewed the changes and tested the plugin.

## License

MIT, see [LICENSE](LICENSE).
