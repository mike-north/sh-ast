/** Packed print requests share the generated schema's lexicographic type and field order. */
import { types } from 'node:util';
import {
  SYNTAX_INTERFACES,
  SYNTAX_SCHEMA,
  type SyntaxFieldSchema,
} from '../generated/syntax-schema.js';
import type { GoString, Node } from '../generated/syntax-types.js';
import { InputError } from './syntax-errors.js';
import { operatorMaximum } from './syntax-operator.js';
import { HEREDOC_FLAGS, encodeWire, isHeredocFlags, isSyntaxNode } from './syntax-wire.js';

const records = new Map(
  Object.keys(SYNTAX_SCHEMA)
    .sort()
    .map((type, index) => [
      type,
      { tag: index + 1, fields: Object.entries(SYNTAX_SCHEMA[type].fields) },
    ]),
);

const encoder = new TextEncoder();
// Unicode mode matches a surrogate only when it is an unpaired code unit.
const unpairedSurrogate = /[\uD800-\uDFFF]/u;

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
function typedArrayGetter(name: 'byteLength' | 'length'): (this: Uint8Array) => number {
  const property = Object.getOwnPropertyDescriptor(typedArrayPrototype, name) as {
    get: (this: Uint8Array) => number;
  };
  return property.get;
}
const byteLength = typedArrayGetter('byteLength');
const arrayLength = typedArrayGetter('length');
const defaultValueOf: unknown = Object.getOwnPropertyDescriptor(Object.prototype, 'valueOf')?.value;

/** Inspect the conversion properties without running an accessor or a proxy trap. */
function byteProperty(value: object, name: string): PropertyDescriptor | undefined {
  let current: object | null = value;
  while (current !== null && !types.isProxy(current)) {
    const property = Object.getOwnPropertyDescriptor(current, name);
    if (property !== undefined) return property;
    current = Object.getPrototypeOf(current) as object | null;
  }
  return undefined;
}

function isPlainBytes(value: unknown): value is Uint8Array {
  if (!types.isUint8Array(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === Uint8Array.prototype || prototype === Buffer.prototype) &&
    byteProperty(value, 'length')?.get === arrayLength &&
    byteProperty(value, 'valueOf')?.value === defaultValueOf
  );
}

/** Check spoofed data lengths before Buffer.from performs the observable conversion. */
function copyPrintBytes(value: Uint8Array): Buffer {
  if (types.isUint8Array(value) && byteProperty(value, 'valueOf')?.value === defaultValueOf) {
    const length = byteProperty(value, 'length');
    if (length && Object.hasOwn(length, 'value') && length.value !== byteLength.call(value)) {
      throw new RangeError('offset is out of bounds');
    }
  }
  // Keep the JSON codec's observable length reads and valueOf conversion.
  return Buffer.from(value);
}

/** A length-prefixed byte stream, with no intermediate tree or JSON string. */
class PrintBuffer {
  private data = new Uint8Array(4096);
  private view = new DataView(this.data.buffer);
  private length = 0;

  private reserve(size: number): void {
    if (this.length + size <= this.data.length) return;
    const next = new Uint8Array(Math.max(this.data.length * 2, this.length + size));
    next.set(this.data);
    this.data = next;
    this.view = new DataView(next.buffer);
  }

  byte(value: number): void {
    this.reserve(1);
    this.data[this.length++] = value;
  }

  uint32(value: number): void {
    this.reserve(4);
    this.view.setUint32(this.length, value, true);
    this.length += 4;
  }

  string(value: GoString): boolean {
    if (typeof value === 'string') {
      const byte = value.charCodeAt(0);
      if (value.length === 1 && byte < 0x80) {
        this.uint32(1);
        this.byte(byte);
        return true;
      }
      if (unpairedSurrogate.test(value)) return false;
      this.reserve(4 + 3 * value.length);
      const { written } = encoder.encodeInto(value, this.data.subarray(this.length + 4));
      this.view.setUint32(this.length, written, true);
      this.length += 4 + written;
    } else {
      const length = byteLength.call(value);
      if (length > 0xffff_ffff) return false;
      this.uint32(length);
      // A detached or out-of-bounds view has length zero but set still rejects it.
      if (length === 0) return true;
      this.reserve(length);
      this.data.subarray(this.length, this.length + length).set(value);
      this.length += length;
    }
    return true;
  }

  get capacity(): number {
    return this.data.length;
  }

  reset(): void {
    this.length = 0;
  }

  bytes(): Uint8Array {
    return this.data.subarray(0, this.length);
  }
}

/** Read a value without executing caller code. Undefined is outside the wire schema. */
function ownData(value: object, name: string | number): unknown {
  const property = Object.getOwnPropertyDescriptor(value, name);
  return property?.enumerable === true && Object.hasOwn(property, 'value')
    ? (property.value as unknown)
    : undefined;
}

