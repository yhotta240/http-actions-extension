import type { ActionInput, HttpAction, HttpMethod, PageTextField } from "../../types/actions";
import { validateActionInputDefinitions } from "../../utils/action-inputs";
import { parseHttpRequest } from "../../utils/http-request";
import { isValidPageTextFields } from "../../utils/page-text-fields";
import { getActions, getSecrets, getVariables, setActions } from "../../utils/storage";
import { validateTriggers } from "../../utils/triggers";
import { setupTriggerEditor } from "./trigger-editor";

const COMMON_HEADERS = [
  "Content-Type",
  "Authorization",
  "Accept",
  "X-API-Key",
  "User-Agent",
  "Cache-Control",
];

type BodyScalarType = "string" | "number" | "boolean";
type VariableTarget = HTMLInputElement | HTMLTextAreaElement;

interface VariableOption {
  label: string;
  template: string;
}

const PAGE_VARIABLES: VariableOption[] = [
  { template: "{{page.selection}}", label: "{{page.selection}} (選択テキスト)" },
  { template: "{{page.url}}", label: "{{page.url}} (URL)" },
  { template: "{{page.title}}", label: "{{page.title}} (タイトル)" },
  { template: "{{page.domain}}", label: "{{page.domain}} (ドメイン)" },
  { template: "{{link.url}}", label: "{{link.url}} (リンクURL)" },
  { template: "{{image.url}}", label: "{{image.url}} (画像URL)" },
  { template: "{{video.url}}", label: "{{video.url}} (動画URL)" },
  { template: "{{video.directUrl}}", label: "{{video.directUrl}} (動画配信URL)" },
  { template: "{{audio.url}}", label: "{{audio.url}} (音声URL)" },
  { template: "{{audio.directUrl}}", label: "{{audio.directUrl}} (音声配信URL)" },
];

function getBodyScalarType(value: unknown): BodyScalarType | undefined {
  if (typeof value === "string") return "string";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return undefined;
}

