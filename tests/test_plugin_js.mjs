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
  const { fetchImpl, requests } = makeFetch({ note: 200, noteText: "hello" });
  const { area, status } = await boot({ fetchImpl, writeImpl: ok });

  assert.equal(requests[0].url, "/plugin?name=crossnotes&file=config.json");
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

  assert.match(container.innerHTML, /<h2>CrossNotes<\/h2>/);
  assert.match(container.innerHTML, /<textarea class="crossnotes-area" rows="10"><\/textarea>/);
  assert.match(container.innerHTML, /<input type="checkbox" class="crossnotes-image">/);
  assert.match(container.innerHTML, /Also save as a sleep image\.\s*<\/label>/);
  assert.match(container.innerHTML, /<button class="crossnotes-btn save-btn">Save Note<\/button>/);
  assert.doesNotMatch(container.innerHTML, /\$\{/);
});

test("loaded note text is never injected as HTML", async () => {
  const evil = '<img src=x onerror="alert(1)"></textarea><script>alert(2)</script>';

  const { container, area } = await boot({
    fetchImpl: makeFetch({ note: 200, noteText: evil }).fetchImpl,
    writeImpl: ok,
  });

  assert.equal(area.value, evil);
  assert.doesNotMatch(container.innerHTML, /onerror|<script/);
});

test("save writes the note into config.json in the plugin folder and the success message stays", async () => {
  const { fetchImpl } = makeFetch();
  const { area, save, status, calls, timers } = await boot({ fetchImpl, writeImpl: ok });

  area.value = "café ✓";
  await save.onclick();

  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "/.crosspoint/plugins/crossnotes/config.json");
  assert.deepEqual(JSON.parse(Buffer.from(calls[0][1], "base64").toString("utf8")), { note: "café ✓", settings: { sleepImage: false, screen: "" } });
  assert.match(status.textContent, /Note saved successfully/);
  assert.match(status.className, /crossnotes-success/);
  assert.equal(save.disabled, false);
  assert.equal(save.textContent, "Save Note");
  assert.equal(timers.length, 0);
});

test("oversized note is rejected without writing", async () => {
  const { area, save, status, calls } = await boot({ fetchImpl: missing, writeImpl: ok });

  area.value = "x".repeat(15001);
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

  for (const name of ["CONFIG_DIR", "CONFIG_FILE", "MAX_BYTES", "CSS", "MARKERS", "encodeBase64Utf8", "byteLength", "IMAGE_DIR", "IMAGE_SCREENS"]) {
    assert.equal(vm.runInContext(`typeof ${name}`, ctx), "undefined", name);
  }
});

// ---- Sleep image ----

