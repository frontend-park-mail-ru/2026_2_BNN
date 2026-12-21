export const UUID_PATTERN = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";

const uuid = new RegExp(`^${UUID_PATTERN}$`, "i");

/** Сужает тип значения до строки формата UUID. */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}
