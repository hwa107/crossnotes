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
    ".crossnotes-settings": el("section"),
    ".crossnotes-sleep-image": el("input"),
    ".crossnotes-screen": el("select"),
    ".crossnotes-random-quotes": el("input"),
    ".crossnotes-invert-quote": el("input"),
    ".crossnotes-btn": el("button"),
    ".crossnotes-settings-btn": el("button"),
    ".crossnotes-status": el("p"),
  };

  return {
    els,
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
  const sleepImage = container.els[".crossnotes-sleep-image"];
  const screenSelect = container.els[".crossnotes-screen"];
  const quotes = container.els[".crossnotes-random-quotes"];
  const save = container.els[".crossnotes-btn"];
  const saveSettings = container.els[".crossnotes-settings-btn"];
  const status = container.els[".crossnotes-status"];

  return { container, area, sleepImage, screenSelect, quotes, save, saveSettings, status, calls, loadCalls, timers };
}

const ok = async () => ({ ok: true });
const missing = async () => ({ ok: false, status: 404 });

test("loads the existing note into the box", async () => {
  const { fetchImpl, requests } = makeFetch({ note: 200, noteText: "hello" });
  const { area, status } = await boot({ fetchImpl, writeImpl: ok });

  assert.equal(requests[0].url, "/plugin?name=crossnotes&file=config.json");
  assert.equal(area.value, "hello");
  assert.match(status.textContent, /Note loaded successfully/);
});

test("a missing note (404) leaves the box empty and Save enabled", async () => {
  const { area, save, status } = await boot({ fetchImpl: missing, writeImpl: ok });

  assert.equal(area.value, "");
  assert.match(status.textContent, /No saved note yet/);
  assert.equal(save.disabled, false);
});

