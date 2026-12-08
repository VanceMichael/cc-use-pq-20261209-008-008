import { identifier, integer, MapFault } from '../format/binary.js';
import type { Review } from '../desk/review.js';
import { shortest } from './routes.js';

function profiles(views:Review[]) {
  integer(views.length,'profile count',1,12);
  const reference=views[0];
  const names=new Set<string>();
  for (const view of views) {
    if (view.minute!==reference.minute || view.net.chart.fingerprint!==reference.net.chart.fingerprint ||
        view.workSources.join()!==reference.workSources.join()) {
      throw new MapFault('conflict','profile comparison needs one evidence set and observation minute');
    }
    if (names.has(view.net.profile.name)) {
      throw new MapFault('conflict','profiles must have distinct names');
    }
    names.add(view.net.profile.name);
  }
  return names;
}

export function compareProfiles(views:Review[],fromValue:string,toValue:string) {
  const names=profiles(views);
  const from=identifier(fromValue,'start vertex');
  const to=identifier(toValue,'end vertex');
  const routes=views.map(view=>({ name:view.net.profile.name, source:view.stamp,route:shortest(view.net,from,to) }));
  const missing=routes.filter(row=>!row.route).map(row=>row.name);
  const steps=new Map<string,Set<string>>();
  for (const choice of routes) {
    for (const step of choice.route?.steps??[]) {
      const used=steps.get(step.trail)??new Set();
      used.add(choice.name);
      steps.set(step.trail,used);
    }
  }
  const refs=[];
  for (const [trail,used] of steps) {
    const excluded=views.flatMap(view=>{
      const checked=view.net.considered.get(trail)!;
      return checked.reason.length ? [{profile:view.net.profile.name,reason:checked.reason}] : [];
    });
    refs.push({trail,used:[...used].sort(),excluded});
  }
  refs.sort((a,b)=>a.trail.localeCompare(b.trail));
  return {from,to,profiles:[...names],routes,missing,references:refs};
}

export function graphHealth(view:Review) {
  const vertices=view.net.chart.vertices;
  const incoming=new Map(vertices.map(v=>[v.id,0]));
  for (const links of view.net.adjacency.values()) {
    for (const link of links) {
      incoming.set(link.to,incoming.get(link.to)!+1);
    }
  }
  return vertices.map(v=>{
    const entering=incoming.get(v.id)!;
    const leaving=view.net.adjacency.get(v.id)!.length;
    const state=entering&&leaving ? 'through' : entering ? 'arrival-only' : leaving ? 'departure-only' : 'isolated';
    return {id:v.id,kind:v.kind,entering,leaving,state};
  });
}
