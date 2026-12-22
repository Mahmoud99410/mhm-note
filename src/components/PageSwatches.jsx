import { useRef } from 'react';
import { Pipette } from 'lucide-react';
import { useT } from '../settings';
import { PAGE_COLORS, pageStyle } from '../constants';

export default function PageSwatches({ value, dark, onPick }) {
  const t = useT();
  const input = useRef(null);
  const custom = value?.startsWith('#') ? value : null;
  return (
    <div className="swatches">
      {PAGE_COLORS.map((p) => (
        <button
          key={p.id}
          data-color={p.id}
          className={'swatch' + ((value || 'default') === p.id ? ' on' : '')}
          style={{ background: p.id === 'default' ? 'var(--surface)' : pageStyle(p.id, dark).bg }}
          onClick={() => onPick(p.id)}
        />
      ))}
      <button className={'swatch custom' + (custom ? ' on' : '')} title={t.customColor} style={custom ? { background: custom } : null} onClick={() => input.current.click()}>
        <Pipette size={16} />
      </button>
      <input ref={input} type="color" hidden value={custom || '#ffe9a8'} onChange={(e) => onPick(e.target.value)} />
    </div>
  );
}
