import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const page = readFileSync(new URL('../public/iso.html', import.meta.url), 'utf8');
function between(start:string,end:string) {
  const i=page.indexOf(start), j=page.indexOf(end,i);
  assert.ok(i>=0 && j>i);
  return page.slice(i,j);
}
test('High, Ultra and Cinema keep resolution when rotating',()=>{
  const ratio=runInNewContext(between('function renderRatio','function setup3')+';renderRatio');
  for(const tier of [800,1080,1440]) {
    assert.equal(ratio(1920,1080,tier,true,1),ratio(1920,1080,tier,false,1));
    assert.ok(ratio(1920,1080,tier,true,1)>=1);
  }
  assert.equal(ratio(1920,1080,1080,true,1),1.25);
  assert.equal(ratio(2160,3840,1080,false,3),1);
});
test('full overview preserves isolated columns and negative heights',()=>{
  const sample=runInNewContext(between('function sample(','async function scan')+';sample',{pigment:(id:string)=>id==='air'?0:123});
  const tile=new Uint32Array(512*512*2);
  const data=new DataView(new ArrayBuffer(2048));
  data.setUint32(4,1);
  sample({sections:[{Y:-2,block_states:{palette:['air','stone'],data}}]},tile,31,31);
  const p=2*(496*512+496);
  assert.equal(tile[p],123);
  assert.equal(tile[p+1],32);
  assert.equal(tile[p+2],0);
});
test('29 sparse regions fit on phone and desktop at all four angles',()=>{
  const atlas=new Map<string,Uint32Array>();
  for(let i=-14;i<=14;i++){
    const t=new Uint32Array(512*512*2);
    t[0]=1;t[1]=383;t[t.length-2]=1;
    atlas.set([i,i%5].join(),t);
  }
  const box={atlas,source:atlas,ox:86,oz:-81,plane:140,anim:0,hint:'',cancelAnimationFrame(){},draw(){},$:()=>({offsetHeight:110})};
  const fit=runInNewContext(between('const rotXZ=', '\n')+'\n'+between('const bounds9=', 'const reliefCache=')+
    '(r,w,h)=>{rot=r;innerWidth=w;innerHeight=h;fitWorld();return [zoom,dx,dy]}',box);
  for(const [w,h] of [[390,844],[1920,1080]])for(let r=0;r<4;r++){
    const [zoom,dx,dy]=fit(r,w,h);
    assert.ok(zoom>0);
    for(const key of atlas.keys()){
      const [rx,rz]=key.split(',').map(Number);
      for(const [offset,level] of [[.5,383],[511.5,0]]){
        const a=rx*512+offset-box.ox,b=rz*512+offset-box.oz;
        const [x,z]=[[a,b],[-b,a],[-a,-b],[b,-a]][r];
        assert.ok(Math.abs(dx+8*(x-z)*zoom)<w/2);
        assert.ok(Math.abs(dy+(4*(x+z)+8*(box.plane-level))*zoom)<h/2-110);
      }
    }
  }
});

test('ISO builds every saved chunk and culls interior faces at chunk boundaries',()=>{
  const build=runInNewContext(between('function surfaceBuilder()', 'function sample(')+';surfaceBuilder');
  const builder=build();
  const solid={sections:[{Y:0,block_states:{palette:['stone']}}]};
  for(const j of [0,1,31,1023]) builder.add(solid,j);
  const {chunks}=builder.finish();
  assert.deepEqual(Array.from(chunks,(c:{j:number})=>c.j),[0,1,31,1023]);
  const col=8*16+15;
  const flags=(k:number)=>chunks[k].faces[chunks[k].starts[col+1]-1]>>>9&31;
  assert.equal(flags(0),16);
  assert.equal(flags(1),17);
  assert.equal(flags(2),17);
});
test('the atlas retains negative-Y materials, including isolated pillars under air',()=>{
  const build=runInNewContext(between('function surfaceBuilder()', 'function sample(')+';surfaceBuilder');
  const builder=build();
  const data=new DataView(new ArrayBuffer(2048));
  data.setUint32(4,1);
  builder.add({sections:[{Y:-4,block_states:{palette:['air','oak_log'],data}}]},0);
  const {palette,chunks}=builder.finish();
  const face=chunks[0].faces[0];
  assert.equal(palette[face>>>16],'oak_log');
  assert.equal(face&511,0);
  assert.equal(face>>>9&31,31);
});
