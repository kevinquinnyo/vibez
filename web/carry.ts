/**
 * Picking an agent up by the scruff. The browser's own drag shows a frozen snapshot,
 * so this follows the pointer by hand and lets the body swing and the legs kick.
 */

const PICKUP_DISTANCE_PX = 6;
/** The point you hold, as a fraction of the carried figure: the top of the head. */
const GRIP = { x: 0.5, y: 0.12 };

export interface CarryOptions {
  /** Markup for the figure while it's in the air. */
  figure(): string;
  /** Where to highlight while hovering; null when the spot under the pointer isn't a drop zone. */
  zoneAt(target: Element | null): Element | null;
  /** `at` is where the pointer let go, in viewport pixels. */
  drop(zone: Element, at: { x: number; y: number }): void;
}

/** One agent in the air at a time. */
let carrying = false;

export function makeCarryable(handle: HTMLElement, options: CarryOptions): void {
  handle.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || carrying || (down.target as Element).closest('button, input, .name')) return;
    down.preventDefault(); // no text selection or native image drag while carrying
    const start = { x: down.clientX, y: down.clientY };
    let carried: HTMLDivElement | null = null;
    let zone: Element | null = null;
    let frame = 0;
    const swing = { angle: 0, velocity: 0, lastX: start.x, pointerX: start.x, pointerY: start.y, lastTime: performance.now() };

    const pickUp = () => {
      carrying = true;
      carried = document.createElement('div');
      carried.className = 'carried';
      carried.innerHTML = options.figure();
      document.body.append(carried);
      handle.classList.add('lifted');
      document.body.classList.add('carrying');
      frame = requestAnimationFrame(animate);
    };

    // Pendulum hanging from the grip: moving the hand one way swings the feet the other.
    const animate = (now: number) => {
      if (!carried) return;
      const dt = Math.min(0.05, (now - swing.lastTime) / 1000);
      swing.lastTime = now;
      const handSpeed = dt > 0 ? (swing.pointerX - swing.lastX) / dt : 0;
      swing.lastX = swing.pointerX;
      swing.velocity += (-swing.angle * 60 - swing.velocity * 5 - handSpeed * 0.6) * dt;
      swing.angle = Math.max(-50, Math.min(50, swing.angle + swing.velocity * dt));
      const kick = Math.max(0.09, 0.26 - Math.abs(handSpeed) / 4000);
      carried.style.setProperty('--kick', `${kick}s`);
      carried.style.transform = `translate(${swing.pointerX}px, ${swing.pointerY}px) translate(-${GRIP.x * 100}%, -${GRIP.y * 100}%) rotate(${swing.angle}deg)`;
      frame = requestAnimationFrame(animate);
    };

    const move = (e: PointerEvent) => {
      if (!carried && Math.hypot(e.clientX - start.x, e.clientY - start.y) < PICKUP_DISTANCE_PX) return;
      if (!carried) pickUp();
      swing.pointerX = e.clientX;
      swing.pointerY = e.clientY;
      const next = options.zoneAt(document.elementFromPoint(e.clientX, e.clientY));
      if (next !== zone) {
        zone?.classList.remove('drop-hover');
        next?.classList.add('drop-hover');
        zone = next;
      }
    };

    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (!carried) return;
      cancelAnimationFrame(frame);
      carried.remove();
      carried = null;
      carrying = false;
      handle.classList.remove('lifted');
      document.body.classList.remove('carrying');
      zone?.classList.remove('drop-hover');
      // the pointerup's click must not open the terminal; drop the guard if no click comes
      const swallow = (e: MouseEvent) => e.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      if (zone) options.drop(zone, { x: swing.pointerX, y: swing.pointerY });
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  });
}
