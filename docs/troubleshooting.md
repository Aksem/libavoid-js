---
title: Troubleshooting
group: Guides
---

# Troubleshooting

## The wasm file is not found

`AvoidLib.load()` looks for `libavoid.wasm` next to the JS file that loads it.
If your bundler or server puts the wasm somewhere else, pass its URL:

```js
await AvoidLib.load('/assets/libavoid.wasm');
```

The file to serve is `node_modules/libavoid-js/dist/libavoid.wasm`.

## `RuntimeError: Aborted(CompileError: WebAssembly.instantiate(): expected magic word ...`

The `libavoid.wasm` the browser received is not a valid wasm file, typically an
HTML error page or a file mangled by a dev server. Check in the Network tab of
the browser that it is downloaded without errors and that its size is the same
as that of the [libavoid.wasm file](https://github.com/Aksem/libavoid-js/blob/master/dist/libavoid.wasm).

## WebAssembly may not be compiled

{@link AvoidLibType.load | AvoidLib.load()} fails with
`RuntimeError: Aborted(CompileError: WebAssembly.instantiate(): Wasm code generation disallowed by embedder)`
or, in a browser, a `CompileError` that refers to the Content Security Policy.
The environment does not allow compiling WebAssembly:

- **Content Security Policy:** add `'wasm-unsafe-eval'` to its `script-src`
  directive. It allows compiling WebAssembly, not `eval()` of JavaScript.
- **A runtime that does not allow compiling WebAssembly, but compiles the
  `.wasm` files you import:** import `libavoid-js/libavoid.wasm` and pass the
  `WebAssembly.Module` you get to `load()`, which then only instantiates it:

  ```js
  import wasmModule from "libavoid-js/libavoid.wasm";
  import { AvoidLib } from "libavoid-js";

  await AvoidLib.load(wasmModule);
  ```

  If TypeScript reports `Cannot find module 'libavoid-js/libavoid.wasm'` and
  your runtime's types do not declare `.wasm` imports, declare them yourself:

  ```ts
  declare module "*.wasm" {
    const module: WebAssembly.Module;
    export default module;
  }
  ```

## `Avoid library should be initialized before using`

{@link AvoidLibType.getInstance | AvoidLib.getInstance()} was called before
`await AvoidLib.load()` finished.

## The example does not work when opening `index.html`

Browsers do not load wasm from `file://` URLs. Serve the directory with an
HTTP server, e.g. `npx http-server examples`.

## A connector goes straight through shapes

- Check {@link ConnRef.hasValidRoute}: if it is `false`, the router found no
  route, for example because pin directions or obstacles rule out every path,
  and fell back to a straight line.
- Check that the end is attached with `{ shape, pin }`. A shape's bounds
  passed as an end are read as a free `{ x, y }` point; see
  [Connectors](./connectors.md#connector-ends).

## `TypeError` or `RangeError` from a method

Arguments are checked before they reach wasm, and the message names the method
and the argument, e.g.
`Router.setRoutingParameter: invalid RoutingParameter value 9`. A misspelt enum
name such as `Avoid.ConnType.Orthogonal` is `undefined` and throws a
`TypeError`; a number that is not a value of the enum throws a `RangeError`.
The `@throws` sections of the API reference list the errors of each method.

## `LibavoidError` from `processTransaction()` or another method

libavoid itself failed while routing. This is a bug, in libavoid or in
libavoid-js: please [report it](https://github.com/Aksem/libavoid-js/issues)
with the message and, if you can, the changes that lead to it.

The router that failed can't be used any more. Its methods and those of its
shapes, junctions, connectors and pins throw a `LibavoidError` that says so,
with the original error as `cause`. Delete it and create a new `Router`;
other routers keep working.

## An error from a connector callback

An error thrown by a callback given to `ConnRef.setCallback` doesn't stop
routing: the other callbacks still run, and `processTransaction()` throws the
first error afterwards. The router stays usable.

## Still stuck?

Ask in [GitHub Issues](https://github.com/Aksem/libavoid-js/issues).