// Fake canvas: 10px per character, white page whose first four pixels are the four tones.
// "drawn" holds the note text lines only (26px font); "texts" and "rects" hold everything on the sleep image.
function makeCanvasDocument() {
  const drawn = [];
  const texts = [];
  const rects = [];
  const images = [];

  const document = {
    createElement(tag) {
      assert.equal(tag, "canvas");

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
              rects.push({ x, y, w, h, color: ctx.fillStyle });
            },
            drawImage(img, x, y, w, h) {
              images.push({ url: img.url, x, y, w, h });
            },
            fillText(text, x, y) {
              texts.push({ text, x, y, font: ctx.font, color: ctx.fillStyle, align: ctx.textAlign });

              if (ctx.font.startsWith("26px")) {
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

  return { document, drawn, texts, rects, images };
}

// Routing fetch: records every request and answers by URL.
// The note is read from the plugin's config.json: "note" is the status (404 = none yet), "noteText" the saved note, "rawConfig" replaces the whole file body.
function makeFetch({ note = 404, noteText = "", settings = {}, rawConfig, uploads = [true], files = [], filesOk = true, deleteOk = true } = {}) {
  const requests = [];
  let uploadIndex = 0;

  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });

    if (url.startsWith("/plugin?")) {
      const body = rawConfig ?? JSON.stringify({ note: noteText, settings });

      return { ok: note === 200, status: note, text: async () => body };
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

  return { fetchImpl, requests };
}

async function saveWithImage(fetchOptions, text = "hello", writeImpl = ok, screenId = "x4") {
  const { document, drawn, texts, rects, images } = makeCanvasDocument();
  const { fetchImpl, requests } = makeFetch(fetchOptions);
  const booted = await boot({ fetchImpl, writeImpl, document, failImages: (fetchOptions || {}).failImages });

  booted.makeImage.checked = true;
  booted.makeImage.onchange();

  if (screenId) {
    booted.screens[screenId].checked = true;
  }

  booted.area.value = text;
  await booted.save.onclick();

  return { ...booted, requests, drawn, texts, rects, images };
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
  assert.equal(status.textContent, "✓ Note saved, but the image was truncated to fit the screen.");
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
  assert.equal(status.textContent, "✗ Please choose a screen size.");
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
  assert.equal(status.textContent, "✓ Note saved, and the sleep image was removed.");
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
  assert.equal(status.textContent, "✓ Note saved, and the sleep image was removed.");
});

test("a failed removal is reported in plain words after the note is saved", async () => {
  const { calls, status, save } = await saveWithoutImage({ files: [SLEEP_FILE], deleteOk: false });

  assert.equal(calls.length, 2);
  assert.match(status.className, /crossnotes-error/);
  assert.equal(status.textContent, "✗ Note saved, but couldn't remove the sleep image.");
  assert.equal(save.disabled, false);
});

test("an empty note is saved as an empty note field, so the file is never empty", async () => {
  const { calls } = await saveWithoutImage({}, "   \n  ");

  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(Buffer.from(calls[0][1], "base64").toString("utf8")).note, "   \n  ");
});

