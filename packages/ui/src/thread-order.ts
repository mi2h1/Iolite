/** 左パネルのスレッドの並び（端末ごとに覚える、スレッド ID の並び） */

/** 覚えた並びにする。並べ替えたあとに増えたスレッドは、いちばん上に出す */
export function sortByOrder<T extends { id: string }>(rows: readonly T[], order: readonly string[] | undefined): T[] {
  if (!order?.length) return [...rows];
  const rank = new Map(order.map((id, i) => [id, i]));
  // sort は同じ順位の並びを変えないので、増えたものどうしは元の順（新しいものが上）のまま
  return [...rows].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
}

/** id を target の前（after なら後ろ）へ移した並びを返す。ほかのスレッドどうしの順は変えない */
export function moveInOrder(ids: readonly string[], id: string, target: string, after: boolean): string[] {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return [...ids];
  const next = ids.filter((x) => x !== id);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, id);
  return next;
}
