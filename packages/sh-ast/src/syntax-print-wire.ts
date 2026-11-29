/** Packed print requests share the generated schema's lexicographic type and field order. */
import { types } from 'node:util';
import { SYNTAX_SCHEMA, type SyntaxFieldSchema } from '../generated/syntax-schema.js';
import type { GoString, Node, SyntaxPos } from '../generated/syntax-types.js';
import { encodeWire } from './syntax-wire.js';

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
      if (types.isProxy(value)) return false;
      const length = value.length;
      this.uint32(length);
      // A detached or out-of-bounds view has length zero but set still rejects it.
      if (length === 0) return true;
      this.reserve(length);
      this.data.set(value, this.length);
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

/** The compact format assumes the data properties validated by isSyntaxNode
 * are also the own enumerable values that the JSON encoder would visit.
 */
function dataProperty(value: object, name: string | number): boolean {
  const property = Object.getOwnPropertyDescriptor(value, name);
  return property?.enumerable === true && 'value' in property;
}

function writePosition(out: PrintBuffer, pos: SyntaxPos): boolean {
  if (
    types.isProxy(pos) ||
    !dataProperty(pos, 'Offset') ||
    !dataProperty(pos, 'Line') ||
    !dataProperty(pos, 'Col') ||
    !dataProperty(pos, 'IsValid') ||
    !dataProperty(pos, 'IsRecovered') ||
    !dataProperty(pos, 'OffsetOverflow') ||
    (pos.OffsetOverflow && !pos.IsRecovered)
  ) {
    return false;
  }
  out.uint32(pos.Offset);
  out.uint32(pos.Line);
  out.uint32(pos.Col);
  out.byte(
    Number(pos.IsValid) | (Number(pos.IsRecovered) << 1) | (Number(pos.OffsetOverflow) << 2),
  );
  return true;
}

type Frame =
  | {
      readonly value: Record<string, unknown>;
      readonly fields: readonly (readonly [string, SyntaxFieldSchema])[];
      index: number;
    }
  | { readonly items: readonly unknown[]; readonly element: SyntaxFieldSchema; index: number };

/** Write a validated tree in schema order. Indirections use a presence byte,
 * interfaces use a type tag (high bit denotes typed nil), and slice counts use
 * zero for nil and length + 1 otherwise. A leading NUL selects this format.
 */
function packPrint(node: Node, out: PrintBuffer): Uint8Array | undefined {
  const stack: Frame[] = [];
  out.byte(0);

  function record(value: Record<string, unknown>, tagged: boolean): boolean {
    if (types.isProxy(value) || !dataProperty(value, 'Type')) return false;
    if (value.Type === 'TypedNil') {
      if (!dataProperty(value, 'Kind')) return false;
      const info = records.get(value.Kind as string);
      if (!info) return false;
      out.byte(0x80 | info.tag);
      return true;
    }
    const info = records.get(value.Type as string);
    if (!info) return false;
    if (tagged) out.byte(info.tag);
    stack.push({ value, fields: info.fields, index: 0 });
    return true;
  }

  function scalar(value: unknown, field: SyntaxFieldSchema, nullable: boolean): boolean {
    if (value === null) {
      out.byte(0);
      return true;
    }
    switch (field.kind) {
      case 'struct':
        if (nullable) out.byte(1);
        return record(value as Record<string, unknown>, false);
      case 'interface':
        return record(value as Record<string, unknown>, true);
      case 'position':
        return writePosition(out, value as SyntaxPos);
      case 'operator':
        out.uint32(value as number);
        return true;
      case 'boolean':
        out.byte(Number(value));
        return true;
      case 'string':
        return out.string(value as GoString);
    }
  }

  if (!record(node as unknown as Record<string, unknown>, true)) return undefined;
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if ('items' in frame) {
      if (frame.index === frame.items.length) {
        stack.pop();
      } else {
        const index = frame.index++;
        if (
          !dataProperty(frame.items, index) ||
          !scalar(frame.items[index], frame.element, frame.element.elementNullable)
        ) {
          return undefined;
        }
      }
    } else if (frame.index === frame.fields.length) {
      stack.pop();
    } else {
      const [name, field] = frame.fields[frame.index++];
      if (!dataProperty(frame.value, name)) return undefined;
      const value = frame.value[name];
      if (field.slice) {
        if (value === null) {
          out.uint32(0);
        } else {
          const items = value as readonly unknown[];
          if (types.isProxy(items) || items.length >= 0xffff_ffff) return undefined;
          out.uint32(items.length + 1);
          stack.push({ items, element: field, index: 0 });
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
 * Encodes an already validated Node and lends its bytes to a synchronous call.
 * Nested calls get their own buffer while the outer request is in use. The
 * record codec retains diagnostics for nonstandard property shapes and
 * positions without an upstream equivalent.
 * @internal
 */
export function withPrintPayload(node: Node, use: (payload: Uint8Array) => string): string {
  const buffer = idleBuffer ?? new PrintBuffer();
  idleBuffer = undefined;
  try {
    return use(packPrint(node, buffer) ?? encoder.encode(encodeWire(node)));
  } finally {
    if (buffer.capacity <= maximumRetainedBytes) {
      buffer.reset();
      idleBuffer = buffer;
    }
  }
}
