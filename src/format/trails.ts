import { identifier, integer, caption, MapFault, Reader, Writer, readEnvelope, writeEnvelope } from './binary.js';

export const MAX_NODES = 1500;
export const MAX_EDGES = 4500;
export const MAX_TIME = 1_000_000;
export const waters = ['dry','bridge','shore'] as const;
export const covers = ['paved','gravel','boardwalk'] as const;
export const classes = ['junction','gate','rest'] as const;
export type Surface = typeof covers[number];

export interface Vertex {
  id: string;
  label: string;
  x: number;
  y: number;
  kind: typeof classes[number];
}

export interface Trail {
  id: string;
  from: string;
  to: string;
  distance: number;
  width: number;
  incline: number;
  surface: Surface;
  setting: typeof waters[number];
  oneway: boolean;
}

export interface Chart {
  edition: string;
  vertices: Vertex[];
  trails: Trail[];
}

export type FrozenChart = Chart & { fingerprint:string };

function option<T extends string>(values: readonly T[],value: unknown,title: string): T {
  if (!values.includes(value as T)) {
    throw new MapFault('contract', `unsupported ${title}`);
  }
  return value as T;
}

function record(value: unknown, title: string): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MapFault('contract', `${title} must be an object`);
  }
  return value as Record<string,unknown>;
}

function list(value: unknown, title: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value)) {
    throw new MapFault('contract',`${title} must be a list`);
  }
  integer(value.length,title+' count',min,max);
  return value;
}

function vertex(value: unknown): Vertex {
  const v = record(value,'vertex');
  return { id:identifier(v.id,'vertex identity'),label:caption(v.label,'vertex caption',90),
    x:integer(v.x,'x',-1_000_000,1_000_000),y:integer(v.y,'y',-1_000_000,1_000_000),
    kind:option(classes,v.kind,'vertex kind') };
}

function trail(value: unknown): Trail {
  const e = record(value,'trail');
  if (typeof e.oneway !== 'boolean') {
    throw new MapFault('contract','oneway must be boolean');
  }
  return { id:identifier(e.id,'trail identity'),from:identifier(e.from,'start vertex'),
    to:identifier(e.to,'end vertex'),distance:integer(e.distance,'distance',1,25_000),
    width:integer(e.width,'width',30,1500),incline:integer(e.incline,'slope',0,500),
    surface:option(covers,e.surface,'surface'),setting:option(waters,e.setting,'setting'),oneway:e.oneway };
}

export function parseChart(value: unknown): Chart {
  const fields = record(value,'chart');
  const edition = identifier(fields.edition,'chart edition');
  const vertices = list(fields.vertices,'vertices',2,MAX_NODES).map(vertex);
  const trails = list(fields.trails,'trails',1,MAX_EDGES).map(trail);
  const known = new Set(vertices.map(v=>v.id));
  if (known.size !== vertices.length) {
    throw new MapFault('conflict','duplicate vertex identity');
  }
  if (new Set(trails.map(e=>e.id)).size !== trails.length) {
    throw new MapFault('conflict','duplicate trail identity');
  }
  for (const row of trails) {
    if (row.from === row.to || !known.has(row.from) || !known.has(row.to)) {
      throw new MapFault('contract',`trail ${row.id} has invalid endpoints`);
    }
  }
  vertices.sort((a,b)=>a.id.localeCompare(b.id));
  trails.sort((a,b)=>a.id.localeCompare(b.id));
  return { edition,vertices,trails };
}

function putVertex(row: Vertex): Buffer {
  const w = new Writer();
  w.id(row.id,'vertex');
  w.title(row.label,'caption',90);
  w.i32(row.x);
  w.i32(row.y);
  w.u8(classes.indexOf(row.kind));
  return w.bytes();
}

function putTrail(row: Trail): Buffer {
  const w = new Writer();
  w.id(row.id,'trail');
  w.id(row.from,'start');
  w.id(row.to,'end');
  w.u16(row.distance);
  w.u16(row.width);
  w.u16(row.incline);
  w.u8(covers.indexOf(row.surface));
  w.u8(waters.indexOf(row.setting));
  w.u8(Number(row.oneway));
  return w.bytes();
}

function putFrame(output: Writer, data: Buffer): void {
  output.u16(data.length);
  output.put(data);
}

export function encodeChart(input: unknown): Buffer {
  const data = parseChart(input);
  const output = new Writer();
  output.id(data.edition,'chart edition');
  output.u16(data.vertices.length);
  output.u16(data.trails.length);
  for (const row of data.vertices) {
    putFrame(output,putVertex(row));
  }
  for (const row of data.trails) {
    putFrame(output,putTrail(row));
  }
  return writeEnvelope('LKCH',output.bytes());
}

function vertexFrame(r: Reader): Vertex {
  const fields = { id:r.id('vertex'),label:r.title('caption',90),x:r.i32(),y:r.i32(),kind:classes[r.u8()] };
  r.end();
  return vertex(fields);
}

function trailFrame(r: Reader): Trail {
  const fields = { id:r.id('trail'),from:r.id('start'),to:r.id('end'),distance:r.u16(),
    width:r.u16(),incline:r.u16(),surface:covers[r.u8()],setting:waters[r.u8()],
    oneway:Boolean(integer(r.u8(),'oneway',0,1)) };
  r.end();
  return trail(fields);
}

export function decodeChart(bytes: Buffer): FrozenChart {
  const { body,fingerprint } = readEnvelope(bytes,'LKCH');
  const edition = body.id('chart edition');
  const vertexCount = integer(body.u16(),'vertex count',2,MAX_NODES);
  const trailCount = integer(body.u16(),'trail count',1,MAX_EDGES);
  const vertices: Vertex[] = [];
  const trails: Trail[] = [];
  for (let index=0; index<vertexCount; index+=1) {
    vertices.push(vertexFrame(body.section(integer(body.u16(),'vertex frame size',12,126))));
  }
  for (let index=0; index<trailCount; index+=1) {
    trails.push(trailFrame(body.section(integer(body.u16(),'trail frame size',15,86))));
  }
  body.end();
  return { ...parseChart({edition,vertices,trails}),fingerprint };
}
