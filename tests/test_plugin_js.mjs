import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const SRC = fs.readFileSync("crossnotes.crosspoint-plugin/plugin.js", "utf8");

function el(tag) {
  return {
    tag,
    textContent: "",
    value: "",
    className: "",
    disabled: false,
    checked: false,
    required: false,
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
  };
}

// Minimal fake container: the plugin sets innerHTML once, then looks elements up by class.
function makeContainer() {
  const els = {
    ".crossnotes-area": el("textarea"),
    ".crossnotes-image": el("input"),
    ".crossnotes-btn": el("button"),
    ".crossnotes-status": el("p"),
  };

  const radios = [el("input"), el("input")];

  radios[0].value = "x4";
  radios[1].value = "x3";

  return {
    els,
    radios,
    html: "",
    set innerHTML(value) {
      this.html = value;
    },
    get innerHTML() {
      return this.html;
    },
    querySelector(selector) {
      return els[selector] ?? null;
    },
    querySelectorAll(selector) {
      return selector === ".crossnotes-screen" ? radios : [];
    },
  };
}

async function boot({ fetchImpl, writeImpl, document, failImages = [] }) {
  let cb;
  const container = makeContainer();
  const calls = [];
  const timers = [];

  const api = {
    name: "crossnotes",
    dir: "/.crosspoint/plugins/crossnotes",
    pluginFile: (file) => "/plugin?name=crossnotes&file=" + encodeURIComponent(file),
    writeFile: async (p, b64) => {
      calls.push([p, b64]);
      return writeImpl(p, b64);
    },
  };

  // A stand-in for the browser's Image: loads (or fails) a moment after src is set.
  class FakeImage {
    set src(value) {
      this.url = value;

      const failed = failImages.some((file) => value.endsWith("file=" + encodeURIComponent(file)));

      queueMicrotask(() => (failed ? this.onerror() : this.onload()));
    }
  }

  const ctx = {
    Image: FakeImage,
    CrossPoint: {
      registerPlugin: (f) => {
        cb = f;
      },
    },
    fetch: fetchImpl,
    document,
    FormData,
    Blob,
    URLSearchParams,
    TextEncoder,
    btoa,
    encodeURIComponent,
    setTimeout: (f, ms) => {
      timers.push({ f, ms });
      return timers.length;
    },
    clearTimeout: () => {},
  };

  vm.runInNewContext(SRC, ctx);
  await cb(container, api);

  // Writes made while loading (the README sync) are kept apart, so save tests only see their own writes.
  const loadCalls = calls.splice(0);

  const area = container.els[".crossnotes-area"];
  const makeImage = container.els[".crossnotes-image"];
  const screens = { x4: container.radios[0], x3: container.radios[1] };
  const save = container.els[".crossnotes-btn"];
  const status = container.els[".crossnotes-status"];

  return { container, area, makeImage, screens, save, status, calls, loadCalls, timers };
}

const ok = async () => ({ ok: true });
const missing = async () => ({ ok: false, status: 404 });

test("loads existing note and shows green success", async () => {
  let url;

  const { area, status } = await boot({
    fetchImpl: async (u) => {
      if (u.startsWith("/download")) {
        url = u;
      }

      return { ok: true, text: async () => "hello" };
    },
    writeImpl: ok,
  });

  assert.equal(url, "/download?path=%2FNotes%2Fcrossnotes.txt");
  assert.equal(area.value, "hello");
  assert.match(status.className, /crossnotes-success/);
  assert.match(status.textContent, /Note loaded successfully/);
  assert.equal(status.attrs.role, "status");
});

test("missing note (404) is neutral, not an error", async () => {
  const { area, save, status } = await boot({ fetchImpl: missing, writeImpl: ok });

  assert.equal(area.value, "");
  assert.match(status.className, /crossnotes-info/);
  assert.match(status.textContent, /No saved note yet/);
  assert.equal(save.disabled, false);
});

test("non-404 load failure is red and disables Save", async () => {
  const { save, status } = await boot({
    fetchImpl: async () => ({ ok: false, status: 500 }),
    writeImpl: ok,
  });

  assert.match(status.className, /crossnotes-error/);
  assert.equal(status.attrs.role, "alert");
  assert.equal(save.disabled, true);
});

test("fetch exception shows friendly error, no internals", async () => {
  const { status, save } = await boot({
    fetchImpl: async () => {
      throw new Error("TypeError at line 42 stack");
    },
    writeImpl: ok,
  });

  assert.match(status.className, /crossnotes-error/);
  assert.doesNotMatch(status.textContent, /TypeError|stack|line 42|Error:/);
  assert.equal(save.disabled, true);
});

test("markup is static HTML with a 10-row textarea, image checkbox and styled button", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });

  assert.match(container.innerHTML, /<h3>CrossNotes<\/h3>/);
  assert.match(container.innerHTML, /<textarea class="crossnotes-area" rows="10"><\/textarea>/);
  assert.match(container.innerHTML, /<input type="checkbox" class="crossnotes-image">/);
  assert.match(container.innerHTML, /Also save as a sleep image\.\s*<\/label>/);
  assert.match(container.innerHTML, /<button class="crossnotes-btn">Save Note<\/button>/);
  assert.match(container.innerHTML, /\.crossnotes-btn:hover/);
  assert.doesNotMatch(container.innerHTML, /\$\{/);
});

