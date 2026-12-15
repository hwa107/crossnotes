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
    ".crossnotes-btn": el("button"),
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

async function boot({ fetchImpl, writeImpl }) {
  let cb;
  const container = makeContainer();
  const calls = [];
  const timers = [];

  const api = {
    name: "crossnotes",
    writeFile: async (p, b64) => {
      calls.push([p, b64]);
      return writeImpl(p, b64);
    },
  };

  const ctx = {
    CrossPoint: {
      registerPlugin: (f) => {
        cb = f;
      },
    },
    fetch: fetchImpl,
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

  const area = container.els[".crossnotes-area"];
  const save = container.els[".crossnotes-btn"];
  const status = container.els[".crossnotes-status"];

  return { container, area, save, status, calls, timers };
}

const ok = async () => ({ ok: true });
const missing = async () => ({ ok: false, status: 404 });

test("loads existing note and shows green success", async () => {
  let url;

  const { area, status } = await boot({
    fetchImpl: async (u) => {
      url = u;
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

test("markup is static HTML with a 12-row textarea and styled button", async () => {
  const { container } = await boot({ fetchImpl: missing, writeImpl: ok });

  assert.match(container.innerHTML, /<h3>CrossNotes<\/h3>/);
  assert.match(container.innerHTML, /<textarea class="crossnotes-area" rows="12"><\/textarea>/);
  assert.match(container.innerHTML, /<button class="crossnotes-btn">Save note<\/button>/);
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
  const { area, save, status, calls, timers } = await boot({ fetchImpl: missing, writeImpl: ok });

  area.value = "café ✓";
  await save.onclick();

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "/Notes/crossnotes.txt");
  assert.equal(Buffer.from(calls[0][1], "base64").toString("utf8"), "café ✓");
  assert.match(status.textContent, /Note saved successfully/);
  assert.match(status.className, /crossnotes-success/);
  assert.equal(save.disabled, false);
  assert.equal(save.textContent, "Save note");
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
    assert.match(status.textContent, /Couldn't save your note/);
    assert.doesNotMatch(status.textContent, /boom|stack/);
    assert.equal(save.disabled, false);
    assert.equal(save.textContent, "Save note");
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

  for (const name of ["NOTES_PATH", "MAX_BYTES", "CSS", "MARKERS", "encodeBase64Utf8", "byteLength"]) {
    assert.equal(vm.runInContext(`typeof ${name}`, ctx), "undefined", name);
  }
});

test("top level of plugin.js only calls registerPlugin", () => {
  const top = SRC.split("\n").filter((l) => /^(const|let|var|function|async function|class)\b/.test(l));

  assert.deepEqual(top, []);
});

test("plugin.js does not use createElement or brace-less if/else/for", () => {
  assert.doesNotMatch(SRC, /createElement/);
  assert.doesNotMatch(SRC, /^\s*(if|for|while)\b[^{\n]*\)\s*[^{\s][^\n]*;\s*$/m);
  assert.doesNotMatch(SRC, /^\s*else\b(?!\s*(\{|if\b))/m);
});
