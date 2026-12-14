import { startTransition, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { dragOffset, settleMotion, shouldStep, swipeAxis } from "../swipe";

type Step = { id: string; go: () => void; warm?: () => void };
type Neighbour = { id: string; side: number };

function withNeighbour(pages: Neighbour[], incoming: Neighbour) {
  if (pages.some(page => page.side === incoming.side && page.id === incoming.id)) return pages;
  return [...pages.filter(page => page.side !== incoming.side), incoming];
}

const GAP = 16;
const translate = (x: number) => `translate3d(${x}px, 0, 0)`;

function ownsGesture(target: EventTarget | null, track: HTMLElement) {
  if (!(target instanceof Element) || target.closest(
    "input, textarea, select, [contenteditable], [role=slider], .touch-none, .touch-pan-y, dialog",
  )) return true;
  // Tiles, scorecards and wide tables keep their own horizontal scrolling.
  for (let node: Element | null = target; node && node !== track; node = node.parentElement) {
    if (node.classList.contains("page-scroll")) break;
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

/** Only the detail pane moves. Keep the rail, header and portalled dock
 * anchored, and promote the actual incoming pane without repainting it. */
export default function SwipePager({ id, prev, next, children, renderPreview }: {
  id: string;
  prev: Step | null;
  next: Step | null;
  children: ReactNode;
  renderPreview: (id: string) => ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const steps = useRef({ prev, next });
  useLayoutEffect(() => { steps.current = { prev, next }; });
  const [neighbours, setNeighbours] = useState<Neighbour[]>([]);
  const [slot, setSlot] = useState({ id, key: 0 });
  if (slot.id !== id) {
    // Preserve the loaded pane and its decoded images on a swipe. Ordinary
    // navigation can reuse the active slot while waiting for fresh data.
    const incoming = neighbours.find(page => page.id === id);
    setSlot({ id, key: slot.key + (incoming?.side ?? 0) });
    setNeighbours([]);
  }

  // Mount one at a time, away from the first paint and the finger's path.
  // Data saver and reduced motion need no speculative pages.
  useEffect(() => {
    if (!navigator.maxTouchPoints || matchMedia("(prefers-reduced-motion: reduce)").matches
      || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const prepare = (side: number) => {
      const step = side > 0 ? steps.current.next : steps.current.prev;
      if (step) startTransition(() => setNeighbours(pages => withNeighbour(pages, { id: step.id, side })));
    };
    const schedule = (side: number, delay: number) => {
      let idle: number | undefined;
      const timer = window.setTimeout(() => {
        if (typeof window.requestIdleCallback === "function") idle = requestIdleCallback(() => prepare(side), { timeout: 400 });
        else prepare(side);
      }, delay);
      return () => {
        clearTimeout(timer);
        if (idle !== undefined) cancelIdleCallback(idle);
      };
    };
    const cancelNext = schedule(1, 250);
    const cancelPrev = schedule(-1, 500);
    return () => { cancelNext(); cancelPrev(); };
  }, [id, prev?.id, next?.id]);

  useLayoutEffect(() => {
    const node = track.current!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let drag: { pointer: number; x: number; y: number; last: number; at: number; velocity: number; span: number; active: boolean } | null = null;
    let animation: Animation | undefined;
    let side = 0;
    let offset = 0;
    let suppressClick = false;
    const reset = () => {
      if (animation) animation.onfinish = null;
      animation?.cancel();
      animation = undefined;
      drag = null;
      side = offset = 0;
      node.style.transform = "";
    };
    const start = (e: PointerEvent) => {
      if (e.pointerType === "touch" && !e.isPrimary) { reset(); return; }
      if (!(e.target instanceof Node) || !node.contains(e.target)) return;
      suppressClick = Boolean(animation);
      if (e.pointerType !== "touch") return;
      // Leave the OS back/forward edges and a zoomed viewport to the browser.
      if (e.clientX < 20 || e.clientX > window.innerWidth - 20 || (window.visualViewport?.scale ?? 1) > 1
        || (!steps.current.prev && !steps.current.next) || ownsGesture(e.target, node)) return;
      // A second touch can catch a settling page at its painted position.
      const caught = Boolean(animation);
      if (animation) {
        if (animation.playState === "finished") return;
        offset = new DOMMatrixReadOnly(getComputedStyle(node).transform).m41;
        animation.onfinish = null;
        animation.cancel();
        animation = undefined;
        node.style.transform = translate(offset);
        node.setPointerCapture(e.pointerId);
      }
      drag = { pointer: e.pointerId, x: e.clientX - offset, y: e.clientY, last: e.clientX, at: e.timeStamp,
        velocity: 0, span: node.getBoundingClientRect().width + GAP, active: caught };
    };
    const move = (e: PointerEvent) => {
      if (!drag || drag.pointer !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      if (!drag.active) {
        const axis = swipeAxis(dx, e.clientY - drag.y);
        if (axis === "pending") return;
        if (axis === "vertical" || e.defaultPrevented) { drag = null; return; }
        drag.active = true;
        suppressClick = true;
        node.setPointerCapture(e.pointerId);
      }
      const dt = e.timeStamp - drag.at;
      if (dt > 0) {
        const blend = 1 - Math.exp(-dt / 32);
        drag.velocity += ((e.clientX - drag.last) / dt - drag.velocity) * blend;
        drag.last = e.clientX;
        drag.at = e.timeStamp;
      }
      const direction = -Math.sign(dx);
      const step = direction > 0 ? steps.current.next : steps.current.prev;
      if (direction !== side) {
        side = direction;
        if (side && step && !reduced.matches) {
          step.warm?.();
          const incoming = { id: step.id, side };
          setNeighbours(pages => withNeighbour(pages, incoming));
        }
      }
      offset = dragOffset(dx, drag.span, Boolean(step));
      if (!reduced.matches) node.style.transform = translate(offset);
    };
    const end = (e: PointerEvent) => {
      if (!drag || drag.pointer !== e.pointerId) return;
      const { active, last, x, at, span } = drag;
      const velocity = drag.velocity * Math.exp(-Math.max(0, e.timeStamp - at - 16) / 40);
      drag = null;
      if (!active) return;
      const step = side > 0 ? steps.current.next : steps.current.prev;
      const commit = step && e.type === "pointerup" && shouldStep(last - x, velocity, span - GAP);
      const target = commit ? -side * span : 0;
      const finish = () => {
        if (commit) step.go();
        else reset();
      };
      if (reduced.matches || Math.abs(target - offset) < 1) { finish(); return; }
      const { frames, duration } = settleMotion(offset, target, velocity);
      animation = node.animate(frames.map(x => ({ transform: translate(x) })), { duration, fill: "forwards" });
      animation.onfinish = finish;
    };
    const click = (e: MouseEvent) => {
      if (suppressClick && e.detail) { e.preventDefault(); e.stopPropagation(); }
      suppressClick = false;
    };
    // A second finger may land outside the pane during a pinch.
    window.addEventListener("pointerdown", start, true);
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
    node.addEventListener("click", click, true);
    window.addEventListener("resize", reset);
    return () => {
      reset();
      window.removeEventListener("pointerdown", start, true);
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", end);
      node.removeEventListener("pointercancel", end);
      node.removeEventListener("click", click, true);
      window.removeEventListener("resize", reset);
    };
  }, [id, location.key, prev?.id, next?.id]);

  return (
    <div className="-mx-2 h-full min-w-0 flex-1 overflow-clip px-2 sm:-mx-3 sm:px-3">
      <div ref={track} className="relative h-full">
        {/* Keep every pane in the same keyed list. A separate array for
            previews would remount the incoming pane on the final frame. */}
        {[{ id, side: 0 }, ...neighbours].map(page => {
          if (!page.side) return <div key={slot.key} className="h-full">{children}</div>;
          if (page.id !== (page.side > 0 ? next : prev)?.id) return null;
          return (
            <div key={slot.key + page.side} inert className="absolute inset-0"
              style={{ transform: `translateX(calc(${100 * page.side}% + ${GAP * page.side}px))` }}>
              {renderPreview(page.id)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
