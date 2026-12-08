import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeChart,type Chart,type Trail } from '../src/format/trails.js';
import { assemble,corridor } from '../src/desk/review.js';
import { profile } from '../examples/fixtures.js';

function independent(chart:Chart,from:string,to:string) {
  const best=new Map(chart.vertices.map(node=>[node.id,node.id===from?0:Infinity]));
  const links=chart.trails.flatMap(trail=>trail.oneway ? [trail] : [trail,{...trail,from:trail.to,to:trail.from}]);
  for (let i=1;i<chart.vertices.length;i+=1) {
    for (const item of links) {
      const cost=item.distance*10+Math.ceil(item.distance*item.incline/100);
      const potential=best.get(item.from)!+cost;
      if (potential<best.get(item.to)!) {
        best.set(item.to,potential);
      }
    }
  }
  return Number.isFinite(best.get(to))?best.get(to):null;
}

test('cost, traversal direction and reachability agree with an independent graph calculation',()=>{
  let seed=524287;
  function choose(bound:number) {
    seed=(Math.imul(seed,1103515245)+12345)>>>0;
    return (seed>>>12)%bound;
  }
  for (let fixture=0;fixture<20;fixture+=1) {
    const vertices:Chart['vertices']=Array.from({length:6},(_,i)=>({
      id:`pt-${i}`,label:`路口 ${i}`,kind:i===0?'gate':'junction',x:i*5,y:i%3,
    }));
    const trails:Trail[]=[];
    for (let x=0;x<vertices.length;x+=1) {
      for (let y=x+1;y<vertices.length;y+=1) {
        if (choose(3)===0 && trails.length) continue;
        const reverse=choose(2)===0;
        trails.push({id:`edge-${x}-${y}`,from:vertices[reverse?y:x].id,to:vertices[reverse?x:y].id,
          distance:5+choose(40),width:200,incline:choose(35),surface:'paved',setting:'dry',oneway:choose(2)===0});
      }
    }
    const chart={edition:'test-map',vertices,trails};
    const view=assemble(encodeChart(chart),[],profile,0);
    for (const start of vertices) {
      for (const destination of vertices) {
        const result=corridor(view,start.id,destination.id);
        assert.equal(result.primary?.cost??null,independent(chart,start.id,destination.id));
        if (result.primary) {
          assert.equal(result.primary.steps.reduce((sum,e)=>sum+e.distance,0),result.primary.distance);
          assert.equal(result.primary.steps.reduce((sum,e)=>sum+e.cost,0),result.primary.cost);
          assert.equal(result.unexplored.includes(destination.id),false);
        } else {
          assert.equal(result.unexplored.includes(destination.id),true);
        }
      }
    }
  }
});

test('equal cost chooses a stable trail order and keeps a second distinct corridor',()=>{
  const vertices:Chart['vertices']=['a','b','c','d'].map((id,index)=>({
    id,label:`点位 ${id}`,kind:index===0?'gate':'junction',x:index,y:index,
  }));
  const links=[['z','a','b'],['y','b','d'],['r','a','c'],['q','c','d']];
  const trails:Trail[]=links.map(([id,from,to])=>({
    id,from,to,distance:10,width:200,incline:0,surface:'paved',setting:'dry',oneway:false,
  }));
  const view=assemble(encodeChart({edition:'tie',vertices,trails}),[],profile,0);
  const result=corridor(view,'a','d',2);
  assert.deepEqual(result.primary?.steps.map(step=>step.trail),['r','q']);
  assert.deepEqual(result.alternatives.map(route=>route.steps.map(s=>s.trail)),[['r','q'],['z','y']]);
  assert.deepEqual(corridor(view,'a','a').primary,{from:'a',to:'a',distance:0,cost:0,steps:[]});
});
