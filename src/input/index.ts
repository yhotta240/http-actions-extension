import type { ActionInput, ExecutionPreview, ExecutionResult } from "../types/actions";

interface InputPageData {
  success: true;
  actionId: string;
  actionName: string;
  inputs: ActionInput[];
  confirmBeforeSend?: boolean;
  preview?: ExecutionPreview;
}

interface ErrorResponse {
  success: false;
  error: string;
}

type InputPageResponse = InputPageData | ErrorResponse;

const requestId = new URLSearchParams(location.search).get("requestId") ?? "";
const form = document.querySelector("#input-form") as HTMLFormElement;
const title = document.querySelector("#title") as HTMLElement;
const description = document.querySelector("#description") as HTMLElement;
const message = document.querySelector("#message") as HTMLElement;
const preview = document.querySelector("#request-preview") as HTMLElement;
const requestText = document.querySelector("#preview-request") as HTMLElement;
const copyButton = document.querySelector("#copy-request") as HTMLButtonElement;
const copyStatus = document.querySelector("#copy-status") as HTMLElement;
const previewVariables = document.querySelector("#preview-variables") as HTMLDetailsElement;
const previewVariableText = previewVariables.querySelector("pre") as HTMLElement;
const actions = document.querySelector("#execution-actions") as HTMLElement;
const cancelButton = document.querySelector("#cancel") as HTMLButtonElement;
const submitButton = document.querySelector("#submit") as HTMLButtonElement;
const sendButton = document.querySelector("#confirm-send") as HTMLButtonElement;
const editButton = document.querySelector("#edit-variables") as HTMLButtonElement;
let shownPreview: { data: InputPageData; value: ExecutionPreview } | undefined;

function setMessage(text: string, type: "error" | "success"): void {
  message.className = type;
  message.textContent = text;
}

function sendMessage<T>(messagePayload: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(messagePayload, (response: T | undefined) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error(runtimeError.message));
        return;
      }
      if (response === undefined) {
        reject(new Error("Service Workerから応答を受信できませんでした"));
        return;
      }
      resolve(response);
    });
  });
}

function renderPreview(data: InputPageData, value: ExecutionPreview): void {
  shownPreview = { data, value };
  title.textContent = `送信前の確認: ${data.actionName}`;
  description.textContent = "送信する内容を確認してください";
  const headers = Object.entries(value.headers).map(([name, header]) => `${name}: ${header}`);
  const head = [`${value.method} ${value.url} HTTP/1.1`, ...headers].join("\n");
  requestText.textContent = value.body ? `${head}\n\n${value.body}` : head;

  form.hidden = true;
  preview.hidden = false;
  submitButton.hidden = true;
  sendButton.hidden = false;
  cancelButton.textContent = "キャンセル";
  const entries = Object.entries(value.usedVariables);
  previewVariables.hidden = entries.length === 0;
  previewVariableText.textContent = entries.map(([key, text]) => `${key}: ${text}`).join("\n");
  editButton.hidden = entries.length === 0;
  setMessage("", "success");
  title.focus();
}

copyButton.addEventListener("click", async () => {
  copyStatus.textContent = "";
  try {
    await navigator.clipboard.writeText(requestText.textContent ?? "");
    copyStatus.textContent = "コピーしました";
  } catch {
    copyStatus.textContent = "コピーできませんでした";
  }
});

function showResult(result: ExecutionResult): void {
  if (result.success) {
    setMessage(
      `${result.statusCode ?? 200} ${result.statusText ?? "OK"} で実行しました`,
      "success",
    );
    window.setTimeout(() => window.close(), 1000);
    return;
  }
  setMessage(
    `${result.statusCode ? `${result.statusCode} ` : ""}${result.error || result.statusText || "実行に失敗しました"}`,
    "error",
  );
}

cancelButton.addEventListener("click", async () => {
  if (shownPreview && !form.hidden) {
    form.reset();
    renderPreview(shownPreview.data, shownPreview.value);
    return;
  }
  try {
    await sendMessage({ type: "CANCEL_EXECUTION_INPUT", requestId });
  } catch {
    // The window can still close if the background is unavailable.
  } finally {
    window.close();
  }
});

window.addEventListener("pagehide", () => {
  if (requestId)
    void chrome.runtime
      .sendMessage({ type: "CANCEL_EXECUTION_INPUT", requestId })
      .catch(() => undefined);
});

sendButton.addEventListener("click", async () => {
  if (!shownPreview || sendButton.disabled) return;
  sendButton.disabled = true;
  editButton.hidden = true;
  cancelButton.disabled = true;
  setMessage("送信中です…", "success");
  try {
    showResult(
      await sendMessage<ExecutionResult>({
        type: "CONFIRM_EXECUTION_INPUT",
        requestId,
        previewId: shownPreview.value.id,
      }),
    );
  } catch (error) {
    setMessage(error instanceof Error ? error.message : String(error), "error");
  } finally {
    cancelButton.disabled = false;
    cancelButton.textContent = "閉じる";
  }
});

