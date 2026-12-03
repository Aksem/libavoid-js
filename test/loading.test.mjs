// The loader contract of the published bundle: `AvoidLib.load(wasm?)` and
// `AvoidLib.getInstance()`. Loading with the default path is covered by every
// binding test; the classes and enums the module exposes are covered by
// surface.test.mjs and enums.test.mjs.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { IS_BROWSER } from "./helpers.mjs";

// libavoid.wasm compiled once per file. A WebAssembly.Module is immutable, so
// tests can share it.
const test = it.extend({
  wasmModule: [async ({}, use) => use(await WebAssembly.compile(await readWasm())), { scope: "file" }],
});

// Literal `new URL("...", import.meta.url)`: in the browser, Vite rewrites only
// literal specifiers to URLs its dev server serves.
const DIST_ENTRY = IS_BROWSER
  ? new URL("../dist/index.js", import.meta.url)
  : new URL("../dist/index-node.mjs", import.meta.url);

// AvoidLib is a singleton per module instance. A unique query string makes the
// module loader evaluate the bundle again, so each test gets an unloaded AvoidLib.
let instanceCount = 0;
async function freshAvoidLib() {
  instanceCount += 1;
  const { AvoidLib } = await import(/* @vite-ignore */ `${DIST_ENTRY.href}?instance=${instanceCount}`);
  return AvoidLib;
}

// Node reads the wasm from a file path, the browser fetches it from a URL.
async function toLoadPath(url) {
  return IS_BROWSER ? url.href : (await import("node:url")).fileURLToPath(url);
}

describe("AvoidLib", () => {
  it("getInstance() throws before load()", async () => {
    const AvoidLib = await freshAvoidLib();
    expect(() => AvoidLib.getInstance()).toThrow(/initialized before using/);
  });

  it("a second load() keeps the first instance", async () => {
    const AvoidLib = await freshAvoidLib();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await AvoidLib.load();
    const first = AvoidLib.getInstance();
    await AvoidLib.load();
    expect(AvoidLib.getInstance()).toBe(first);
    log.mockRestore();
  });

  it("load(path) loads the wasm from the given path, not the default", async () => {
    // The default dist/libavoid.wasm exists, so a successful load alone can't
    // tell which file was used. A missing file at the given path must reject.
    const missing = await freshAvoidLib();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(missing.load(await toLoadPath(new URL("./does-not-exist/libavoid.wasm", import.meta.url)))).rejects.toThrow();
    err.mockRestore();
    warn.mockRestore();

    const AvoidLib = await freshAvoidLib();
    await AvoidLib.load(await toLoadPath(new URL("../dist/libavoid.wasm", import.meta.url)));
    expectRoutes(AvoidLib);
  });

  it("load(url) accepts a URL object", async () => {
    const AvoidLib = await freshAvoidLib();
    await AvoidLib.load(new URL("../dist/libavoid.wasm", import.meta.url));
    expectRoutes(AvoidLib);
  });

  // If load(module) fell back to the default loader, it would instantiate
  // compiled bytes (WebAssembly.instantiate(bytes) in Node,
  // instantiateStreaming in the browser) instead of the given module.
  test("load(module) only instantiates the given WebAssembly.Module", async ({ wasmModule }) => {
    const instantiate = vi.spyOn(WebAssembly, "instantiate");
    onTestFinished(() => instantiate.mockRestore());
    const AvoidLib = await freshAvoidLib();
    await AvoidLib.load(wasmModule);
    expect(instantiate).toHaveBeenCalledExactlyOnceWith(wasmModule, expect.any(Object));
    expectRoutes(AvoidLib);
  });

  test("load(module) can be called with the same module for several instances", async ({ wasmModule }) => {
    const first = await freshAvoidLib();
    const second = await freshAvoidLib();
    await first.load(wasmModule);
    await second.load(wasmModule);
    expect(second.getInstance()).not.toBe(first.getInstance());
    expectRoutes(first);
    expectRoutes(second);
  });

  test("load(module) rejects, and does not hang, if the module does not fit", async ({ wasmModule }) => {
    // A valid module whose imports are not those of libavoid.wasm: it imports
    // a global the glue does not provide, from the import module libavoid.wasm
    // uses (the release build minifies its name, so it is read, not hard-coded).
    const importModule = WebAssembly.Module.imports(wasmModule)[0].module;
    const otherModule = await WebAssembly.compile(wasmImportingGlobal(importModule, "not_provided"));
    const AvoidLib = await freshAvoidLib();
    await expect(AvoidLib.load(otherModule)).rejects.toThrow(WebAssembly.LinkError);
    expect(AvoidLib.avoidLib).toBeUndefined();

    // The failure leaves AvoidLib unloaded, so the load can be retried.
    await AvoidLib.load(wasmModule);
    expectRoutes(AvoidLib);
  });

  it("load() rejects anything but a path, URL or WebAssembly.Module", async () => {
    const AvoidLib = await freshAvoidLib();
    await expect(AvoidLib.load(new Uint8Array(8))).rejects.toThrow(TypeError);
    await expect(AvoidLib.load({ instantiateWasm() {} })).rejects.toThrow(TypeError);
    expect(AvoidLib.avoidLib).toBeUndefined();
  });
});

async function readWasm() {
  const url = new URL("../dist/libavoid.wasm", import.meta.url);
  return IS_BROWSER
    ? (await fetch(url)).arrayBuffer()
    : (await import("node:fs/promises")).readFile(url);
}

function expectRoutes(AvoidLib) {
  const Avoid = AvoidLib.getInstance();
  const router = new Avoid.Router(Avoid.RouterFlag.PolyLineRouting);
  expect(router.addShape({ x: 0, y: 0, width: 2, height: 4 }).position()).toEqual(new Avoid.Point(1, 2));
  router.delete();
}

// The bytes of a wasm module with a single import: an immutable i32 global
// `module.name` (ASCII names shorter than 128 bytes).
function wasmImportingGlobal(module, name) {
  const str = (s) => [s.length, ...new TextEncoder().encode(s)];
  const entry = [...str(module), ...str(name), 0x03, 0x7f, 0x00]; // global, i32, immutable
  const section = [0x01, ...entry]; // 1 import
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version
    0x02, section.length, ...section, // import section
  ]);
}
