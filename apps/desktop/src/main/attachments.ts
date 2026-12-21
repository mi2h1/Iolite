/**
 * 送る前の添付（画像・ファイル）を、端末ローカルの一時フォルダに用意する。
 * - 画像は長い辺を MAX_EDGE まで縮める（トークンとコンテキストの使用量を抑える）
 * - 画像以外は写しを置くだけ（送るときにエンジンが置き場へ移し、Claude に場所を伝える）
 * 中身はセーブデータに入れない。画面には ID と小さなプレビューだけを返す。
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Attachment } from '@iolite/engine';
import type { StagedAttachment } from '@iolite/ui';
import { nativeImage } from 'electron';

/** 画像の長い辺の上限（px） */
export const MAX_EDGE = 1568;
/** 縮めたあとの画像の上限（API の上限 5MB に余裕を持たせる） */
const MAX_IMAGE_BYTES = 3.75 * 1024 * 1024;
/** 画像以外のファイルの上限 */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

type ImageType = NonNullable<Attachment['mediaType']>;

const IMAGE_TYPES: Record<string, ImageType> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};


/** 長い辺が max を超えるときの縮めた大きさ */
export function fitSize(width: number, height: number, max = MAX_EDGE): { width: number; height: number } | undefined {
  const edge = Math.max(width, height);
  if (edge <= max) return undefined;
  const scale = max / edge;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export class Attachments {
  readonly #dir: string;
  readonly #staged = new Map<string, Attachment & { view: StagedAttachment }>();

  constructor(runtimeDir: string) {
    this.#dir = path.join(runtimeDir, 'staging');
  }

  /** ファイルの場所から用意する（ドロップ・ファイルの選択） */
  async fromPath(filePath: string): Promise<StagedAttachment> {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error(`ファイルではありません：${path.basename(filePath)}`);
    const name = path.basename(filePath);
    const type = IMAGE_TYPES[path.extname(name).toLowerCase()];
    if (type) return this.#image(name, type, await readFile(filePath));
    if (info.size > MAX_FILE_BYTES) throw new Error(`大きすぎるファイルです（50MB まで）：${name}`);
    return this.#file(name, await readFile(filePath));
  }

  /** 中身から用意する（クリップボードの画像の貼り付けなど、場所のないもの） */
  async fromBytes(name: string, mime: string, bytes: Uint8Array): Promise<StagedAttachment> {
    const type = Object.values(IMAGE_TYPES).find((t) => t === mime);
    if (type) return this.#image(name, type, Buffer.from(bytes));
    if (bytes.byteLength > MAX_FILE_BYTES) throw new Error(`大きすぎるファイルです（50MB まで）：${name}`);
    return this.#file(name, Buffer.from(bytes));
  }

  async #image(name: string, type: ImageType, data: Buffer): Promise<StagedAttachment> {
    let out = data;
    let mediaType = type;
    const image = nativeImage.createFromBuffer(data);
    if (!image.isEmpty()) {
      const { width, height } = image.getSize();
      const fit = fitSize(width, height);
      if (fit) {
        const resized = image.resize({ ...fit, quality: 'best' });
        // 写真は JPEG、それ以外（スクリーンショットなど）は PNG のまま
        if (type === 'image/jpeg') {
          out = resized.toJPEG(90);
        } else {
          out = resized.toPNG();
          mediaType = 'image/png';
        }
      }
    }
    if (out.byteLength > MAX_IMAGE_BYTES) throw new Error(`画像が大きすぎます（縮めても 3.75MB を超えます）：${name}`);
    const thumb = image.isEmpty() ? undefined : image.resize({ height: 96, quality: 'good' }).toDataURL();
    return this.#stage({ kind: 'image', name, mediaType }, out, thumb);
  }

  #file(name: string, data: Buffer): Promise<StagedAttachment> {
    return this.#stage({ kind: 'file', name }, data);
  }

  async #stage(
    a: { kind: 'image' | 'file'; name: string; mediaType?: ImageType },
    data: Buffer,
    preview?: string,
  ): Promise<StagedAttachment> {
    await mkdir(this.#dir, { recursive: true });
    const id = randomUUID();
    const filePath = path.join(this.#dir, id);
    await writeFile(filePath, data);
    const view: StagedAttachment = { id, name: a.name, kind: a.kind, size: data.byteLength, ...(preview ? { preview } : {}) };
    this.#staged.set(id, { ...a, path: filePath, view });
    return view;
  }

  /** 送るときに ID から取り出す（知らない ID はエラー） */
  take(ids: readonly string[]): Attachment[] {
    return ids.map((id) => {
      const a = this.#staged.get(id);
      if (!a) throw new Error('添付が見つかりません。もう一度添付してください');
      return { kind: a.kind, name: a.name, path: a.path, ...(a.mediaType ? { mediaType: a.mediaType } : {}) };
    });
  }

  /** 送り終えた・取り消した添付を消す */
  async discard(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      const a = this.#staged.get(id);
      if (!a) continue;
      this.#staged.delete(id);
      await rm(a.path, { force: true });
    }
  }
}