test("loaded note text is never injected as HTML", async () => {
  const evil = '<img src=x onerror="alert(1)"></textarea><script>alert(2)</script>';

  const { container, area } = await boot({
    fetchImpl: async () => ({ ok: true, text: async () => evil }),
    writeImpl: ok,
  });

  assert.equal(area.value, evil);
  assert.doesNotMatch(container.innerHTML, /onerror|<script/);
});

test("save writes UTF-8 base64 to the fixed path and success message stays", async () => {
  const { fetchImpl } = makeFetch();
  const { area, save, status, calls, timers } = await boot({ fetchImpl, writeImpl: ok });

  area.value = "café ✓";
  await save.onclick();

  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "/Notes/crossnotes.txt");
  assert.equal(Buffer.from(calls[0][1], "base64").toString("utf8"), "café ✓");
  assert.match(status.textContent, /Note saved successfully/);
  assert.match(status.className, /crossnotes-success/);
  assert.equal(save.disabled, false);
  assert.equal(save.textContent, "Save Note");
  assert.equal(timers.length, 0);
});

test("oversized note is rejected without writing", async () => {
  const { area, save, status, calls } = await boot({ fetchImpl: missing, writeImpl: ok });

  area.value = "x".repeat(24001);
  await save.onclick();

  assert.equal(calls.length, 0);
  assert.match(status.className, /crossnotes-error/);
  assert.match(status.textContent, /too long/);
});

