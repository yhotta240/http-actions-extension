import type { HttpAction, HttpMethod } from "../types/actions";

const METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const HEADER_NAME = /^[!#$%&'*+.^_`|~\w-]+$/;

export function parseHttpRequest(
  text: string,
): Pick<HttpAction, "method" | "url" | "headers" | "body"> {
  const source = text.trimStart();
  const separator = /\r?\n\r?\n/.exec(source);
  const head = separator ? source.slice(0, separator.index) : source;
  const body = separator ? source.slice(separator.index + separator[0].length) : "";
  const [requestLine, ...headerLines] = head.trimEnd().split(/\r?\n/);
  const request = /^([a-z]+)[ \t]+(.+?)(?:[ \t]+HTTP\/\d+(?:\.\d+)?)?$/i.exec(requestLine.trim());
  if (!request) throw new Error("先頭行にHTTPメソッドとURLまたはパスを入力してください");

  const method = METHODS.find((candidate) => candidate === request[1].toUpperCase());
  if (!method) throw new Error("GET・POST・PUT・PATCH・DELETEのいずれかを指定してください");
  if (method === "GET" && body.trim()) throw new Error("GETには本文を指定できません");

  const headers = new Map<string, [string, string]>();
  for (const [index, line] of headerLines.entries()) {
    const colon = line.indexOf(":");
    const name = line.slice(0, colon);
    if (colon < 1 || !HEADER_NAME.test(name)) {
      throw new Error(`${index + 2}行目のヘッダーは「名前: 値」の形式で入力してください`);
    }
    const key = name.toLowerCase();
    if (headers.has(key)) throw new Error(`${index + 2}行目のヘッダー名が重複しています`);
    headers.set(key, [name, line.slice(colon + 1).trim()]);
  }

  if (headers.has("transfer-encoding")) {
    throw new Error(
      "Transfer-Encodingを使うリクエストは、転送用の形式を解除して貼り付けてください",
    );
  }

  let url = request[2];
  if (url.startsWith("/")) {
    const host = headers.get("host")?.[1];
    if (!host || /[/\\@?#\s]/.test(host.replace(/\{\{\s*[\p{L}\p{N}_.-]+\s*\}\}/gu, ""))) {
      throw new Error("パスを指定する場合は有効なHostヘッダーが必要です");
    }
    url = `https://${host}${url}`;
  }

  // Validate the URL shape without changing placeholders in the saved request.
  const sampleUrl = url
    .replace(/^\{\{[^{}]+\}\}/, "https://example.com")
    .replace(/^(https?:\/\/[^/?#]+):\{\{[^{}]+\}\}(?=[/?#]|$)/i, "$1:1")
    .replace(/\{\{[^{}]+\}\}/g, "example.com");
  try {
    if (!/^https?:\/\//i.test(sampleUrl) || /\s/.test(sampleUrl)) throw new Error();
    const parsed = new URL(sampleUrl);
    if (parsed.username || parsed.password) throw new Error();
  } catch {
    throw new Error("送信先には有効なHTTPまたはHTTPSのURLを指定してください");
  }

  headers.delete("host");
  headers.delete("content-length");
  return { method, url, headers: Object.fromEntries(headers.values()), body };
}
