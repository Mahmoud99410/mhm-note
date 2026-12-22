import { useLayoutEffect, useState } from 'react';
import { useSettings } from '../settings';

// Geometry of a ruled page. Chrome lays text out in device pixels, so the row height is rounded
// to a whole number of them: every rule then renders with the same weight, and text and rules
// stay in step however long the note is.
function measure(fs, scale, heavy) {
  const k = scale * (window.devicePixelRatio || 1);
  const snap = (px, min = 0) => Math.max(min, Math.round(px * k)) / k;
  const lh = snap(fs * 1.8);
  // find where the font's baseline falls inside a row, so the writing can sit on the rule
  const box = document.createElement('div');
  box.style.cssText = `position:absolute;visibility:hidden;top:0;left:0;font-size:${fs}px;line-height:${lh}px;font-weight:${heavy ? 700 : 400}`;
  box.innerHTML = 'x<span style="display:inline-block;width:1px;height:0"></span>';
  document.getElementById('root').appendChild(box);
  const b = box.getBoundingClientRect();
  const base = b.height ? ((box.lastChild.getBoundingClientRect().bottom - b.top) / b.height) * lh : lh * 0.7;
  box.remove();
  return { lh, rule: snap(1, 1), top: snap(Math.max(0, lh - base - fs * 0.24)) };
}

// how far below a whole device pixel the ruled sheet starts (title and top bar heights are fractional)
function nudgeOf(el, scale) {
  const r = el.getBoundingClientRect();
  const k = window.devicePixelRatio || 1;
  // older WebViews report unzoomed rectangles inside a zoomed root
  const z = scale !== 1 && Math.abs(r.width / el.offsetWidth - scale) > 0.02 ? scale : 1;
  const applied = parseFloat(getComputedStyle(el).marginTop) || 0;
  if (el.parentElement.scrollTop) return applied;
  const y = r.top * z * k - applied * scale * k;
  const gap = Math.ceil(y - 0.01) - y;
  return gap > 0.01 ? gap / (scale * k) : 0;
}

export function useRuled(fs, heavy, body) {
  const scale = useSettings().scale || 1;
  const [m, setM] = useState({ lh: Math.round(fs * 1.8), rule: 1, top: 0 });
  useLayoutEffect(() => {
    let live = true;
    const run = () => live && setM({ ...measure(fs, scale, heavy), nudge: body?.current ? nudgeOf(body.current, scale) : 0 });
    run();
    document.fonts?.ready.then(run);
    window.addEventListener('resize', run);
    return () => {
      live = false;
      window.removeEventListener('resize', run);
    };
  }, [fs, scale, heavy, body]);
  return { '--lh': m.lh + 'px', '--rule': m.rule + 'px', '--rule-top': m.top + 'px', '--nudge': (m.nudge || 0) + 'px' };
}
