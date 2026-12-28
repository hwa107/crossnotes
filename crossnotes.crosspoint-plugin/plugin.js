// CrossNotes: edit one short note, stored in the plugin's own config.json on the reader's SD card.
// No credentials, no external network. Output paths are fixed, never user-chosen.
// User-facing messages are fixed friendly strings; error details are never shown.
// Everything lives inside the callback, so nothing leaks into the WebUI's global scope.
CrossPoint.registerPlugin(async (container, api) => {
  // The reader shows the plugin's README.md as its page, so every save also copies the note there.
  // Loading never writes anything: files are only written when the user presses Save Note.
  // An empty note restores this usage text.
  const README_DEFAULT = `Start writing notes by opening File Transfer on your device and visiting the URL it shows in a browser on your PC. Go to the Plugins tab and scroll down to the CrossNotes section and start writing!

Missing notes after an update? Go to the CrossNotes section in the Plugins tab and press Save Note to restore the notes.
`;

  // Colours, borders, fonts, the heading, the text box and the Save button come from the WebUI's own stylesheet,
  // so only spacing and the message boxes are styled here. The var(...) names are the WebUI's colour settings.
  const CSS = `
  /* Note: the text box */
  .crossnotes-area {
    display: block
  }

  /* Buttons: the same gap above Save Note and Save Settings */
  .crossnotes-btn,
  .crossnotes-settings-btn {
    margin-top: 12px
  }

  /* Status: the one message line, shared by the note and the settings */
  .crossnotes-status {
    margin: 16px 0 0;
    padding: 10px 14px;
    border: 1px solid;
    border-radius: 8px
  }
  .crossnotes-status:empty {
    display: none
  }
  .crossnotes-success {
    background: var(--accent-color-10);
    border-color: var(--success-color);
    color: var(--accent-hover-color)
  }
  .crossnotes-error {
    background: var(--danger-bg);
    border-color: var(--danger-border);
    color: var(--danger-hover)
  }
  .crossnotes-info {
    background: var(--bg);
    border-color: var(--border-color);
    color: var(--label-color)
  }

  /* Settings: the box and its heading */
  .crossnotes-settings {
    margin-top: 24px;
    padding: 2px 14px 14px;
    border: 1px solid var(--border-color);
    border-radius: 8px
  }
  .crossnotes-settings h3 {
    margin: 12px 0 4px;
    font-size: 17px
  }

  /* Options: one row each */
  .crossnotes-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    padding: 8px 0
  }
  .crossnotes-required {
    color: var(--danger-color)
  }

  /* Options: the on/off switch */
  .crossnotes-settings .toggle-switch {
    width: 40px;
    height: 22px
  }
  .crossnotes-settings .toggle-slider {
    border-radius: 22px
  }
  .crossnotes-settings .toggle-slider:before {
    width: 16px;
    height: 16px
  }
  .crossnotes-settings .toggle-switch input:checked + .toggle-slider:before {
    transform: translateX(18px)
  }

  /* Options: the screen size list */
  #plugin-container .crossnotes-settings select {
    min-height: 30px;
    padding: 4px 30px 4px 10px;
    font-size: 13px
  }

  /* Descriptions: the small text under an option, and the red warning */
  .crossnotes-hint {
    grid-column: 1 / -1;
    margin: 4px 0 0;
    font-size: .85em;
    color: var(--muted-color)
  }
  .crossnotes-warn {
    display: block;
    color: var(--danger-color)
  }
`;

  // The reader opens a README of at most 16 KB, and the note is copied there, so keep the note under that.
  const MAX_BYTES = 15000;

  // The quotes shipped with the plugin: a list of { text, author }. Read only, so a plugin update replaces it.
  const QUOTES_FILE = "quotes.json";

  // The note and settings are saved in config.json inside the plugin's own folder (api.dir).
  // A plugin update through the Plugin Hub keeps config.json.
  const CONFIG_DIR = "/";
  const CONFIG_FILE = "config.json";

  // Sleep image settings. The firmware shows /sleep.bmp (top of the SD card) ahead of the /sleep folder,
  // so the note is always displayed and never rotated with other wallpapers.
  const IMAGE_DIR = "/";
  const IMAGE_FILE = "sleep.bmp";

  // Supported screens (portrait size in pixels). To support another reader, add it here.
  const IMAGE_SCREENS = {
    x4: {
      label: "X4",
      width: 480,
      height: 800
    },
    x3: {
      label: "X3",
      width: 528,
      height: 792
    }
  };

  const MARKERS = {
    success: "✓ ",
    error: "✗ ",
    info: ""
  };

  // Built from the constants above only: no user data is ever placed into this list.
  const SCREEN_OPTIONS = Object.keys(IMAGE_SCREENS).map((id) => {
    return `<option value="${id}">${IMAGE_SCREENS[id].label}</option>`;
  }).join("");

  // Static markup only: no user data is ever placed into this string.
  // The labels, switches and Save button use the WebUI's own Settings page classes (setting-name, toggle-switch and so on).
  container.innerHTML = `
    <style>${CSS}</style>
    <h2>CrossNotes</h2>
    <textarea class="crossnotes-area" rows="15"></textarea>
    <button class="crossnotes-btn save-btn">Save Note</button>
    <p class="crossnotes-status"></p>
    <section class="crossnotes-settings">
      <h3>Settings</h3>
      <div class="crossnotes-row">
        <label class="setting-name" for="crossnotes-screen">Screen Size <span class="crossnotes-required">*</span></label>
        <span class="setting-control">
          <select id="crossnotes-screen" class="crossnotes-screen" required>
            <option value="">Choose…</option>
            ${SCREEN_OPTIONS}
          </select>
        </span>
        <p class="crossnotes-hint">Your reader's screen size, X4 is 480 x 800 and X3 is 528 x 792.</p>
      </div>
      <div class="crossnotes-row">
        <label class="setting-name" for="crossnotes-sleep-image">Sleep Image</label>
        <span class="setting-control">
          <label class="toggle-switch">
            <input type="checkbox" id="crossnotes-sleep-image" class="crossnotes-sleep-image">
            <span class="toggle-slider"></span>
          </label>
        </span>
        <p class="crossnotes-hint">
          <span class="crossnotes-warn">This will overwrite your /sleep.bmp!</span>
          Saving a note replaces the sleep image file /sleep.bmp, or removes it when Sleep Image and Random Quotes are both off, so please move your own sleep image into the /sleep folder first.
        </p>
      </div>
      <div class="crossnotes-row">
        <label class="setting-name" for="crossnotes-random-quotes">Random Quotes</label>
        <span class="setting-control">
          <label class="toggle-switch">
            <input type="checkbox" id="crossnotes-random-quotes" class="crossnotes-random-quotes">
            <span class="toggle-slider"></span>
          </label>
        </span>
        <p class="crossnotes-hint">
          <span class="crossnotes-warn">This will overwrite your /sleep.bmp!</span>
          Saving a note sets a random quote as the sleep image, so save an empty note whenever you want a new one, and if Sleep Image is on as well, your note is used instead unless it is empty.
        </p>
      </div>
      <div class="crossnotes-row">
        <label class="setting-name" for="crossnotes-invert-quote">Invert Quote Image</label>
        <span class="setting-control">
          <label class="toggle-switch">
            <input type="checkbox" id="crossnotes-invert-quote" class="crossnotes-invert-quote">
            <span class="toggle-slider"></span>
          </label>
        </span>
        <p class="crossnotes-hint">Draws the quote in white on a black page.</p>
      </div>
      <button class="crossnotes-settings-btn save-btn">Save Settings</button>
    </section>
  `;

  const area = container.querySelector(".crossnotes-area");
  const screenSelect = container.querySelector(".crossnotes-screen");
  const sleepToggle = container.querySelector(".crossnotes-sleep-image");
  const quoteToggle = container.querySelector(".crossnotes-random-quotes");
  const invertToggle = container.querySelector(".crossnotes-invert-quote");
  const saveNote = container.querySelector(".crossnotes-btn");
  const saveSettings = container.querySelector(".crossnotes-settings-btn");
  const status = container.querySelector(".crossnotes-status");

  // What config.json holds right now. Save Note writes the saved settings and Save Settings writes the saved note,
  // so each button only changes its own half of the file.
  let savedNote = "";
  let savedSettings = {
    screenSize: "",
    sleepImage: false,
    quoteImage: false,
    invertQuote: false
  };

  function encodeBase64Utf8(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = "";

    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }

    return btoa(binary);
  }

  function byteLength(value) {
    return new TextEncoder().encode(value).length;
  }

  // Splits text into lines that fit maxWidth. Respects line breaks and breaks very long words.
  function wrapText(ctx, text, maxWidth) {
    const lines = [];
    const paragraphs = text.replace(/\r\n?/g, "\n").split("\n");

    for (const paragraph of paragraphs) {
      let line = "";

      for (const word of paragraph.split(" ")) {
        const candidate = line === "" ? word : line + " " + word;

        if (ctx.measureText(candidate).width <= maxWidth) {
          line = candidate;
          continue;
        }

        if (line !== "") {
          lines.push(line);
        }

        line = "";

        for (const char of word) {
          if (line !== "" && ctx.measureText(line + char).width > maxWidth) {
            lines.push(line);
            line = "";
          }

          line += char;
        }
      }

      lines.push(line);
    }

    return lines;
  }

  // Shortens a line so that it plus an ellipsis fits maxWidth.
  function withEllipsis(ctx, line, maxWidth) {
    const chars = Array.from(line);

    while (chars.length > 0 && ctx.measureText(chars.join("") + "…").width > maxWidth) {
      chars.pop();
    }

    return chars.join("").trimEnd() + "…";
  }

  // The README shown on the reader: the note itself, or the usage text when empty.
  function readmeText(text) {
    return text.trim() === "" ? README_DEFAULT : text;
  }

  // Best effort: the note is already saved, so a failure here must not turn the save into an error.
  async function syncReadme(text) {
    if (!api.dir) {
      return;
    }

    try {
      await api.writeFile(api.dir + "/README.md", encodeBase64Utf8(readmeText(text)));
    } catch (err) {
      // Ignored on purpose.
    }
  }

  // Today's date from this browser, for the page header.
  function todayText() {
    return new Date().toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric"
    });
  }

  // Turns whatever config.json held into usable settings. Anything that is not on the list is ignored.
  function readSettings(raw) {
    const settings = raw && typeof raw === "object" ? raw : {};

    return {
      screenSize: Object.prototype.hasOwnProperty.call(IMAGE_SCREENS, settings.screenSize) ? settings.screenSize : "",
      sleepImage: settings.sleepImage === true,
      quoteImage: settings.quoteImage === true,
      invertQuote: settings.invertQuote === true
    };
  }

  // Shows settings in the controls.
  function applySettings(settings) {
    screenSelect.value = settings.screenSize;
    sleepToggle.checked = settings.sleepImage;
    quoteToggle.checked = settings.quoteImage;
    invertToggle.checked = settings.invertQuote;
  }

  // The settings as they are in the controls right now.
  function controlSettings() {
    return {
      screenSize: screenSelect.value,
      sleepImage: sleepToggle.checked,
      quoteImage: quoteToggle.checked,
      invertQuote: invertToggle.checked
    };
  }

  // The config file content: a note plus settings, so they come back next time.
  function configText(note, settings) {
    return JSON.stringify({
      note: note,
      settings: settings
    }, null, 2);
  }

  // Writes config.json. True only when the reader confirmed the write.
  async function writeConfig(note, settings) {
    if (!api.dir) {
      return false;
    }

    const out = await api.writeFile(api.dir + CONFIG_DIR + CONFIG_FILE, encodeBase64Utf8(configText(note, settings)));

    return Boolean(out && out.ok);
  }

  // Runs a save with its button busy: off and labelled "Saving…" meanwhile, then back to normal.
  // Whatever goes wrong inside work shows failMessage, so the work itself needs no try or catch.
  async function runSave(button, label, failMessage, work) {
    button.disabled = true;
    button.textContent = "Saving…";

    try {
      await work();
    } catch (err) {
      show(status, "error", failMessage);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  // Both save buttons off: nothing can be saved over a config that could not be read.
  function disableSaving() {
    saveNote.disabled = true;
    saveSettings.disabled = true;
  }

  function show(target, kind, message) {
    target.className = "crossnotes-status crossnotes-" + kind;
    target.setAttribute("role", kind === "error" ? "alert" : "status");
    target.textContent = MARKERS[kind] + message;
  }

  // A blank page at the exact screen size, filled with the paper colour. Returns its drawing context.
  function startPage(width, height, paper) {
    const canvas = document.createElement("canvas");

    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d");

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);

    return ctx;
  }

  // The finished page: its RGBA pixels, and whether the text had to be cut off.
  function finishPage(ctx, width, height, truncated) {
    return {
      pixels: ctx.getImageData(0, 0, width, height).data,
      truncated
    };
  }

  // Draws a notebook page at the exact screen size and returns the RGBA pixels.
  // Header: a black band with the date in white. Body: the note as plain text. Footer: a black rule and the name.
  function drawNote(text, width, height, icon) {
    const margin = 24;
    const inset = 12;
    const headerHeight = 64;
    const footerHeight = 40;
    const bodyGap = 20;
    const lineHeight = 34;
    const dateY = 40;
    const iconTop = 18;
    const ruleWidth = width - 2 * margin;
    const bodyTop = headerHeight + bodyGap;
    const bodyHeight = height - headerHeight - footerHeight - 2 * bodyGap;
    const maxLines = Math.max(1, Math.floor(bodyHeight / lineHeight));
    const ctx = startPage(width, height, "#fff");

    // Header: a black band, with the date in white.
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, width, headerHeight);

    ctx.fillStyle = "#fff";
    ctx.font = "22px sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(todayText(), width - margin, dateY);

    // Header icon (icon.svg, 31x40px): 12px from the left edge, 2px above the date's centre to look level.
    // The icon is black, so it is flipped to white for the black header. Left out if the file cannot be loaded.
    if (icon) {
      ctx.drawImage(invertedIcon(icon, 31, 40), inset, iconTop);
    }

    // Footer: a 2px black rule with the footer's height below it, and the name in dark grey.
    ctx.fillStyle = "#000";
    ctx.fillRect(margin, height - footerHeight, ruleWidth, 2);

    ctx.fillStyle = "#555";
    ctx.font = "20px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("CrossNotes", margin + inset, height - footerHeight / 2);

    // Body: the note, between the header and the footer, with space above and below.
    ctx.fillStyle = "#000";
    ctx.font = "26px sans-serif";
    ctx.textBaseline = "top";

    const lines = wrapText(ctx, text, ruleWidth);
    const truncated = lines.length > maxLines;
    const visible = lines.slice(0, maxLines);

    for (let i = 0; i < visible.length; i++) {
      ctx.fillText(visible[i], margin, bodyTop + i * lineHeight);
    }

    // A cut-off note ends with "…" on its own line, right-aligned, in the space between the last line and the footer rule.
    // That space is at least 20px on every screen, so the dots sit 12px above the rule, and 12px in from the rule's right end like the footer name on the left.
    if (truncated) {
      ctx.textAlign = "right";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("…", width - margin - inset, height - footerHeight - inset);
    }

    return finishPage(ctx, width, height, truncated);
  }

  // The icon is black, so it shows on a white page. For a black page (the note header, an inverted quote), draw it on its own small canvas
  // and flip the colours to white. The transparent pixels stay transparent.
  function invertedIcon(icon, width, height) {
    const canvas = document.createElement("canvas");

    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d");

    ctx.drawImage(icon, 0, 0, width, height);

    const image = ctx.getImageData(0, 0, width, height);

    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = 255 - image.data[i];
      image.data[i + 1] = 255 - image.data[i + 1];
      image.data[i + 2] = 255 - image.data[i + 2];
    }

    ctx.putImageData(image, 0, 0);

    return canvas;
  }

  // Draws a quote on a blank page at the exact screen size and returns the RGBA pixels.
  // Two black frames surround the page, a thick outer one and a thin inner one, set in from the screen's edge.
  // The quote is centred on the page in italics, line by line. The author is smaller and right-aligned to the quote's box.
  // The icon, in black and 1.5 times its own size (47x60px), sits centred at the bottom, 20px above the inner frame.
  // It is left out if it cannot be loaded. When invert is true, everything is drawn in white on a black page.
  function drawQuote(quote, width, height, icon, invert) {
    const margin = 54;
    const lineHeight = 42;
    const authorGap = 24;
    const authorHeight = 30;
    const iconWidth = 47;
    const iconHeight = 60;
    const iconGap = 20;
    const maxWidth = width - 2 * margin;
    const paper = invert ? "#000" : "#fff";
    const ink = invert ? "#fff" : "#000";
    const authorInk = invert ? "#aaa" : "#555";

    // Outer frame: 6px thick, 20px in from the edge. Inner frame: 2px thick, 6px inside the outer one.
    const frames = [
      {
        inset: 20,
        thickness: 6
      },
      {
        inset: 32,
        thickness: 2
      }
    ];

    // The quote is centred on the page, so keep the space the icon uses at the bottom free at the top as well.
    const innerEdge = frames[1].inset + frames[1].thickness;
    const maxLines = Math.max(1, Math.floor((height - 2 * (innerEdge + iconGap + iconHeight) - authorGap - authorHeight) / lineHeight));

    const ctx = startPage(width, height, paper);

    for (const frame of frames) {
      const inner = frame.inset + frame.thickness;

      ctx.fillStyle = ink;
      ctx.fillRect(frame.inset, frame.inset, width - 2 * frame.inset, height - 2 * frame.inset);

      ctx.fillStyle = paper;
      ctx.fillRect(inner, inner, width - 2 * inner, height - 2 * inner);
    }

    ctx.fillStyle = ink;
    ctx.font = "italic 30px sans-serif";
    ctx.textBaseline = "top";

    const lines = wrapText(ctx, quote.text, maxWidth);
    const truncated = lines.length > maxLines;
    const visible = lines.slice(0, maxLines);

    if (truncated) {
      visible[maxLines - 1] = withEllipsis(ctx, visible[maxLines - 1], maxWidth);
    }

    let boxWidth = 0;

    for (const line of visible) {
      boxWidth = Math.max(boxWidth, ctx.measureText(line).width);
    }

    ctx.font = "22px sans-serif";

    let author = "\u2014 " + quote.author;

    if (ctx.measureText(author).width > maxWidth) {
      author = withEllipsis(ctx, author, maxWidth);
    }

    boxWidth = Math.max(boxWidth, ctx.measureText(author).width);

    const blockHeight = visible.length * lineHeight + authorGap + authorHeight;
    const blockTop = Math.round((height - blockHeight) / 2);
    const boxRight = Math.round((width + boxWidth) / 2);
    const authorInset = ctx.measureText("M").width;

    // Icon, centred at the bottom with 20px of space above the inner frame. It is black, so it is flipped to white on a black page.
    if (icon) {
      ctx.drawImage(invert ? invertedIcon(icon, iconWidth, iconHeight) : icon, Math.round((width - iconWidth) / 2), height - innerEdge - iconGap - iconHeight, iconWidth, iconHeight);
    }

    // Quote, centred line by line.
    ctx.font = "italic 30px sans-serif";
    ctx.textAlign = "center";

    for (let i = 0; i < visible.length; i++) {
      ctx.fillText(visible[i], width / 2, blockTop + i * lineHeight);
    }

    // Author, right-aligned to the quote's box in grey, one character in from its right edge.
    ctx.fillStyle = authorInk;
    ctx.font = "22px sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(author, boxRight - authorInset, blockTop + visible.length * lineHeight + authorGap);

    return finishPage(ctx, width, height, truncated);
  }

  // Fetches a file that ships in the plugin folder. Throws when the reader has no plugin file route.
  function fetchPluginFile(name) {
    if (!api.pluginFile) {
      throw new Error("No plugin file route.");
    }

    return fetch(api.pluginFile(name));
  }

  // Picks one random quote from quotes.json.
  // Resolves to undefined when the file cannot be read or holds no usable quote, so a bad file never breaks a save.
  async function loadQuote() {
    try {
      const res = await fetchPluginFile(QUOTES_FILE);

      if (!res.ok) {
        return undefined;
      }

      const list = JSON.parse(await res.text());
      const usable = Array.isArray(list) ? list.filter((item) => {
        return item && typeof item.text === "string" && item.text.trim() !== "" && typeof item.author === "string" && item.author.trim() !== "";
      }) : [];

      if (usable.length === 0) {
        return undefined;
      }

      return usable[Math.floor(Math.random() * usable.length)];
    } catch (err) {
      return undefined;
    }
  }

  // Encodes RGBA pixels as an uncompressed 2-bit BMP: four grey tones, rows stored bottom-up.
  function encodeBmp(rgba, width, height) {
    const rowBytes = Math.ceil(width * 2 / 32) * 4;
    const dataSize = rowBytes * height;
    const dataOffset = 14 + 40 + 16;
    const bytes = new Uint8Array(dataOffset + dataSize);
    const view = new DataView(bytes.buffer);

    bytes[0] = 0x42;
    bytes[1] = 0x4d;
    view.setUint32(2, bytes.length, true);
    view.setUint32(10, dataOffset, true);
    view.setUint32(14, 40, true);
    view.setInt32(18, width, true);
    view.setInt32(22, height, true);
    view.setUint16(26, 1, true);
    view.setUint16(28, 2, true);
    view.setUint32(34, dataSize, true);
    view.setInt32(38, 2835, true);
    view.setInt32(42, 2835, true);
    view.setUint32(46, 4, true);
    view.setUint32(50, 4, true);

    // Palette, darkest to lightest (blue, green, red, unused): black, 85, 170, white.
    bytes.set([0, 0, 0, 0, 85, 85, 85, 0, 170, 170, 170, 0, 255, 255, 255, 0], 54);

    for (let y = 0; y < height; y++) {
      const rowStart = dataOffset + (height - 1 - y) * rowBytes;

      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const brightness = (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
        const tone = Math.round(brightness / 85);

        bytes[rowStart + (x >> 2)] |= tone << (6 - 2 * (x & 3));
      }
    }

    return bytes;
  }

  function postImage(blob, dir, file) {
    const form = new FormData();

    form.append("file", blob, file);

    return fetch("/upload?path=" + encodeURIComponent(dir) + "&overwrite=1", {
      method: "POST",
      body: form
    });
  }

  // True or false from the folder listing, or undefined when the listing cannot be read.
  async function imageExists(dir, file) {
    const listing = await fetch("/api/files?path=" + encodeURIComponent(dir));

    if (!listing.ok) {
      return undefined;
    }

    return (await listing.json()).some((entry) => !entry.isDirectory && entry.name.toLowerCase() === file);
  }

  // Removes an image file if it exists. Returns "removed", "none" (nothing to remove) or "failed".
  async function removeImage(dir, file) {
    try {
      if ((await imageExists(dir, file)) === false) {
        return "none";
      }

      const res = await fetch("/delete", {
        method: "POST",
        body: new URLSearchParams({
          path: (dir === "/" ? "" : dir) + "/" + file
        })
      });

      return res.ok ? "removed" : "failed";
    } catch (err) {
      return "failed";
    }
  }

  // Loads a picture that ships in the plugin folder. It must sit at the top level: the reader refuses file names with a slash.
  // Resolves to undefined when it cannot be loaded, so a missing picture never breaks a save.
  function loadImage(file) {
    return new Promise((resolve) => {
      if (!api.pluginFile) {
        resolve(undefined);
        return;
      }

      const img = new Image();

      img.onload = () => resolve(img);
      img.onerror = () => resolve(undefined);
      img.src = api.pluginFile(file);
    });
  }

  // Returns { saved, truncated }: whether the image was uploaded, and whether the text was cut off to fit.
  // draw(width, height, icon) returns the page: the note or a quote.
  async function createSleepImage(screen, draw) {
    let saved = false;
    let truncated = false;

    if (!screen) {
      return {
        saved,
        truncated
      };
    }

    try {
      const icon = await loadImage("icon.svg");
      const page = draw(screen.width, screen.height, icon);
      const bmp = new Blob([encodeBmp(page.pixels, screen.width, screen.height)], {
        type: "image/bmp"
      });

      saved = (await postImage(bmp, IMAGE_DIR, IMAGE_FILE)).ok;
      truncated = page.truncated;
    } catch (err) {
      saved = false;
      truncated = false;
    }

    return {
      saved,
      truncated
    };
  }

  // One status line: its kind (success or error) and its message.
  function outcome(kind, message) {
    return {
      kind,
      message
    };
  }

  // Makes, replaces or removes /sleep.bmp after a note is saved, following the saved settings, and returns the status to show.
  async function updateSleepImage(text, screen) {
    // Sleep Image on and a note with text: the note becomes the sleep image.
    if (savedSettings.sleepImage && text.trim() !== "") {
      const image = await createSleepImage(screen, (width, height, icon) => drawNote(text, width, height, icon));

      if (image.saved && image.truncated) {
        return outcome("success", "Note saved, but the image was truncated to fit the screen.");
      }

      if (image.saved) {
        return outcome("success", "Note and image saved successfully.");
      }

      return outcome("error", "Note saved, but the image failed.");
    }

    // Random Quotes on, and no note image was made (Sleep Image is off, or the note is empty): a random quote becomes the sleep image.
    // If the quote image cannot be made, /sleep.bmp is removed as if Random Quotes were off, and the setting stays on.
    if (savedSettings.quoteImage) {
      const quote = await loadQuote();
      const image = quote ? await createSleepImage(screen, (width, height, icon) => drawQuote(quote, width, height, icon, savedSettings.invertQuote)) : undefined;

      if (image && image.saved) {
        return outcome("success", "Note saved, and a quote was set as your sleep image.");
      }

      const gone = await removeImage(IMAGE_DIR, IMAGE_FILE);

      if (gone === "failed") {
        return outcome("error", "Note saved, but couldn't make a quote image or remove the old sleep image.");
      }

      return outcome("error", "Note saved, but couldn't make a quote image.");
    }

    // No image wanted (Sleep Image and Random Quotes are both off, or the note is empty): remove any old /sleep.bmp.
    const removed = await removeImage(IMAGE_DIR, IMAGE_FILE);

    if (removed === "removed") {
      return outcome("success", "Note saved, and the sleep image was removed.");
    }

    if (removed === "failed") {
      return outcome("error", "Note saved, but couldn't remove the sleep image.");
    }

    return outcome("success", "Note saved successfully.");
  }

  try {
    const res = await fetchPluginFile(CONFIG_FILE);

    if (res.ok) {
      const config = JSON.parse(await res.text());
      savedNote = config && typeof config.note === "string" ? config.note : "";
      savedSettings = readSettings(config && config.settings);

      if (savedNote.trim() === "") {
        show(status, "info", "No saved note yet, so type something and save it.");
      } else {
        area.value = savedNote;
        show(status, "success", "Note loaded successfully.");
      }

      applySettings(savedSettings);
    } else if (res.status === 404) {
      show(status, "info", "No saved note yet, so type something and save it.");
    } else {
      // A real failure: do not let an empty box overwrite an unreadable config.
      disableSaving();
      show(status, "error", "Couldn't load note and settings, so please reload the page.");
    }
  } catch (err) {
    disableSaving();
    show(status, "error", "Couldn't load note and settings, so please reload the page.");
  }

  // Saves the note only. The sleep image follows the saved settings, not whatever the controls show now.
  saveNote.onclick = async () => {
    const text = area.value;
    const screen = IMAGE_SCREENS[savedSettings.screenSize];

    if (byteLength(text) > MAX_BYTES) {
      show(status, "error", "Note is too long, so please shorten it.");
      return;
    }

    // The screen size is only needed when an image is going to be made.
    if ((savedSettings.sleepImage || savedSettings.quoteImage) && !screen) {
      show(status, "error", "Please choose a screen size in Settings and save it.");
      return;
    }

    await runSave(saveNote, "Save Note", "Couldn't save note, so please try again.", async () => {
      const written = await writeConfig(text, savedSettings);

      if (!written) {
        show(status, "error", "Couldn't save note, so please try again.");
        return;
      }

      savedNote = text;

      await syncReadme(text);

      const result = await updateSleepImage(text, screen);

      show(status, result.kind, result.message);
    });
  };

  // Saves the settings only: the note and the sleep image on the reader are left alone.
  saveSettings.onclick = async () => {
    const settings = controlSettings();

    if (settings.screenSize === "") {
      show(status, "error", "Please choose a screen size.");
      return;
    }

    await runSave(saveSettings, "Save Settings", "Couldn't save settings, so please try again.", async () => {
      const written = await writeConfig(savedNote, settings);

      if (!written) {
        show(status, "error", "Couldn't save settings, so please try again.");
        return;
      }

      savedSettings = settings;
      show(status, "success", "Settings saved successfully.");
    });
  };
});
