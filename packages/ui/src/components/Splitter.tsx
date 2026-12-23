import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { viewStore } from '../view-store.ts';

/** 幅を端末に覚えておく（次に開いたときも同じ幅にする） */
export function usePersistentWidth(key: string, initial: number): [number, (w: number) => void] {
  const [width, setWidth] = useState(() => {
    const saved = Number(viewStore.getItem(key));
    return Number.isFinite(saved) && saved > 0 ? saved : initial;
  });
  const save = (w: number) => {
    setWidth(w);
    viewStore.setItem(key, String(Math.round(w)));
  };
  return [width, save];
}

/** 窓の幅（大きさが変わったら描き直す） */
export function useWindowWidth(): number {
  const [w, setW] = useState(() => globalThis.innerWidth ?? 1280);
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return w;
}

export const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

export interface SplitterProps {
  /** left：左の列の右端（右へ動かすと広がる）／ right：右の列の左端（左へ動かすと広がる） */
  edge: 'left' | 'right';
  /** 今の幅 */
  width: number;
  min: number;
  max: number;
  /** 既定の幅（ダブルクリックで戻す） */
  defaultWidth: number;
  onChange(width: number): void;
  /** 仕切りの位置（.body の左端・右端からの px） */
  offset: number;
  label: string;
}

/** 列の幅を変える仕切り。ドラッグ・矢印キー・ダブルクリック（既定の幅に戻す）で操作する */
export function Splitter({ edge, width, min, max, defaultWidth, onChange, offset, label }: SplitterProps) {
  const start = useRef<{ x: number; width: number } | undefined>(undefined);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, width };
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const dx = e.clientX - start.current.x;
    onChange(clamp(start.current.width + (edge === 'left' ? dx : -dx), min, max));
  };

  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    start.current = undefined;
    setDragging(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    const grow = edge === 'left' ? 'ArrowRight' : 'ArrowLeft';
    const shrink = edge === 'left' ? 'ArrowLeft' : 'ArrowRight';
    if (e.key === grow) onChange(clamp(width + step, min, max));
    else if (e.key === shrink) onChange(clamp(width - step, min, max));
    else if (e.key === 'Home') onChange(min);
    else if (e.key === 'End') onChange(max);
    else return;
    e.preventDefault();
  };

  return (
    <div
      className={`splitter${dragging ? ' dragging' : ''}`}
      style={edge === 'left' ? { left: offset - 3 } : { right: offset - 3 }}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={Math.round(max)}
      tabIndex={0}
      title={`${label}（ドラッグで幅を変更、ダブルクリックで元に戻す）`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onChange(clamp(defaultWidth, min, max))}
      onKeyDown={onKeyDown}
    />
  );
}
