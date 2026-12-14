import assert from "node:assert/strict";
import test from "node:test";
import { dragOffset, settleMotion, shouldStep, swipeAxis } from "../src/swipe.ts";

test("tap jitter stays pending and ambiguous drags favour vertical scrolling", () => {
  assert.equal(swipeAxis(3, -4), "pending");
  assert.equal(swipeAxis(12, -11), "vertical");
  assert.equal(swipeAxis(-10, 28), "vertical");
  assert.equal(swipeAxis(-18, 6), "horizontal");
});

test("slow pulls scale with the pane, flicks work on wide screens and reversing cancels", () => {
  for (const direction of [-1, 1]) {
    assert.equal(shouldStep(90 * direction, 0, 320), true);
    assert.equal(shouldStep(90 * direction, 0, 768), false);
    assert.equal(shouldStep(190 * direction, 0, 1366), true);
    assert.equal(shouldStep(43 * direction, 0.8 * direction, 1366), true);
    assert.equal(shouldStep(12 * direction, 1.2 * direction, 320), false);
    assert.equal(shouldStep(215 * direction, -0.7 * direction, 390), false);
  }
});

test("the track follows the finger but resists the end of a card and cannot skip a page", () => {
  assert.equal(dragOffset(-103, 375, true), -103);
  assert.equal(dragOffset(550, 375, true), 375);
  const near = dragOffset(40, 375, false);
  const far = dragOffset(300, 375, false);
  assert.ok(near > 0 && near < far && far < 60);
  assert.equal(dragOffset(-300, 375, false), -far);
});

test("each frame moves toward the destination, including after a fast release near the edge", () => {
  for (const [from, to, velocity] of [[-81, -390, -1.2], [380, 390, 3], [-220, -1500, -0.3], [28, 0, 0.5], [-40, 0, 0]]) {
    const { frames } = settleMotion(from, to, velocity);
    assert.equal(frames[0], from);
    assert.equal(frames.at(-1), to);
    assert.ok(Math.abs(frames.at(-2)! - to) < 1);
    for (let i = 1; i < frames.length; i++) {
      assert.ok((to - frames[i]) * (to - from) >= 0);
      assert.ok((frames[i] - frames[i - 1]) * (to - from) >= 0);
    }
  }
});