test("failed write is friendly red message and button re-enabled", async () => {
  const failingWrites = [
    async () => {
      throw new Error("boom at stack frame");
    },
    async () => ({ ok: false }),
  ];

  for (const writeImpl of failingWrites) {
    const { area, save, status } = await boot({ fetchImpl: missing, writeImpl });

    area.value = "a";
    await save.onclick();

    assert.match(status.className, /crossnotes-error/);
    assert.match(status.textContent, /Couldn't save note/);
    assert.doesNotMatch(status.textContent, /boom|stack/);
    assert.equal(save.disabled, false);
    assert.equal(save.textContent, "Save Note");
  }
});

test("nothing leaks into the global scope", async () => {
  let cb;

  const ctx = vm.createContext({
    CrossPoint: {
      registerPlugin: (f) => {
        cb = f;
      },
    },
    fetch: missing,
    TextEncoder,
    btoa,
    encodeURIComponent,
  });

  const before = Object.keys(ctx).sort();

  vm.runInContext(SRC, ctx);
  await cb(makeContainer(), { writeFile: ok });

  assert.deepEqual(Object.keys(ctx).sort(), before);

  for (const name of ["NOTES_DIR", "NOTES_FILE", "MAX_BYTES", "CSS", "MARKERS", "encodeBase64Utf8", "byteLength", "IMAGE_DIR", "IMAGE_SCREENS"]) {
    assert.equal(vm.runInContext(`typeof ${name}`, ctx), "undefined", name);
  }
});

test("top level of plugin.js only calls registerPlugin", () => {
  const top = SRC.split("\n").filter((l) => /^(const|let|var|function|async function|class)\b/.test(l));

  assert.deepEqual(top, []);
});

test("plugin.js builds its UI from HTML, using createElement only for the offscreen canvas", () => {
  assert.doesNotMatch(SRC, /createElement\((?!"canvas")/);
  assert.doesNotMatch(SRC, /^\s*(if|for|while)\b[^{\n]*\)\s*[^{\s][^\n]*;\s*$/m);
  assert.doesNotMatch(SRC, /^\s*else\b(?!\s*(\{|if\b))/m);
});

// ---- Sleep image ----

// Fake canvas: 10px per character, white page whose first four pixels are the four tones.
// "drawn" holds the note text lines only (26px font); "texts" and "rects" hold everything on the sleep image.
// Every save draws the book cover first, so the first canvas is recorded apart in "cover".
function makeCanvasDocument() {
  const drawn = [];
  const texts = [];
  const rects = [];
  const cover = { rects: [], texts: [], images: [] };
  const images = [];
  let made = 0;

  const document = {
    createElement(tag) {
      assert.equal(tag, "canvas");

      const isCover = made === 0;
      const outRects = isCover ? cover.rects : rects;
      const outTexts = isCover ? cover.texts : texts;
      const outImages = isCover ? cover.images : images;

      made += 1;

      const canvas = {
        width: 0,
        height: 0,
        getContext() {
          const ctx = {
            fillStyle: "",
            font: "",
            textAlign: "",
            textBaseline: "",
            fillRect(x, y, w, h) {
              outRects.push({ x, y, w, h, color: ctx.fillStyle });
            },
            drawImage(img, x, y, w, h) {
              outImages.push({ url: img.url, x, y, w, h });
            },
            fillText(text, x, y) {
              outTexts.push({ text, x, y, font: ctx.font, color: ctx.fillStyle, align: ctx.textAlign });

              if (!isCover && ctx.font.startsWith("26px")) {
                drawn.push(text);
              }
            },
            measureText(text) {
              return { width: Array.from(text).length * 10 };
            },
            getImageData(x, y, w, h) {
              const data = new Uint8ClampedArray(w * h * 4).fill(255);

              [0, 85, 170, 255].forEach((tone, i) => {
                data.fill(tone, i * 4, i * 4 + 3);
              });

              return { data };
            },
          };

          return ctx;
        },
      };

      return canvas;
    },
  };

  return { document, drawn, texts, rects, images, cover };
}

// Routing fetch: records every request and answers by URL.
// Requests about the book cover (in /Notes, named like the note) are kept apart in "coverRequests".
function makeFetch({ note = 404, noteText = "", uploads = [true], files = [], filesOk = true, deleteOk = true, coverOk = true, coverExists = false, coverListingOk = true } = {}) {
  const requests = [];
  const coverRequests = [];
  let uploadIndex = 0;

  const fetchImpl = async (url, options = {}) => {
    const isCover =
      url.startsWith("/upload?path=%2FNotes") ||
      url.startsWith("/api/files?path=%2FNotes") ||
      (url === "/delete" && String(options.body).includes("%2FNotes%2Fcrossnotes.bmp"));

    if (isCover) {
      coverRequests.push({ url, options });

      return url === "/delete" || url.startsWith("/upload") ? { ok: coverOk } : { ok: coverListingOk, json: async () => (coverExists ? [{ name: "crossnotes.bmp", isDirectory: false }] : []) };
    }

    requests.push({ url, options });

    if (url.startsWith("/download")) {
      return { ok: note === 200, status: note, text: async () => noteText };
    }

    if (url.startsWith("/upload")) {
      const okUpload = uploads[Math.min(uploadIndex, uploads.length - 1)];

      uploadIndex += 1;

      return { ok: okUpload };
    }

    if (url.startsWith("/api/files")) {
      return { ok: filesOk, json: async () => files };
    }

    if (url === "/delete") {
      return { ok: deleteOk };
    }

    throw new Error("unexpected request " + url);
  };

  return { fetchImpl, requests, coverRequests };
}

async function saveWithImage(fetchOptions, text = "hello", writeImpl = ok, screenId = "x4") {
  const { document, drawn, texts, rects, images, cover } = makeCanvasDocument();
  const { fetchImpl, requests, coverRequests } = makeFetch(fetchOptions);
  const booted = await boot({ fetchImpl, writeImpl, document, failImages: (fetchOptions || {}).failImages });

  booted.makeImage.checked = true;
  booted.makeImage.onchange();

  if (screenId) {
    booted.screens[screenId].checked = true;
  }

  booted.area.value = text;
  await booted.save.onclick();

  return { ...booted, requests, coverRequests, drawn, texts, rects, images, cover };
}

test("checkbox is unchecked by default and no image work happens without it", async () => {
  const { document } = makeCanvasDocument();
  const { fetchImpl, requests } = makeFetch();
  const { makeImage, area, save, status } = await boot({ fetchImpl, writeImpl: ok, document });

  assert.equal(makeImage.checked, false);

  area.value = "hello";
  await save.onclick();

  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
  assert.equal(status.textContent, "✓ Note saved successfully.");
});

test("checked: uploads a valid 2-bit BMP of the exact screen size as /sleep.bmp", async () => {
  const { requests, status } = await saveWithImage();
  const upload = requests.find((r) => r.url.startsWith("/upload"));

  assert.equal(upload.url, "/upload?path=%2F&overwrite=1");
  assert.equal(upload.options.method, "POST");

  const file = upload.options.body.get("file");

  assert.equal(file.name, "sleep.bmp");

  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);

  assert.equal(String.fromCharCode(bytes[0], bytes[1]), "BM");
  assert.equal(view.getUint32(2, true), bytes.length);
  assert.equal(view.getUint32(10, true), 70);
  assert.equal(view.getInt32(18, true), 480);
  assert.equal(view.getInt32(22, true), 800);
  assert.equal(view.getUint16(28, true), 2);
  assert.equal(view.getUint32(30, true), 0);
  assert.equal(view.getUint32(46, true), 4);
  assert.equal(bytes.length, 70 + 120 * 800);

  assert.match(status.className, /crossnotes-success/);
  assert.equal(status.textContent, "✓ Note and image saved successfully.");
});

test("BMP pixels: rows are bottom-up and each pixel is one of four tones", async () => {
  const { requests } = await saveWithImage();
  const upload = requests.find((r) => r.url.startsWith("/upload"));
  const bytes = new Uint8Array(await upload.options.body.get("file").arrayBuffer());
  const topRow = 70 + 799 * 120;
  const bottomRow = 70;

  assert.equal(bytes[topRow], 0b00011011);
  assert.equal(bytes[topRow + 1], 0xff);
  assert.equal(bytes[topRow + 119], 0xff);
  assert.equal(bytes[bottomRow], 0xff);
});

test("palette runs from black through two greys to white", async () => {
  const { requests } = await saveWithImage();
  const upload = requests.find((r) => r.url.startsWith("/upload"));
  const bytes = new Uint8Array(await upload.options.body.get("file").arrayBuffer());

  assert.deepEqual(Array.from(bytes.slice(54, 70)), [0, 0, 0, 0, 85, 85, 85, 0, 170, 170, 170, 0, 255, 255, 255, 0]);
});

test("text wraps at the screen width, keeps line breaks and breaks very long words", async () => {
  const a43 = "a".repeat(43);
  const { drawn } = await saveWithImage({}, a43 + " bb\ncc\n" + "x".repeat(100));

  assert.deepEqual(drawn, [a43, "bb", "cc", "x".repeat(43), "x".repeat(43), "x".repeat(14)]);
});

test("a note taller than one screen is cut with an ellipsis and the user is told", async () => {
  const longNote = Array.from({ length: 30 }, (_, i) => "line " + i).join("\n");
  const { drawn, status } = await saveWithImage({}, longNote);

  assert.equal(drawn.length, 19);
  assert.match(drawn[drawn.length - 1], /…$/);
  assert.match(status.className, /crossnotes-success/);
  assert.equal(status.textContent, "✓ Note saved. Image truncated to fit the screen.");
});

test("a failed upload is not retried and no folder is created", async () => {
  const { requests, status } = await saveWithImage({ uploads: [false] });

  assert.equal(requests.filter((r) => r.url.startsWith("/upload")).length, 1);
  assert.equal(requests.some((r) => r.url === "/mkdir"), false);
  assert.match(status.className, /crossnotes-error/);
});

test("image failure after a saved note is reported honestly and button re-enabled", async () => {
  const { save, status, calls } = await saveWithImage({ uploads: [false] });

  assert.equal(calls.length, 2);
  assert.match(status.className, /crossnotes-error/);
  assert.match(status.textContent, /Note saved, but the image failed/);
  assert.doesNotMatch(status.textContent, /Error|stack/);
  assert.equal(save.disabled, false);
  assert.equal(save.textContent, "Save Note");
});

test("if the note itself fails to save, no image is made", async () => {
  const { requests, status } = await saveWithImage({}, "hello", async () => ({ ok: false }));

  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
  assert.match(status.textContent, /Couldn't save note/);
});

test("the screen size comes from the selected radio and the reader is never asked for it", async () => {
  const { requests } = await saveWithImage();

  assert.equal(requests.some((r) => r.url === "/api/status"), false);
  assert.equal(requests.filter((r) => r.url.startsWith("/upload")).length, 1);
});

test("radio buttons offer X4 and X3, backed by their sizes", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });
  const radios = container.innerHTML.match(/<input type="radio" name="crossnotes-screen" value="(\w+)"/g);

  assert.equal(radios.length, 2);
  assert.match(container.innerHTML, /value="x4"[^>]*>\s*X4\s*<\/label>/);
  assert.match(container.innerHTML, /value="x3"[^>]*>\s*X3\s*<\/label>/);
  assert.doesNotMatch(container.innerHTML, /<select|<option/);
  assert.match(SRC, /x4: \{\s*label: "X4",\s*width: 480,\s*height: 800\s*\}/);
  assert.match(SRC, /x3: \{\s*label: "X3",\s*width: 528,\s*height: 792\s*\}/);
});

test("X3 makes a 528 x 792 image", async () => {
  const { requests } = await saveWithImage({}, "hello", ok, "x3");
  const upload = requests.find((r) => r.url.startsWith("/upload"));
  const bytes = new Uint8Array(await upload.options.body.get("file").arrayBuffer());
  const view = new DataView(bytes.buffer);

  assert.equal(view.getInt32(18, true), 528);
  assert.equal(view.getInt32(22, true), 792);
  assert.equal(bytes.length, 70 + 132 * 792);
});

test("radios start disabled and cleared while the checkbox is unchecked", async () => {
  const { screens, makeImage } = await boot({ fetchImpl: missing, writeImpl: ok });

  assert.equal(makeImage.checked, false);

  for (const radio of Object.values(screens)) {
    assert.equal(radio.disabled, true);
    assert.equal(radio.checked, false);
    assert.equal(radio.required, false);
  }
});

test("checking the box enables the radios and makes them required", async () => {
  const { screens, makeImage } = await boot({ fetchImpl: missing, writeImpl: ok });

  makeImage.checked = true;
  makeImage.onchange();

  for (const radio of Object.values(screens)) {
    assert.equal(radio.disabled, false);
    assert.equal(radio.required, true);
  }
});

test("unchecking the box clears the selection and disables the radios again", async () => {
  const { screens, makeImage } = await boot({ fetchImpl: missing, writeImpl: ok });

  makeImage.checked = true;
  makeImage.onchange();
  screens.x3.checked = true;

  makeImage.checked = false;
  makeImage.onchange();

  for (const radio of Object.values(screens)) {
    assert.equal(radio.disabled, true);
    assert.equal(radio.checked, false);
    assert.equal(radio.required, false);
  }
});

test("re-checking the box does not bring back the old selection", async () => {
  const { screens, makeImage } = await boot({ fetchImpl: missing, writeImpl: ok });

  makeImage.checked = true;
  makeImage.onchange();
  screens.x4.checked = true;
  makeImage.checked = false;
  makeImage.onchange();
  makeImage.checked = true;
  makeImage.onchange();

  assert.equal(screens.x4.checked, false);
  assert.equal(screens.x3.checked, false);
});

test("box checked but no screen chosen: nothing is saved and the user is asked to choose", async () => {
  const { calls, requests, status, save } = await saveWithImage({}, "hello", ok, null);

  assert.equal(calls.length, 0);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
  assert.match(status.className, /crossnotes-error/);
  assert.equal(status.textContent, "✗ Please choose a screen.");
  assert.equal(save.disabled, false);
});

test("an unknown radio value makes no image and says so", async () => {
  const { document } = makeCanvasDocument();
  const { fetchImpl, requests } = makeFetch();
  const { makeImage, screens, area, save, status } = await boot({ fetchImpl, writeImpl: ok, document });

  makeImage.checked = true;
  makeImage.onchange();
  screens.x4.value = "nope";
  screens.x4.checked = true;
  area.value = "hello";
  await save.onclick();

  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
  assert.equal(status.textContent, "✗ Note saved, but the image failed.");
});

test("note folder and file are separate constants, with no combined path constant", () => {
  assert.match(SRC, /const NOTES_DIR = "\/Notes";/);
  assert.match(SRC, /const NOTES_FILE = "crossnotes\.txt";/);
  assert.doesNotMatch(SRC, /NOTES_PATH/);
});

test("checkbox (left) and screen radios (right) share a row, with Save Note on its own row below", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });
  const rows = [...container.innerHTML.matchAll(/<div class="crossnotes-row">([\s\S]*?)<\/div>/g)].map((m) => m[1]);

  assert.equal(rows.length, 2);

  assert.match(rows[0], /<input type="radio" name="crossnotes-screen" value="x4"/);
  assert.match(rows[0], /<input type="checkbox" class="crossnotes-image">/);
  assert.ok(rows[0].indexOf("crossnotes-image") < rows[0].indexOf("crossnotes-screen"));
  assert.doesNotMatch(rows[0], /crossnotes-btn/);

  assert.match(rows[1], /<button class="crossnotes-btn">Save Note<\/button>/);
  assert.doesNotMatch(rows[1], /crossnotes-screen|crossnotes-image/);

  const html = container.innerHTML;

  assert.ok(html.indexOf("crossnotes-area") < html.indexOf("crossnotes-screen"));
  assert.ok(html.indexOf('<button class="crossnotes-btn">') < html.indexOf('<p class="crossnotes-status">'));
});

