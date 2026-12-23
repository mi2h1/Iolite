/**
 * 会話を一番下に保つ。
 * 新しい項目だけでなく、高さが変わったとき（文字の折り返し・フォントの読み込み・上の帯の出入り）にも追いかける。
 * 作者が上へ動かしたときと、会話の中の折りたたみを開いたときは、追いかけるのをやめる。
 * 読んでいた位置はスレッドごとに覚え、次に開いたときに戻す（一番下を見ていたら覚えず、最新の一番下で開く）
 */
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { viewStore } from './view-store.ts';

/** これより下に近ければ、一番下を見ているとみなす（px） */
const NEAR = 80;
/** 会話の中を押してからこの間に高さが変わったら、作者が開け閉めしたとみなす（ミリ秒） */
const TOUCH_MS = 400;

/** スクロールしたあとも一番下を追いかけるか。追いかけるのをやめるのは、作者が上へ動かしたときだけ */
export function keepsSticking(was: boolean, move: { from: number; to: number; distance: number }): boolean {
  if (move.to < move.from - 1) return move.distance <= 8;
  return was || move.distance < NEAR;
}

/** 読んでいた位置：何番目の作者の発言から、何 px 下か（幅や表示が変わってもずれにくい） */
export interface ReadPosition {
  /** 作者の発言の番号（0 から。それより上を見ていたら -1） */
  user: number;
  offset: number;
}

const POSITIONS = 'iolite.readPositions';
/** 覚えておくスレッドの数（古いものから忘れる） */
const MAX_POSITIONS = 200;

/** 位置を書き加える（undefined は「一番下」なので消す） */
export function withPosition(
  all: Record<string, ReadPosition>,
  key: string,
  position: ReadPosition | undefined,
): Record<string, ReadPosition> {
  const rest = Object.entries(all).filter(([k]) => k !== key);
  if (position) rest.push([key, position]);
  return Object.fromEntries(rest.slice(-MAX_POSITIONS));
}

function loadPositions(): Record<string, ReadPosition> {
  try {
    const value: unknown = JSON.parse(viewStore.getItem(POSITIONS) ?? '{}');
    if (typeof value !== 'object' || value === null) return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, Partial<ReadPosition> | null>).flatMap(([k, v]) =>
        typeof v?.user === 'number' && typeof v.offset === 'number' ? [[k, { user: v.user, offset: v.offset }]] : [],
      ),
    );
  } catch {
    return {};
  }
}

/** 会話の中の、作者の発言の位置（スクロールする枠の中での上端） */
const userTops = (el: HTMLElement): number[] => {
  const base = el.getBoundingClientRect().top - el.scrollTop;
  return [...el.querySelectorAll('[data-user-message]')].map((n) => n.getBoundingClientRect().top - base);
};

/** 位置を戻してから、表示が落ち着くまで合わせ直す時間（ミリ秒） */
const SETTLE_MS = 1500;
/** 作者が動かし始めた合図 */
const USER_EVENTS = ['wheel', 'pointerdown', 'keydown'] as const;

/**
 * @param key 位置を覚える単位（スレッドの ID）
 * @param ready 会話を読み終えた（それまでは位置を戻さず、覚えもしない）
 */
export function useStickToBottom(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  key: string,
  ready: boolean,
) {
  const stick = useRef(true);
  /** 戻している途中の位置（作者が触るか、しばらくたつと消える） */
  const restoring = useRef<ReadPosition | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastTop = useRef(0);
  const touchedAt = useRef(0);
  const [atBottom, setAtBottom] = useState(true);

  /** 追いかけているときだけ、一番下へ送る */
  const follow = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    if (restoring.current) {
      const { user, offset } = restoring.current;
      el.scrollTo({ top: (user < 0 ? 0 : (userTops(el)[user] ?? 0)) + offset });
    } else if (stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [scroller]);

  const save = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    const el = scroller.current;
    if (!el || restoring.current) return;
    let position: ReadPosition | undefined;
    if (!stick.current) {
      const tops = userTops(el);
      const user = tops.findLastIndex((t) => t <= el.scrollTop);
      position = { user, offset: Math.round(el.scrollTop - (tops[user] ?? 0)) };
    }
    viewStore.setItem(POSITIONS, JSON.stringify(withPosition(loadPositions(), key, position)));
  }, [scroller, key]);

  // 会話を読み終えたら、前に読んでいた位置に戻す。離れるときは、覚え残しを書く
  useLayoutEffect(() => {
    if (!ready) return;
    const position = loadPositions()[key];
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (position) {
      stick.current = false;
      restoring.current = position;
      timer = setTimeout(() => (restoring.current = undefined), SETTLE_MS);
    }
    follow();
    return () => {
      clearTimeout(timer);
      restoring.current = undefined;
      if (saveTimer.current) save();
    };
  }, [ready, key, follow, save]);

  const toBottom = useCallback(
    (smooth: boolean) => {
      stick.current = true;
      restoring.current = undefined;
      setAtBottom(true);
      const el = scroller.current;
      el?.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    },
    [scroller],
  );

  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!ready || !el || !inner) return;
    const saveSoon = () => {
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(save, 200);
    };
    const onUser = () => {
      restoring.current = undefined;
    };
    const distance = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    const onScroll = () => {
      if (!restoring.current) {
        stick.current = keepsSticking(stick.current, { from: lastTop.current, to: el.scrollTop, distance: distance() });
        saveSoon();
      }
      lastTop.current = el.scrollTop;
      setAtBottom(stick.current || distance() < NEAR);
    };
    const onTouch = () => {
      touchedAt.current = performance.now();
    };
    const ro = new ResizeObserver(() => {
      if (performance.now() - touchedAt.current < TOUCH_MS) {
        // 折りたたみを開けた：開いた所を見せたまま動かさない
        stick.current = distance() < NEAR;
        setAtBottom(stick.current);
        saveSoon();
      } else follow();
    });
    ro.observe(el);
    ro.observe(inner);
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('click', onTouch, true);
    for (const type of USER_EVENTS) el.addEventListener(type, onUser, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('click', onTouch, true);
      for (const type of USER_EVENTS) el.removeEventListener(type, onUser);
    };
  }, [scroller, content, follow, save, ready]);

  return { atBottom, follow, toBottom };
}
