'use client';

import { useEffect, useRef, useState } from 'react';

export interface QualityLevel {
  index: number; // hls.js level 번호
  height: number;
}

/** 화질 선택 메뉴. selected가 -1이면 자동 */
export function QualityMenu({ levels, selected, playing, onSelect }: {
  levels: QualityLevel[];
  selected: number;
  playing: number;
  onSelect: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const name = (index: number) => {
    const level = levels.find((l) => l.index === index);
    return level ? `${level.height}p` : '';
  };
  const auto = `자동${name(playing) && ` (${name(playing)})`}`;
  const options = [...[...levels].sort((a, b) => b.height - a.height).map((l) => ({ index: l.index, label: name(l.index) })), { index: -1, label: selected === -1 ? auto : '자동' }];

  return (
    <div ref={root} className={`quality${open ? ' open' : ''}`}>
      <button type="button" className="player-tool" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        화질 {selected === -1 ? auto : name(selected)}
      </button>
      {open && (
        <div className="quality-menu" role="menu">
          {options.map((o) => (
            <button
              key={o.index}
              type="button"
              role="menuitemradio"
              aria-checked={o.index === selected}
              onClick={() => {
                onSelect(o.index);
                setOpen(false);
              }}
            >
              <span aria-hidden>{o.index === selected ? '✓' : ''}</span>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