test("the Screen for: label sits inline with its radio buttons", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });

  assert.match(container.innerHTML, /<span class="crossnotes-inline" role="radiogroup">\s*Screen for:\s*<label class="crossnotes-radio">/);
  assert.match(container.innerHTML, /\.crossnotes-inline \{[^}]*display: inline-flex/);
  assert.match(container.innerHTML, /\.crossnotes-row \{[^}]*display: flex/);
});

test("spacing is set on the textarea and the button, not with a sibling selector", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });
  const css = container.innerHTML;

  assert.match(css, /\.crossnotes-area \{[^}]*margin-bottom: 1\.2em/);
  assert.match(css, /\.crossnotes-btn \{[^}]*margin-top: 1\.8em/);
  assert.doesNotMatch(css, /crossnotes-row \+ /);
  assert.doesNotMatch(css, /\.crossnotes-row \{[^}]*margin/);
});

test("spacing between items uses margins, not gap", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });
  const css = container.innerHTML;

  assert.doesNotMatch(css, /\bgap\s*:/);
  assert.match(css, /\.crossnotes-check \{[^}]*margin-right: 1\.8em/);
  assert.match(css, /\.crossnotes-radio \{[^}]*margin-left: \.8em/);
});

test("header shows only today's date, in white and right-aligned, and not the app name", async () => {
  const { texts } = await saveWithImage();
  const header = texts.find((t) => t.font.startsWith("22px"));
  const today = new Date().toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

  assert.equal(header.text, today);
  assert.equal(header.align, "right");
  assert.equal(header.color, "#fff");
  assert.equal(header.x, 480 - 24);
  assert.equal(header.y, 40);
  assert.equal(texts.filter((t) => t.text.includes("CrossNotes") && t.font.startsWith("22px")).length, 0);
});

