// Errors inside processTransaction: they must become JS errors and leave the
// module usable. A C++ exception or a JS exception unwinding through wasm
// would otherwise abort the whole module (ABORT_ON_WASM_EXCEPTIONS).
import { describe, expect, vi } from "vitest";
import { BUILDS, bindingTest, callEveryMethod, makeRect, routeOf } from "./helpers.mjs";

describe.each(BUILDS)("$name build: errors", (build) => {
  const it = bindingTest(build);

  /** A router that routes, with `count` connectors that each record their callback calls. */
  function scene(Avoid, newRouter, count = 3) {
    const router = newRouter(Avoid.RouterFlag.OrthogonalRouting);
    const shape = router.addShape(makeRect(40, -20, 60, 30).rect);
    const conns = Array.from({ length: count }, (_, i) =>
      router.addConnector({ x: 0, y: i * 5 }, { x: 100, y: i * 5 }),
    );
    return { router, shape, conns };
  }

  /** Checks that the module still works: a new router routes around a shape. */
  function expectModuleUsable(Avoid, newRouter) {
    const router = newRouter(Avoid.RouterFlag.OrthogonalRouting);
    router.addShape(makeRect(40, -10, 60, 10).rect);
    const conn = router.addConnector({ x: 0, y: 0 }, { x: 100, y: 0 });
    router.processTransaction();
    expect(routeOf(conn).length).toBeGreaterThan(2);
  }

  describe("a connector callback that throws", () => {
    it("processTransaction throws that error after all callbacks ran", ({ Avoid, newRouter }) => {
      const { router, conns } = scene(Avoid, newRouter);
      const error = new Error("callback failed");
      const others = [vi.fn(), vi.fn()];
      conns[0].setCallback(() => {
        throw error;
      });
      conns[1].setCallback(others[0]);
      conns[2].setCallback(others[1]);

      expect(() => router.processTransaction()).toThrow(error);
      expect(others[0]).toHaveBeenCalledTimes(1);
      expect(others[1]).toHaveBeenCalledTimes(1);
      // libavoid finished the transaction: every route goes around the shape.
      for (const conn of conns) expect(routeOf(conn).length).toBeGreaterThan(2);
    });

    it("throws the first error if several callbacks throw", ({ Avoid, newRouter }) => {
      const { router, conns } = scene(Avoid, newRouter);
      const thrown = [];
      for (const conn of conns) {
        conn.setCallback(() => {
          const error = new Error(`callback ${thrown.length}`);
          thrown.push(error);
          throw error;
        });
      }
      expect(() => router.processTransaction()).toThrow(/callback 0/);
      expect(thrown).toHaveLength(3);
    });

    it("throws any value, not only Errors", ({ Avoid, newRouter }) => {
      const { router, conns } = scene(Avoid, newRouter, 1);
      conns[0].setCallback(() => {
        throw "a string";
      });
      expect(() => router.processTransaction()).toThrow("a string");
    });

    it("leaves the router usable", ({ Avoid, newRouter }) => {
      const { router, shape, conns } = scene(Avoid, newRouter, 1);
      let fail = true;
      const callback = vi.fn(() => {
        if (fail) throw new Error("callback failed");
      });
      conns[0].setCallback(callback);
      expect(() => router.processTransaction()).toThrow("callback failed");

      fail = false;
      router.moveShape(shape, 0, 100);
      expect(router.processTransaction()).toBe(true);
      expect(callback).toHaveBeenCalledTimes(2);
      expect(routeOf(conns[0])).toEqual([[0, 0], [100, 0]]);
      router.delete();
      expect(router.isDeleted()).toBe(true);
      expectModuleUsable(Avoid, newRouter);
    });
  });

  describe("libavoid throws (C++ exception)", () => {
    // No known scene makes libavoid throw, so the binding is replaced by the
    // test hook, which throws a C++ exception under the same guard.
    const KIND = { runtimeError: 0, cString: 1, other: 2 };
    function failingRouter(Avoid, newRouter, kind = KIND.runtimeError) {
      const s = scene(Avoid, newRouter);
      s.pin = s.shape.addPin({ classId: 1, x: 0, y: 0.5 });
      s.junction = s.router.addJunction({ x: 50, y: 70 });
      s.router.processTransaction();
      s.router._processTransaction = () => Avoid._throwForTest(kind);
      s.router.moveShape(s.shape, 0, 1);
      return s;
    }

    it.for([
      ["a std::exception", KIND.runtimeError, "std::runtime_error: thrown for a test"],
      ["a C string", KIND.cString, "const char*"],
      ["another type", KIND.other, "NotAnException"],
    ])("%s becomes a LibavoidError with its type", ([, kind, message], { Avoid, newRouter }) => {
      const { router } = failingRouter(Avoid, newRouter, kind);
      let error;
      try {
        router.processTransaction();
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(Avoid.LibavoidError);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe("LibavoidError");
      expect(error.message).toMatch(/^Router\.processTransaction: libavoid failed: /);
      expect(error.message).toContain(message);
    });

    it("keeps an earlier callback error as the cause", ({ Avoid, newRouter }) => {
      const { router, shape, conns } = scene(Avoid, newRouter);
      router.processTransaction();
      const callbackError = new Error("callback failed");
      conns[0].setCallback(() => {
        throw callbackError;
      });
      // Run the real transaction (the callback throws), then fail like libavoid.
      const realProcessTransaction = router._processTransaction;
      router._processTransaction = function () {
        realProcessTransaction.call(this);
        return Avoid._throwForTest(KIND.runtimeError);
      };
      router.moveShape(shape, 0, 1);
      let error;
      try {
        router.processTransaction();
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(Avoid.LibavoidError);
      expect(error.message).toContain("a connector callback had thrown before");
      expect(error.cause).toBe(callbackError);
    });

    // Covers every method of every handle class, so that one missing from the
    // guards (a new method or class) fails here; see publicMethods.
    it("every method of the router and everything it owns throws afterwards", ({ Avoid, newRouter }) => {
      const { router, shape, junction, conns, pin } = failingRouter(Avoid, newRouter);
      let original;
      try {
        router.processTransaction();
      } catch (e) {
        original = e;
      }
      const results = callEveryMethod([
        ["Router", router],
        ["ShapeRef", shape],
        ["JunctionRef", junction],
        ["ConnRef", conns[0]],
        ["ShapeConnectionPin", pin],
      ]);
      for (const [name, error] of results) {
        expect(error, name).toBeInstanceOf(Avoid.LibavoidError);
        expect(error.message, name).toMatch(new RegExp(`^${name.replace(".", "\\.")}: the router failed earlier`));
        expect(error.cause, name).toBe(original);
      }
    });

    it("deleting the objects and the router still works", ({ Avoid, newRouter }) => {
      const { router, shape, conns, pin } = failingRouter(Avoid, newRouter);
      expect(() => router.processTransaction()).toThrow(Avoid.LibavoidError);
      pin.delete();
      conns[0].delete();
      shape.delete();
      expect([pin.isDeleted(), conns[0].isDeleted(), shape.isDeleted()]).toEqual([true, true, true]);
      router.delete();
      expect(router.isDeleted()).toBe(true);
      expect(conns[1].isDeleted()).toBe(true);
      expect(() => router.delete()).toThrow(/already deleted/);
      expect(() => router.processTransaction()).toThrow(/already deleted/);
    });

    it("other routers and new ones keep working", ({ Avoid, newRouter }) => {
      const other = scene(Avoid, newRouter, 1);
      const { router } = failingRouter(Avoid, newRouter);
      expect(() => router.processTransaction()).toThrow(Avoid.LibavoidError);
      other.router.processTransaction();
      expect(routeOf(other.conns[0]).length).toBeGreaterThan(2);
      expectModuleUsable(Avoid, newRouter);
    });

    it("the error message is taken only once", ({ Avoid }) => {
      expect(Avoid._throwForTest(KIND.runtimeError)).toBe(-1);
      expect(Avoid._takeError()).toBe("std::runtime_error: thrown for a test");
      expect(Avoid._takeError()).toBe("");
      expect(Avoid._throwForTest(-1)).toBe(0);
    });
  });
});