test("an empty note with the box ticked makes no image, needs no screen choice, and removes /sleep.bmp", async () => {
  const { calls, requests, status } = await saveWithImage({ files: [SLEEP_FILE] }, "  ", ok, null);

  assert.equal(calls.length, 2);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
  assert.equal(requests.some((r) => r.url === "/delete"), true);
  assert.equal(status.textContent, "✓ Note saved, and the sleep image was removed.");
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
  assert.match(html, /\.crossnotes-warn \{[^}]*color: var\(--danger-color\)/);
  assert.match(html, /\.crossnotes-warn \{[^}]*display: block/);
  assert.doesNotMatch(html, /\.crossnotes-warn \{[^}]*font-weight/);
  assert.ok(html.indexOf("crossnotes-image") < html.indexOf('<p class="crossnotes-hint">'));
  assert.ok(html.indexOf('<p class="crossnotes-hint">') < html.indexOf('<button class="crossnotes-btn save-btn">'));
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

test("a note at the size limit is copied to the README whole, and one byte more is refused", async () => {
  const { fetchImpl } = makeFetch({ files: [] });
  const { area, save, calls, status } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "\u00e9".repeat(7500);
  await save.onclick();

  assert.deepEqual(readmeWrites(calls), [area.value]);
  assert.ok(Buffer.byteLength(area.value) <= 15000);

  area.value += "x";
  calls.length = 0;
  await save.onclick();

  assert.equal(calls.length, 0);
  assert.match(status.textContent, /too long/);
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

test("icon.svg has the right size and only uses the four greys of the sleep image", () => {
  const svg = fs.readFileSync("crossnotes.crosspoint-plugin/icon.svg", "utf8");
  const greys = ["#000000", "#555555", "#aaaaaa", "#ffffff"];

  assert.match(svg, /width="31" height="40"/);

  for (const colour of svg.match(/#[0-9a-fA-F]{3,6}/g)) {
    assert.ok(greys.includes(colour.toLowerCase()), "icon.svg uses " + colour);
  }
});

// ---- config.json ----

test("a config.json without a note field loads as an empty note", async () => {
  const { fetchImpl } = makeFetch({ note: 200, rawConfig: JSON.stringify({}) });
  const { area, save, status } = await boot({ fetchImpl, writeImpl: ok });

  assert.equal(area.value, "");
  assert.match(status.className, /crossnotes-info/);
  assert.equal(save.disabled, false);
});

test("a config.json holding null is valid JSON with no note", async () => {
  const { fetchImpl } = makeFetch({ note: 200, rawConfig: "null" });
  const { save, area } = await boot({ fetchImpl, writeImpl: ok });

  assert.equal(area.value, "");
  assert.equal(save.disabled, false);
});

test("a config.json that cannot be parsed disables Save, so it is never overwritten by an empty box", async () => {
  for (const rawConfig of ["{ not json", ""]) {
    const { fetchImpl } = makeFetch({ note: 200, rawConfig });
    const { save, status, loadCalls } = await boot({ fetchImpl, writeImpl: ok });

    assert.equal(save.disabled, true, rawConfig);
    assert.match(status.className, /crossnotes-error/);
    assert.equal(loadCalls.length, 0);
  }
});

test("without the plugin file route the note cannot be loaded, so Save is disabled", async () => {
  let cb;

  const container = makeContainer();
  const ctx = {
    CrossPoint: {
      registerPlugin: (f) => {
        cb = f;
      },
    },
    fetch: missing,
    TextEncoder,
    btoa,
    encodeURIComponent,
  };

  vm.runInNewContext(SRC, ctx);
  await cb(container, { writeFile: ok });

  assert.equal(container.els[".crossnotes-btn"].disabled, true);
});

// ---- Settings and first run ----

const CONFIG_PATH = "/.crosspoint/plugins/crossnotes/config.json";

function configWrites(calls) {
  return calls.filter(([p]) => p === CONFIG_PATH).map(([, b64]) => JSON.parse(Buffer.from(b64, "base64").toString("utf8")));
}

test("loading never writes anything, even when config.json is missing", async () => {
  for (const options of [{ note: 404 }, { note: 200, noteText: "keep me" }, { note: 500 }, { note: 200, rawConfig: "{ bad" }]) {
    const { fetchImpl } = makeFetch(options);
    const { loadCalls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

    assert.deepEqual(loadCalls, [], JSON.stringify(options));
  }
});

test("saved settings come back: box ticked and the screen chosen", async () => {
  const { fetchImpl } = makeFetch({ note: 200, noteText: "hi", settings: { sleepImage: true, screen: "x3" } });
  const { makeImage, screens } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(makeImage.checked, true);
  assert.equal(screens.x3.checked, true);
  assert.equal(screens.x4.checked, false);
  assert.equal(screens.x3.disabled, false);
});

test("a saved box that is unticked leaves the radios cleared and disabled", async () => {
  const { fetchImpl } = makeFetch({ note: 200, noteText: "hi", settings: { sleepImage: false, screen: "x4" } });
  const { makeImage, screens } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(makeImage.checked, false);
  assert.equal(screens.x4.checked, false);
  assert.equal(screens.x4.disabled, true);
});

test("bad settings values are ignored", async () => {
  for (const settings of [{ sleepImage: "yes", screen: "x9" }, { sleepImage: true, screen: "x9" }, null, "text"]) {
    const { fetchImpl } = makeFetch({ note: 200, noteText: "hi", settings });
    const { makeImage, screens, status } = await boot({ fetchImpl, writeImpl: ok, document: {} });

    assert.equal(makeImage.checked, Boolean(settings && settings.sleepImage === true), JSON.stringify(settings));
    assert.equal(screens.x4.checked || screens.x3.checked, false, JSON.stringify(settings));
    assert.match(status.className, /crossnotes-success/);
  }
});

test("a config.json with a note but no settings loads with the defaults", async () => {
  const { fetchImpl } = makeFetch({ note: 200, rawConfig: JSON.stringify({ note: "just a note" }) });
  const { area, makeImage } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(area.value, "just a note");
  assert.equal(makeImage.checked, false);
});

test("saving stores the current box and screen choice in config.json", async () => {
  const { calls } = await saveWithImage({}, "hello", ok, "x3");

  assert.deepEqual(configWrites(calls), [{ note: "hello", settings: { sleepImage: true, screen: "x3" } }]);
});

test("saving with the box unticked stores sleepImage false and no screen", async () => {
  const { calls } = await saveWithoutImage({}, "hello");

  assert.deepEqual(configWrites(calls), [{ note: "hello", settings: { sleepImage: false, screen: "" } }]);
});
