// CrossNotes: edit one plain-text note file on the reader's SD card.
// No credentials, no external network. Output path is fixed, never user-chosen.
// User-facing messages are fixed friendly strings; error details are never shown.
// Everything lives inside the callback, so nothing leaks into the WebUI's global scope.
CrossPoint.registerPlugin(async (container, api) => {
  const NOTES_PATH = "/Notes/crossnotes.txt";
  const MAX_BYTES = 24000;  // api.writeFile requests are small, so cap the UTF-8 text conservatively.

  const CSS = `
  .crossnotes-area {
    box-sizing: border-box;
    width: 100%;
    padding: .6em;
    border: 1px solid #9aa0a6;
    border-radius: 6px;
    font: inherit
  }
  .crossnotes-btn {
    margin-top: .6em;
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
    margin: .6em 0 0;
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

  // Static markup only: no user data is ever placed into this string.
  container.innerHTML = `
    <style>${CSS}</style>
    <h3>CrossNotes</h3>
    <textarea class="crossnotes-area" rows="12"></textarea>
    <button class="crossnotes-btn">Save note</button>
    <p class="crossnotes-status"></p>
  `;

  const area = container.querySelector(".crossnotes-area");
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

  function show(kind, message) {
    status.className = "crossnotes-status crossnotes-" + kind;
    status.setAttribute("role", kind === "error" ? "alert" : "status");
    status.textContent = MARKERS[kind] + message;
  }

  try {
    const res = await fetch("/download?path=" + encodeURIComponent(NOTES_PATH));

    if (res.ok) {
      area.value = await res.text();
      show("success", "Note loaded successfully.");
    } else if (res.status === 404) {
      show("info", "No saved note yet. Type something and save it.");
    } else {
      // A real failure: do not let an empty box overwrite an unreadable note.
      save.disabled = true;
      show("error", "Couldn't load your note. Please reload the page to try again.");
    }
  } catch (err) {
    save.disabled = true;
    show("error", "Couldn't load your note. Please reload the page to try again.");
  }

  save.onclick = async () => {
    const text = area.value;

    if (byteLength(text) > MAX_BYTES) {
      show("error", "Your note is too long to save. Please shorten it.");
      return;
    }

    save.disabled = true;
    save.textContent = "Saving…";
    
    try {
      const out = await api.writeFile(NOTES_PATH, encodeBase64Utf8(text));
      if (out && out.ok) {
        show("success", "Note saved successfully.");
      } else {
        show("error", "Couldn't save your note. Please try again.");
      }
    } catch (err) {
      show("error", "Couldn't save your note. Please try again.");
    } finally {
      save.disabled = false;
      save.textContent = "Save note";
    }
  };
});
