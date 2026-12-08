import { encodeChart, type Chart, type Trail } from '../src/format/trails.js';
import { encodeWorks, type Works } from '../src/format/works.js';
import type { Profile } from '../src/network/plan.js';

function edge(id:string,from:string,to:string,distance:number,extra:Partial<Trail>={}):Trail {
  return {id,from,to,distance,width:225,incline:20,surface:'paved',setting:'dry',oneway:false,...extra};
}

export const chart:Chart={
  edition:'bay-v1',
  vertices:[
    {id:'west',label:'西入口',x:0,y:0,kind:'gate'},
    {id:'fork',label:'岔路',x:10,y:0,kind:'junction'},
    {id:'east',label:'东入口',x:30,y:0,kind:'gate'},
    {id:'bench',label:'休息台',x:30,y:20,kind:'rest'},
    {id:'grove',label:'林边',x:13,y:20,kind:'junction'},
    {id:'island',label:'岛亭',x:40,y:0,kind:'rest'},
    {id:'remote',label:'备用入口',x:70,y:0,kind:'gate'},
  ],
  trails:[
    edge('ramp','west','fork',100),
    edge('bridge','fork','east',100,{setting:'bridge',surface:'boardwalk'}),
    edge('shore','fork','grove',140,{setting:'shore',surface:'gravel'}),
    edge('bend','grove','bench',130,{incline:28}),
    edge('board','bench','east',80),
    edge('timed','east','island',90,{oneway:true,setting:'bridge'}),
  ],
};

export const profile:Profile={
  name:'visitor',minWidth:150,maxIncline:45,surfaces:['paved','gravel','boardwalk'],bridge:true,
};
export const firm:Profile={...profile,name:'firm',surfaces:['paved','boardwalk'],minWidth:185};
export const works:Works={
  edition:'bay-v1',name:'repair',
  orders:[
    {id:'bridge-fix',trail:'bridge',start:10,until:20,action:'close',width:0,note:'桥面临时养护'},
    {id:'bend-fence',trail:'bend',start:13,until:16,action:'narrow',width:130,note:'围栏占用净宽'},
  ],
};

export const chartFile=()=>encodeChart(chart);
export const workFile=()=>encodeWorks(works);
