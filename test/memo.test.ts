import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { buildRoutes } from "../src/routes.js";
import { deriveTitle, MemoService } from "../src/service.js";
import { plainText, snippet, Store } from "../src/store.js";
import { createToolDriver } from "../src/tools.js";

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const errors = {
  invalid: (m: string) => new HttpError(400, m),
  notFound: (w: string, id: string) => new HttpError(404, `${w} ${id} が見つかりません`),
  conflict: (m: string) => new HttpError(409, m),
};

function setup() {
  let t = Date.parse("2026-12-20T00:00:00Z");
  const store = new Store(":memory:", () => new Date((t += 1000)));
  return { store, svc: new MemoService(store, errors) };
}

describe("store と service", () => {
  it("作る・読む・書き換える・消す", () => {
    const { svc } = setup();
    const m = svc.create({ title: "買い物", body: "- [ ] 牛乳", tags: ["家"] });
    expect(m.id).toMatch(/^[0-9a-f]{10}$/);
    expect(svc.get(m.id)).toEqual(m);

    const u = svc.update(m.id, { append: "- [ ] 卵", pinned: true });
    expect(u.body).toBe("- [ ] 牛乳\n- [ ] 卵");
    expect(u.title).toBe("買い物");
    expect(u.tags).toEqual(["家"]);
    expect(u.pinned).toBe(true);
    expect(u.updated_at > m.updated_at).toBe(true);

    expect(svc.delete(m.id).title).toBe("買い物");
    expect(() => svc.get(m.id)).toThrow(/見つかりません/);
  });

  it("題名がなければ本文の最初の行から付ける", () => {
    expect(deriveTitle("\n\n# 会議メモ\n本文")).toBe("会議メモ");
    expect(deriveTitle("- [ ] 牛乳を買う")).toBe("牛乳を買う");
    expect(deriveTitle("")).toBe("無題");
    const { svc } = setup();
    const m = svc.create({ body: "明日の予定\n9 時に出発" });
    expect(m.title).toBe("明日の予定");
    expect(svc.update(m.id, { title: "  ", body: "別の話" }).title).toBe("別の話");
  });

  it("検索は空白区切りの AND で、題名・本文・タグから探す", () => {
    const { svc } = setup();
    svc.create({ title: "旅行", body: "京都で 100% 抹茶", tags: ["予定"] });
    svc.create({ title: "仕事", body: "京都の出張", tags: ["会社"] });
    svc.create({ title: "雑記", body: "なし" });
    const titles = (q: string) => svc.list({ query: q }).memos.map((m) => m.title);
    expect(titles("京都")).toEqual(["仕事", "旅行"]);
    expect(titles("京都 抹茶")).toEqual(["旅行"]);
    expect(titles("会社")).toEqual(["仕事"]);
    expect(titles("100%")).toEqual(["旅行"]);
    expect(titles("_")).toEqual([]);
    expect(svc.list({ tag: "予定" }).memos.map((m) => m.title)).toEqual(["旅行"]);
    expect(svc.tags()).toEqual([
      { tag: "予定", count: 1 },
      { tag: "会社", count: 1 },
    ].sort((a, b) => a.tag.localeCompare(b.tag)));
  });

  it("ピン留めが先、あとは新しい順", () => {
    const { svc } = setup();
    const a = svc.create({ title: "a" });
    svc.create({ title: "b" });
    svc.create({ title: "c" });
    svc.update(a.id, { pinned: true });
    expect(svc.list({}).memos.map((m) => m.title)).toEqual(["a", "c", "b"]);
  });

  it("開いたときの版と違えば、書き換えを断る", () => {
    const { svc } = setup();
    const m = svc.create({ body: "1" });
    svc.update(m.id, { body: "2" });
    expect(() => svc.update(m.id, { body: "3", base_updated_at: m.updated_at })).toThrow(/書き換えられています/);
    expect(svc.get(m.id).body).toBe("2");
  });

  it("同じ時刻に続けて書いても updated_at は進む", () => {
    const store = new Store(":memory:", () => new Date("2026-12-20T00:00:00Z"));
    const svc = new MemoService(store, errors);
    const m = svc.create({ body: "1" });
    const u = svc.update(m.id, { body: "2" });
    expect(u.updated_at > m.updated_at).toBe(true);
  });

  it("タグはカンマ区切りの文字列でも受け、# と重複を外す", () => {
    const { svc } = setup();
    expect(svc.create({ tags: "#家, 買い物、家" }).tags).toEqual(["家", "買い物"]);
    expect(() => svc.create({ tags: [1] })).toThrow(/tags/);
    expect(() => svc.create({ pinned: "yes" })).toThrow(/pinned/);
  });

  it("検索語のまわりを切り出す", () => {
    const body = "あ".repeat(100) + "目印" + "い".repeat(100);
    const s = snippet(body, ["目印"]);
    expect(s.startsWith("…")).toBe(true);
    expect(s).toContain("目印");
    expect(snippet("短い\n本文", [])).toBe("短い 本文");
  });

  it("一覧の抜粋は Markdown の記号を外し、題名と同じ 1 行目を省く", () => {
    expect(plainText("# 会議\n**決定**: `来週`\n- [ ] 牛乳\n- [x] 卵\n1. 一\n```\ncode\n```\n> [引用](https://x)", "会議")).toBe("決定: 来週 ☐ 牛乳 ☑ 卵 一 code 引用");
  });
});

