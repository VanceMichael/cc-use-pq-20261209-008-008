import { createHash, timingSafeEqual } from 'node:crypto';

export type ErrorKind = 'format' | 'capacity' | 'contract' | 'conflict' | 'unknown';

export class MapFault extends Error {
  constructor(readonly kind: ErrorKind, message: string, readonly offset?: number) {
    super(message);
    this.name = 'MapFault';
  }
}

export function integer(value: unknown, title: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new MapFault('contract', `${title} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

export function identifier(value: unknown, title: string): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(value)) {
    throw new MapFault('contract', `${title} is not a valid lower-case identifier`);
  }
  return value;
}

export function caption(value: unknown, title: string, max: number): string {
  if (typeof value !== 'string' || !value.length || value.trim() !== value ||
      Buffer.byteLength(value) > max || /[\p{Cc}\p{Cs}]/u.test(value)) {
    throw new MapFault('contract', `${title} is empty, too long or contains invalid characters`);
  }
  return value;
}

export function hash(bytes: Buffer | string): Buffer {
  return createHash('sha256').update(bytes).digest();
}

const decoder = new TextDecoder('utf8', { fatal:true, ignoreBOM:true });

export function strictUtf8(bytes: Buffer, title: string, start?: number): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new MapFault('format', `malformed UTF-8 in ${title}`, start);
  }
}

export class Reader {
  private position = 0;

  constructor(private readonly bytes: Buffer, readonly base = 0) {}

  get remaining(): number {
    return this.bytes.length - this.position;
  }

  get offset(): number {
    return this.position + this.base;
  }

  slice(size: number): Buffer {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.remaining) {
      throw new MapFault('format','unexpected end of field',this.offset);
    }
    const from = this.position;
    this.position += size;
    return this.bytes.subarray(from,this.position);
  }

  u8(): number {
    return this.slice(1).readUInt8();
  }

  u16(): number {
    return this.slice(2).readUInt16BE();
  }

  u32(): number {
    return this.slice(4).readUInt32BE();
  }

  i32(): number {
    return this.slice(4).readInt32BE();
  }

  id(title: string): string {
    const start = this.offset;
    const size = integer(this.u8(),title+' size',1,24);
    return identifier(strictUtf8(this.slice(size),title,start),title);
  }

  title(title: string, max: number): string {
    const start = this.offset;
    const size = integer(this.u8(),title+' size',1,max);
    return caption(strictUtf8(this.slice(size),title,start),title,max);
  }

  section(length: number): Reader {
    const start = this.offset;
    return new Reader(this.slice(length),start);
  }

  end(): void {
    if (this.remaining) {
      throw new MapFault('format','extra bytes inside section',this.offset);
    }
  }
}

export class Writer {
  private readonly parts: Buffer[] = [];

  u8(value: number): void {
    this.parts.push(Buffer.of(integer(value,'u8',0,255)));
  }

  u16(value: number): void {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(integer(value,'u16',0,65535));
    this.parts.push(bytes);
  }

  u32(value: number): void {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(integer(value,'u32',0,0xffffffff));
    this.parts.push(bytes);
  }

  i32(value: number): void {
    const bytes = Buffer.alloc(4);
    bytes.writeInt32BE(integer(value,'coordinate',-2_147_483_648,2_147_483_647));
    this.parts.push(bytes);
  }

  id(value: string, title: string): void {
    const bytes = Buffer.from(identifier(value,title),'utf8');
    this.u8(bytes.length);
    this.put(bytes);
  }

  title(value: string, title: string, max: number): void {
    const bytes = Buffer.from(caption(value,title,max),'utf8');
    this.u8(bytes.length);
    this.put(bytes);
  }

  put(bytes: Buffer): void {
    this.parts.push(bytes);
  }

  bytes(): Buffer {
    return Buffer.concat(this.parts);
  }
}

export const MAX_FILE = 768 * 1024;

export function writeEnvelope(magic: string, body: Buffer): Buffer {
  if (body.length + 42 > MAX_FILE) {
    throw new MapFault('capacity','encoded file exceeds byte budget');
  }
  const writer = new Writer();
  writer.put(Buffer.from(magic,'ascii'));
  writer.u8(1);
  writer.u8(0);
  writer.u32(body.length);
  writer.put(body);
  const text = writer.bytes();
  return Buffer.concat([text,hash(text)]);
}

export function readEnvelope(bytes: Buffer, magic: string) {
  if (bytes.length > MAX_FILE) {
    throw new MapFault('capacity','input exceeds byte budget');
  }
  const framed = new Reader(bytes);
  if (!framed.slice(4).equals(Buffer.from(magic,'ascii'))) {
    throw new MapFault('format','unexpected file identifier',0);
  }
  if (framed.u8() !== 1 || framed.u8() !== 0) {
    throw new MapFault('format','unsupported version or flags',4);
  }
  const length = framed.u32();
  if (length + 32 !== framed.remaining) {
    throw new MapFault('format','declared length differs from input',6);
  }
  const body = framed.section(length);
  const fingerprint = hash(bytes.subarray(0,-32));
  if (!timingSafeEqual(framed.slice(32),fingerprint)) {
    throw new MapFault('format','file checksum differs',framed.offset-32);
  }
  framed.end();
  return { body, fingerprint:fingerprint.toString('hex') };
}
