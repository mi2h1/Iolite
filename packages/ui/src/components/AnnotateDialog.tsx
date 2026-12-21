/**
 * 画像にペンで書き込んで添付する画面（ブラウザペインの画面など）。
 * 色・太さ・ひとつ戻す・消す。「添付」で PNG にして、入力欄の添付に入れる。
 */
import { Check, Eraser, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#ffffff', '#111111'];
const WIDTHS = [3, 6, 12];

type Stroke = { color: string; width: number; points: { x: number; y: number }[] };

export interface AnnotateDialogProps {
  /** 書き込む画像（data URL） */
  image: string;
  onAttach(file: File): void;
  onCancel(): void;
}

export function AnnotateDialog({ image, onAttach, onCancel }: AnnotateDialogProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const drawing = useRef<Stroke | null>(null);
  const [color, setColor] = useState(COLORS[0]!);
  const [width, setWidth] = useState(WIDTHS[1]!);
  const [ready, setReady] = useState(false);

  // 画像を読み込んで、キャンバスをその大きさにする
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
      }
      setReady(true);
    };
    img.src = image;
  }, [image]);

  // 描き直す（画像 → 線）
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !img || !ctx) return;
    ctx.drawImage(img, 0, 0);
    for (const s of [...strokes, ...(drawing.current ? [drawing.current] : [])]) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      s.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      if (s.points.length === 1) ctx.lineTo(s.points[0]!.x + 0.1, s.points[0]!.y);
      ctx.stroke();
    }
  }, [strokes, ready]);

  // Esc で閉じる、Ctrl+Z でひとつ戻す
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') setStrokes((s) => s.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  /** 画面の座標を、画像の px に直す */
  const toImage = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
  };

  const scaleWidth = (canvas: HTMLCanvasElement) => width * (canvas.width / canvas.getBoundingClientRect().width);

  const attach = () => {
    canvasRef.current?.toBlob((blob) => {
      if (blob) onAttach(new File([blob], '書き込み.png', { type: 'image/png' }));
    }, 'image/png');
  };

  return (
    <div className="annot" role="dialog" aria-modal="true" aria-label="書き込んで添付">
      <div className="annot-bar">
        <span className="annot-title">書き込んで添付</span>
        <div className="annot-colors" role="radiogroup" aria-label="色">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={c === color}
              aria-label={c}
              className={`annot-color${c === color ? ' on' : ''}`}
              style={{ background: c }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
        <div className="seg" role="radiogroup" aria-label="太さ">
          {WIDTHS.map((w, i) => (
            <button key={w} type="button" role="radio" aria-checked={w === width} className={w === width ? 'on' : ''} onClick={() => setWidth(w)}>
              {['細', '中', '太'][i]}
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn" onClick={() => setStrokes((s) => s.slice(0, -1))} disabled={!strokes.length} title="ひとつ戻す（Ctrl+Z）" aria-label="ひとつ戻す">
          <Undo2 />
        </button>
        <button type="button" className="icon-btn" onClick={() => setStrokes([])} disabled={!strokes.length} title="すべて消す" aria-label="すべて消す">
          <Eraser />
        </button>
        <span className="spacer" />
        <button type="button" className="btn" onClick={onCancel}>
          <X className="s" />
          キャンセル
        </button>
        <button type="button" className="btn primary" onClick={attach} disabled={!ready}>
          <Check className="s" />
          添付
        </button>
      </div>
      <div className="annot-stage">
        <canvas
          ref={canvasRef}
          className="annot-canvas"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = { color, width: scaleWidth(e.currentTarget), points: [toImage(e)] };
            setStrokes((s) => [...s]);
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            drawing.current.points.push(toImage(e));
            setStrokes((s) => [...s]);
          }}
          onPointerUp={() => {
            const s = drawing.current;
            drawing.current = null;
            if (s) setStrokes((list) => [...list, s]);
          }}
        />
      </div>
    </div>
  );
}