export function setupActionEditor(
  container: HTMLElement,
  options: {
    onSaved?: () => void;
  } = {},
): {
  loadActionForEdit: (actionId: string) => Promise<void>;
  resetForm: () => void;
} {
  let currentEditingId: string | null = null;
  let bodyMode: "kv" | "raw" = "kv";

  container.innerHTML = `
    <div class="card p-3 shadow-sm mb-3" id="action-editor-card">
      <div class="d-flex justify-content-between align-items-center mb-2">
        <div class="d-flex align-items-center gap-2">
          <span class="badge rounded-pill text-bg-primary" id="editor-mode-badge">新規</span>
          <h6 class="m-0 fw-bold" id="editor-title">新規アクション作成</h6>
        </div>
        <div class="d-flex align-items-center gap-1">
          <button type="button" class="btn btn-sm btn-outline-secondary d-none" id="btn-cancel-edit">
            新規作成に戻る
          </button>
          <button type="button" class="icon-action-btn" id="btn-toggle-http-import"
            title="HTTP形式から入力" aria-label="HTTP形式から入力" aria-controls="http-import-form" aria-expanded="false">
            <i class="bi bi-code-slash" aria-hidden="true"></i>
          </button>
        </div>
      </div>

      <form id="http-import-form" method="post" aria-labelledby="http-import-label" hidden>
        <label id="http-import-label" for="http-import-text" class="form-label small fw-semibold mb-1">HTTPリクエスト</label>
        <textarea id="http-import-text" name="request" class="form-control form-control-sm font-monospace" rows="8"
          placeholder="GET https://api.example.com/items HTTP/1.1" aria-describedby="http-import-help"
          autocomplete="off" spellcheck="false" required></textarea>
        <div class="form-text" id="http-import-help">URLまたはパスとHostを指定します。パス指定時はHTTPSを使います。</div>
        <button type="submit" class="btn btn-sm btn-primary mt-2">フォームに反映</button>
      </form>

      <form id="action-form">
        <div>
          <div class="mb-2">
            <label class="form-label small mb-1 fw-semibold">名前</label>
            <input type="text" class="form-control form-control-sm" id="action-name" placeholder="例: URLを保存" required />
          </div>

          <div class="row g-2 mb-2">
            <div class="col-3">
              <label class="form-label small mb-1 fw-semibold">Method</label>
              <select class="form-select form-select-sm" id="action-method">
                <option value="GET">GET</option>
                <option value="POST" selected>POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>
            </div>
            <div class="col-9">
              <label class="form-label small mb-1 fw-semibold">URL</label>
              <input type="text" class="form-control form-control-sm font-monospace" id="action-url" placeholder="https://api.example.com/save" required />
            </div>
          </div>

          <!-- Headers Key-Value -->
          <div class="mb-3 pt-2">
            <div class="d-flex justify-content-between align-items-center mb-1">
              <label class="form-label small mb-0 fw-semibold">Headers</label>
              <div class="d-flex gap-1">
                <div class="dropdown">
                  <button class="btn btn-outline-secondary btn-sm py-0 px-2 dropdown-toggle small" type="button" data-bs-toggle="dropdown" aria-expanded="false">
                    + 定番プリセット
                  </button>
                  <ul class="dropdown-menu dropdown-menu-end small">
                    <li><a class="dropdown-item header-preset" href="#" data-key="Content-Type" data-val="application/json">Content-Type: application/json</a></li>
                    <li><a class="dropdown-item header-preset" href="#" data-key="Authorization" data-val="Bearer {{secret.token}}">Authorization: Bearer {{secret.token}}</a></li>
                    <li><a class="dropdown-item header-preset" href="#" data-key="Accept" data-val="application/json">Accept: application/json</a></li>
                  </ul>
                </div>
                <button type="button" class="btn btn-outline-primary btn-sm py-0 px-2 small" id="btn-add-header-row">
                  <i class="bi bi-plus-lg"></i> 行追加
                </button>
              </div>
            </div>
            <datalist id="common-headers-list">
              ${COMMON_HEADERS.map((h) => `<option value="${h}"></option>`).join("")}
            </datalist>
            <div id="headers-rows-container" class="d-flex flex-column gap-1"></div>
          </div>

          <!-- Body Section -->
          <div class="mb-2 pt-2" id="body-container">
            <div class="d-flex justify-content-between align-items-center mb-1">
              <label class="form-label small mb-0 fw-semibold">Body</label>
              <div class="d-flex align-items-center gap-1">
                <div class="btn-group btn-group-sm" role="group" aria-label="Bodyの入力形式">
                  <input type="radio" class="btn-check" name="body-mode-radio" id="mode-body-kv" autocomplete="off" checked>
                  <label class="btn btn-outline-secondary py-0 px-2" for="mode-body-kv">JSON (KV)</label>

                  <input type="radio" class="btn-check" name="body-mode-radio" id="mode-body-raw" autocomplete="off">
                  <label class="btn btn-outline-secondary py-0 px-2" for="mode-body-raw">Raw</label>
                </div>
                <button type="button" class="btn btn-outline-primary btn-sm py-0 px-2 small" id="btn-add-body-kv-row">
                  <i class="bi bi-plus-lg"></i> 項目追加
                </button>
                <div class="dropdown dropup d-none" id="body-raw-tools">
                  <button type="button" class="btn btn-outline-secondary btn-sm py-0 px-2 small dropdown-toggle variable-menu-toggle" id="btn-insert-body-variable" data-bs-toggle="dropdown" aria-expanded="false">
                    変数を挿入
                  </button>
                  <ul class="dropdown-menu dropdown-menu-end small variable-menu"></ul>
                </div>
              </div>
            </div>

            <!-- KV Mode -->
            <div id="body-kv-panel" class="mb-2">
              <div id="body-kv-rows-container" class="d-flex flex-column gap-1"></div>
            </div>

            <!-- Raw Mode -->
            <div id="body-raw-panel" class="d-none mb-2">
              <textarea class="form-control form-control-sm font-monospace" id="action-body-raw" rows="4" placeholder='{\n  "text": "{{page.selection}}",\n  "url": "{{page.url}}"\n}'></textarea>
            </div>
          </div>
        </div>

        <details class="mb-2" id="action-options">
          <summary class="py-1 fw-bold text-body-emphasis">オプション</summary>

          <div class="form-check mt-2 mb-3">
            <input type="checkbox" class="form-check-input" id="action-confirm-before-send">
            <label class="form-check-label small fw-semibold" for="action-confirm-before-send">送信前に確認する</label>
          </div>

          <div class="d-flex justify-content-between align-items-center gap-2 mb-3">
            <label class="form-label small fw-semibold mb-0" for="action-timeout-ms">リクエストタイムアウト (ms)</label>
            <input type="number" class="form-control form-control-sm w-50" id="action-timeout-ms" min="1" step="1" inputmode="numeric" placeholder="空欄 = 制限なし" />
          </div>

          <div class="mb-3">
            <div class="d-flex justify-content-between align-items-center gap-2 mb-1">
              <div class="small">
                <span class="fw-semibold me-2">実行時入力</span>
                <span class="text-muted"><code>{{userId}}</code>で参照</span>
              </div>
              <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2 flex-shrink-0" id="btn-add-action-input">
                <i class="bi bi-plus-lg"></i> 項目追加
              </button>
            </div>
            <div id="action-inputs-container" class="d-flex flex-column gap-1"></div>
          </div>

          <div class="mb-3">
            <div class="d-flex justify-content-between align-items-center gap-2 mb-1">
              <div class="small">
                <span class="fw-semibold me-2">ページから取得</span>
                <span class="text-muted"><code>{{page.変数名}}</code> で参照</span>
              </div>
              <button type="button" id="btn-add-page-text" class="btn btn-sm btn-outline-primary py-0 px-2 flex-shrink-0">
                <i class="bi bi-plus-lg" aria-hidden="true"></i> 項目追加
              </button>
            </div>
            <div id="page-text-fields" class="d-flex flex-column gap-1"></div>
          </div>

          <div id="action-triggers-container" class="mb-2"></div>
          <p id="trigger-input-warning" class="small text-warning-emphasis d-none">実行時入力があるため，ページ読み込みによる自動実行はスキップされます</p>
        </details>

        <div class="action-editor-buttons d-flex justify-content-between align-items-center mt-3">
          <div class="d-flex gap-2">
            <button type="submit" class="btn btn-sm btn-primary" id="btn-save">
              <i class="bi bi-check-lg"></i> 保存
            </button>
            <button type="button" class="btn btn-sm btn-outline-danger d-none" id="btn-delete">
              <i class="bi bi-trash"></i> 削除
            </button>
          </div>
          <button type="button" class="btn btn-sm btn-outline-secondary d-none" id="btn-duplicate">
            <i class="bi bi-files"></i> 複製
          </button>
        </div>
      </form>
    </div>
  `;

  const form = container.querySelector("#action-form") as HTMLFormElement;
  const httpImportForm = container.querySelector("#http-import-form") as HTMLFormElement;
  const httpImportText = container.querySelector("#http-import-text") as HTMLTextAreaElement;
  const btnToggleHttpImport = container.querySelector(
    "#btn-toggle-http-import",
  ) as HTMLButtonElement;
  const editorCard = container.querySelector("#action-editor-card") as HTMLElement;
  const editorModeBadge = container.querySelector("#editor-mode-badge") as HTMLElement;
  const editorTitle = container.querySelector("#editor-title") as HTMLElement;
  const btnCancelEdit = container.querySelector("#btn-cancel-edit") as HTMLButtonElement;
  const btnDelete = container.querySelector("#btn-delete") as HTMLButtonElement;
  const btnDuplicate = container.querySelector("#btn-duplicate") as HTMLButtonElement;
  const btnSave = container.querySelector("#btn-save") as HTMLButtonElement;

  const inputName = container.querySelector("#action-name") as HTMLInputElement;
  const selectMethod = container.querySelector("#action-method") as HTMLSelectElement;
  const inputUrl = container.querySelector("#action-url") as HTMLInputElement;
  const inputTimeoutMs = container.querySelector("#action-timeout-ms") as HTMLInputElement;
  const optionsSection = container.querySelector("#action-options") as HTMLDetailsElement;
  const wideLayout = window.matchMedia("(min-width: 768px)");
  wideLayout.addEventListener("change", ({ matches }) => {
    optionsSection.open = matches;
  });
  const confirmBeforeSend = container.querySelector(
    "#action-confirm-before-send",
  ) as HTMLInputElement;
  const actionInputsContainer = container.querySelector("#action-inputs-container") as HTMLElement;
  const btnAddActionInput = container.querySelector("#btn-add-action-input") as HTMLButtonElement;
  const pageTextRows = container.querySelector("#page-text-fields") as HTMLElement;

  const triggerInputWarning = container.querySelector("#trigger-input-warning") as HTMLElement;
  const triggerEditor = setupTriggerEditor(
    container.querySelector("#action-triggers-container") as HTMLElement,
    updateTriggerInputWarning,
  );

  function updateTriggerInputWarning(): void {
    const hasPageLoad = triggerEditor.getTriggers().some((trigger) => trigger.type === "pageLoad");
    triggerInputWarning.classList.toggle(
      "d-none",
      !hasPageLoad || (!confirmBeforeSend.checked && actionInputsContainer.children.length === 0),
    );
    triggerInputWarning.textContent = confirmBeforeSend.checked
      ? "送信前の確認が有効なため，ページ読み込みによる自動実行はスキップされます"
      : "実行時入力があるため，ページ読み込みによる自動実行はスキップされます";
  }
  confirmBeforeSend.addEventListener("change", updateTriggerInputWarning);

  function setEditorMode(mode: "create" | "edit"): void {
    const isEditing = mode === "edit";
    editorCard.classList.toggle("action-editor-editing", isEditing);
    editorModeBadge.classList.toggle("text-bg-success", isEditing);
    editorModeBadge.classList.toggle("text-bg-primary", !isEditing);
    editorModeBadge.textContent = isEditing ? "編集" : "新規";
    btnSave.classList.toggle("btn-success", isEditing);
    btnSave.classList.toggle("btn-primary", !isEditing);
    btnSave.innerHTML = isEditing
      ? '<i class="bi bi-check-lg"></i> 更新'
      : '<i class="bi bi-check-lg"></i> 保存';
  }

  // Header Elements
  const headersContainer = container.querySelector("#headers-rows-container") as HTMLElement;
  const btnAddHeaderRow = container.querySelector("#btn-add-header-row") as HTMLButtonElement;

  // Body Elements
  const bodyContainer = container.querySelector("#body-container") as HTMLElement;
  const radioBodyKv = container.querySelector("#mode-body-kv") as HTMLInputElement;
  const radioBodyRaw = container.querySelector("#mode-body-raw") as HTMLInputElement;
  const bodyKvPanel = container.querySelector("#body-kv-panel") as HTMLElement;
  const bodyRawPanel = container.querySelector("#body-raw-panel") as HTMLElement;
  const bodyKvRowsContainer = container.querySelector("#body-kv-rows-container") as HTMLElement;
  const btnAddBodyKvRow = container.querySelector("#btn-add-body-kv-row") as HTMLButtonElement;
  const bodyRawTools = container.querySelector("#body-raw-tools") as HTMLElement;
  const inputBodyRaw = container.querySelector("#action-body-raw") as HTMLTextAreaElement;
  const btnInsertBodyVariable = container.querySelector(
    "#btn-insert-body-variable",
  ) as HTMLButtonElement;
  const bodyRawVariableMenu = bodyRawTools.querySelector(".variable-menu") as HTMLUListElement;

  const createActionInputRow = (input: Partial<ActionInput> = {}) => {
    const row = document.createElement("div");
    row.className = "input-group input-group-sm action-input-row";
    row.innerHTML = `
      <select class="form-select action-input-type" style="max-width: 100px">
        <option value="text">テキスト</option>
        <option value="password">パスワード</option>
      </select>
      <input type="text" class="form-control font-monospace action-input-key" placeholder="ID (例: userId / ユーザーID)" required>
      <div class="input-group-text" title="必須入力">
        <input class="form-check-input mt-0 action-input-required" type="checkbox" checked>
        <span class="ms-1 small">必須</span>
      </div>
      <button type="button" class="btn btn-outline-danger btn-remove-action-input" title="削除">
        <i class="bi bi-x-lg"></i>
      </button>
    `;

    const keyInput = row.querySelector(".action-input-key") as HTMLInputElement;
    const typeInput = row.querySelector(".action-input-type") as HTMLSelectElement;
    const requiredInput = row.querySelector(".action-input-required") as HTMLInputElement;

    keyInput.value = input.key ?? "";
    typeInput.value = input.type ?? "text";
    requiredInput.checked = input.required ?? true;

    row.querySelector(".btn-remove-action-input")?.addEventListener("click", () => {
      row.remove();
      updateTriggerInputWarning();
    });
    actionInputsContainer.appendChild(row);
    updateTriggerInputWarning();
  };

  const createPageTextRow = (field: PageTextField = { key: "", selector: "" }) => {
    const row = document.createElement("div");
    row.className = "input-group input-group-sm";
    row.innerHTML = `
      <input class="form-control font-monospace page-text-key" aria-label="変数名" placeholder="変数名" spellcheck="false">
      <input class="form-control font-monospace page-text-selector" aria-label="CSSセレクタ" placeholder="例: article h1" spellcheck="false">
      <button type="button" class="btn btn-outline-danger" aria-label="ページ取得項目を削除" title="削除">
        <i class="bi bi-x-lg" aria-hidden="true"></i>
      </button>`;
    (row.querySelector(".page-text-key") as HTMLInputElement).value = field.key;
    (row.querySelector(".page-text-selector") as HTMLInputElement).value = field.selector;
    row.querySelector("button")?.addEventListener("click", () => row.remove());
    pageTextRows.append(row);
    return row;
  };

  container.querySelector("#btn-add-page-text")?.addEventListener("click", () => {
    createPageTextRow().querySelector("input")?.focus();
  });

  const getPageTextFields = (): PageTextField[] =>
    Array.from(pageTextRows.children, (row) => ({
      key: row.querySelector<HTMLInputElement>(".page-text-key")?.value.trim() ?? "",
      selector: row.querySelector<HTMLInputElement>(".page-text-selector")?.value.trim() ?? "",
    }));

  const loadPageTextFields = (fields: PageTextField[] = []) => {
    pageTextRows.replaceChildren();
    for (const field of fields) createPageTextRow(field);
  };

  const collectActionInputs = (): ActionInput[] => {
    const inputs: ActionInput[] = [];
    actionInputsContainer.querySelectorAll(".action-input-row").forEach((row) => {
      inputs.push({
        key: (row.querySelector(".action-input-key") as HTMLInputElement).value.trim(),
        type: (row.querySelector(".action-input-type") as HTMLSelectElement)
          .value as ActionInput["type"],
        required: (row.querySelector(".action-input-required") as HTMLInputElement).checked,
      });
    });
    return inputs;
  };

  const getRuntimeInputOptions = (): VariableOption[] => {
    const options: VariableOption[] = [];
    const keys = new Set<string>();

    actionInputsContainer.querySelectorAll(".action-input-row").forEach((row) => {
      const key = (row.querySelector(".action-input-key") as HTMLInputElement).value.trim();
      if (!key || keys.has(key)) return;
      keys.add(key);
      options.push({ template: `{{${key}}}`, label: `{{${key}}}` });
    });

    return options;
  };

  const appendVariableGroup = (
    menu: HTMLUListElement,
    label: string,
    options: VariableOption[],
  ): void => {
    if (options.length === 0) return;

    const header = document.createElement("li");
    const headerText = document.createElement("h6");
    headerText.className = "dropdown-header";
    headerText.textContent = label;
    header.appendChild(headerText);
    menu.appendChild(header);

    for (const option of options) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "dropdown-item";
      button.dataset.template = option.template;
      button.textContent = option.label;
      item.appendChild(button);
      menu.appendChild(item);
    }
  };

  const renderVariableMenu = (
    menu: HTMLUListElement,
    variables: Record<string, string>,
    secrets: Record<string, string>,
  ): void => {
    menu.replaceChildren();

    appendVariableGroup(menu, "ページ情報", [
      ...PAGE_VARIABLES,
      ...getPageTextFields()
        .filter(({ key, selector }) => isValidPageTextFields([{ key, selector }]))
        .map(({ key }) => ({ template: `{{page.${key}}}`, label: `{{page.${key}}}` })),
    ]);
    appendVariableGroup(
      menu,
      "Variables",
      Object.keys(variables).map((key) => ({
        template: `{{var.${key}}}`,
        label: `{{var.${key}}}`,
      })),
    );
    appendVariableGroup(
      menu,
      "Secrets",
      Object.keys(secrets).map((key) => ({
        template: `{{secret.${key}}}`,
        label: `{{secret.${key}}}`,
      })),
    );
    appendVariableGroup(menu, "実行時入力", getRuntimeInputOptions());
  };

  const refreshVariableMenu = (menu: HTMLUListElement): void => {
    renderVariableMenu(menu, {}, {});
    void Promise.all([getVariables().catch(() => ({})), getSecrets().catch(() => ({}))]).then(
      ([variables, secrets]) => {
        renderVariableMenu(menu, variables, secrets);
      },
    );
  };

  const appendVariable = (target: VariableTarget, template: string): void => {
    let cursorPosition = target.value.length + template.length;

    if (target instanceof HTMLTextAreaElement) {
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? start;
      target.value = `${target.value.slice(0, start)}${template}${target.value.slice(end)}`;
      cursorPosition = start + template.length;
    } else {
      target.value += template;
    }

    target.focus();
    target.setSelectionRange(cursorPosition, cursorPosition);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const setupVariableMenu = (
    button: HTMLButtonElement,
    menu: HTMLUListElement,
    target: VariableTarget,
  ): void => {
    renderVariableMenu(menu, {}, {});
    button.addEventListener("mousedown", (event) => {
      if (target instanceof HTMLTextAreaElement) {
        event.preventDefault();
      }
    });
    button.addEventListener("click", () => refreshVariableMenu(menu));
    menu.addEventListener("click", (event) => {
      const clickedElement = event.target;
      if (!(clickedElement instanceof HTMLElement)) return;

      const item = clickedElement.closest<HTMLButtonElement>("[data-template]");
      if (!item) return;
      appendVariable(target, item.dataset.template ?? "");
    });
  };

  setupVariableMenu(btnInsertBodyVariable, bodyRawVariableMenu, inputBodyRaw);

  btnAddActionInput.addEventListener("click", () => {
    createActionInputRow();
  });

  const setHttpImportOpen = (open: boolean) => {
    httpImportForm.hidden = !open;
    form.hidden = open;
    btnToggleHttpImport.setAttribute("aria-expanded", String(open));
  };

  const clearHttpImport = () => {
    httpImportForm.reset();
    httpImportText.setCustomValidity("");
    setHttpImportOpen(false);
  };

  btnToggleHttpImport.addEventListener("click", () => {
    const open = !form.hidden;
    setHttpImportOpen(open);
    if (open) httpImportText.focus();
  });
  httpImportText.addEventListener("input", () => httpImportText.setCustomValidity(""));

  const updateBodyVisibility = () => {
    bodyContainer.classList.toggle("opacity-50", selectMethod.value === "GET");
  };
  selectMethod.addEventListener("change", updateBodyVisibility);

  const setBodyMode = (mode: "kv" | "raw") => {
    bodyMode = mode;
    radioBodyKv.checked = mode === "kv";
    radioBodyRaw.checked = mode === "raw";
    bodyKvPanel.classList.toggle("d-none", mode !== "kv");
    bodyRawPanel.classList.toggle("d-none", mode !== "raw");
    btnAddBodyKvRow.classList.toggle("d-none", mode !== "kv");
    bodyRawTools.classList.toggle("d-none", mode !== "raw");
  };

  // Sync functions
  const syncKvToRaw = () => {
    const obj = collectBodyKv();
    inputBodyRaw.value = JSON.stringify(obj, null, 2);
  };

  const syncRawToKv = (): boolean => {
    const rawText = inputBodyRaw.value.trim();
    if (!rawText) {
      bodyKvRowsContainer.innerHTML = "";
      return true;
    }

    try {
      const parsed = JSON.parse(rawText);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        bodyKvRowsContainer.innerHTML = "";
        const keys = Object.keys(parsed);
        keys.forEach((k) => {
          const val = parsed[k];
          const strVal = typeof val === "object" ? JSON.stringify(val) : String(val ?? "");
          createBodyKvRow(k, strVal, getBodyScalarType(val));
        });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  // Switch Body Mode (KV vs Raw)
  radioBodyKv.addEventListener("change", () => {
    if (radioBodyKv.checked) {
      // Sync from Raw to KV
      const parsedSuccessfully = syncRawToKv();
      if (!parsedSuccessfully && inputBodyRaw.value.trim()) {
        // If raw is not valid key-value JSON, notify user or stay on raw
        const keepRaw = !confirm(
          "Rawの入力内容が単純なJSONオブジェクト形式ではないため、KVモードで一部崩れる可能性があります。変換を続けますか？",
        );
        if (keepRaw) {
          radioBodyRaw.checked = true;
          return;
        }
      }
      setBodyMode("kv");
    }
  });

  radioBodyRaw.addEventListener("change", () => {
    if (radioBodyRaw.checked) {
      // Sync from KV to Raw
      syncKvToRaw();
      setBodyMode("raw");
    }
  });

  // ----------------
  // Header Rows Helper
  // ----------------
  const createHeaderRow = (key = "", val = "") => {
    const row = document.createElement("div");
    row.className = "input-group input-group-sm header-row";
    row.innerHTML = `
      <input type="text" class="form-control font-monospace header-key" list="common-headers-list" placeholder="Key (e.g. Content-Type)" value="" style="max-width: 40%;">
      <input type="text" class="form-control font-monospace header-val" placeholder="Value (e.g. application/json)" value="">
      <button type="button" class="btn btn-outline-secondary dropdown-toggle dropdown-toggle-split variable-menu-toggle" data-bs-toggle="dropdown" aria-expanded="false" title="変数を挿入">
      </button>
      <ul class="dropdown-menu dropdown-menu-end small variable-menu"></ul>
      <button type="button" class="btn btn-outline-danger btn-remove-row" title="削除">
        <i class="bi bi-x-lg"></i>
      </button>
    `;
    const valueInput = row.querySelector(".header-val") as HTMLInputElement;
    valueInput.value = val;
    setupVariableMenu(
      row.querySelector(".variable-menu-toggle") as HTMLButtonElement,
      row.querySelector(".variable-menu") as HTMLUListElement,
      valueInput,
    );
    (row.querySelector(".header-key") as HTMLInputElement).value = key;
    row.querySelector(".btn-remove-row")?.addEventListener("click", () => row.remove());
    headersContainer.appendChild(row);
  };

  btnAddHeaderRow.addEventListener("click", () => createHeaderRow());

  container.querySelectorAll(".header-preset").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const k = el.getAttribute("data-key") || "";
      const v = el.getAttribute("data-val") || "";
      createHeaderRow(k, v);
    });
  });

  const collectHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = {};
    headersContainer.querySelectorAll(".header-row").forEach((row) => {
      const k = (row.querySelector(".header-key") as HTMLInputElement)?.value.trim();
      const v = (row.querySelector(".header-val") as HTMLInputElement)?.value;
      if (k) {
        headers[k] = v;
      }
    });
    return headers;
  };

  // ----------------
  // Body KV Rows Helper
  // ----------------
  const createBodyKvRow = (key = "", val = "", valueType?: BodyScalarType) => {
    const row = document.createElement("div");
    row.className = "input-group input-group-sm body-kv-row dropup";
    row.innerHTML = `
      <input type="text" class="form-control font-monospace body-key" placeholder="Key (e.g. text)" value="" style="max-width: 35%;">
      <input type="text" class="form-control font-monospace body-val" placeholder="Value (e.g. {{page.selection}})" value="">
      <button type="button" class="btn btn-outline-secondary dropdown-toggle dropdown-toggle-split variable-menu-toggle" data-bs-toggle="dropdown" aria-expanded="false" title="変数を挿入">
      </button>
      <ul class="dropdown-menu dropdown-menu-end small variable-menu"></ul>
      <button type="button" class="btn btn-outline-danger btn-remove-kv-row" title="削除">
        <i class="bi bi-x-lg"></i>
      </button>
    `;

    const keyInput = row.querySelector(".body-key") as HTMLInputElement;
    const valInput = row.querySelector(".body-val") as HTMLInputElement;
    keyInput.value = key;
    valInput.value = val;
    if (valueType) row.dataset.valueType = valueType;
    setupVariableMenu(
      row.querySelector(".variable-menu-toggle") as HTMLButtonElement,
      row.querySelector(".variable-menu") as HTMLUListElement,
      valInput,
    );

    keyInput.addEventListener("input", () => {
      if (bodyMode === "kv") syncKvToRaw();
    });

    valInput.addEventListener("input", () => {
      delete row.dataset.valueType;
      if (bodyMode === "kv") syncKvToRaw();
    });

    row.querySelector(".btn-remove-kv-row")?.addEventListener("click", () => {
      row.remove();
      if (bodyMode === "kv") syncKvToRaw();
    });
    bodyKvRowsContainer.appendChild(row);
  };

  btnAddBodyKvRow.addEventListener("click", () => {
    createBodyKvRow();
    if (bodyMode === "kv") syncKvToRaw();
  });

  const parseKvValue = (val: string): unknown => {
    const trimmed = val.trim();
    // もし { または [ で始まっていれば JSON（オブジェクトや配列）として解釈
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return JSON.parse(trimmed);
      } catch {
        // パースできなければそのまま文字列
        return val;
      }
    }
    // true / false
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    // 数値
    if (trimmed !== "" && !Number.isNaN(Number(trimmed))) {
      return Number(trimmed);
    }
    return val;
  };

  const collectBodyKv = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {};
    bodyKvRowsContainer.querySelectorAll(".body-kv-row").forEach((row) => {
      const k = (row.querySelector(".body-key") as HTMLInputElement)?.value.trim();
      const v = (row.querySelector(".body-val") as HTMLInputElement)?.value ?? "";
      if (k) {
        const valueType = (row as HTMLElement).dataset.valueType;
        if (valueType === "string") {
          obj[k] = v;
        } else if (valueType === "number") {
          const parsed = Number(v);
          obj[k] = Number.isNaN(parsed) ? v : parsed;
        } else if (valueType === "boolean" && (v.trim() === "true" || v.trim() === "false")) {
          obj[k] = v.trim() === "true";
        } else {
          obj[k] = parseKvValue(v);
        }
      }
    });
    return obj;
  };

  inputBodyRaw.addEventListener("input", () => {
    if (bodyMode === "raw") {
      syncRawToKv();
    }
  });

  httpImportForm.addEventListener("submit", (event) => {
    event.preventDefault();

    let request: ReturnType<typeof parseHttpRequest>;
    try {
      request = parseHttpRequest(httpImportText.value);
    } catch (error) {
      httpImportText.setCustomValidity(
        error instanceof Error ? error.message : "解析に失敗しました",
      );
      httpImportText.reportValidity();
      return;
    }

    selectMethod.value = request.method;
    inputUrl.value = request.url;
    headersContainer.replaceChildren();
    for (const [key, value] of Object.entries(request.headers)) createHeaderRow(key, value);
    inputBodyRaw.value = request.body;
    bodyKvRowsContainer.replaceChildren();
    setBodyMode("raw");
    updateBodyVisibility();

    clearHttpImport();
    inputName.focus();
  });

  // ----------------
  // Form Reset
  // ----------------
  const resetForm = () => {
    currentEditingId = null;
    setEditorMode("create");
    editorTitle.textContent = "新規アクション作成";
    btnCancelEdit.classList.add("d-none");
    btnDelete.classList.add("d-none");
    btnDuplicate.classList.add("d-none");
    form.reset();
    clearHttpImport();
    loadPageTextFields();

    headersContainer.innerHTML = "";
    createHeaderRow("Content-Type", "application/json");

    actionInputsContainer.innerHTML = "";
    optionsSection.open = wideLayout.matches;

    bodyKvRowsContainer.innerHTML = "";
    createBodyKvRow("text", "{{page.selection}}");
    createBodyKvRow("url", "{{page.url}}");

    inputBodyRaw.value = JSON.stringify(
      { text: "{{page.selection}}", url: "{{page.url}}" },
      null,
      2,
    );
    inputTimeoutMs.value = "";

    setBodyMode("kv");
    updateBodyVisibility();

    triggerEditor.setTriggers([{ type: "contextMenu", contexts: ["page"] }]);
  };

  btnCancelEdit.addEventListener("click", () => resetForm());

  // ----------------
  // Load Action For Edit
  // ----------------
  const loadActionForEdit = async (actionId: string) => {
    const actions = await getActions();
    const action = actions.find((a) => a.id === actionId);
    if (!action) return;

    clearHttpImport();
    currentEditingId = action.id;
    setEditorMode("edit");
    editorTitle.textContent = action.name;
    btnCancelEdit.classList.remove("d-none");
    btnDelete.classList.remove("d-none");
    btnDuplicate.classList.remove("d-none");

    inputName.value = action.name;
    selectMethod.value = action.method;
    inputUrl.value = action.url;
    inputTimeoutMs.value = action.timeoutMs === undefined ? "" : String(action.timeoutMs);
    optionsSection.open = wideLayout.matches;
    confirmBeforeSend.checked = action.confirmBeforeSend === true;

    actionInputsContainer.innerHTML = "";
    for (const input of action.inputs ?? []) createActionInputRow(input);
    loadPageTextFields(action.pageTextFields);

    // Load Headers
    headersContainer.innerHTML = "";
    const headers = action.headers || {};
    const headerKeys = Object.keys(headers);
    if (headerKeys.length === 0) {
      createHeaderRow();
    } else {
      headerKeys.forEach((k) => {
        createHeaderRow(k, headers[k]);
      });
    }

    // Load Body: attempt to parse as simple key-value JSON
    bodyKvRowsContainer.innerHTML = "";
    inputBodyRaw.value = action.body || "";
    let isSimpleKv = false;

    if (action.body?.trim()) {
      try {
        const parsed = JSON.parse(action.body);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          const keys = Object.keys(parsed);
          const allSimple = keys.every(
            (k) =>
              typeof parsed[k] === "string" ||
              typeof parsed[k] === "number" ||
              typeof parsed[k] === "boolean",
          );
          if (allSimple) {
            isSimpleKv = true;
            keys.forEach((k) => {
              const value = parsed[k];
              createBodyKvRow(k, String(value), getBodyScalarType(value));
            });
          }
        }
      } catch {
        isSimpleKv = false;
      }
    }

    setBodyMode(isSimpleKv ? "kv" : "raw");
    triggerEditor.setTriggers(action.triggers);
    updateBodyVisibility();

    container.scrollIntoView({ behavior: "smooth" });
  };

  btnDelete.addEventListener("click", async () => {
    if (!currentEditingId) return;
    if (!confirm("このアクションを削除してもよろしいですか？")) return;

    const actions = await getActions();
    const newActions = actions.filter((a) => a.id !== currentEditingId);
    await setActions(newActions);
    resetForm();
    options.onSaved?.();
  });

  btnDuplicate.addEventListener("click", async () => {
    if (!currentEditingId) return;
    const actions = await getActions();
    const target = actions.find((a) => a.id === currentEditingId);
    if (!target) return;

    const duplicated: HttpAction = {
      ...target,
      id: `action_${Date.now()}`,
      name: `${target.name} (コピー)`,
      order: actions.length,
    };

    actions.push(duplicated);
    await setActions(actions);
    options.onSaved?.();
    await loadActionForEdit(duplicated.id);
  });

  // ----------------
  // Form Submit
  // ----------------
  optionsSection.addEventListener(
    "invalid",
    () => {
      optionsSection.open = true;
    },
    true,
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const timeoutText = inputTimeoutMs.value.trim();
    const timeoutMs = timeoutText ? Number(timeoutText) : undefined;
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
      optionsSection.open = true;
      inputTimeoutMs.setCustomValidity("1以上の整数を入力してください");
      inputTimeoutMs.reportValidity();
      return;
    }
    inputTimeoutMs.setCustomValidity("");

    const finalHeaders = collectHeaders();
    const pageTextFields = getPageTextFields();
    if (!isValidPageTextFields(pageTextFields)) {
      optionsSection.open = true;
      alert("「ページから取得」には、重複や予約語のない変数名とCSSセレクタを入力してください");
      return;
    }
    const actionInputs = collectActionInputs();
    const actionInputValidation = validateActionInputDefinitions(actionInputs);
    if (!actionInputValidation.valid) {
      optionsSection.open = true;
      alert(actionInputValidation.error);
      return;
    }

    // Determine final body
    let finalBody = "";
    if (selectMethod.value !== "GET") {
      if (bodyMode === "kv") {
        const obj = collectBodyKv();
        finalBody = JSON.stringify(obj, null, 2);
      } else {
        finalBody = inputBodyRaw.value;
      }
    }

    const triggers = triggerEditor.getTriggers();
    const triggerValidation = validateTriggers(triggers);
    if (!triggerValidation.valid) {
      optionsSection.open = true;
      alert(triggerValidation.error);
      return;
    }

    const actions = await getActions();

    if (currentEditingId) {
      const idx = actions.findIndex((a) => a.id === currentEditingId);
      if (idx !== -1) {
        const updatedAction: HttpAction = {
          ...actions[idx],
          name: inputName.value.trim(),
          method: selectMethod.value as HttpMethod,
          url: inputUrl.value.trim(),
          headers: finalHeaders,
          body: finalBody,
          triggers,
        };
        if (actionInputs.length === 0) {
          delete updatedAction.inputs;
        } else {
          updatedAction.inputs = actionInputs;
        }
        if (timeoutMs === undefined) {
          delete updatedAction.timeoutMs;
        } else {
          updatedAction.timeoutMs = timeoutMs;
        }
        if (pageTextFields.length) {
          updatedAction.pageTextFields = pageTextFields;
        } else {
          delete updatedAction.pageTextFields;
        }
        if (confirmBeforeSend.checked) {
          updatedAction.confirmBeforeSend = true;
        } else {
          delete updatedAction.confirmBeforeSend;
        }
        actions[idx] = updatedAction;
      }
    } else {
      const newAction: HttpAction = {
        id: `action_${Date.now()}`,
        name: inputName.value.trim(),
        method: selectMethod.value as HttpMethod,
        url: inputUrl.value.trim(),
        headers: finalHeaders,
        body: finalBody,
        triggers,
        enabled: true,
        order: actions.length,
        ...(actionInputs.length === 0 ? {} : { inputs: actionInputs }),
        ...(pageTextFields.length === 0 ? {} : { pageTextFields }),
        ...(confirmBeforeSend.checked ? { confirmBeforeSend: true } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      };
      actions.push(newAction);
    }

    await setActions(actions);
    resetForm();
    options.onSaved?.();
  });

  resetForm();

  return {
    loadActionForEdit,
    resetForm,
  };
}
