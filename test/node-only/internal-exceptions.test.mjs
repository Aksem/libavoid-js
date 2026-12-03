// A C++ exception thrown and caught inside wasm must stay there. Built with
// ASSERTIONS (which implies EXCEPTION_STACK_TRACES), every C++ throw instead
// created a `WebAssembly.Exception` in JS and captured a JS stack trace, which
// made routing several times slower while libavoid used exceptions for control
// flow (issue #51). This test checks the build, not timing.
//
// The throw comes from the `_throwForTest` hook, not from a libavoid scene:
// whether libavoid throws internally depends on its version, the build flag
// doesn't. The ASSERTIONS build (examples/debug-dist) counts 1 here.
//
// Node only: it replaces the global `WebAssembly.Exception`, so it runs in its
// own Node process, where that can't affect other tests.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const NODE_ENTRY = new URL("../../dist/index-node.mjs", import.meta.url);

const SCRIPT = `
let constructed = 0;
WebAssembly.Exception = new Proxy(WebAssembly.Exception, {
  construct(target, args) { constructed++; return Reflect.construct(target, args); },
});
const { AvoidLib } = await import(${JSON.stringify(NODE_ENTRY.href)});
await AvoidLib.load();
const Avoid = AvoidLib.getInstance();
const result = Avoid._throwForTest(0);
console.log(JSON.stringify({ result, constructed }));
`;

describe("C++ exceptions inside wasm", () => {
  it("are thrown and caught without creating JS exceptions", () => {
    const out = execFileSync(process.execPath, ["--input-type=module", "--eval", SCRIPT], { encoding: "utf8" });
    // -1: the hook did throw and its guard caught it, so a 0 below means something.
    expect(JSON.parse(out)).toEqual({ result: -1, constructed: 0 });
  });
});
