import { identifier, integer, MapFault } from '../format/binary.js';
import { covers, MAX_TIME, type FrozenChart, type Surface, type Trail } from '../format/trails.js';
import type { FrozenWorks, Order } from '../format/works.js';

export interface Profile {
  name:string;
  minWidth:number;
  maxIncline:number;
  surfaces:Surface[];
  bridge:boolean;
}

export interface Exclusion {
  type:'closed'|'width'|'slope'|'surface'|'bridge';
  detail:string;
  orders:string[];
}

export interface State {
  trail:Trail;
  width:number;
  closed:boolean;
  orders:Order[];
}

function row(value:unknown):Record<string,unknown> {
  if (!value || typeof value!=='object' || Array.isArray(value)) {
    throw new MapFault('contract','profile must be an object');
  }
  return value as Record<string,unknown>;
}

export function parseProfile(input:unknown):Profile {
  const p=row(input);
  if (!Array.isArray(p.surfaces) || typeof p.bridge!=='boolean' ||
      p.surfaces.some(value=>!covers.includes(value))) {
    throw new MapFault('contract','profile requires known surfaces and a bridge permission');
  }
  const surfaces = [...new Set(p.surfaces as Surface[])].sort();
  integer(surfaces.length,'allowed surfaces',1,covers.length);
  return { name:identifier(p.name,'profile name'),minWidth:integer(p.minWidth,'minimum width',30,1500),
    maxIncline:integer(p.maxIncline,'maximum incline',0,500),surfaces,bridge:p.bridge };
}

export function restrictions(chart:FrozenChart, documents:FrozenWorks[], when:number):Map<string,State> {
  integer(when,'observation minute',0,MAX_TIME-1);
  integer(documents.length,'works documents',0,32);
  const result=new Map(chart.trails.map(trail=>[trail.id,{trail,width:trail.width,closed:false,orders:[]} as State]));
  const names=new Map<string,string>();
  const orderIds=new Map<string,string>();
  for (const doc of documents) {
    if (doc.edition!==chart.edition) {
      throw new MapFault('conflict',`work file ${doc.name} belongs to another chart`);
    }
    const old=names.get(doc.name);
    if (old) {
      if (old!==doc.fingerprint) {
        throw new MapFault('conflict',`work file ${doc.name} has two different versions`);
      }
      continue;
    }
    names.set(doc.name,doc.fingerprint);
    for (const order of doc.orders) {
      const state=result.get(order.trail);
      if (!state) {
        throw new MapFault('unknown',`work order ${order.id} references unknown trail ${order.trail}`);
      }
      if (order.action==='narrow' && order.width>state.trail.width) {
        throw new MapFault('contract',`work order ${order.id} widens a path instead of constraining it`);
      }
      const orderSource=JSON.stringify(order);
      const preceding=orderIds.get(order.id);
      if (preceding) {
        if (preceding!==orderSource) {
          throw new MapFault('conflict',`two descriptions of work order ${order.id}`);
        }
        continue;
      }
      orderIds.set(order.id,orderSource);
      if (order.start<=when && when<order.until) {
        state.orders.push(order);
        state.width=Math.min(state.width,order.width);
        state.closed ||= order.action==='close';
      }
    }
  }
  for (const state of result.values()) {
    state.orders.sort((a,b)=>a.id.localeCompare(b.id));
  }
  return result;
}

export function assess(state:State,profile:Profile):Exclusion[] {
  const {trail}=state;
  const exclusions:Exclusion[]=[];
  if (state.closed) {
    exclusions.push({type:'closed',detail:'work order closes this trail',
      orders:state.orders.filter(o=>o.action==='close').map(o=>o.id)});
  } else if (state.width<profile.minWidth) {
    exclusions.push({type:'width',detail:`usable width ${state.width} is below ${profile.minWidth}`,
      orders:state.orders.filter(o=>o.width===state.width).map(o=>o.id)});
  }
  if (trail.incline>profile.maxIncline) {
    exclusions.push({type:'slope',detail:`incline ${trail.incline} exceeds ${profile.maxIncline}`,orders:[]});
  }
  if (!profile.surfaces.includes(trail.surface)) {
    exclusions.push({type:'surface',detail:`profile excludes ${trail.surface}`,orders:[]});
  }
  if (!profile.bridge && trail.setting==='bridge') {
    exclusions.push({type:'bridge',detail:'profile excludes bridge trails',orders:[]});
  }
  return exclusions;
}
