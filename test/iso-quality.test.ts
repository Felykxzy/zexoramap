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
  const fit=runInNewContext(between('const rotXZ=(x,z,r=rot)', '\n')+'\n'+between('const bounds9=', 'const reliefCache=')+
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
  const build=runInNewContext(between('function surfaceBuilder(', 'function sample(')+';surfaceBuilder');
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
  const build=runInNewContext(between('function surfaceBuilder(', 'function sample(')+';surfaceBuilder');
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

test('surface reads packed biome and water depth across section boundaries',()=>{
  const build=runInNewContext(between('function surfaceBuilder(', 'function sample(')+';surfaceBuilder');
  const builder=build();
  const data=new DataView(new ArrayBuffer(8));data.setBigUint64(0,1n<<48n);
  builder.add({sections:[{Y:0,block_states:{palette:['water']},biomes:{palette:['minecraft:plains','minecraft:taiga'],data}}]},0);
  const e=builder.finish().chunks[0].env;
  assert.equal(e[0]>>9&7,2);
  assert.equal(e[4]>>9&7,0);
  assert.equal(e[0]>>12,15);
});
test('averaged ISO textures retain brightness between zoom levels',()=>{
  const sample=runInNewContext(between('const hd11=', 'const landscape=')+';texture11',{
    sprite:()=>Uint32Array.from({length:256},(_,i)=>i%2?0xffffffff:0xff000000)
  });
  for(const unit of [2,4,6,8])assert.ok(sample(1,0,0,0,unit).pixels.every((p:number)=>p===0xff808080));
});
test('HD texture resolves fine detail at 64 and averages to 32',()=>{
  const sample=runInNewContext(between('const hd11=', 'const landscape=')+
    "hd11.set('test',{k:'test',n:64,raw});texture11",{
    sprite:()=>new Uint32Array(256).fill(0xff808080),names:['air','test'],candidates:()=>['test'],
    packs:new Map([['test',new Uint8Array(1024).fill(128)]]),
    raw:Uint8Array.from({length:64*64*4},(_,i)=>i%4===3?255:i%8<4?32:224)
  });
  const fine=sample(1,0,0,0,64);
  assert.equal(fine.n,64);assert.equal(fine.pixels[0]&255,32);assert.equal(fine.pixels[1]&255,224);
  assert.equal(sample(1,0,0,0,32).pixels[0]&255,128);
});

test('Y clipping exposes buried ore without painting the sky as a cave',()=>{
  const build=runInNewContext(between('function surfaceBuilder(', 'function sample(')+';surfaceBuilder');
  const rock=(Y:number,material:string)=>({Y,block_states:{palette:[material]}});
  const floor=rock(-3,'diamond_ore'),ceiling=rock(-1,'stone');
  const mesh=(mode:string,y:number,roof=true)=>{
    const b=build(mode,y);b.add({sections:roof?[floor,ceiling]:[floor]},0);return b.finish();
  };
  assert.equal(mesh('slice',-36).chunks[0].max,28);
  const cave=mesh('caves',-27);
  assert.equal(cave.chunks[0].max,31);
  assert.equal(cave.palette[cave.chunks[0].faces[0]>>>16],'diamond_ore');
  assert.equal(mesh('caves',-27,false).chunks.length,0);
  assert.equal(mesh('caves',-9).chunks.length,0);
  assert.equal(mesh('surface',-27).chunks[0].max,63);
});

test('ZIP refresh skips unchanged sectors and reads the neighbourhood of one edit',async()=>{
  const region=(values:number[])=>{
    const b=new Uint8Array(4096*(2+values.length)),d=new DataView(b.buffer);
    values.forEach((n,i)=>{
      if(!n)return;
      const pos=4096*(2+i);
      d.setUint32(i*4,(2+i)*256+1);d.setUint32(pos,2);b[pos+4]=3;b[pos+5]=n;
    });
    return b;
  };
  const scan=runInNewContext(between('function surfaceBuilder(', 'const $=id=>')+';scan',{
    index:async (b:Uint8Array)=>new Map([['0,0',()=>b]]),
    nbt:(raw:Uint8Array)=>({sections:[{Y:1,block_states:{palette:[raw[0]===1?'stone':'gold_ore']}}]}),setTimeout
  });
  const old=region([1,1,1,1,1]);
  async function apply(b:Uint8Array){
    let result:any;
    await scan(b,(r:unknown)=>{result=r},()=>[0,0],()=>false,{previous:old});
    assert.equal(result.errors,0);
    return result;
  }
  const unchanged=await apply(old);
  assert.equal(unchanged.read,0);assert.equal(unchanged.mesh,null);
  const changed=await apply(region([2,1,1,1,1]));
  assert.equal(changed.updated,1);assert.equal(changed.read,3);
  assert.equal(changed.mesh.chunks.length,2);assert.ok(changed.mesh.palette.includes('gold_ore'));
  const deleted=await apply(region([0,1,1,1,1]));
  assert.equal(deleted.updated,1);assert.equal(deleted.mesh.chunks.length,1);
});

test('ISO 1.3 preserves overlapping cave floors and every buried ore',()=>{
  const build=runInNewContext(between('function underground13()', 'function surfaceBuilder(')+';underground13');
  const b=build();
  const section=(Y:number,name:string)=>({Y,block_states:{palette:[name]}});
  b.add({sections:[section(-4,'minecraft:diamond_ore'),section(-2,'stone'),section(1,'stone')]},0);
  b.add({sections:[section(0,'stone')]},1);
  const [c,open]=b.finish().chunks;
  assert.equal(c.ores,4096);
  assert.equal(c.floors,512);
  const column=Array.from<number>(c.faces.subarray(0,c.starts[1]));
  assert.deepEqual(column.filter(w=>w&512).map(w=>(w&511)-64),[-17,-49]);
  assert.equal(column.filter(w=>w&1024).length,16);
  assert.equal(open.floors,0);
  assert.equal(open.ores,0);
});

test('ISO 1.4 renders deep exterior blocks and voids only on exposed boundaries',()=>{
 const build=runInNewContext(between('function surfaceBuilder(', 'function around12(')+';surfaceBuilder');
 const b=build();
 const sections=[[-4,'bedrock'],[-2,'diamond_ore'],[4,'grass_block']].map(([Y,name])=>({Y,block_states:{palette:[name]}}));
 b.add({sections},0);b.add({sections},1);
 const {chunks,palette}=b.finish();
 const c=chunks[0];
 const at=(p:number)=>Array.from<number>(c.faces.subarray(c.starts[p],c.starts[p+1]));
 const edge=at(16);
 assert.equal(c.min,0);
 assert.ok(edge.some(w=>(w&511)===0&&palette[w>>>16]==='bedrock'));
 assert.ok(edge.some(w=>(w&511)===18&&!(w>>>16)));
 assert.ok(edge.some(w=>(w&511)===33&&palette[w>>>16]==='diamond_ore'));
 assert.ok(!at(31).some(w=>(w&511)<64));
});

test('ISO 1.5 maps pack filenames for copper, glass, crops and building materials',()=>{
 const get=runInNewContext(between('function candidates(', 'async function textures(')+';candidates');
 for(const [name,expected] of [['waxed_oxidized_cut_copper_stairs','oxidized_cut_copper'],['glass_pane','glass'],['red_stained_glass_pane','red_stained_glass'],['wheat','wheat_stage7'],['oak_fence','oak_planks'],['purpur_stairs','purpur_block'],['deepslate_tile_wall','deepslate_tiles'],['white_carpet','white_wool']]){
  assert.ok(get(name,0).includes(expected),name);
 }
});
test('ISO 1.5 Nether overview selects air under the roof and preserves actual floor',()=>{
 const build=runInNewContext(between('function surfaceBuilder(', 'function sample(')+';surfaceBuilder');
 const root={sections:[{Y:7,block_states:{palette:['bedrock']}},{Y:3,block_states:{palette:['netherrack']}}]};
 for(const below of [true,false]){
  const b=build('surface',319,below);b.add(root,0);
  const {chunks,palette}=b.finish(),c=chunks[0],top=c.faces[c.starts[1]-1];
  assert.equal(palette[top>>>16],below?'netherrack':'bedrock');
  assert.equal(top&511,below?127:191);
 }
});
test('ISO 1.5 resource pack overrides built-in texture without corrupting variants',()=>{
 const packs=new Map(),sprites=new Map(),names=['waxed_oxidized_cut_copper_stairs','purpur_block','deepslate_lapis_ore','deepslate_emerald_ore'];
 const sprite=runInNewContext(between('function candidates(', 'async function textures(')+between('function pigment(', 'function flora(')+';sprite',{packs,sprites,names});
 const original=sprite(0,0,0);assert.notDeepEqual(sprite(2,0,0),sprite(3,0,0));
 assert.notDeepEqual(sprite(1,0,0),original);
 packs.set('oxidized_cut_copper',new Uint8Array(1024).fill(255));sprites.clear();
 assert.notDeepEqual(sprite(0,0,0),original);
});

test('ISO 1.6 finds a client in Prism and ignores unrelated launcher jars',()=>{
 const find=runInNewContext(between('function clientJars16(', 'function cache16(')+';clientJars16');
 const items=['minecraft-26.2-client.jar','minecraft-26.3-client.jar','minecraft-26.3-server.jar','minecraft-26.3-sources.jar','world.zip','other.jar'].map(name=>({name,webkitRelativePath:'picked/'+name}));
 assert.deepEqual(Array.from(find(items),(x:any)=>x.name),['minecraft-26.3-client.jar','minecraft-26.2-client.jar']);
});
test('ISO 1.6 caches only block PNGs, rejects unrelated or damaged files',async()=>{
 const good=new Uint8Array(34),dv=new DataView(good.buffer);
 dv.setUint32(0,0x89504e47);dv.setUint32(4,0xd0a1a0a);dv.setUint32(16,16);dv.setUint32(20,16);
 const collect=runInNewContext(between('async function collect16(', 'function packStatus16(')+';collect16',{
 index:async()=>new Map([['stone',async()=>good],['broken',async()=>new Uint8Array(2)]]),setTimeout
 });
 const entry=await collect({name:'client.jar'},()=>{});
 assert.equal(entry.skipped,1);assert.equal(entry.png.size,1);assert.ok(entry.png.has('stone'));
 assert.deepEqual(Object.keys(entry).sort(),['name','png','skipped']);
});
test('ISO 1.6 repo does not bundle private pack or world data',()=>{
 assert.ok(page.includes('bundle16(/*private16*/{});'));
 assert.ok(page.length<165000);
 assert.ok(!page.includes('world (1).zip'));
});
