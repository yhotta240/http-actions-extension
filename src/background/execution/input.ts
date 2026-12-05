import type {
  ActionInput,
  ExecutionInputRequired,
  ExecutionPageContext,
  ExecutionPreview,
  ExecutionResult,
  HttpAction,
} from "../../types/actions";
import { getMissingRequiredActionInputs } from "../../utils/action-inputs";
import type { PreparedHttpRequest } from "../../utils/executor";
import { logError } from "../../utils/logger";
import { getSessionStorage, removeSessionStorage, setSessionStorage } from "../../utils/storage";
import { rememberExecutionWindow } from "../ui/execution-windows";
import { executeActionById, findActionById, prepareAction, sendPreparedAction } from "./actions";
import { failedExecutionResult } from "./result";

const INPUT_PAGE_PATH = "input.html";
const PENDING_INPUT_KEY_PREFIX = "pending-input:";
const INPUT_WINDOW_KEY_PREFIX = "input-window:";
interface PendingInputRequest {
  actionId: string;
  pageContext: ExecutionPageContext;
  confirmBeforeSend?: boolean;
  prepared?: {
    preview: ExecutionPreview;
    request: PreparedHttpRequest;
    urlTemplate: string;
    inputValues: Record<string, string>;
    pageValues?: Record<string, string>;
    overrides: Record<string, string>;
  };
}

interface ExecutionInputPageData {
  success: true;
  actionId: string;
  actionName: string;
  inputs: ActionInput[];
  confirmBeforeSend?: boolean;
  preview?: ExecutionPreview;
  inputValues?: Record<string, string>;
}

type ExecuteActionResponse = ExecutionResult | ExecutionInputRequired;
// Pending data lives in session storage. This set only guards concurrent messages.
const activeInputRequests = new Set<string>();

function pendingInputStorageKey(requestId: string): string {
  return `${PENDING_INPUT_KEY_PREFIX}${requestId}`;
}

async function openExecutionInputPage(
  action: HttpAction,
  pageContext: ExecutionPageContext,
): Promise<ExecutionInputRequired> {
  const requestId = crypto.randomUUID();
  await setSessionStorage({
    [pendingInputStorageKey(requestId)]: {
      actionId: action.id,
      pageContext,
      confirmBeforeSend: action.confirmBeforeSend,
    } satisfies PendingInputRequest,
  });

  try {
    const inputUrl = `${chrome.runtime.getURL(INPUT_PAGE_PATH)}?requestId=${encodeURIComponent(requestId)}`;
    const inputWindow = await chrome.windows.create({
      url: inputUrl,
      type: "popup",
      width: 460,
      height: 560,
    });
    const windowId = inputWindow?.id;
    if (windowId !== undefined) {
      await rememberExecutionWindow(windowId);
      await setSessionStorage({ [`${INPUT_WINDOW_KEY_PREFIX}${windowId}`]: requestId });
      // The window may have closed before its request ID was recorded.
      await chrome.windows.get(windowId).catch(() => cancelInputForWindow(windowId));
    }
  } catch (error: unknown) {
    await removeSessionStorage(pendingInputStorageKey(requestId)).catch(() => undefined);
    throw error;
  }

  return {
    inputRequired: true,
    requestId,
    actionName: action.name,
    confirmBeforeSend: action.confirmBeforeSend,
  };
}

export async function startActionById(
  actionId: string,
  pageContext: ExecutionPageContext = {},
): Promise<ExecuteActionResponse | undefined> {
  const action = await findActionById(actionId);
  if (!action) {
    logError(`Action not found: ${actionId}`, "background");
    return undefined;
  }

  if (action.inputs?.length || action.confirmBeforeSend) {
    return openExecutionInputPage(action, pageContext);
  }

  return executeActionById(actionId, pageContext);
}

async function getPendingInput(requestId: string): Promise<PendingInputRequest | undefined> {
  const key = pendingInputStorageKey(requestId);
  const stored = await getSessionStorage<{ [key: string]: PendingInputRequest }>(key);
  return stored[key];
}

export async function getExecutionInput(
  requestId: string,
): Promise<ExecutionInputPageData | { success: false; error: string }> {
  const pending = await getPendingInput(requestId);
  const action = pending ? await findActionById(pending.actionId) : undefined;
  if (!pending || !action) {
    return { success: false, error: "実行入力の情報が見つかりません" };
  }
  return {
    success: true,
    actionId: action.id,
    actionName: action.name,
    inputs: action.inputs ?? [],
    confirmBeforeSend: pending.confirmBeforeSend || action.confirmBeforeSend,
    preview: pending.prepared?.preview,
    inputValues: pending.prepared?.inputValues,
  };
}
export async function submitExecutionInput(
  requestId: string,
  values: Record<string, unknown>,
  editedValues: Record<string, unknown> = {},
): Promise<ExecutionResult | { preview: ExecutionPreview }> {
  if (activeInputRequests.has(requestId)) {
    return failedExecutionResult("", "すでに処理を開始しています");
  }
  activeInputRequests.add(requestId);
  try {
    return await processExecutionInput(requestId, values, editedValues);
  } finally {
    activeInputRequests.delete(requestId);
  }
}

