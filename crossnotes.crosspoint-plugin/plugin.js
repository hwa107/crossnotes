// CrossNotes: edit one plain-text note file on the reader's SD card.
// No credentials, no external network. Output path is fixed, never user-chosen.
// User-facing messages are fixed friendly strings; error details are never shown.
// Everything lives inside the callback, so nothing leaks into the WebUI's global scope.
CrossPoint.registerPlugin(async (container, api) => {
  // api.writeFile requests are small, so cap the UTF-8 text conservatively.
  const MAX_BYTES = 24000;

  // Note settings. The note is saved as a plain-text file in the /Notes folder.
  const NOTES_DIR = "/Notes";
  const NOTES_FILE = "crossnotes.txt";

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

  const CSS = `
  .crossnotes-area {
    box-sizing: border-box;
    width: 100%;
    padding: .6em;
    border: 1px solid #9aa0a6;
    border-radius: 6px;
    font: inherit;
    margin-bottom: 1.2em
  }
  .crossnotes-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center
  }
  .crossnotes-check {
    margin-right: 1.8em
  }
  .crossnotes-hint {
    margin: .8em 0 0;
    font-size: .85em;
    color: #5f6368
  }
  .crossnotes-warn {
    display: block;
    color: #d93025
  }
  .crossnotes-inline {
    display: inline-flex;
    align-items: center
  }
  .crossnotes-radio {
    margin-left: .8em
  }
  .crossnotes-radio:has(input:disabled) {
    opacity: .5
  }
  .crossnotes-btn {
    margin-top: 1.8em;
    padding: .55em 1.2em;
    border: 0;
    border-radius: 6px;
    background: #1a73e8;
    color: #fff;
    font: inherit;
    font-weight: 600;
    cursor: pointer
  }
  .crossnotes-btn:hover {
    background: #1558b0
  }
  .crossnotes-btn:focus-visible {
    outline: 3px solid #8ab4f8;
    outline-offset: 2px
  }
  .crossnotes-btn:disabled {
    background: #9aa0a6;
    cursor: not-allowed
  }
  .crossnotes-status {
    box-sizing: border-box;
    margin: 1.2em 0 0;
    padding: .5em .8em;
    border: 1px solid;
    border-radius: 6px
  }
  .crossnotes-status:empty {
    display: none
  }
  .crossnotes-success {
    background: #e6f4ea;
    border-color: #1e8e3e;
    color: #0d4f1f
  }
  .crossnotes-error {
    background: #fce8e6;
    border-color: #d93025;
    color: #8c1d18
  }
  .crossnotes-info {
    background: #f1f3f4;
    border-color: #9aa0a6;
    color: #3c4043
  }
`;

  const MARKERS = {
    success: "✓ ",
    error: "✗ ",
    info: ""
  };

  // Built from the constants above only: no user data is ever placed into these radio buttons.
  // They start disabled, because the checkbox starts unchecked.
  const SCREEN_RADIOS = Object.keys(IMAGE_SCREENS).map((id) => {
    const screen = IMAGE_SCREENS[id];

    return `
        <label class="crossnotes-radio">
          <input type="radio" name="crossnotes-screen" value="${id}" class="crossnotes-screen" disabled>
          ${screen.label}
        </label>`;
  }).join("");

  // Static markup only: no user data is ever placed into this string.
  container.innerHTML = `
    <style>${CSS}</style>
    <h3>CrossNotes</h3>
    <textarea class="crossnotes-area" rows="10"></textarea>
    <div class="crossnotes-row">
      <label class="crossnotes-check">
        <input type="checkbox" class="crossnotes-image">
        Also save as a sleep image.
      </label>
      <span class="crossnotes-inline" role="radiogroup">
        Screen for:${SCREEN_RADIOS}
      </span>
    </div>
    <p class="crossnotes-hint">
      <span class="crossnotes-warn">This will overwrite /sleep.bmp!</span>
      Saving without the box ticked or with an empty note also removes it, so move your own sleep image into the /sleep folder first.
    </p>
    <div class="crossnotes-row">
      <button class="crossnotes-btn">Save Note</button>
    </div>
    <p class="crossnotes-status"></p>
  `;

  const area = container.querySelector(".crossnotes-area");
  const makeImage = container.querySelector(".crossnotes-image");
  const screenRadios = Array.from(container.querySelectorAll(".crossnotes-screen"));
  const save = container.querySelector(".crossnotes-btn");
  const status = container.querySelector(".crossnotes-status");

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

  // Today's date from this browser, for the page header.
  function todayText() {
    return new Date().toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric"
    });
  }

  // Unchecked box: the radios are disabled and cleared. Checked box: enabled and required.
  function updateScreenChoice() {
    for (const radio of screenRadios) {
      radio.disabled = !makeImage.checked;
      radio.required = makeImage.checked;

      if (!makeImage.checked) {
        radio.checked = false;
      }
    }
  }

  function show(kind, message) {
    status.className = "crossnotes-status crossnotes-" + kind;
    status.setAttribute("role", kind === "error" ? "alert" : "status");
    status.textContent = MARKERS[kind] + message;
  }

  // Draws a notebook page at the exact screen size and returns the RGBA pixels.
  // Header: a black band with the date in white. Body: the note as plain text. Footer: a black rule and the name.
  function drawNote(text, width, height) {
    const canvas = document.createElement("canvas");

    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d");
    const ruleWidth = width - 2 * 24;

    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);

    // Header: a 64px black band, with the date in white.
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, width, 64);

    ctx.fillStyle = "#fff";
    ctx.font = "22px sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(todayText(), width - 24, 40);

    // Footer: a 2px black rule with 40px below it, and the name in dark grey.
    ctx.fillStyle = "#000";
    ctx.fillRect(24, height - 40, ruleWidth, 2);

    ctx.fillStyle = "#555";
    ctx.font = "20px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("CrossNotes", 24 + 12, height - 20);

    // Body: the note, between the header and the footer, with 20px of space above and below.
    ctx.fillStyle = "#000";
    ctx.font = "26px sans-serif";
    ctx.textBaseline = "top";

    const bodyTop = 64 + 20;
    const bodyHeight = height - 64 - 40 - 2 * 20;
    const maxWidth = ruleWidth;
    const maxLines = Math.max(1, Math.floor(bodyHeight / 34));
    const lines = wrapText(ctx, text, maxWidth);
    const truncated = lines.length > maxLines;
    const visible = lines.slice(0, maxLines);

    if (truncated) {
      visible[maxLines - 1] = withEllipsis(ctx, visible[maxLines - 1], maxWidth);
    }

    for (let i = 0; i < visible.length; i++) {
      ctx.fillText(visible[i], 24, bodyTop + i * 34);
    }

    return { pixels: ctx.getImageData(0, 0, width, height).data, truncated };
  }

  // Encodes RGBA pixels as an uncompressed 2-bit BMP: four grey tones, rows stored bottom-up.
  function encodeBmp2(rgba, width, height) {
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

  function postImage(bytes) {
    const form = new FormData();

    form.append("file", new Blob([bytes], { type: "image/bmp" }), IMAGE_FILE);

    return fetch("/upload?path=" + encodeURIComponent(IMAGE_DIR) + "&overwrite=1", {
      method: "POST",
      body: form
    });
  }

  // Removes /sleep.bmp if it exists. Returns "removed", "none" (nothing to remove) or "failed".
  async function removeSleepImage() {
    try {
      const listing = await fetch("/api/files?path=" + encodeURIComponent(IMAGE_DIR));

      if (listing.ok) {
        const entries = await listing.json();
        const found = entries.some((entry) => !entry.isDirectory && entry.name.toLowerCase() === IMAGE_FILE);

        if (!found) {
          return "none";
        }
      }

      const res = await fetch("/delete", {
        method: "POST",
        body: new URLSearchParams({ path: IMAGE_DIR + IMAGE_FILE })
      });

      return res.ok ? "removed" : "failed";
    } catch (err) {
      return "failed";
    }
  }

  // Returns { state: "saved" | "failed", truncated }.
  async function createSleepImage(text) {
    const chosen = screenRadios.find((radio) => radio.checked);
    const screen = chosen ? IMAGE_SCREENS[chosen.value] : undefined;

    if (!screen) {
      return { state: "failed", truncated: false };
    }

    try {
      const { pixels, truncated } = drawNote(text, screen.width, screen.height);
      const uploaded = (await postImage(encodeBmp2(pixels, screen.width, screen.height))).ok;

      return { state: uploaded ? "saved" : "failed", truncated };
    } catch (err) {
      return { state: "failed", truncated: false };
    }
  }

  try {
    const res = await fetch("/download?path=" + encodeURIComponent(NOTES_DIR + "/" + NOTES_FILE));

    if (res.ok) {
      const saved = await res.text();

      if (saved.trim() === "") {
        show("info", "No saved note yet. Type something and save it.");
      } else {
        area.value = saved;
        show("success", "Note loaded successfully.");
      }
    } else if (res.status === 404) {
      show("info", "No saved note yet. Type something and save it.");
    } else {
      // A real failure: do not let an empty box overwrite an unreadable note.
      save.disabled = true;
      show("error", "Couldn't load note. Please reload the page.");
    }
  } catch (err) {
    save.disabled = true;
    show("error", "Couldn't load note. Please reload the page.");
  }

  makeImage.onchange = updateScreenChoice;
  updateScreenChoice();

  save.onclick = async () => {
    const text = area.value;
    const empty = text.trim() === "";

    if (byteLength(text) > MAX_BYTES) {
      show("error", "Note is too long.");
      return;
    }

    if (makeImage.checked && !empty && !screenRadios.some((radio) => radio.checked)) {
      show("error", "Please choose a screen.");
      return;
    }

    save.disabled = true;
    save.textContent = "Saving…";

    try {
      // api.writeFile cannot send an empty file, so an empty note is saved as a single new line.
      const out = await api.writeFile(NOTES_DIR + "/" + NOTES_FILE, encodeBase64Utf8(empty ? "\n" : text));

      if (!(out && out.ok)) {
        show("error", "Couldn't save note. Please try again.");
        return;
      }

      if (makeImage.checked && !empty) {
        const image = await createSleepImage(text);

        if (image.state === "saved" && image.truncated) {
          show("success", "Note saved. Image truncated to fit the screen.");
        } else if (image.state === "saved") {
          show("success", "Note and image saved successfully.");
        } else {
          show("error", "Note saved, but the image failed.");
        }

        return;
      }

      // No image wanted (box unticked or empty note): remove any old /sleep.bmp.
      const removed = await removeSleepImage();

      if (removed === "removed") {
        show("success", "Note saved. Sleep image removed.");
      } else if (removed === "failed") {
        show("error", "Note saved, but couldn't remove the sleep image.");
      } else {
        show("success", "Note saved successfully.");
      }
    } catch (err) {
      show("error", "Couldn't save note. Please try again.");
    } finally {
      save.disabled = false;
      save.textContent = "Save Note";
    }
  };
});