test("footer shows CrossNotes, faded, with no page number", async () => {
  const { texts } = await saveWithImage();
  const footer = texts.find((t) => t.font.startsWith("20px"));

  assert.equal(footer.text, "CrossNotes");
  assert.equal(footer.color, "#555");
  assert.equal(footer.align, "left");
  assert.equal(footer.x, 24 + 12);
  assert.doesNotMatch(footer.text, /\d|page/i);
});

test("header is a black band, the footer has a black rule, and the body has no lines", async () => {
  const { rects } = await saveWithImage();
  const drawnRects = rects.filter((r) => !(r.x === 0 && r.y === 0 && r.w === 480 && r.h === 800));

  assert.equal(rects[0].color, "#fff");
  assert.deepEqual(drawnRects[0], { x: 0, y: 0, w: 480, h: 64, color: "#000" });
  assert.deepEqual(drawnRects.at(-1), { x: 24, y: 760, w: 432, h: 2, color: "#000" });
  assert.equal(drawnRects.filter((r) => r.color === "#000").length, 2);
});

test("the header icon is icon.svg, drawn 12px from the left and 2px above the date's centre, on both screens", async () => {
  for (const id of ["x4", "x3"]) {
    const { images, texts } = await saveWithImage({}, "hello", ok, id);
    const date = texts.find((t) => t.font.startsWith("22px"));

    assert.equal(images.length, 1, id);
    assert.ok(images[0].url.endsWith("file=" + encodeURIComponent("icon.svg")), id + " uses the shipped svg");
    assert.deepEqual([images[0].x, images[0].w, images[0].h], [12, 31, 40], id + " left margin and size");
    assert.equal(images[0].y + images[0].h / 2, date.y - 2, id + " icon centre is 2px above the date centre");
  }
});

test("if icon.svg cannot be loaded, the sleep image is still made, just without the icon", async () => {
  const { images, requests, status } = await saveWithImage({ failImages: ["icon.svg"] });

  assert.equal(images.length, 0);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), true);
  assert.equal(status.textContent, "✓ Note and image saved successfully.");
});

test("the note text starts below the header and stays above the footer", async () => {
  const { texts, drawn } = await saveWithImage({}, "hello");
  const first = texts.find((t) => t.text === "hello");
  const longNote = Array.from({ length: 30 }, (_, i) => "line " + i).join("\n");

  assert.equal(first.y, 64 + 20);
  assert.equal(drawn.length, 1);

  const full = await saveWithImage({}, longNote);
  const last = full.texts.filter((t) => t.font.startsWith("26px")).pop();

  assert.ok(last.y + 34 <= 800 - 40 - 20, "body text must end above the footer padding");
});

