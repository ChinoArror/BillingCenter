// Anchors a fixed-position popover (top layer) to a trigger. Flips above when there is no room below and shifts
// horizontally to stay inside the viewport. Returns a cleanup that stops following scroll and resize.
export function anchor(panel: HTMLElement, trigger: HTMLElement, options: { matchWidth?: boolean; align?: 'start' | 'end'; gap?: number; maxHeight?: number } = {}) {
  const gap = options.gap ?? 6;
  const place = () => {
    const rect = trigger.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    if (options.matchWidth) panel.style.width = Math.max(rect.width, 220) + 'px';
    panel.style.maxHeight = '';
    const width = panel.offsetWidth;
    const height = Math.min(panel.scrollHeight, options.maxHeight ?? 360);
    let left = options.align === 'end' ? rect.right - width : rect.left;
    left = Math.min(Math.max(8, left), vw - width - 8);
    const below = vh - rect.bottom - gap - 8;
    const above = rect.top - gap - 8;
    const openBelow = below >= Math.min(height, 200) || below >= above;
    const room = Math.max(120, openBelow ? below : above);
    panel.style.maxHeight = Math.min(room, options.maxHeight ?? 360) + 'px';
    const actual = Math.min(panel.scrollHeight, room, options.maxHeight ?? 360);
    panel.style.left = left + 'px';
    panel.style.top = (openBelow ? rect.bottom + gap : rect.top - gap - actual) + 'px';
    panel.style.transformOrigin = openBelow ? 'top' : 'bottom';
  };
  place();
  const onMove = () => place();
  window.addEventListener('scroll', onMove, true);
  window.addEventListener('resize', onMove);
  return () => { window.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove); };
}
