import { encodeChart, type Chart, type Trail } from '../src/format/trails.js';
import { encodeWorks, type Works } from '../src/format/works.js';
import type { Profile } from '../src/network/plan.js';

/**
 * 湖边图幅拼接的合成资料。
 *
 * 界线是 x=10 的竖线，岔口 `fork` 恰好压在界线上，由两张图幅以同一登记 id
 * 各自携带；同一条单向界桥 `cross-seam` 的边界片段在两张图幅中完全一致。
 * `touch-w` / `touch-e` 坐标相同但登记 id 不同，是“看似接触”的几何陷阱。
 */

function edge(id:string,from:string,to:string,distance:number,extra:Partial<Trail>={}):Trail {
  return { id, from, to, distance, width:225, incline:20, surface:'paved', setting:'dry',
    oneway:false, ...extra };
}

const westVertices:Chart['vertices']=[
  { id:'west', label:'西入口', x:0, y:0, kind:'gate' },
  { id:'fork', label:'湖岔口', x:10, y:0, kind:'junction' },
  { id:'quay', label:'西岸码头', x:3, y:10, kind:'rest' },
  { id:'east', label:'东入口', x:30, y:0, kind:'gate' },
  { id:'touch-w', label:'西界桩', x:10, y:18, kind:'junction' },
];

const westTrails:Trail[]=[
  edge('ramp','west','fork',100,{width:225,incline:20}),
  edge('pier','west','quay',70,{width:180,incline:8,surface:'boardwalk',setting:'shore'}),
  edge('quay-walk','quay','fork',90,{width:200,incline:12,surface:'gravel',setting:'shore'}),
  // Same registered boundary fragment as in the east sheet, one-way fork -> east.
  edge('cross-seam','fork','east',120,{width:225,incline:5,oneway:true}),
  edge('ghost-walk-w','quay','touch-w',110,{width:180,incline:14}),
];

const eastVertices:Chart['vertices']=[
  { id:'fork', label:'湖岔口', x:10, y:0, kind:'junction' },
  { id:'east', label:'东入口', x:30, y:0, kind:'gate' },
  { id:'grove', label:'林边', x:16, y:12, kind:'junction' },
  { id:'bench', label:'东亭', x:30, y:16, kind:'rest' },
  { id:'jetty', label:'界湖码头', x:18, y:18, kind:'rest' },
  { id:'touch-e', label:'东界桩', x:10, y:18, kind:'junction' },
];

function eastTrails(crossTo:'east'|'bench'='east'):Trail[] {
  return [
    edge('cross-seam','fork',crossTo,120,{width:225,incline:5,oneway:true}),
    edge('shore','fork','grove',120,{width:200,incline:15,surface:'gravel',setting:'shore'}),
    edge('bend','grove','bench',110,{width:225,incline:28}),
    edge('board','bench','east',80,{width:225,incline:10}),
    edge('ghost-walk-e','touch-e','jetty',60,{width:180,incline:4,surface:'boardwalk',setting:'shore'}),
  ];
}

export const tileWest:Chart={ edition:'bay-v1', vertices:westVertices, trails:westTrails };

export const tileEast:Chart={ edition:'bay-v1', vertices:eastVertices, trails:eastTrails() };

/** One sheet whose copy of the shared fragment points at the wrong next point. */
export const tileEastWrongPoint:Chart={
  edition:'bay-v1', vertices:eastVertices, trails:eastTrails('bench'),
};

/** Same appearance/topology as the east sheet but from a new edition with a relabelled fork. */
export const tileEastV2:Chart={
  edition:'bay-v2',
  vertices:eastVertices.map(vertex=>vertex.id==='fork'
    ? { ...vertex, label:'湖岔口·二版' } : vertex),
  trails:eastTrails(),
};

export const atlasProfile:Profile={
  name:'atlas-visitor', minWidth:150, maxIncline:45,
  surfaces:['paved','gravel','boardwalk'], bridge:true,
};

export const atlasWorks:Works={
  edition:'bay-v1', name:'atlas-repair',
  orders:[
    { id:'seam-close', trail:'cross-seam', start:13, until:17, action:'close', width:0,
      note:'界桥临时封闭' },
    { id:'ramp-narrow', trail:'ramp', start:12, until:16, action:'narrow', width:120,
      note:'坡道占用半幅净宽' },
  ],
};

export const westTileFile=():Buffer=>encodeChart(tileWest);
export const eastTileFile=():Buffer=>encodeChart(tileEast);
export const eastWrongTileFile=():Buffer=>encodeChart(tileEastWrongPoint);
export const eastV2TileFile=():Buffer=>encodeChart(tileEastV2);
export const atlasWorkFile=():Buffer=>encodeWorks(atlasWorks);
/** Works carrying only orders whose trails are registered inside the east sheet. */
export const eastScopedWorkFile=():Buffer=>encodeWorks({
  ...atlasWorks,
  orders: atlasWorks.orders.filter(order => order.trail === 'cross-seam'),
});

/** A truncated tile whose envelope length/checksum can no longer validate. */
export const corruptWestTileFile=():Buffer=>westTileFile().subarray(0,westTileFile().length-12);

/** A byte-flipped tile with a still-valid outer framing but broken checksum. */
export function flippedEastTileFile(flipOffset=40):Buffer {
  const bytes=Buffer.from(eastTileFile());
  bytes[flipOffset]! ^= 0x01;
  return bytes;
}
