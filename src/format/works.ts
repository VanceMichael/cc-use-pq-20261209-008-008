import { caption, identifier, integer, MapFault, readEnvelope, writeEnvelope, Writer } from './binary.js';
import { MAX_TIME } from './trails.js';

export const MAX_ORDERS = 2048;

export interface Order {
  id:string;
  trail:string;
  start:number;
  until:number;
  action:'close'|'narrow';
  width:number;
  note:string;
}

export interface Works {
  edition:string;
  name:string;
  orders:Order[];
}

export type FrozenWorks = Works & { fingerprint:string };

function item(value:unknown):Record<string,unknown> {
  if (!value || typeof value!=='object' || Array.isArray(value)) {
    throw new MapFault('contract','works entry must be an object');
  }
  return value as Record<string,unknown>;
}

function order(value:unknown):Order {
  const v=item(value);
  const start=integer(v.start,'work start',0,MAX_TIME-1);
  const until=integer(v.until,'work end',start+1,MAX_TIME);
  const action=v.action;
  if (action!=='close' && action!=='narrow') {
    throw new MapFault('contract','unknown work restriction');
  }
  const width=action==='close' ? integer(v.width,'closed width',0,0) : integer(v.width,'work width',30,1500);
  return {id:identifier(v.id,'order id'),trail:identifier(v.trail,'trail'),start,until,action,width,
    note:caption(v.note,'work note',150)};
}

export function parseWorks(input:unknown):Works {
  const fields=item(input);
  if (!Array.isArray(fields.orders)) {
    throw new MapFault('contract','orders must be a list');
  }
  integer(fields.orders.length,'number of orders',0,MAX_ORDERS);
  const orders=fields.orders.map(order);
  if (new Set(orders.map(row=>row.id)).size!==orders.length) {
    throw new MapFault('conflict','an order appears more than once');
  }
  orders.sort((a,b)=>a.id.localeCompare(b.id));
  return {edition:identifier(fields.edition,'chart edition'),name:identifier(fields.name,'works name'),orders};
}

export function encodeWorks(input:unknown):Buffer {
  const parsed=parseWorks(input);
  const w=new Writer();
  w.id(parsed.edition,'chart edition');
  w.id(parsed.name,'works name');
  w.u16(parsed.orders.length);
  for (const order of parsed.orders) {
    const row=new Writer();
    row.id(order.id,'order');
    row.id(order.trail,'trail');
    row.u32(order.start);
    row.u32(order.until);
    row.u8(Number(order.action==='narrow'));
    row.u16(order.width);
    row.title(order.note,'work note',150);
    const segment=row.bytes();
    w.u16(segment.length);
    w.put(segment);
  }
  return writeEnvelope('LKBW',w.bytes());
}

export function decodeWorks(bytes:Buffer):FrozenWorks {
  const {body,fingerprint}=readEnvelope(bytes,'LKBW');
  const edition=body.id('chart edition');
  const name=body.id('works name');
  const count=integer(body.u16(),'number of orders',0,MAX_ORDERS);
  const orders:Order[]=[];
  for (let index=0;index<count;index+=1) {
    const source=body.section(integer(body.u16(),'work section size',17,211));
    const id=source.id('order');
    const trail=source.id('trail');
    const start=source.u32();
    const until=source.u32();
    const raw=integer(source.u8(),'work kind',0,1);
    const width=source.u16();
    const note=source.title('work note',150);
    source.end();
    orders.push(order({id,trail,start,until,action:raw?'narrow':'close',width,note}));
  }
  body.end();
  return {...parseWorks({edition,name,orders}),fingerprint};
}
