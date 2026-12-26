import { $, el, say, type Request } from './util.ts';
import { toScreen, type View } from '../map/math.ts';

type Point = [number,number];
const names = {pin:'Тайник',arrow:'Стрелка',route:'Маршрут',area:'Зона'};
type Kind = keyof typeof names;
interface Plan {id:string; rev:number; kind:Kind; color:string; world:string; points:Point[]; note:string}
export function tactical(view:View, world:()=>string, request:Request, redraw:()=>void, fly:(x:number,z:number)=>void, stop:()=>void){
  const board=$('#tactics'), toggle=$('#planToggle'), center=$('#aim');
  let plans:Plan[]=[], draft:Plan|null=null, serial=0, busy=false;
  const button=(text:string,onclick:()=>void)=>el('button',{textContent:text,onclick});
  const here=():Point=>[Math.floor(view.x),Math.floor(view.z)];
  const minimum={pin:1,arrow:2,route:2,area:3};
  async function sync(method='GET',p?:Plan){
    if(busy||document.hidden||board.hidden) return;
    busy=method!=='GET';
    const seq=++serial;
    try {
      const r=await request('/api/plans',{method,...(p?{body:JSON.stringify(p),headers:{'Content-Type':'application/json'}}:{})});
      if(r.status===412){say('Друг уже изменил план. Открой его заново.');return;}
      if(r.status===409){say('Лимит 150 планов. Удалите ненужные.');return;}
      if(!r.ok)throw Error();
      const data=await r.json();
      if(seq!==serial)return;
      const changed=JSON.stringify(data.plans)!==JSON.stringify(plans);
      plans=data.plans;
      if(p){draft=null;say(method==='DELETE'?'Удалено':'Сохранено для вас двоих');}
      if(p||changed){if(!draft)render();redraw();}
    }catch{if(seq===serial)say('Не удалось обновить планы. Проверь связь.');}
    finally{if(seq===serial)busy=false;}
  }
  function render(){
    center.hidden=board.hidden||!draft;
    const close=button('✕',()=>{if(!busy){draft=null;board.hidden=true;center.hidden=true;toggle.setAttribute('aria-pressed','false');redraw();}});
    close.title='Закрыть';
    const head=el('div',{className:'tools'},el('strong',{textContent:draft?names[draft.kind]:'Штаб'}),close);
    board.replaceChildren(head);
    if(!draft){
      const tools=el('div',{className:'tools'});
      for(const kind of Object.keys(names) as Kind[])tools.append(button(names[kind],()=>{
        if(busy)return;
        stop();draft={kind,points:[],id:'',rev:0,color:'#ffd363',world:world(),note:''};render();redraw();
      }));
      const list=el('div',{className:'planList'});
      for(const p of plans.filter(p=>p.world===world())){
        const row=button(names[p.kind]+' · '+(p.note||p.points[0].join(', ')),()=>{
          if(busy)return;
          stop();draft=structuredClone(p);fly(p.points[0][0]+.5,p.points[0][1]+.5);render();redraw();
        });
        row.style.borderLeft='4px solid '+p.color;list.append(row);
      }
      board.append(tools,list);return;
    }
    const d=draft;
    const note=el('textarea',{placeholder:'План или заметка…',maxLength:400,value:d.note,rows:2});
    note.oninput=()=>{d.note=note.value;redraw();};
    const colors=el('div',{className:'tools'});
    for(const color of ['#ffd363','#ff6f85','#60ecbd','#62bcff','#cb9cff']){
      const b=button('',()=>{d.color=color;render();redraw();});b.style.background=color;b.className='swatch';b.title=color;b.setAttribute('aria-pressed',String(color===d.color));colors.append(b);
    }
    const add=button('+ Точка',()=>{
      stop();const pos=here();
      if(d.points.some(p=>p[0]===pos[0]&&p[1]===pos[1]))return say('Сдвинь карту к следующей точке');
      d.points.push(pos);render();redraw();
    });
    add.disabled=d.points.length>=(d.kind==='pin'?1:d.kind==='arrow'?2:80);
    const undo=button('↶',()=>{d.points.pop();render();redraw();});undo.disabled=!d.points.length;undo.title='Убрать точку';
    const save=button('Сохранить',()=>void sync(d.id?'PUT':'POST',d));save.disabled=d.points.length<minimum[d.kind];save.className='savePlan';
    const cancel=button('Назад',()=>{if(!busy){draft=null;render();redraw();}});
    const actions=el('div',{className:'tools'},add,undo,save,cancel);
    if(d.id)actions.append(button('Удалить',()=>{if(confirm('Удалить план у обоих?'))void sync('DELETE',d);}));
    board.append(el('small',{textContent:'Наведи центр карты и добавь точку · '+d.points.length+' / мин. '+minimum[d.kind]}),colors,note,actions);
  }
  toggle.onclick=()=>{
    if(busy)return;
    board.hidden=!board.hidden;draft=null;toggle.setAttribute('aria-pressed',String(!board.hidden));
    render();redraw();if(!board.hidden)void sync();
  };
  setInterval(()=>{if(!$<HTMLDialogElement>('#lode').open)void sync();},10000);
  return {
    reset(){draft=null;render();},
    draw(g:CanvasRenderingContext2D,w:number,h:number){
      if(board.hidden)return;
      for(const p of [...plans.filter(q=>!draft?.id||q.id!==draft.id),...(draft?[draft]:[])]){
        if(p.world!==world()||!p.points.length)continue;
        const path=p.points.map(([x,z])=>toScreen(view,w,h,x+.5,z+.5)),first=path[0];
        g.save();g.lineJoin=g.lineCap='round';g.beginPath();g.moveTo(first.x,first.y);
        for(const v of path.slice(1))g.lineTo(v.x,v.y);
        if(p.kind==='area'){g.closePath();g.fillStyle=p.color+'44';g.fill();}
        g.lineWidth=6;g.strokeStyle='#100e23bb';g.stroke();g.lineWidth=3;g.strokeStyle=p.color;
        if(p.kind==='route')g.setLineDash([9,7]);g.stroke();g.setLineDash([]);
        g.fillStyle=p.color;
        for(const v of path){g.beginPath();g.arc(v.x,v.y,p.kind==='pin'?8:4,0,2*Math.PI);g.fill();g.lineWidth=1.5;g.strokeStyle='#161323';g.stroke();}
        if(p.kind==='arrow'&&path.length===2){const v=path[1];g.save();g.translate(v.x,v.y);g.rotate(Math.atan2(v.y-first.y,v.x-first.x));g.beginPath();g.moveTo(4,0);g.lineTo(-15,8);g.lineTo(-15,-8);g.fill();g.restore();}
        const label=p.note.split('\n')[0].slice(0,32)||names[p.kind];
        g.font='bold 13px sans-serif';g.fillStyle='#151323ef';g.fillRect(first.x+10,first.y-25,g.measureText(label).width+14,23);g.fillStyle=p.color;g.fillText(label,first.x+17,first.y-9);g.restore();
      }
    }
  };
}
