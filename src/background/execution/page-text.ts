import type { ExecutionPageContext, PageTextField } from "../../types/actions";
import { isValidPageTextFields } from "../../utils/page-text-fields";

export async function readPageText(
  fields: PageTextField[],
  { tabId, url }: ExecutionPageContext,
): Promise<Record<string, string>> {
  if (!isValidPageTextFields(fields)) throw new Error("「ページから取得」の設定が不正です");
  if (tabId === undefined || !url) throw new Error("テキストを取得するページがありません");

  const results = await chrome.scripting
    .executeScript({
      target: { tabId },
      args: [fields, url],
      func: (fields: PageTextField[], url: string) => {
        if (location.href !== url) return { error: "実行元のページが移動しました" };

        const values: [string, string][] = [];
        for (const { key, selector } of fields) {
          let element: Element | null;
          try {
            element = document.querySelector(selector);
          } catch {
            return { error: `CSSセレクタが不正です（${key}）` };
          }
          if (!element) return { error: `CSSセレクタに一致する要素がありません（${key}）` };
          values.push([key, element.textContent?.trim() ?? ""]);
        }
        return { values };
      },
    })
    .catch(() => {
      throw new Error("このページからテキストを取得できません");
    });

  const result = results[0]?.result;
  if (!result?.values) throw new Error(result?.error ?? "ページからテキストを取得できません");
  return Object.fromEntries(result.values);
}