editButton.addEventListener("click", () => {
  if (!shownPreview) return;
  const { data, value } = shownPreview;
  form.querySelectorAll(".request-variable").forEach((field) => {
    field.remove();
  });
  const used = new Map(Object.entries(value.usedVariables));
  const inputKeys = new Set(data.inputs.map(({ key }) => key));
  for (const key of inputKeys) {
    const field = document.getElementById(`action-input-${key}`)?.parentElement;
    if (field) field.hidden = !used.has(key);
  }
  for (const [key, text] of used) {
    if (inputKeys.has(key)) continue;
    const field = document.createElement("label");
    field.className = "field request-variable";
    field.textContent = key;
    if (key.startsWith("secret.")) {
      const editor = document.createElement("input");
      editor.type = "password";
      editor.autocomplete = "off";
      editor.dataset.overrideKey = key;
      editor.placeholder = "上書きする値（空欄なら維持）";
      field.append(editor);
    } else {
      const editor = document.createElement("textarea");
      editor.rows = 1;
      editor.dataset.overrideKey = key;
      editor.value = text;
      field.append(editor);
    }
    form.append(field);
  }
  title.textContent = "変数を編集";
  description.textContent = "今回の送信に使う値を編集できます";
  form.hidden = false;
  preview.hidden = true;
  editButton.hidden = true;
  sendButton.hidden = true;
  submitButton.hidden = false;
  submitButton.disabled = false;
  submitButton.textContent = "確認へ";
  cancelButton.textContent = "戻る";
  setMessage("", "success");
  form.querySelector<HTMLElement>(".field:not([hidden]) :is(input, textarea)")?.focus();
});

function renderInputs(data: InputPageData): void {
  title.textContent = `実行入力: ${data.actionName}`;
  description.textContent = "リクエスト実行に必要な値を入力してください";
  form.innerHTML = "";

  for (const input of data.inputs) {
    const field = document.createElement("div");
    field.className = "field";

    const label = document.createElement("label");
    const inputId = `action-input-${input.key}`;
    label.htmlFor = inputId;
    label.textContent = `${input.key}${input.required ? " *" : ""}`;

    const inputElement = document.createElement("input");
    inputElement.id = inputId;
    inputElement.name = inputId;
    inputElement.type = input.type;
    inputElement.placeholder = `{{${input.key}}}`;
    inputElement.required = input.required;
    inputElement.autocomplete = "off";

    field.append(label, inputElement);
    form.appendChild(field);
  }

  submitButton.textContent = data.confirmBeforeSend ? "確認へ" : "実行";
  const submit = async () => {
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    const editingPreview = shownPreview !== undefined;
    if (editingPreview) cancelButton.disabled = true;
    setMessage(data.confirmBeforeSend ? "送信内容を準備しています…" : "実行中です…", "success");

    const values: Record<string, string> = {};
    for (const input of data.inputs) {
      const element = form.elements.namedItem(
        `action-input-${input.key}`,
      ) as HTMLInputElement | null;
      values[input.key] = element?.value ?? "";
    }

    const overrides = Object.fromEntries(
      Array.from(
        form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-override-key]"),
        (editor) => [editor.dataset.overrideKey ?? "", editor.value],
      ),
    );
    try {
      const result = await sendMessage<ExecutionResult | { preview: ExecutionPreview }>({
        type: "SUBMIT_EXECUTION_INPUT",
        requestId,
        values,
        overrides,
      });
      if ("preview" in result) {
        for (const input of data.inputs) {
          const element = form.elements.namedItem(
            `action-input-${input.key}`,
          ) as HTMLInputElement | null;
          if (element) element.defaultValue = values[input.key];
        }
        form.reset();
        renderPreview(data, result.preview);
        return;
      }
      showResult(result);
      if (!result.success) submitButton.disabled = false;
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : String(error), "error");
      submitButton.disabled = false;
    } finally {
      if (editingPreview) cancelButton.disabled = false;
    }
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit();
  });
  if (!data.preview && data.confirmBeforeSend && data.inputs.length === 0) void submit();
}

async function initialize(): Promise<void> {
  if (!requestId) {
    setMessage("入力リクエストIDが指定されていません", "error");
    return;
  }

  try {
    const response = await sendMessage<InputPageResponse>({
      type: "GET_EXECUTION_INPUT",
      requestId,
    });
    if (!response.success) {
      setMessage(response.error, "error");
      return;
    }
    actions.hidden = false;
    renderInputs(response);
    if (response.preview) {
      renderPreview(response, response.preview);
    }
  } catch (error: unknown) {
    setMessage(error instanceof Error ? error.message : String(error), "error");
  }
}

void initialize();