async function processExecutionInput(
  requestId: string,
  values: Record<string, unknown>,
  editedValues: Record<string, unknown>,
): Promise<ExecutionResult | { preview: ExecutionPreview }> {
  const pending = await getPendingInput(requestId);
  if (!pending) {
    return failedExecutionResult("", "実行入力の有効期限が切れています");
  }

  const action = await findActionById(pending.actionId);
  if (!action) {
    return failedExecutionResult(pending.actionId, "アクションが見つかりません");
  }
  const inputValues: Record<string, string> = {};
  for (const input of action.inputs ?? []) {
    const value = values[input.key];
    inputValues[input.key] = typeof value === "string" ? value : "";
  }
  const missingInputs = getMissingRequiredActionInputs(action, inputValues);
  if (missingInputs.length > 0) {
    return failedExecutionResult(
      action.id,
      `必須入力が不足しています: ${missingInputs.map((input) => input.key).join(", ")}`,
    );
  }

  if (pending.confirmBeforeSend || action.confirmBeforeSend || pending.prepared) {
    const edited = new Map(Object.entries(editedValues));
    const previous = new Map(Object.entries(pending.prepared?.overrides ?? {}));
    const overrides = Object.fromEntries(
      Object.keys(pending.prepared?.preview?.usedVariables ?? {}).flatMap((key) => {
        if (Object.keys(inputValues).includes(key)) return [];
        const incoming = edited.get(key);
        const replace =
          typeof incoming === "string" && (incoming !== "" || !key.startsWith("secret."));
        const value = replace ? incoming : previous.get(key);
        return typeof value === "string" ? [[key, value]] : [];
      }),
    );
    const usedVariables = new Map<string, string>();
    const passwords = new Set(
      action.inputs?.filter(({ type }) => type === "password").map(({ key }) => key),
    );
    const { request, pageValues, previewFields } = await prepareAction(
      action,
      pending.pageContext,
      inputValues,
      pending.prepared?.pageValues,
      {
        overrides,
        previewValue: (key, value) => {
          const displayed = key.startsWith("secret.") || passwords.has(key) ? "****" : value;
          usedVariables.set(key, displayed);
          return displayed;
        },
      },
    );
    if (!previewFields) {
      return failedExecutionResult(action.id, "送信内容を準備できませんでした");
    }
    if (!(await getPendingInput(requestId))) {
      return failedExecutionResult(action.id, "実行入力の有効期限が切れています");
    }
    const preview: ExecutionPreview = {
      id: crypto.randomUUID(),
      method: request.method,
      ...previewFields,
      usedVariables: Object.fromEntries(usedVariables),
    };
    const prepared = {
      preview,
      request,
      urlTemplate: action.url,
      inputValues,
      pageValues,
      overrides,
    };
    await setSessionStorage({ [pendingInputStorageKey(requestId)]: { ...pending, prepared } });
    return { preview };
  }

  const result = await executeActionById(action.id, pending.pageContext, inputValues);
  if (result?.success) {
    await removeSessionStorage(pendingInputStorageKey(requestId)).catch((error: unknown) => {
      logError("実行入力の一時データ削除に失敗しました", "background", error);
    });
  }
  return result ?? failedExecutionResult(action.id, "アクションの実行に失敗しました");
}

export async function confirmExecutionInput(
  requestId: string,
  previewId: string,
): Promise<ExecutionResult> {
  if (activeInputRequests.has(requestId)) {
    return failedExecutionResult("", "すでに送信処理を開始しています");
  }
  activeInputRequests.add(requestId);
  try {
    const pending = await getPendingInput(requestId);
    if (!pending?.prepared) {
      return failedExecutionResult("", "送信確認の有効期限が切れています");
    }
    if (pending.prepared.preview?.id !== previewId) {
      return failedExecutionResult("", "表示した送信内容が古くなっています");
    }
    await cancelExecutionInput(requestId);
    return await sendPreparedAction(pending.prepared.request, pending.prepared.urlTemplate);
  } finally {
    activeInputRequests.delete(requestId);
  }
}

export function cancelExecutionInput(requestId: string): Promise<void> {
  return removeSessionStorage(pendingInputStorageKey(requestId));
}

export async function cancelInputForWindow(windowId: number): Promise<void> {
  const key = `${INPUT_WINDOW_KEY_PREFIX}${windowId}`;
  const { [key]: requestId } = await getSessionStorage<Record<string, string>>(key);
  if (requestId) {
    await removeSessionStorage([key, pendingInputStorageKey(requestId)]);
  }
}