describe("道具", () => {
  const run = async (driver: ReturnType<typeof createToolDriver>, tool: string, args: Record<string, unknown>) => {
    const r = await driver.execute({} as never, tool, args, undefined as never);
    return { r, text: r.content.map((c) => ("text" in c ? c.text : "")).join("") };
  };

  it("一覧・書く・読む・追記・消す", async () => {
    const { svc } = setup();
    const driver = createToolDriver(() => svc, errors);
    expect((await driver.discover({} as never, new AbortController().signal)).map((t) => t.name)).toEqual(["memo_list", "memo_read", "memo_write", "memo_delete"]);

    expect((await run(driver, "memo_list", {})).text).toBe("メモはまだありません");

    const created = JSON.parse((await run(driver, "memo_write", { title: "買い物", body: "- 牛乳", tags: ["家"] })).text).created;
    await run(driver, "memo_write", { id: created.id, append: "- 卵" });

    const read = await run(driver, "memo_read", { id: created.id });
    expect(read.text).toContain("題名: 買い物");
    expect(read.text).toContain("- 牛乳\n- 卵");
    expect(read.r.ui?.blocks[0]).toEqual({ type: "markdown", text: "- 牛乳\n- 卵" });

    const list = JSON.parse((await run(driver, "memo_list", { query: "卵" })).text);
    expect(list.memos[0]).toMatchObject({ id: created.id, title: "買い物", tags: ["家"] });
    expect(list.memos[0].updated_jst).toMatch(/^2026-12-20 09:00$/);
    expect((await run(driver, "memo_list", { query: "ない" })).text).toBe("条件に合うメモはありません");

    expect(JSON.parse((await run(driver, "memo_delete", { id: created.id })).text).deleted.title).toBe("買い物");
    await expect(run(driver, "memo_read", { id: created.id })).rejects.toThrow(/見つかりません/);
    await expect(run(driver, "memo_read", {})).rejects.toThrow(/id/);
  });

  it("消す道具は承認が要る", () => {
    const driver = createToolDriver(() => undefined, errors);
    return driver.discover({} as never, new AbortController().signal).then((defs) => {
      expect(defs.find((d) => d.name === "memo_delete")?.defaultAction).toBe("ask");
    });
  });
});

describe("画面の API", () => {
  function app() {
    const { svc } = setup();
    const h = { ...errors, upstream: errors.invalid, externalText: (s: string) => s, verifyHmacSha256: () => false } as never;
    const a = new Hono();
    a.onError((e: Error, c) => c.json({ error: { message: e.message } }, ((e as HttpError).status ?? 500) as 400));
    buildRoutes(a as never, () => svc, h);
    const req = (method: string, path: string, body?: unknown) =>
      a.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { req };
  }

  it("作る・一覧・書き換え（衝突）・消す", async () => {
    const { req } = app();
    const res = await req("POST", "/memos", { body: "メモ本文", tags: ["a"] });
    expect(res.status).toBe(201);
    const m = await res.json();

    const list = await (await req("GET", "/memos?q=本文")).json();
    expect(list.total).toBe(1);
    expect(list.memos[0].id).toBe(m.id);
    expect(list.tags).toEqual([{ tag: "a", count: 1 }]);

    const u = await (await req("PUT", `/memos/${m.id}`, { body: "新しい", base_updated_at: m.updated_at })).json();
    expect(u.body).toBe("新しい");
    expect((await req("PUT", `/memos/${m.id}`, { body: "古い版から", base_updated_at: m.updated_at })).status).toBe(409);

    expect((await req("DELETE", `/memos/${m.id}`)).status).toBe(200);
    expect((await req("GET", `/memos/${m.id}`)).status).toBe(404);
    expect((await req("POST", "/memos", [1])).status).toBe(400);
  });
});