test("every image setting constant is prefixed with IMAGE_", () => {
  const constants = [...SRC.matchAll(/^  const ([A-Z][A-Z0-9_]+) =/gm)].map((m) => m[1]);
  const notImage = ["NOTES_DIR", "NOTES_FILE", "NOTES_COVER", "MAX_BYTES", "CSS", "MARKERS", "SCREEN_RADIOS", "README_DEFAULT"];

  assert.ok(constants.length >= 5, "expected to find the plugin constants");

  for (const name of constants) {
    if (!notImage.includes(name)) {
      assert.match(name, /^IMAGE_/, name + " should start with IMAGE_");
    }
  }
});

// ---- /sleep.bmp removal, empty notes and the warning ----

const SLEEP_FILE = { name: "sleep.bmp", size: 96070, isDirectory: false };

async function saveWithoutImage(fetchOptions, text = "hello", writeImpl = ok) {
  const { fetchImpl, requests } = makeFetch(fetchOptions);
  const booted = await boot({ fetchImpl, writeImpl });

  booted.area.value = text;
  await booted.save.onclick();

  return { ...booted, requests };
}

test("saving a note with an image does not delete /sleep.bmp, it replaces it", async () => {
  const { requests } = await saveWithImage({ files: [SLEEP_FILE] });

  assert.equal(requests.some((r) => r.url === "/delete"), false);
  assert.equal(requests.filter((r) => r.url.startsWith("/upload")).length, 1);
});

test("saving without the box ticked removes an existing /sleep.bmp", async () => {
  const { requests, status } = await saveWithoutImage({ files: [SLEEP_FILE] });
  const del = requests.find((r) => r.url === "/delete");

  assert.equal(del.options.method, "POST");
  assert.equal(del.options.body.get("path"), "/sleep.bmp");
  assert.equal(status.textContent, "✓ Note saved. Sleep image removed.");
  assert.match(status.className, /crossnotes-success/);
});

test("removal finds /sleep.bmp whatever the letter case", async () => {
  const { requests } = await saveWithoutImage({ files: [{ name: "SLEEP.BMP", isDirectory: false }] });

  assert.equal(requests.some((r) => r.url === "/delete"), true);
});

test("saving without the box ticked deletes nothing when there is no /sleep.bmp", async () => {
  const { requests, status } = await saveWithoutImage({ files: [{ name: "Notes", isDirectory: true }] });

  assert.equal(requests.some((r) => r.url === "/delete"), false);
  assert.equal(status.textContent, "✓ Note saved successfully.");
});

test("a folder that happens to be called sleep.bmp is never deleted", async () => {
  const { requests } = await saveWithoutImage({ files: [{ name: "sleep.bmp", isDirectory: true }] });

  assert.equal(requests.some((r) => r.url === "/delete"), false);
});

test("the removal asks for the top of the SD card", async () => {
  const { requests } = await saveWithoutImage({ files: [SLEEP_FILE] });
  const listing = requests.find((r) => r.url.startsWith("/api/files"));

  assert.equal(listing.url, "/api/files?path=%2F");
});

test("if the listing fails the delete is still tried, and success is reported", async () => {
  const { requests, status } = await saveWithoutImage({ filesOk: false });

  assert.equal(requests.some((r) => r.url === "/delete"), true);
  assert.equal(status.textContent, "✓ Note saved. Sleep image removed.");
});

test("a failed removal is reported in plain words after the note is saved", async () => {
  const { calls, status, save } = await saveWithoutImage({ files: [SLEEP_FILE], deleteOk: false });

  assert.equal(calls.length, 2);
  assert.match(status.className, /crossnotes-error/);
  assert.equal(status.textContent, "✗ Note saved, but couldn't remove the sleep image.");
  assert.equal(save.disabled, false);
});

test("an empty note is saved as one new line, because an empty file cannot be written", async () => {
  const { calls } = await saveWithoutImage({}, "   \n  ");

  assert.equal(calls.length, 2);
  assert.equal(Buffer.from(calls[0][1], "base64").toString("utf8"), "\n");
});

test("an empty note with the box ticked makes no image, needs no screen choice, and removes /sleep.bmp", async () => {
  const { calls, requests, status } = await saveWithImage({ files: [SLEEP_FILE] }, "  ", ok, null);

  assert.equal(calls.length, 2);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
  assert.equal(requests.some((r) => r.url === "/delete"), true);
  assert.equal(status.textContent, "✓ Note saved. Sleep image removed.");
});

test("an empty note with the box unticked also removes /sleep.bmp", async () => {
  const { requests } = await saveWithoutImage({ files: [SLEEP_FILE] }, "");

  assert.equal(requests.some((r) => r.url === "/delete"), true);
});

test("if the note itself fails to save, /sleep.bmp is left alone", async () => {
  const { requests } = await saveWithoutImage({ files: [SLEEP_FILE] }, "hello", async () => ({ ok: false }));

  assert.equal(requests.some((r) => r.url === "/delete" || r.url.startsWith("/api/files")), false);
});

test("a saved note that is only blank space loads as an empty box", async () => {
  const { fetchImpl } = makeFetch({ note: 200, noteText: "\n" });
  const { area, status } = await boot({ fetchImpl, writeImpl: ok });

  assert.equal(area.value, "");
  assert.match(status.className, /crossnotes-info/);
  assert.match(status.textContent, /No saved note yet/);
});

