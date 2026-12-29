import assert from "node:assert/strict";
import test from "node:test";
import { isNotch, nextStop, stopsIn } from "../src/lib/wheel.ts";

const e = (deltaY: number, wheelDeltaY?: number, deltaMode = 0) => ({ deltaY, wheelDeltaY, deltaMode });

test("a notched wheel is told from a trackpad", () => {
  assert.equal(isNotch(e(4.000244140625, -120)), true); // Chrome on a Mac, slow
  assert.equal(isNotch(e(100, -120)), true); // Chrome on Windows
  assert.equal(isNotch(e(3, undefined, 1)), true); // Firefox, in lines
  assert.equal(isNotch(e(4.000244140625, -12), true), true); // Safari
  assert.equal(isNotch(e(7, -21)), false); // trackpad
  assert.equal(isNotch(e(7 / 1.1, -19)), false); // trackpad, browser zoom 110%
  assert.equal(isNotch(e(7, -21), true), false); // trackpad, Safari
});

test("a panel that fits is one stop, a taller one is read through to its end", () => {
  assert.deepEqual(stopsIn(1000, 1850, 850), [1000]);
  assert.deepEqual(stopsIn(1000, 1880, 850), [1000]); // 30px over: only padding
  assert.deepEqual(stopsIn(1000, 2250, 850), [1000, 1400]);
  assert.deepEqual(stopsIn(1000, 3000, 1000), [1000, 1850, 2000]);
  assert.deepEqual(stopsIn(1000, 3000, 1000, [1020, 1400, 1700]), [1000, 1700, 2000]); // from break to break
});

test("the wheel goes to the next stop from anywhere", () => {
  const stops = [0, 2210, 3060];
  assert.equal(nextStop(stops, 0, 1), 2210);
  assert.equal(nextStop(stops, 2209.5, 1), 3060); // a rounded place is still that place
  assert.equal(nextStop(stops, 1200, -1), 0);
  assert.equal(nextStop(stops, 3060, 1), undefined);
});
