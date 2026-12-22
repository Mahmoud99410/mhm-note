import { useEffect, useRef } from 'react';
import { Pin, PinOff, Star, StarOff, Archive, Trash2, SquarePen } from 'lucide-react';
import { useT, useSettings, isDark } from '../settings';
import * as V from '../vault';
import { pageStyle } from '../constants';
import { Sheet, toast } from './ui';
import PageSwatches from './PageSwatches';

// Touch-and-hold (or right click) without also opening the item or closing the sheet on release
export function useLongPress(onLong) {
  const st = useRef({});
  const cancel = () => clearTimeout(st.current.timer);
  useEffect(() => cancel, []);
  const fire = () => {
    cancel();
    if (st.current.fired) return;
    st.current.fired = true;
    navigator.vibrate?.(12);
    onLong();
  };
  return {
    onPointerDown: (e) => {
      st.current = { x: e.clientX, y: e.clientY, fired: false };
      if (e.pointerType === 'mouse') return;
      st.current.timer = setTimeout(() => {
        // the finger is still down: swallow its release so it can't tap what just appeared
        window.addEventListener('touchend', (ev) => ev.cancelable && ev.preventDefault(), { once: true, capture: true, passive: false });
        fire();
      }, 420);
    },
    onPointerMove: (e) => {
      if (Math.hypot(e.clientX - st.current.x, e.clientY - st.current.y) > 9) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e) => {
      e.preventDefault();
      fire();
    },
    onClickCapture: (e) => {
      if (!st.current.fired) return;
      st.current.fired = false;
      e.stopPropagation();
      e.preventDefault();
    },
  };
}

export default function ItemSheet({ it, title, onOpen, onClose }) {
  const t = useT();
  const dark = isDark(useSettings());
  const note = it.type === 'note';
  const locked = !!it.lock && !V.isOpened(it.id);
  const ps = note ? pageStyle(it.pageColor, dark) : null;
  const patch = (p) => V.saveItemQuiet({ ...it, ...p });
  const row = (Icon, label, fn, danger) => (
    <button className={'menu-item' + (danger ? ' danger' : '')} onClick={() => { onClose(); fn(); }}><Icon size={20} />{label}</button>
  );
  return (
    <Sheet onClose={onClose}>
      <div className="sheet-item" style={ps ? { background: ps.bg, color: ps.text || undefined, borderColor: 'transparent' } : null}><bdi>{title}</bdi></div>
      {note && (
        <div className="sheet-colors">
          <h4>{t.noteColor}</h4>
          <PageSwatches value={it.pageColor} dark={dark} onPick={(pageColor) => patch({ pageColor })} />
        </div>
      )}
      <div className="menu-list">
        {row(SquarePen, t.openItem, onOpen)}
        {row(it.pinned ? PinOff : Pin, it.pinned ? t.unpin : t.pin, () => patch({ pinned: !it.pinned }))}
        {row(it.favorite ? StarOff : Star, it.favorite ? t.unfavorite : t.favorite, () => patch({ favorite: !it.favorite }))}
        {!locked && row(Archive, t.archiveIt, () => { patch({ archived: true }); toast(t.done); })}
        {!locked && row(Trash2, t.moveToTrash, () => { V.saveItem({ ...it, deletedAt: Date.now() }); toast(t.done); }, true)}
      </div>
    </Sheet>
  );
}