test("a load failure other than 404 shows an error and disables Save", async () => {
  const { save, status } = await boot({
    fetchImpl: async () => ({ ok: false, status: 500 }),
    writeImpl: ok,
  });

  assert.match(status.textContent, /Couldn't load note and settings/);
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
  assert.deepEqual(JSON.parse(Buffer.from(calls[0][1], "base64").toString("utf8")), { note: "café ✓", settings: { sleepImage: false, screenSize: "x4", quoteImage: false, invertQuote: false } });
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
    const { area, save, status } = await boot({ fetchImpl: makeFetch().fetchImpl, writeImpl });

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
            putImageData() {},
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
function makeFetch({ note = 200, noteText = "", settings = { screenSize: "x4" }, rawConfig, uploads = [true], files = [], filesOk = true, deleteOk = true, quotesStatus = 200, quotesBody = JSON.stringify([{ text: "Well done is better than well said.", author: "Benjamin Franklin" }]) } = {}) {
  const requests = [];
  let uploadIndex = 0;

  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });

    if (url === "/plugin?name=crossnotes&file=quotes.json") {
      return { ok: quotesStatus === 200, status: quotesStatus, text: async () => quotesBody };
    }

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
  let write = ok;
  const booted = await boot({ fetchImpl, writeImpl: (path, body) => write(path, body), document, failImages: (fetchOptions || {}).failImages });

  // The sleep image follows the saved settings, so save them first, then keep only the note save's writes.
  booted.sleepImage.checked = true;
  booted.screenSelect.value = screenId || "";
  await booted.saveSettings.onclick();
  booted.calls.splice(0);
  write = writeImpl;

  booted.area.value = text;
  await booted.save.onclick();

  return { ...booted, requests, drawn, texts, rects, images };
}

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

test("a note taller than one screen is cut after the last full line, with the ellipsis on its own right-aligned line above the footer rule, on both screens", async () => {
  const longNote = Array.from({ length: 30 }, (_, i) => "line " + i).join("\n");

  for (const [id, width, height] of [["x4", 480, 800], ["x3", 528, 792]]) {
    const { drawn, texts, status } = await saveWithImage({}, longNote, ok, id);
    const dots = texts.find((t) => t.text === "…");
    const lastLineBottom = 64 + 20 + 19 * 34;

    assert.equal(drawn.length, 20, id);
    assert.equal(drawn[18], "line 18", id);
    assert.equal(dots.align, "right", id);
    assert.equal(dots.x, width - 24 - 12, id);
    assert.ok(dots.y > lastLineBottom && dots.y < height - 40, id + " the dots sit between the last line and the footer rule");
    assert.match(status.className, /crossnotes-success/, id);
    assert.equal(status.textContent, "✓ Note saved, but the image was truncated to fit the screen.", id);
  }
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

test("X3 makes a 528 x 792 image", async () => {
  const { requests } = await saveWithImage({}, "hello", ok, "x3");
  const upload = requests.find((r) => r.url.startsWith("/upload"));
  const bytes = new Uint8Array(await upload.options.body.get("file").arrayBuffer());
  const view = new DataView(bytes.buffer);

  assert.equal(view.getInt32(18, true), 528);
  assert.equal(view.getInt32(22, true), 792);
  assert.equal(bytes.length, 70 + 132 * 792);
});

test("Save Settings always refuses to save without a screen size and writes nothing, whatever the options are", async () => {
  for (const option of ["sleepImage", "quoteImage", "none"]) {
    const { sleepImage, quotes, screenSelect, saveSettings, status, calls } = await boot({ fetchImpl: missing, writeImpl: ok });

    if (option === "sleepImage") {
      sleepImage.checked = true;
    }

    if (option === "quoteImage") {
      quotes.checked = true;
    }

    screenSelect.value = "";
    await saveSettings.onclick();

    assert.equal(calls.length, 0, option);
    assert.match(status.className, /crossnotes-error/, option);
    assert.equal(status.textContent, "✗ Please choose a screen size.", option);
    assert.equal(saveSettings.disabled, false, option);
  }
});

test("Save Note asks for a screen size and writes nothing when an image option is saved without one, but saves the note with both options off", async () => {
  for (const settings of [{ sleepImage: true, screenSize: "", quoteImage: false, invertQuote: false }, { sleepImage: false, screenSize: "", quoteImage: true, invertQuote: false }]) {
    const { fetchImpl, requests } = makeFetch({ note: 200, noteText: "old", settings });
    const { area, save, status, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

    area.value = "hello";
    await save.onclick();

    assert.equal(calls.length, 0, JSON.stringify(settings));
    assert.equal(requests.some((r) => r.url.startsWith("/upload")), false, JSON.stringify(settings));
    assert.equal(status.textContent, "✗ Please choose a screen size in Settings and save it.", JSON.stringify(settings));
  }

  const { fetchImpl } = makeFetch({ note: 200, noteText: "old", settings: { sleepImage: false, screenSize: "", quoteImage: false, invertQuote: false } });
  const { area, save, status, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "hello";
  await save.onclick();

  assert.deepEqual(configWrites(calls), [{ note: "hello", settings: { sleepImage: false, screenSize: "", quoteImage: false, invertQuote: false } }]);
  assert.match(status.textContent, /^✓ Note saved/);
});

test("if icon.svg cannot be loaded, the sleep image is still made, just without the icon", async () => {
  const { images, requests, status } = await saveWithImage({ failImages: ["icon.svg"] });

  assert.equal(images.length, 0);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), true);
  assert.equal(status.textContent, "✓ Note and image saved successfully.");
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

test("a blank note is saved as it is typed, and the config and README are both written", async () => {
  const { calls } = await saveWithoutImage({}, "   \n  ");

  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(Buffer.from(calls[0][1], "base64").toString("utf8")).note, "   \n  ");
});

test("an empty note with the box ticked makes no image, needs no screen choice, and removes /sleep.bmp", async () => {
  const { calls, requests, status } = await saveWithImage({ files: [SLEEP_FILE] }, "  ");

  assert.equal(calls.length, 2);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
  assert.equal(requests.some((r) => r.url === "/delete"), true);
  assert.equal(status.textContent, "✓ Note saved, and the sleep image was removed.");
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

test("saved settings come back: sleep image on, the screen chosen and quotes on", async () => {
  const { fetchImpl } = makeFetch({ note: 200, noteText: "hi", settings: { sleepImage: true, screenSize: "x3", quoteImage: true, invertQuote: false } });
  const { sleepImage, screenSelect, quotes } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(sleepImage.checked, true);
  assert.equal(screenSelect.value, "x3");
  assert.equal(quotes.checked, true);
});

test("bad settings values are ignored", async () => {
  for (const settings of [{ sleepImage: "yes", screenSize: "x9", quoteImage: 1 }, { sleepImage: true, screenSize: "x9" }, { screenSize: "toString" }, null, "text"]) {
    const { fetchImpl } = makeFetch({ note: 200, noteText: "hi", settings });
    const { sleepImage, screenSelect, quotes, status } = await boot({ fetchImpl, writeImpl: ok, document: {} });

    assert.equal(sleepImage.checked, Boolean(settings && settings.sleepImage === true), JSON.stringify(settings));
    assert.equal(screenSelect.value, "", JSON.stringify(settings));
    assert.equal(quotes.checked, false, JSON.stringify(settings));
    assert.match(status.className, /crossnotes-success/);
  }
});

test("every setting missing from config.json falls back to its default, on its own or all together", async () => {
  const cases = [
    [{}, { sleepImage: false, screenSize: "", quoteImage: false, invertQuote: false }],
    [{ sleepImage: true }, { sleepImage: true, screenSize: "", quoteImage: false, invertQuote: false }],
    [{ screenSize: "x3" }, { sleepImage: false, screenSize: "x3", quoteImage: false, invertQuote: false }],
    [{ quoteImage: true, invertQuote: false }, { sleepImage: false, screenSize: "", quoteImage: true, invertQuote: false }],
    [{ sleepImage: true, screenSize: "x4" }, { sleepImage: true, screenSize: "x4", quoteImage: false, invertQuote: false }],
  ];

  for (const [settings, expected] of cases) {
    const { fetchImpl } = makeFetch({ note: 200, noteText: "hi", settings });
    const { sleepImage, screenSelect, quotes, save, saveSettings } = await boot({ fetchImpl, writeImpl: ok, document: {} });

    assert.deepEqual({ sleepImage: sleepImage.checked, screenSize: screenSelect.value, quoteImage: quotes.checked, invertQuote: false }, expected, JSON.stringify(settings));
    assert.equal(save.disabled, false, JSON.stringify(settings));
    assert.equal(saveSettings.disabled, false, JSON.stringify(settings));
  }
});

test("a setting that is not in the plugin any more is dropped from config.json by the next Save Note or Save Settings", async () => {
  const rawConfig = JSON.stringify({
    note: "old note",
    oldTopLevel: "left over",
    settings: { sleepImage: false, screenSize: "x4", quoteImage: false, oldSetting: true },
  });

  for (const press of ["save", "saveSettings"]) {
    const { fetchImpl } = makeFetch({ note: 200, rawConfig });
    const booted = await boot({ fetchImpl, writeImpl: ok, document: {} });

    booted.area.value = "new note";
    await booted[press].onclick();

    const written = configWrites(booted.calls);

    assert.equal(written.length, 1, press);
    assert.deepEqual(written[0], { note: press === "save" ? "new note" : "old note", settings: { sleepImage: false, screenSize: "x4", quoteImage: false, invertQuote: false } }, press);
  }
});

// ---- Save Note and Save Settings each write only their own half ----

test("Save Settings writes the settings with the last saved note, and nothing else", async () => {
  const { fetchImpl, requests } = makeFetch({ note: 200, noteText: "saved note", settings: {}, files: [SLEEP_FILE] });
  const { area, sleepImage, screenSelect, quotes, saveSettings, status, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  area.value = "typed but not saved";
  sleepImage.checked = true;
  screenSelect.value = "x3";
  quotes.checked = true;
  await saveSettings.onclick();

  assert.equal(calls.length, 1);
  assert.deepEqual(configWrites(calls), [{ note: "saved note", settings: { sleepImage: true, screenSize: "x3", quoteImage: true, invertQuote: false } }]);
  assert.equal(requests.some((r) => r.url.startsWith("/upload") || r.url === "/delete" || r.url.startsWith("/api/files")), false);
  assert.equal(readmeWrites(calls).length, 0);
  assert.equal(status.textContent, "✓ Settings saved successfully.");
  assert.match(status.className, /crossnotes-success/);
});

test("Save Note writes the note with the last saved settings, not the ones in the controls", async () => {
  const { fetchImpl, requests } = makeFetch({ note: 200, noteText: "old", settings: { sleepImage: false, screenSize: "x4", quoteImage: false, invertQuote: false } });
  const { area, sleepImage, screenSelect, quotes, save, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  sleepImage.checked = true;
  screenSelect.value = "x3";
  quotes.checked = true;
  area.value = "new note";
  await save.onclick();

  assert.deepEqual(configWrites(calls), [{ note: "new note", settings: { sleepImage: false, screenSize: "x4", quoteImage: false, invertQuote: false } }]);
  assert.equal(requests.some((r) => r.url.startsWith("/upload")), false);
});

test("after Save Settings, Save Note uses the new settings, and after Save Note, Save Settings keeps the new note", async () => {
  const { fetchImpl } = makeFetch({ note: 200, noteText: "old" });
  const { area, sleepImage, screenSelect, quotes, save, saveSettings, calls } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  sleepImage.checked = true;
  screenSelect.value = "x4";
  await saveSettings.onclick();

  area.value = "second";
  await save.onclick();

  quotes.checked = true;
  area.value = "unsaved third";
  await saveSettings.onclick();

  assert.deepEqual(configWrites(calls), [
    { note: "old", settings: { sleepImage: true, screenSize: "x4", quoteImage: false, invertQuote: false } },
    { note: "second", settings: { sleepImage: true, screenSize: "x4", quoteImage: false, invertQuote: false } },
    { note: "second", settings: { sleepImage: true, screenSize: "x4", quoteImage: true, invertQuote: false } },
  ]);
});

test("a failed settings write is a friendly error, the button comes back and the saved settings stay as they were", async () => {
  const { fetchImpl } = makeFetch({ note: 200, noteText: "old" });
  let write = async () => ({ ok: false });
  const { sleepImage, screenSelect, area, save, saveSettings, status, calls } = await boot({ fetchImpl, writeImpl: (p, b) => write(p, b), document: {} });

  sleepImage.checked = true;
  screenSelect.value = "x4";
  await saveSettings.onclick();

  assert.match(status.className, /crossnotes-error/);
  assert.equal(status.textContent, "✗ Couldn't save settings, so please try again.");
  assert.equal(saveSettings.disabled, false);
  assert.equal(saveSettings.textContent, "Save Settings");

  write = ok;
  area.value = "hello";
  await save.onclick();

  assert.deepEqual(configWrites(calls).at(-1).settings, { sleepImage: false, screenSize: "x4", quoteImage: false, invertQuote: false });
});

test("a config.json that cannot be read disables both Save buttons", async () => {
  const { fetchImpl } = makeFetch({ note: 200, rawConfig: "{ bad" });
  const { save, saveSettings } = await boot({ fetchImpl, writeImpl: ok, document: {} });

  assert.equal(save.disabled, true);
  assert.equal(saveSettings.disabled, true);
});

// ---- Quotes ----

// The saved settings have the sleep image and quotes on (X4), then Save Note is pressed with the given note.
async function saveWithQuotes(fetchOptions, text = "") {
  const { document, texts } = makeCanvasDocument();
  const { fetchImpl, requests } = makeFetch({ note: 200, noteText: "", settings: { sleepImage: true, screenSize: "x4", quoteImage: true, invertQuote: false }, ...fetchOptions });
  const booted = await boot({ fetchImpl, writeImpl: ok, document });

  booted.area.value = text;
  await booted.save.onclick();

  return { ...booted, requests, texts };
}

test("an empty note with quotes on uploads a valid quote image as /sleep.bmp and deletes nothing", async () => {
  const { requests, texts, status, save } = await saveWithQuotes({ files: [SLEEP_FILE] });
  const upload = requests.find((r) => r.url.startsWith("/upload"));
  const file = upload.options.body.get("file");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);

  assert.equal(upload.url, "/upload?path=%2F&overwrite=1");
  assert.equal(file.name, "sleep.bmp");
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), "BM");
  assert.equal(view.getInt32(18, true), 480);
  assert.equal(view.getInt32(22, true), 800);
  assert.equal(view.getUint16(28, true), 2);
  assert.equal(bytes.length, 70 + 120 * 800);

  assert.ok(texts.some((t) => t.text === "Well done is better than well said." && t.font.startsWith("italic")));
  assert.ok(texts.some((t) => t.text === "\u2014 Benjamin Franklin" && t.align === "right"));
  assert.equal(requests.some((r) => r.url === "/delete" || r.url.startsWith("/api/files")), false);
  assert.equal(status.textContent, "✓ Note saved, and a quote was set as your sleep image.");
  assert.equal(save.disabled, false);
});

test("Random Quotes on its own makes a quote image every time, with a note or without one, and the note is not drawn", async () => {
  for (const text of ["", "hello"]) {
    const { requests, texts, status } = await saveWithQuotes({ settings: { sleepImage: false, screenSize: "x4", quoteImage: true, invertQuote: false }, files: [SLEEP_FILE] }, text);
    const upload = requests.find((r) => r.url.startsWith("/upload"));
    const file = upload.options.body.get("file");
    const bytes = new Uint8Array(await file.arrayBuffer());

    assert.equal(upload.url, "/upload?path=%2F&overwrite=1", text);
    assert.equal(file.name, "sleep.bmp", text);
    assert.equal(bytes.length, 70 + 120 * 800, text);
    assert.ok(texts.some((t) => t.text === "Well done is better than well said." && t.font.startsWith("italic")), text);
    assert.equal(texts.some((t) => t.text === "hello"), false, text);
    assert.equal(requests.some((r) => r.url === "/delete"), false, text);
    assert.equal(status.textContent, "✓ Note saved, and a quote was set as your sleep image.", text);
  }
});

test("Invert Quote Image draws the quote in white on a black page, and leaves it black on white when off", async () => {
  for (const invertQuote of [false, true]) {
    const { rects, texts, images, requests } = await (async () => {
      const { document, texts, rects, images } = makeCanvasDocument();
      const { fetchImpl, requests } = makeFetch({ note: 200, noteText: "", settings: { sleepImage: false, screenSize: "x4", quoteImage: true, invertQuote } });
      const booted = await boot({ fetchImpl, writeImpl: ok, document });

      await booted.save.onclick();

      return { rects, texts, images, requests };
    })();
    const paper = invertQuote ? "#000" : "#fff";
    const ink = invertQuote ? "#fff" : "#000";
    const quote = texts.find((t) => t.text === "Well done is better than well said.");
    const author = texts.find((t) => t.text === "\u2014 Benjamin Franklin");
    const page = rects.find((r) => r.w === 480 && r.h === 800);
    const pageIcon = images.filter((i) => i.w === 47 && i.h === 60).at(-1);

    assert.equal(requests.some((r) => r.url.startsWith("/upload")), true, String(invertQuote));
    assert.equal(page.color, paper, String(invertQuote));
    assert.equal(quote.color, ink, String(invertQuote));
    assert.equal(author.color, invertQuote ? "#aaa" : "#555", String(invertQuote));

    // The black icon file is drawn as it is on a white page, and flipped on its own canvas (no url) on a black page.
    assert.equal(pageIcon.url === undefined, invertQuote, String(invertQuote));
  }
});

test("if no quote image can be made, /sleep.bmp is removed, the setting stays on and an error says so", async () => {
  const unusable = [
    { quotesStatus: 404 },
    { quotesBody: "{ not json" },
    { quotesBody: "[]" },
    { quotesBody: "null" },
    { quotesBody: JSON.stringify([{ text: "No author" }, { author: "No text" }, { text: "  ", author: "Blank" }, 42, null]) },
  ];

  for (const options of unusable) {
    const { requests, status } = await saveWithQuotes({ ...options, files: [SLEEP_FILE] });

    assert.equal(requests.some((r) => r.url.startsWith("/upload")), false, JSON.stringify(options));
    assert.equal(requests.some((r) => r.url === "/delete"), true, JSON.stringify(options));
    assert.equal(status.textContent, "✗ Note saved, but couldn't make a quote image.", JSON.stringify(options));
  }
});

test("quotes on does not replace a real note: the note is drawn and quotes.json is never read", async () => {
  const { requests, texts, status } = await saveWithQuotes({}, "hello");

  assert.equal(requests.some((r) => r.url.endsWith("file=quotes.json")), false);
  assert.ok(texts.some((t) => t.text === "hello" && t.font.startsWith("26px")));
  assert.equal(texts.some((t) => t.text.includes("Franklin")), false);
  assert.equal(requests.filter((r) => r.url.startsWith("/upload")).length, 1);
  assert.equal(status.textContent, "✓ Note and image saved successfully.");
});
