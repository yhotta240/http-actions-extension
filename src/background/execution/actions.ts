import type { ExecutionPageContext, ExecutionResult, HttpAction } from "../../types/actions";
import { getMissingRequiredActionInputs } from "../../utils/action-inputs";
import {
  executePreparedAction,
  type PreparedHttpRequest,
  prepareHttpRequest,
  type RequestTemplateOptions,
  showExecutionNotification,
} from "../../utils/executor";
import { logError } from "../../utils/logger";
import { saveLatestExecutionResult } from "../../utils/response-storage";
import { getActions } from "../../utils/storage";
import { executePreparedRequestInOffscreen } from "./offscreen";
import { readPageText } from "./page-text";
import { failedExecutionResult } from "./result";
export async function findActionById(actionId: string) {
  const actions = await getActions();
  return actions.find((item) => item.id === actionId);
}

export async function prepareAction(
  action: HttpAction,
  pageContext: ExecutionPageContext,
  inputValues: Record<string, string>,
  pageValues?: Record<string, string>,
  templateOptions?: RequestTemplateOptions,
) {
  let textFields = pageValues;
  if (!textFields && action.pageTextFields?.length) {
    textFields = await readPageText(action.pageTextFields, pageContext);
  }
  const prepared = await prepareHttpRequest(
    action,
    { ...pageContext, textFields },
    inputValues,
    templateOptions,
  );
  return { ...prepared, pageValues: textFields };
}

export async function sendPreparedAction(request: PreparedHttpRequest, urlTemplate: string) {
  const result = await executePreparedAction(
    request,
    urlTemplate,
    executePreparedRequestInOffscreen,
  );
  return publishExecutionResult(result);
}

export async function executeActionById(
  actionId: string,
  pageContext: ExecutionPageContext = {},
  inputValues: Record<string, string> = {},
): Promise<ExecutionResult | undefined> {
  const action = await findActionById(actionId);

  if (!action) {
    logError(`Action not found: ${actionId}`, "background");
    return undefined;
  }
  if (action.confirmBeforeSend) {
    return failedExecutionResult(actionId, "送信前の確認が必要です");
  }

  const missingInputs = getMissingRequiredActionInputs(action, inputValues);
  if (missingInputs.length > 0) {
    return failedExecutionResult(
      actionId,
      `必須入力が不足しています: ${missingInputs.map((input) => input.key).join(", ")}`,
    );
  }

  try {
    const { request } = await prepareAction(action, pageContext, inputValues);
    return await sendPreparedAction(request, action.url);
  } catch (error) {
    const message = error instanceof Error ? error.message : "アクションの実行に失敗しました";
    await logError(`「${action.name}」: ${message}`, "background");
    return publishExecutionResult({
      ...failedExecutionResult(action.id, message),
      actionName: action.name,
    });
  }
}

async function publishExecutionResult(result: ExecutionResult) {
  await saveLatestExecutionResult(result).catch(() => {
    logError("最新レスポンスの一時保存に失敗しました", "background");
  });
  showExecutionNotification(result);
  return result;
}