test("a warning under the checkbox row: the overwrite in red, then the removal and advice", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });
  const html = container.innerHTML;
  const hint = html.match(/<p class="crossnotes-hint">([\s\S]*?)<\/p>/);

  assert.ok(hint);
  assert.match(hint[1], /<span class="crossnotes-warn">This will overwrite \/sleep\.bmp!<\/span>/);

  const normal = hint[1].replace(/<span class="crossnotes-warn">[\s\S]*?<\/span>/, "").replace(/\s+/g, " ").trim();

  assert.equal(normal, "Saving without the box ticked or with an empty note also removes it, so move your own sleep image into the /sleep folder first.");
  assert.match(html, /\.crossnotes-warn \{[^}]*color: #d93025/);
  assert.match(html, /\.crossnotes-warn \{[^}]*display: block/);
  assert.doesNotMatch(html, /\.crossnotes-warn \{[^}]*font-weight/);
  assert.ok(html.indexOf("crossnotes-image") < html.indexOf('<p class="crossnotes-hint">'));
  assert.ok(html.indexOf('<p class="crossnotes-hint">') < html.indexOf('<button class="crossnotes-btn">'));
});

const README_PATH = "/.crosspoint/plugins/crossnotes/README.md";

function readmeWrites(calls) {
  return calls.filter(([p]) => p === README_PATH).map(([, b64]) => Buffer.from(b64, "base64").toString("utf8"));
}

