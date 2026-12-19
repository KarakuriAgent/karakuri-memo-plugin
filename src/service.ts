// 画面と道具で共通の、メモの読み書き（入力の確かめ方をそろえる）
import type { ListOptions, Memo, MemoSummary, Store } from "./store.js";

export const LIMITS = { title: 200, body: 200_000, tags: 20, tag: 40 };

export interface Errors {
  invalid(message: string): Error;
  notFound(what: string, id: string): Error;
  conflict(message: string): Error;
}

export interface MemoInput {
  title?: unknown;
  body?: unknown;
  tags?: unknown;
  pinned?: unknown;
  /** 本文の後ろに足す（改行でつなぐ） */
  append?: unknown;
  /** 画面で開いたときの updated_at。違えば、ほかで書き換えられたとして断る */
  base_updated_at?: unknown;
}

const JST = 9 * 3600e3;
/** 日本時間の「YYYY-MM-DD HH:MM」 */
export const jst = (iso: string) => new Date(Date.parse(iso) + JST).toISOString().slice(0, 16).replace("T", " ");

/** 題名が空のときは本文の最初の行から付ける */
export function deriveTitle(body: string): string {
  const line = body.split("\n").map((l) => l.replace(/^[#>\-*\s]+|\[[ xX]\]\s*/g, "").trim()).find(Boolean) ?? "";
  return line ? line.slice(0, 40) : "無題";
}

export class MemoService {
  constructor(
    readonly store: Store,
    private readonly e: Errors,
  ) {}

  list(o: ListOptions): { memos: MemoSummary[]; total: number } {
    return { memos: this.store.list(o), total: this.store.count() };
  }

  tags() {
    return this.store.tags();
  }

  get(id: string): Memo {
    const m = this.store.get(id);
    if (!m) throw this.e.notFound("メモ", id);
    return m;
  }

  create(input: MemoInput): Memo {
    const body = [this.text(input.body, "body", LIMITS.body) ?? "", this.text(input.append, "append", LIMITS.body) ?? ""].filter(Boolean).join("\n");
    this.checkBody(body);
    const title = this.title(input.title) || deriveTitle(body);
    return this.store.create({ title, body, tags: this.tagList(input.tags) ?? [], pinned: this.bool(input.pinned) ?? false });
  }

  /** 渡した項目だけ変える */
  update(id: string, input: MemoInput): Memo {
    const prev = this.get(id);
    if (input.base_updated_at !== undefined && input.base_updated_at !== prev.updated_at) {
      throw this.e.conflict("このメモはほかで書き換えられています");
    }
    let body = this.text(input.body, "body", LIMITS.body) ?? prev.body;
    const append = this.text(input.append, "append", LIMITS.body);
    if (append) body = body ? `${body.replace(/\n+$/, "")}\n${append}` : append;
    this.checkBody(body);
    const title = input.title === undefined ? prev.title : this.title(input.title) || deriveTitle(body);
    const memo = this.store.update(id, {
      title,
      body,
      tags: this.tagList(input.tags) ?? prev.tags,
      pinned: this.bool(input.pinned) ?? prev.pinned,
    });
    if (!memo) throw this.e.notFound("メモ", id);
    return memo;
  }

  delete(id: string): Memo {
    const m = this.get(id);
    this.store.delete(id);
    return m;
  }

  private text(v: unknown, name: string, max: number): string | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string") throw this.e.invalid(`${name} は文字列にしてください`);
    if (v.length > max) throw this.e.invalid(`${name} は ${max} 文字までです`);
    return v;
  }

  private title(v: unknown): string {
    return (this.text(v, "title", LIMITS.title) ?? "").replace(/\s+/g, " ").trim();
  }

  private checkBody(body: string) {
    if (body.length > LIMITS.body) throw this.e.invalid(`本文は ${LIMITS.body} 文字までです`);
  }

  private bool(v: unknown): boolean | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "boolean") throw this.e.invalid("pinned は true か false にしてください");
    return v;
  }

  /** 配列でもカンマ区切りの文字列でも受ける。先頭の # は外す */
  private tagList(v: unknown): string[] | undefined {
    if (v === undefined || v === null) return undefined;
    const raw = typeof v === "string" ? v.split(/[,、]/) : Array.isArray(v) ? v : undefined;
    if (!raw || raw.some((t) => typeof t !== "string")) throw this.e.invalid("tags は文字列の配列にしてください");
    const tags = [...new Set((raw as string[]).map((t) => t.replace(/^#/, "").trim()).filter(Boolean))];
    if (tags.length > LIMITS.tags) throw this.e.invalid(`タグは ${LIMITS.tags} 個までです`);
    if (tags.some((t) => t.length > LIMITS.tag)) throw this.e.invalid(`タグは 1 つ ${LIMITS.tag} 文字までです`);
    return tags;
  }
}
