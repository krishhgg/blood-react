import { buffer, clone, decodeUtf8, encodeUtf8 } from './shims.mjs';

globalThis.Buffer ??= buffer;
globalThis.structuredClone ??= clone;
globalThis.TextEncoder ??= class { encode(text = '') { return encodeUtf8(text); } };
globalThis.TextDecoder ??= class { decode(bytes) { return decodeUtf8(bytes); } };
