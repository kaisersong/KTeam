import { types as utilTypes } from 'node:util';

// Capture the original intrinsics once for the store and all admission operations.
export const aNumber = Number;
export const aApply = Reflect.apply,
  aDescriptor = Object.getOwnPropertyDescriptor,
  aDescriptors = Object.getOwnPropertyDescriptors,
  aOwn = Object.hasOwn,
  aKeys = Reflect.ownKeys,
  aProto = Object.getPrototypeOf,
  aFreeze = Object.freeze;
const aDefine = Object.defineProperty;
export const aProxy = utilTypes.isProxy,
  aPromise = utilTypes.isPromise,
  aArray = Array.isArray,
  aJsonParse = JSON.parse,
  aByteLength = Buffer.byteLength;
const aAsync = utilTypes.isAsyncFunction;
const aAsyncPrototype = aProto(async () => {});
export const aLower = Function.prototype.call.bind(String.prototype.toLowerCase);

export function aJoin(values: readonly unknown[]): string {
  let result = "";
  for (let i = 0; i < values.length; i++) {
    if (i) result += ",";
    result += values[i] as string;
  }
  return result;
}

export function aPush<T>(values: T[], value: T): void {
  aDefine(values, values.length, {
    __proto__: null,
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  } as PropertyDescriptor);
}

export const aInteger = Number.isSafeInteger, aCharCode = String.prototype.charCodeAt, aMinimum = Math.min;
export const ADate = Date, aIso = Date.prototype.toISOString;
export const APromise = Promise,
  aThen = Promise.prototype.then,
  aWG = WeakMap.prototype.get,
  aWS = WeakMap.prototype.set;
export const aSync = (value: unknown): value is Function =>
  typeof value === "function" &&
  !aProxy(value) &&
  !aAsync(value) &&
  aProto(value) !== aAsyncPrototype;

export function aFreezeData<T>(value: T): T {
  if (value && typeof value === 'object') {
    const names = aKeys(value);
    for (let i = 0; i < names.length; i++) {
      const row = aDescriptor(value, names[i]!);
      if (row && aOwn(row, 'value')) aFreezeData(row.value);
    }
    aFreeze(value);
  }
  return value;
}

export function aFail(code: string): never {
  throw Error(code);
}