test("saving also writes the note itself to the plugin README, with no header", async () => {
  const { fetchImpl } = makeFetch({ files: [] });
  const { area, save, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "buy milk\n- eggs";
  await save.onclick();

  assert.deepEqual(readmeWrites(calls), ["buy milk\n- eggs"]);
});

test("an empty note puts the usage text back into the README", async () => {
  const { fetchImpl } = makeFetch({ files: [] });
  const { area, save, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "   ";
  await save.onclick();

  assert.deepEqual(readmeWrites(calls), [fs.readFileSync("crossnotes.crosspoint-plugin/README.md", "utf8")]);
});

test("a long note gets a README copy under 16 KB that ends with the notice", async () => {
  const { fetchImpl } = makeFetch({ files: [] });
  const { area, save, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "word ".repeat(4500);
  await save.onclick();

  const [copy] = readmeWrites(calls);

  assert.ok(Buffer.byteLength(copy) <= 15000);
  assert.ok(copy.endsWith("... Note truncated due to size limit. The full note is in /Notes/crossnotes.txt."));
  assert.ok(copy.startsWith("word word"));
  assert.ok(calls.some(([p, b64]) => p === "/Notes/crossnotes.txt" && Buffer.from(b64, "base64").toString("utf8") === area.value));
});

test("the README cut never splits an emoji", async () => {
  const { fetchImpl } = makeFetch({ files: [] });
  const { area, save, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "\u{1F600}".repeat(5000);
  await save.onclick();

  const [copy] = readmeWrites(calls);

  assert.ok(!copy.includes("\uFFFD"));
  assert.ok(Buffer.byteLength(copy) <= 15000);
});

test("a failed README write does not turn a good save into an error", async () => {
  const { fetchImpl } = makeFetch({ files: [] });
  const writeImpl = async (p) => {
    if (p === README_PATH) {
      throw new Error("boom");
    }

    return { ok: true };
  };
  const { area, save, status } = await boot({ fetchImpl, writeImpl, document: {} });

  area.value = "hello";
  await save.onclick();

  assert.equal(status.textContent, "✓ Note saved successfully.");
});

test("the usage text embedded in the plugin matches README.md", async () => {
  const { fetchImpl } = makeFetch({ files: [] });
  const { area, save, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "";
  await save.onclick();

  assert.equal(readmeWrites(calls)[0], fs.readFileSync("crossnotes.crosspoint-plugin/README.md", "utf8"));
});

test("loading a saved note puts it back into the README", async () => {
  const { fetchImpl } = makeFetch({ note: 200, noteText: "from the card" });
  const { loadCalls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.deepEqual(readmeWrites(loadCalls), ["from the card"]);
});

test("loading with no saved note puts the usage text into the README", async () => {
  const { fetchImpl } = makeFetch({ note: 404 });
  const { loadCalls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.deepEqual(readmeWrites(loadCalls), [fs.readFileSync("crossnotes.crosspoint-plugin/README.md", "utf8")]);
});

test("a note that cannot be loaded leaves the README alone", async () => {
  const { fetchImpl } = makeFetch({ note: 500 });
  const { loadCalls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(loadCalls.length, 0);
});

// Book cover: a picture named like the note, so the reader shows it on the bookshelf.
async function saveNote(fetchOptions, text = "hello", writeImpl = ok) {
  const { document, cover } = makeCanvasDocument();
  const { fetchImpl, requests, coverRequests } = makeFetch(fetchOptions);
  const booted = await boot({ fetchImpl, writeImpl, document, failImages: (fetchOptions || {}).failImages });

  booted.area.value = text;
  await booted.save.onclick();

  return { ...booted, requests, coverRequests, cover };
}

test("every save uploads a 120 x 200 1-bit BMP cover to /Notes, named like the note", async () => {
  const { coverRequests, requests } = await saveNote();
  const upload = coverRequests.find((r) => r.url.startsWith("/upload"));

  assert.equal(upload.url, "/upload?path=%2FNotes&overwrite=1");

  const file = upload.options.body.get("file");

  assert.equal(file.name, "crossnotes.bmp");
  assert.equal(file.type, "image/bmp");

  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);

  assert.equal(String.fromCharCode(bytes[0], bytes[1]), "BM");
  assert.equal(view.getUint32(2, true), bytes.length);
  assert.equal(view.getUint32(10, true), 62);
  assert.equal(view.getInt32(18, true), 120);
  assert.equal(view.getInt32(22, true), 200);
  assert.equal(view.getUint16(28, true), 1);
  assert.equal(view.getUint32(30, true), 0);
  assert.equal(view.getUint32(46, true), 2);
  assert.deepEqual(Array.from(bytes.slice(54, 62)), [0, 0, 0, 0, 255, 255, 255, 0], "palette: black, white");
  assert.equal(bytes.length, 62 + 16 * 200);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false, "no sleep image without the box");

  // The test canvas starts with tones 0, 85, 170 and 255. Rows are stored bottom-up, so the first row is last:
  // the two dark pixels become 0, the two light ones 1, and the rest of the byte is white.
  assert.equal(bytes[62 + 16 * 199], 0b00111111);
});

test("the cover is made even when the note is empty, because the note file still exists", async () => {
  const { coverRequests } = await saveNote({}, "");

  assert.equal(coverRequests.some((r) => r.url.startsWith("/upload")), true);
});

test("the cover is cover.svg, drawn across the whole 120 x 200 canvas", async () => {
  const { cover } = await saveNote();

  assert.equal(cover.images.length, 1);
  assert.ok(cover.images[0].url.endsWith("file=" + encodeURIComponent("cover.svg")));
  assert.deepEqual([cover.images[0].x, cover.images[0].y, cover.images[0].w, cover.images[0].h], [0, 0, 120, 200]);
  assert.equal(cover.rects.length, 0, "no shapes are drawn in code");
  assert.equal(cover.texts.length, 0, "no text is drawn in code");
});

test("if cover.svg cannot be loaded, no cover is made and the save still succeeds", async () => {
  const { coverRequests, status } = await saveNote({ failImages: ["cover.svg"] });

  assert.equal(coverRequests.some((r) => r.url.startsWith("/upload")), false);
  assert.equal(status.textContent, "✓ Note saved successfully.");
});

test("the shipped svg files have the right sizes and colours, and the cover says CrossNotes", () => {
  const read = (name) => fs.readFileSync("crossnotes.crosspoint-plugin/" + name, "utf8");
  const greys = ["#000000", "#555555", "#aaaaaa", "#ffffff"];
  const blackAndWhite = ["#000000", "#ffffff"];

  // The icon may use the four greys of the 2-bit sleep image. The cover becomes a 1-bit BMP, so it is black and white only.
  for (const [name, width, height, allowed] of [["icon.svg", 31, 40, greys], ["cover.svg", 120, 200, blackAndWhite]]) {
    const svg = read(name);

    assert.match(svg, new RegExp('width="' + width + '" height="' + height + '"'), name + " size");

    for (const colour of svg.match(/#[0-9a-fA-F]{3,6}/g)) {
      assert.ok(allowed.includes(colour.toLowerCase()), name + " uses " + colour);
    }
  }

  assert.match(read("cover.svg"), />CrossNotes</);
});

test("every svg is listed in the manifest and sits at the top level of the plugin folder", () => {
  const files = JSON.parse(fs.readFileSync("crossnotes.crosspoint-plugin/manifest.json", "utf8")).files;

  for (const name of ["icon.svg", "cover.svg"]) {
    assert.ok(files.includes(name), name + " in manifest files");
    assert.ok(fs.existsSync("crossnotes.crosspoint-plugin/" + name), name + " exists");
  }

  assert.match(SRC, /loadImage\("cover\.svg"\)/);
  assert.match(SRC, /loadImage\("icon\.svg"\)/);
  assert.doesNotMatch(SRC, /loadImage\("[^"]*\//, "the reader only serves top-level plugin files");
});

test("a failed cover upload does not turn a good save into an error", async () => {
  const { status } = await saveNote({ coverOk: false });

  assert.equal(status.textContent, "✓ Note saved successfully.");
});

test("a note that is missing on load has its cover removed", async () => {
  const { fetchImpl, coverRequests } = makeFetch({ note: 404, coverExists: true });

  await boot({ fetchImpl, writeImpl: ok, document: {} });

  const del = coverRequests.find((r) => r.url === "/delete");

  assert.equal(new URLSearchParams(String(del.options.body)).get("path"), "/Notes/crossnotes.bmp");
});

test("a note that loads fine leaves its cover alone", async () => {
  const { fetchImpl, coverRequests } = makeFetch({ note: 200, noteText: "hi" });

  await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(coverRequests.length, 0);
});

test("a note that cannot be read leaves its cover alone", async () => {
  const { fetchImpl, coverRequests } = makeFetch({ note: 500 });

  await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(coverRequests.length, 0);
});

test("if the note itself fails to save, no cover is made", async () => {
  const { coverRequests } = await saveNote({}, "hello", async () => ({ ok: false }));

  assert.equal(coverRequests.some((r) => r.url.startsWith("/upload")), false);
});

test("an existing cover is not made again", async () => {
  const { coverRequests } = await saveNote({ coverExists: true });

  assert.equal(coverRequests.some((r) => r.url.startsWith("/upload")), false);
});

test("a missing cover is made once", async () => {
  const { coverRequests } = await saveNote({ coverExists: false });

  assert.equal(coverRequests.filter((r) => r.url.startsWith("/upload")).length, 1);
});

test("a missing note leaves no cover to remove when none exists", async () => {
  const { fetchImpl, coverRequests } = makeFetch({ note: 404, coverExists: false });

  await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(coverRequests.some((r) => r.url === "/delete"), false);
});

test("if the cover listing cannot be read, the cover is made anyway", async () => {
  const { coverRequests } = await saveNote({ coverListingOk: false });

  assert.equal(coverRequests.filter((r) => r.url.startsWith("/upload")).length, 1);
});
