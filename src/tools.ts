// Bot が使う道具
import type { ToolDefinition, ToolDriver, ToolResult } from "@karakuri/plugin-sdk";
import { jst, type MemoService } from "./service.js";
import type { Memo, MemoSummary } from "./store.js";

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "memo_list",
    label: "メモの一覧・検索",
    description:
      "メモの一覧を、ピン留め・新しい順に返します（id・題名・タグ・更新日時・本文の一部）。query を渡すと、空白区切りの語をすべて含むメモに絞ります。本文全体は memo_read で読みます。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "検索語。空白区切りで AND。題名・本文・タグから探す" },
        tag: { type: "string", description: "このタグが付いたメモだけ" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "最大件数（既定 30）" },
      },
    },
  },
  {
    name: "memo_read",
    label: "メモを読む",
    description: "メモ 1 件の本文全体を返します。id は memo_list で調べます。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "memo_write",
    label: "メモを書く",
    description:
      "メモを新しく作るか（id なし）、書き換えます（id あり。渡した項目だけ変わる）。本文は Markdown。body は本文をまるごと置き換え、append は本文の最後に行を足します（買い物リストに足すなど、今の本文を残したいときは append）。題名を省くと本文の最初の行から付けます。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "書き換えるメモの id。省くと新しく作る" },
        title: { type: "string", description: "題名" },
        body: { type: "string", description: "本文（Markdown）。まるごと置き換える" },
        append: { type: "string", description: "本文の最後に足す文章" },
        tags: { type: "array", items: { type: "string" }, description: "タグ。渡すとまるごと置き換える" },
        pinned: { type: "boolean", description: "一覧の上に固定する" },
      },
    },
  },
  {
    name: "memo_delete",
    label: "メモを消す",
    description: "メモを id で消します。元に戻せません。ユーザーに頼まれたときだけ使います。",
    defaultAction: "ask",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
];

type Args = Record<string, unknown>;

const text = (body: unknown): ToolResult => ({ content: [{ type: "text", text: typeof body === "string" ? body : JSON.stringify(body, null, 1) }] });

function summaryView(m: MemoSummary) {
  return { id: m.id, title: m.title, tags: m.tags, pinned: m.pinned || undefined, updated_jst: jst(m.updated_at), snippet: m.snippet };
}

function memoText(m: Memo): string {
  const head = [`id: ${m.id}`, `題名: ${m.title}`, m.tags.length ? `タグ: ${m.tags.join(", ")}` : "", m.pinned ? "ピン留め" : "", `更新: ${jst(m.updated_at)}（作成: ${jst(m.created_at)}）`];
  return `${head.filter(Boolean).join("\n")}\n---\n${m.body || "（本文なし）"}`;
}

/** 道具のカードにメモの中身を出す */
const memoUi = (m: Memo): ToolResult["ui"] => ({ title: m.title, blocks: [{ type: "markdown", text: m.body || "（本文なし）" }] });

export function createToolDriver(getService: () => MemoService | undefined, helpers: { invalid(m: string): Error }): ToolDriver {
  const svc = () => {
    const s = getService();
    if (!s) throw helpers.invalid("メモプラグインがまだ起動していません");
    return s;
  };
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const needId = (a: Args) => {
    const id = str(a.id);
    if (!id) throw helpers.invalid("id が必要です");
    return id;
  };

  return {
    kind: "memo",
    label: "メモ",
    description: "メモの一覧・検索・読み書き・削除（メモはサイドバーの「メモ」でも見られます）",
    multiple: false,
    fields: [],
    parseConfig: () => ({}),

    async discover() {
      return TOOL_DEFINITIONS;
    },

    async execute(_p, tool, rawArgs) {
      const a = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Args;
      const s = svc();
      switch (tool) {
        case "memo_list": {
          const limit = typeof a.limit === "number" ? Math.max(1, Math.min(200, Math.floor(a.limit))) : 30;
          const { memos, total } = s.list({ query: str(a.query), tag: str(a.tag), limit });
          if (!memos.length) return text(total ? "条件に合うメモはありません" : "メモはまだありません");
          return text({ count: memos.length, total, memos: memos.map(summaryView) });
        }
        case "memo_read": {
          const m = s.get(needId(a));
          return { ...text(memoText(m)), ui: memoUi(m) };
        }
        case "memo_write": {
          const { id: _id, ...input } = a;
          const id = str(a.id);
          const m = id ? s.update(id, input) : s.create(input);
          return { ...text({ [id ? "updated" : "created"]: { id: m.id, title: m.title, tags: m.tags, pinned: m.pinned, chars: m.body.length } }), ui: memoUi(m) };
        }
        case "memo_delete": {
          const m = s.delete(needId(a));
          return text({ deleted: { id: m.id, title: m.title } });
        }
        default:
          throw helpers.invalid(`知らない道具です: ${tool}`);
      }
    },
  };
}
