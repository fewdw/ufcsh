import { startTransition, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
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
export default function SwipePager({ id, prev, next, header, children, renderPreview }: {
  id: string;
  prev: Step | null;
  next: Step | null;
  /** In a shared vertical scroller, only the body below this header slides. */
  header?: ReactNode;
  children: ReactNode;
  renderPreview: (id: string) => ReactNode;
}) {
  const shared = header !== undefined;
  const track = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const [neighbours, setNeighbours] = useState<Neighbour[]>([]);
  const steps = useRef({ id, prev, next, navigate, neighbours });
  const pageChanged = useRef<() => void>(null);
  useLayoutEffect(() => { steps.current = { id, prev, next, navigate, neighbours }; });
  useLayoutEffect(() => { pageChanged.current?.(); }, [id, location.key]);
  const [slot, setSlot] = useState({ id, key: 0, direction: 0 });
  if (slot.id !== id) {
    // Preserve the loaded pane and its decoded images on a swipe. Ordinary
    // navigation can reuse the active slot while waiting for fresh data.
    const incoming = neighbours.find(page => page.id === id);
    setSlot({ id, key: slot.key + (incoming?.side ?? 0), direction: incoming?.side ?? 0 });
    // The outgoing pane is still on screen while the spring finishes.
    setNeighbours(incoming ? [{ id: slot.id, side: -incoming.side }] : []);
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
    // After a step the reverse page is already mounted. Prepare the next
    // one in the same direction while the compositor handles the release.
    if (slot.direction) return schedule(slot.direction, 0);
    const cancelNext = schedule(1, 250);
    const cancelPrev = schedule(-1, 500);
    return () => { cancelNext(); cancelPrev(); };
  }, [id, slot.direction, prev?.id, next?.id]);

  useLayoutEffect(() => {
    const node = track.current!;
    const viewport = node.parentElement!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let drag: { pointer: number; x: number; y: number; last: number; at: number; velocity: number; span: number; active: boolean; origin: number } | null = null;
    let animation: Animation | undefined;
    let pending: string | undefined;
    let undoTo: string | undefined;
    let queued: (() => void) | undefined;
    let side = 0;
    let offset = 0;
    let suppressClick = false;

    const reset = () => {
      animation?.cancel();
      animation = undefined;
      drag = null;
      undoTo = queued = undefined;
      side = offset = 0;
      node.style.transform = "";
    };
    // A fresh swipe opens at the top. Wait until the old page is fully
    // offscreen so a scroll reset can never be seen during the release.
    const prepareReturn = () => {
      for (const page of node.querySelectorAll<HTMLElement>(":scope > [inert] .page-scroll")) {
        page.scrollTop = 0;
      }
    };
    pageChanged.current = () => {
      // The route now places the incoming page at zero. Drop only the
      // matching translation, leaving the animation and any new drag alone.
      node.style.translate = "";
      const expected = pending === steps.current.id;
      pending = undefined;
      if (!expected) reset();
      // A swipe below the fold previews the next bout at the top of the
      // screen. Ease the hidden part of the header back in as scroll resets.
      if (expected && shared && !reduced.matches) {
        const top = viewport.parentElement!.scrollTop;
        if (top > 0) {
          const { frames, duration } = settleMotion(-Math.min(top, node.offsetTop), 0, 0);
          viewport.animate(frames.map(y => ({ transform: `translateY(${y}px)` })), { duration });
        }
      }
      if (!drag && (!animation || animation.playState === "finished")) prepareReturn();
      const finish = queued;
      queued = undefined;
      finish?.();
    };
    const start = (e: PointerEvent) => {
      if (e.pointerType === "touch" && !e.isPrimary) { reset(); return; }
      if (!(e.target instanceof Node) || !viewport.contains(e.target)) return;
      suppressClick = false;
      if (e.pointerType !== "touch") return;
      if (e.clientX < 20 || e.clientX > window.innerWidth - 20 || (window.visualViewport?.scale ?? 1) > 1
        || (!steps.current.prev && !steps.current.next) || ownsGesture(e.target, viewport)) return;
      drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, last: e.clientX, at: e.timeStamp,
        velocity: 0, span: node.getBoundingClientRect().width + GAP, active: false, origin: 0 };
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
        viewport.setPointerCapture(e.pointerId);
        // Catch a moving page at its painted position, but measure the new
        // gesture from the new finger down, independent of the previous one.
        if (animation && animation.playState !== "finished") {
          const transform = getComputedStyle(node).transform;
          if (transform !== "none") drag.origin = new DOMMatrixReadOnly(transform).m41;
          animation.cancel();
        } else undoTo = undefined;
        animation = undefined;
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
      if (direction !== side && !pending) {
        side = direction;
        if (side && step && !reduced.matches) {
          step.warm?.();
          if (!steps.current.neighbours.some(page => page.id === step.id && page.side === side)) {
            const incoming = { id: step.id, side };
            setNeighbours(pages => withNeighbour(pages, incoming));
          }
        }
      }
      offset = dragOffset(dx + drag.origin, drag.span, Boolean(step));
      if (!reduced.matches) node.style.transform = translate(offset);
    };
    const settle = (dx: number, span: number, velocity: number, released: boolean) => {
      const direction = -Math.sign(dx);
      const step = direction > 0 ? steps.current.next : steps.current.prev;
      const commit = step && released && shouldStep(dx, velocity, span - GAP);
      const target = commit ? -direction * span : 0;
      // Start navigating on release. The spring animates only the distance
      // left to travel, so it can run across the router's render unchanged.
      const remaining = offset - target;
      node.style.transform = "";
      if (!reduced.matches && Math.abs(remaining) >= 1) {
        const { frames, duration } = settleMotion(remaining, 0, velocity);
        animation = node.animate(frames.map(x => ({ transform: translate(x) })), { duration });
        animation.onfinish = prepareReturn;
      }
      side = offset = 0;
      const reverse = undoTo === step?.id;
      undoTo = undefined;
      if (commit) {
        pending = step.id;
        if (!reduced.matches) node.style.translate = `${target}px`;
        // Catching the page and dragging it back undoes the just-pushed
        // history entry, including the original home URL and scroll position.
        if (reverse) steps.current.navigate(-1);
        else {
          undoTo = steps.current.id;
          step.go();
        }
      }
    };
    const end = (e: PointerEvent) => {
      if (!drag || drag.pointer !== e.pointerId) return;
      const { active, last, x, at, span } = drag;
      const velocity = drag.velocity * Math.exp(-Math.max(0, e.timeStamp - at - 16) / 40);
      drag = null;
      if (!active) return;
      // A very fast second flick can finish before React has supplied the
      // new neighbours. Resolve it against that page, never the old one.
      const finish = () => settle(last - x, span, velocity, e.type === "pointerup");
      if (pending) queued = finish;
      else finish();
    };
    const click = (e: MouseEvent) => {
      if (suppressClick && e.detail) { e.preventDefault(); e.stopPropagation(); }
      suppressClick = false;
    };
    // The viewport remains under the finger even when the entire track has
    // slid away. A second finger may land outside it during a pinch.
    window.addEventListener("pointerdown", start, true);
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("pointerup", end);
    viewport.addEventListener("pointercancel", end);
    viewport.addEventListener("click", click, true);
    window.addEventListener("resize", reset);
    return () => {
      reset();
      pageChanged.current = null;
      window.removeEventListener("pointerdown", start, true);
      viewport.removeEventListener("pointermove", move);
      viewport.removeEventListener("pointerup", end);
      viewport.removeEventListener("pointercancel", end);
      viewport.removeEventListener("click", click, true);
      window.removeEventListener("resize", reset);
    };
  }, [shared]);

  return (
    <div className={`min-w-0 overflow-clip [touch-action:pan-y_pinch-zoom] ${shared
      ? "@container relative flex min-h-full flex-col gap-2 pr-2 sm:gap-3"
      : "-mx-2 h-full flex-1 px-2 sm:-mx-3 sm:px-3"}`}>
      {header}
      <div ref={track} className={shared ? "relative flex-auto" : "relative h-full"}>
        {/* Keep both visible panes in DOM order. Moving the outgoing pane
            to the end of the list resets its scroll during the release. */}
        {[{ id, side: 0 }, ...neighbours].sort((a, b) => a.side - b.side).map(page => {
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
