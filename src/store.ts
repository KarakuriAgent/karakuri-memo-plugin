// 保存：メモ 1 件 1 行。タグは JSON の配列で持つ
import { randomBytes } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memos (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  tags        TEXT NOT NULL DEFAULT '[]',
  pinned      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memos_updated ON memos(updated_at);
`;

export interface Memo {
  id: string;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  /** UTC ISO */
  created_at: string;
  updated_at: string;
}

export interface MemoSummary {
  id: string;
  title: string;
  tags: string[];
  pinned: boolean;
  updated_at: string;
  /** 本文の頭か、検索語のまわり */
  snippet: string;
  chars: number;
}

export interface ListOptions {
  /** 空白区切りの語。すべてを題名・本文・タグのどこかに含むもの */
  query?: string;
  tag?: string;
  limit?: number;
}

interface Row {
  id: string;
  title: string;
  body: string;
  tags: string;
  pinned: number;
  created_at: string;
  updated_at: string;
}

const toMemo = (r: Row): Memo => ({ ...r, tags: parseTags(r.tags), pinned: !!r.pinned });

function parseTags(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** 一覧に出すため、Markdown の記号を外して 1 行にする。題名と同じ最初の行は省く */
export function plainText(body: string, title = ""): string {
  const lines = body
    .split("\n")
    .filter((l) => !/^\s*```/.test(l))
    .map((l) =>
      l
        .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s*|[-*+]\s+|\d+[.)]\s+)/, (m) => (/\[[xX]\]/.test(m) ? "☑ " : /\[ \]/.test(m) ? "☐ " : ""))
        .replace(/\*\*|__|~~|`/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim(),
    )
    .filter(Boolean);
  if (lines[0] && lines[0] === title) lines.shift();
  return lines.join(" ");
}

/** 検索語のまわりを切り出す。なければ本文の頭 */
export function snippet(body: string, terms: string[], width = 80, title = ""): string {
  const flat = plainText(body, title).replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0) {
      const start = Math.max(0, i - Math.floor(width / 3));
      const s = flat.slice(start, start + width);
      return (start > 0 ? "…" : "") + s + (start + width < flat.length ? "…" : "");
    }
  }
  return flat.length > width ? `${flat.slice(0, width)}…` : flat;
}

export const splitTerms = (q: string | undefined) => (q ?? "").split(/\s+/).map((t) => t.trim()).filter(Boolean);

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string, private readonly now: () => Date = () => new Date()) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec(SCHEMA);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  get(id: string): Memo | undefined {
    const r = this.db.prepare("SELECT * FROM memos WHERE id=?").get(id) as Row | undefined;
    return r && toMemo(r);
  }

  list(o: ListOptions = {}): MemoSummary[] {
    const terms = splitTerms(o.query);
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    for (const t of terms) {
      where.push("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')");
      const p = `%${likeEscape(t)}%`;
      args.push(p, p, p);
    }
    const sql = `SELECT * FROM memos${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY pinned DESC, updated_at DESC, id`;
    let rows = (this.db.prepare(sql).all(...args) as unknown as Row[]).map(toMemo);
    // タグは JSON の中の LIKE では正確に絞れないので、読んでから絞る
    if (o.tag) rows = rows.filter((m) => m.tags.includes(o.tag!));
    return rows.slice(0, o.limit ?? 500).map((m) => ({
      id: m.id,
      title: m.title,
      tags: m.tags,
      pinned: m.pinned,
      updated_at: m.updated_at,
      snippet: snippet(m.body, terms, 80, m.title),
      chars: m.body.length,
    }));
  }

  tags(): { tag: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const r of this.db.prepare("SELECT tags FROM memos").all() as { tags: string }[]) {
      for (const t of parseTags(r.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  create(m: Pick<Memo, "title" | "body" | "tags" | "pinned">): Memo {
    const at = this.stamp();
    const memo: Memo = { id: this.newId(), ...m, created_at: at, updated_at: at };
    this.db
      .prepare("INSERT INTO memos (id, title, body, tags, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(memo.id, memo.title, memo.body, JSON.stringify(memo.tags), memo.pinned ? 1 : 0, at, at);
    return memo;
  }

  update(id: string, m: Pick<Memo, "title" | "body" | "tags" | "pinned">): Memo | undefined {
    const prev = this.get(id);
    if (!prev) return undefined;
    // 同じミリ秒に 2 回書いても updated_at が変わるようにする（書き換えの衝突を見分けるため）
    let at = this.stamp();
    if (at <= prev.updated_at) at = new Date(Date.parse(prev.updated_at) + 1).toISOString();
    this.db
      .prepare("UPDATE memos SET title=?, body=?, tags=?, pinned=?, updated_at=? WHERE id=?")
      .run(m.title, m.body, JSON.stringify(m.tags), m.pinned ? 1 : 0, at, id);
    return { ...prev, ...m, updated_at: at };
  }

  delete(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM memos WHERE id=?").run(id).changes) > 0;
  }

  count(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM memos").get() as { n: number }).n);
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private newId(): string {
    for (;;) {
      const id = randomBytes(5).toString("hex");
      if (!this.get(id)) return id;
    }
  }
}
