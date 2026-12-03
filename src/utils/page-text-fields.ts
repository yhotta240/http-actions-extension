import type { PageTextField } from "../types/actions";
import { isValidTemplateKey } from "./template";

export function isValidPageTextFields(value: unknown): value is PageTextField[] {
  if (!Array.isArray(value)) return false;
  const keys = new Set(["url", "title", "domain", "selection"]);
  for (const field of value) {
    if (
      !field ||
      typeof field.key !== "string" ||
      !isValidTemplateKey(field.key) ||
      keys.has(field.key) ||
      typeof field.selector !== "string" ||
      !field.selector.trim()
    ) {
      return false;
    }
    keys.add(field.key);
  }
  return true;
}
