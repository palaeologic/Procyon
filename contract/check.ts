/** Checks for data that arrives from outside. A check only ever says yes or no. */
export type Check = (value: unknown) => boolean;
export type Shape = Record<string, Check>;

export const optional = (check: Check): Check => value => value === undefined || check(value);
export const oneOf = (...allowed: readonly string[]): Check => value => typeof value === "string" && allowed.includes(value);
export const integer = (min: number, max: number): Check => value =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
export const pattern = (expression: RegExp): Check => value => typeof value === "string" && expression.test(value);
export const text = (min: number, max: number): Check => value =>
  typeof value === "string" && value.length >= min && value.length <= max && !/\p{Cc}/u.test(value);
export const list = (check: Check, max = Infinity): Check => value =>
  Array.isArray(value) && value.length <= max && value.every(check);
export const time: Check = value => pattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)(value) && !Number.isNaN(Date.parse(value as string));

export const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export const sha256 = pattern(/^[0-9a-f]{64}$/);

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
/** An object used as a map: any keys that pass, all values that pass. */
export const map = (key: Check, check: Check, max = Infinity): Check => value =>
  record(value) && Object.keys(value).length <= max && Object.entries(value).every(([k, v]) => key(k) && check(v));

/** Every field is known and valid. An unexpected field is refused, never ignored. */
export const shape = (fields: Shape): Check => value =>
  record(value) && Object.keys(value).every(key => Object.hasOwn(fields, key)) &&
  Object.entries(fields).every(([key, check]) => check(value[key]));
