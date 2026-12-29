import assert from "node:assert/strict";
import test from "node:test";
import { SCALE, parseAsk } from "../src/lib/format.ts";

test("an asking price stays above zero and within what a coupon can pay", () => {
  assert.equal(parseAsk("0.52", SCALE), 5_200_000n);
  assert.equal(parseAsk("1.00", SCALE), SCALE);
  assert.throws(() => parseAsk("1.0000001", SCALE), /at most \$1\.00/);
  assert.throws(() => parseAsk("0", SCALE), /above zero/);
  assert.throws(() => parseAsk("", SCALE), /Invalid numeric value/);
});
