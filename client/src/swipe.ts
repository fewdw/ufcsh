/** Horizontal distances in CSS pixels, velocity in pixels per millisecond. */
export function swipeAxis(dx: number, dy: number) {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return "pending";
  return Math.abs(dx) > 1.35 * Math.abs(dy) ? "horizontal" : "vertical";
}

export function shouldStep(dx: number, velocity: number, width: number) {
  const distance = Math.abs(dx);
  const speed = Math.sign(dx) * velocity;
  // A deliberate flick back cancels even a long pull. A slow drag needs to
  // cross a quarter of the pane, capped within thumb reach on a tablet.
  return speed > -0.45 && (distance >= Math.min(180, width * 0.26)
    || (distance >= 24 && speed >= 0.48));
}

export function dragOffset(dx: number, span: number, available: boolean) {
  if (available) return Math.max(-span, Math.min(dx, span));
  const limit = Math.min(64, span * 0.16);
  return dx * limit / (3 * limit + Math.abs(dx));
}

// Critically damped spring. Match the finger's release speed without flying
// past the destination. The compositor interpolates at the display's cadence.
export function settleMotion(from: number, to: number, velocity: number) {
  const distance = to - from;
  const duration = Math.min(380, 200 + Math.abs(distance) * 0.42);
  const rate = 8 / duration;
  const speed = distance ? Math.max(0, Math.min(velocity / distance, rate)) : 0;
  const remaining = (t: number) => (1 + (rate - speed) * t) * Math.exp(-rate * t);
  // Distribute the spring's tiny remaining distance across the curve. A
  // last-frame correction alone is visible on wide touchscreens.
  const tail = remaining(duration);
  const frames = Array.from({ length: 41 }, (_, i) => {
    const u = i / 40;
    return to - distance * (remaining(duration * u) - tail * u * u);
  });
  return { frames, duration };
}