function isDataRecord(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || types.isProxy(value) || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isUintWithin(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum;
}

function packPosition(out: PrintBuffer, value: unknown): boolean {
  if (!isDataRecord(value) || Object.keys(value).length !== 6) return false;
  const offset = ownData(value, 'Offset');
  const line = ownData(value, 'Line');
  const col = ownData(value, 'Col');
  const valid = ownData(value, 'IsValid');
  const recovered = ownData(value, 'IsRecovered');
  const overflow = ownData(value, 'OffsetOverflow');
  if (
    !isUintWithin(offset, 0xffff_ffff - 11) ||
    !isUintWithin(line, 0x3_ffff) ||
    !isUintWithin(col, 0x3fff) ||
    typeof valid !== 'boolean' ||
    typeof recovered !== 'boolean' ||
    typeof overflow !== 'boolean'
  )
    return false;
  if (recovered) {
    if (!overflow || valid || offset !== 0 || line !== 0 || col !== 0) return false;
  } else if (overflow || valid !== (line !== 0 || col !== 0)) {
    return false;
  }
  out.uint32(offset);
  out.uint32(line);
  out.uint32(col);
  out.byte(Number(valid) | (Number(recovered) << 1) | (Number(overflow) << 2));
  return true;
}

type Frame =
  | {
      readonly value: object;
      readonly fields: readonly (readonly [string, SyntaxFieldSchema])[];
      index: number;
    }
  | {
      readonly items: readonly unknown[];
      readonly length: number;
      readonly element: SyntaxFieldSchema;
      index: number;
    };

/** Validate and write own data properties in schema order. Indirections use a presence byte,
 * interfaces use a type tag (high bit denotes typed nil), and slice counts use
 * zero for nil and length + 1 otherwise. A leading NUL selects this format.
 */
function packPrint(node: Node, out: PrintBuffer): Uint8Array | undefined {
  const active = new Set<object>();
  const stack: Frame[] = [];
  out.byte(0);

  function record(value: unknown, expected: string, tagged: boolean): boolean {
    if (!isDataRecord(value) || active.has(value)) return false;
    const type = ownData(value, 'Type');
    const implementers = tagged ? SYNTAX_INTERFACES[expected] : undefined;
    if (implementers && type === 'TypedNil') {
      const kind = ownData(value, 'Kind');
      if (
        typeof kind !== 'string' ||
        !implementers.includes(kind) ||
        Object.keys(value).length !== 2
      )
        return false;
      const info = records.get(kind);
      if (!info) return false;
      out.byte(0x80 | info.tag);
      return true;
    }
    if (
      typeof type !== 'string' ||
      !(implementers ? implementers.includes(type) : type === expected)
    ) {
      return false;
    }
    const info = records.get(type);
    if (!info) return false;
    const hasHeredocFlags = type === 'Redirect' && Object.hasOwn(value, HEREDOC_FLAGS);
    const flags = hasHeredocFlags ? ownData(value, HEREDOC_FLAGS) : 0;
    if (flags !== 0 && !isHeredocFlags(flags)) return false;
    if (hasHeredocFlags && flags === 0) return false;
    if (Object.keys(value).length !== info.fields.length + 1 + Number(hasHeredocFlags))
      return false;
    if (tagged) out.byte(info.tag);
    if (type === 'Redirect') out.byte(flags);
    active.add(value);
    stack.push({ value, fields: info.fields, index: 0 });
    return true;
  }

  function scalar(value: unknown, field: SyntaxFieldSchema, nullable: boolean): boolean {
    if (value === null) {
      if (!nullable) return false;
      out.byte(0);
      return true;
    }
    switch (field.kind) {
      case 'struct':
        if (nullable) out.byte(1);
        return field.type !== null && record(value, field.type, false);
      case 'interface':
        return field.type !== null && record(value, field.type, true);
      case 'position':
        return packPosition(out, value);
      case 'operator':
        if (!isUintWithin(value, operatorMaximum(field.type))) return false;
        out.uint32(value);
        return true;
      case 'boolean':
        if (typeof value !== 'boolean') return false;
        out.byte(Number(value));
        return true;
      case 'string':
        return (typeof value === 'string' || isPlainBytes(value)) && out.string(value);
    }
  }

  if (!record(node, 'Node', true)) return undefined;
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if ('items' in frame) {
      if (frame.index === frame.length) {
        stack.pop();
      } else {
        const index = frame.index++;
        if (!scalar(ownData(frame.items, index), frame.element, frame.element.elementNullable)) {
          return undefined;
        }
      }
    } else if (frame.index === frame.fields.length) {
      stack.pop();
      active.delete(frame.value);
    } else {
      const [name, field] = frame.fields[frame.index++];
      const value = ownData(frame.value, name);
      if (field.slice) {
        if (value === null) {
          if (!field.nullable) return undefined;
          out.uint32(0);
        } else {
          if (types.isProxy(value) || !Array.isArray(value)) return undefined;
          const prototype: unknown = Object.getPrototypeOf(value);
          if (prototype !== Array.prototype && prototype !== null) return undefined;
          const items: readonly unknown[] = value;
          const length = items.length;
          if (length >= 0xffff_ffff) return undefined;
          out.uint32(length + 1);
          stack.push({ items, length, element: field, index: 0 });
        }
      } else if (!scalar(value, field, field.nullable)) {
        return undefined;
      }
    }
  }
  return out.bytes();
}

// Keep one idle buffer for the normal request sizes. Larger requests release
// their backing store when the synchronous call completes.
const maximumRetainedBytes = 8 * 1024 ** 2;
let idleBuffer: PrintBuffer | undefined;

/**
 * Lends a validated request to a synchronous call. Nested calls get their own
 * buffer. Packing never evaluates caller code, so the record codec can retain
 * the original validation order and diagnostics whenever packing stops.
 * @internal
 */
export function withPrintPayload(node: Node, use: (payload: Uint8Array) => string): string {
  const buffer = idleBuffer ?? new PrintBuffer();
  idleBuffer = undefined;
  try {
    const packed = packPrint(node, buffer);
    if (packed !== undefined) return use(packed);
    if (!isSyntaxNode(node)) {
      throw new InputError('Expected a complete, acyclic upstream Node record');
    }
    return use(encoder.encode(encodeWire(node, copyPrintBytes)));
  } finally {
    if (buffer.capacity <= maximumRetainedBytes) {
      buffer.reset();
      idleBuffer = buffer;
    }
  }
}
