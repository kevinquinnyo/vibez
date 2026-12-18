/**
 * Styled hover cards for every `title` in the page, in place of the browser's plain ones.
 * Any element that gets a `title` (in markup or set later from code) has it moved to `data-tip`,
 * so the native tooltip never shows; hovering it shows the card instead. A multi-line tip shows
 * its first line as a heading.
 */
const SHOW_DELAY_MS = 350;
const GAP = 8;

const tip = document.createElement('div');
tip.className = 'tip';
tip.id = 'tip';
tip.setAttribute('role', 'tooltip');
tip.popover = 'manual'; // the top layer, so it also shows over open dialogs

let target: Element | null = null;
let timer: number | undefined;

function adopt(el: Element): void {
  const text = el.getAttribute('title');
  if (text === null) return;
  el.removeAttribute('title');
  if (text) el.setAttribute('data-tip', text);
  else el.removeAttribute('data-tip');
  // an icon-only control still needs a name for screen readers
  if (text && !el.hasAttribute('aria-label') && (el.textContent ?? '').trim().length <= 2) el.setAttribute('aria-label', text);
  if (el === target) (text ? fill(text) : hide());
}

function adoptTree(root: ParentNode): void {
  if (root instanceof Element) adopt(root);
  root.querySelectorAll('[title]').forEach(adopt);
}

function fill(text: string): void {
  const [first = '', ...rest] = text.split('\n');
  if (rest.length) {
    const head = document.createElement('div');
    head.className = 'tip-head';
    head.textContent = first;
    const body = document.createElement('div');
    body.textContent = rest.join('\n');
    tip.replaceChildren(head, body);
  } else {
    tip.replaceChildren(first);
  }
  if (tip.matches(':popover-open')) place();
}

function place(): void {
  if (!target) return;
  const box = target.getBoundingClientRect();
  const { width, height } = tip.getBoundingClientRect();
  const left = Math.min(Math.max(GAP, box.left + box.width / 2 - width / 2), innerWidth - width - GAP);
  const below = box.bottom + GAP;
  const above = box.top - GAP - height;
  const top = below + height <= innerHeight - GAP || above < GAP ? below : above;
  tip.style.left = `${left}px`;
  tip.style.top = `${Math.max(GAP, top)}px`;
  tip.classList.toggle('above', top !== below);
}

function show(): void {
  if (!target?.isConnected || document.body.classList.contains('carrying')) return;
  fill(target.getAttribute('data-tip') ?? '');
  if (tip.matches(':popover-open')) tip.hidePopover(); // re-enter the top layer above anything opened since
  tip.showPopover();
  place();
  target.setAttribute('aria-describedby', tip.id);
  tip.classList.add('show');
}

function hide(): void {
  clearTimeout(timer);
  target?.removeAttribute('aria-describedby');
  target = null;
  tip.classList.remove('show');
  if (tip.matches(':popover-open')) tip.hidePopover();
}

export function initTooltips(): void {
  document.body.append(tip);
  adoptTree(document);
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') adopt(r.target as Element);
      else r.addedNodes.forEach((n) => n instanceof Element && adoptTree(n));
    }
    if (target && !target.isConnected) hide();
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = (e.target as Element).closest?.('[data-tip]') ?? null;
    if (el === target) return;
    const wasShowing = tip.classList.contains('show');
    hide();
    if (!el) return;
    target = el;
    // moving straight from one tip to the next shows it at once, like native tooltips
    timer = window.setTimeout(show, wasShowing ? 0 : SHOW_DELAY_MS);
  });
  document.addEventListener('pointerout', (e) => e.relatedTarget || hide()); // left the window
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}
