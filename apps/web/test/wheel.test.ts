import assert from "node:assert/strict";
import test from "node:test";
import { isNotch, stepOf } from "../src/lib/wheel.ts";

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

test("a slow notch moves the page, a fast one keeps the system's acceleration", () => {
  assert.equal(stepOf(e(4.000244140625, -120)), 80);
  assert.equal(stepOf(e(-4.000244140625, 120)), -80);
  assert.equal(stepOf(e(196, -120)), 196);
  assert.equal(stepOf(e(12.5, -15)), 12.5); // an eighth of a notch from a high-resolution wheel
});
