(() => {
  const $ = (id) => document.getElementById(id);
  const canvas = $('worldCanvas'), ctx = canvas.getContext('2d');
  let scene = newScene(), selectedId = null, filePath = '', dirty = false, showGrid = true, zoom = 1, panX = 0, panY = 0, drag = null, studioToken = '';
  let toastTimer;
  function notify(message) { $('toast').textContent = message; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2400); }
  function newScene() { return { version: 2, entities: [
    { id: 1, active: true, name: 'Spawn', position: [0, 0, 5], rotation: [0, 0, 0], scale: [1, 1, 1] },
    { id: 2, active: true, name: 'Baseplate', position: [0, -.5, 0], rotation: [0, 0, 0], scale: [64, 1, 64] }
  ], terrain: { enabled: false, width: 17, depth: 17, cellSize: 2, heights: Array(289).fill(0) } }; }
  function esc(value) { return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t'); }
  function unesc(value) { return value.replace(/\\([\\\"nrt])/g, (_m, ch) => ({ n: '\n', r: '\r', t: '\t' }[ch] ?? ch)); }
  function parseWorld(text) {
    if (typeof text !== 'string' || text.length > 12 * 1024 * 1024) throw new Error('World file is larger than 12 MB.');
    const lines = text.trim().split(/\r?\n/); const header = lines.shift().trim().split(/\s+/);
    if (header[0] !== 'CODEPILOT_SCENE' || ![1,2].includes(Number(header[1]))) throw new Error('This is not a supported Portal .cpworld file.');
    const version = Number(header[1]), count = Number(lines.shift());
    if (!Number.isInteger(count) || count < 0 || count > 20000 || lines.length < count) throw new Error('Invalid object count.');
    const entities = [];
    for (let index = 0; index < count; index++) {
      const match = lines[index].match(/^(\d+)\s+([01])\s+"((?:\\.|[^"])*)"\s+(.+)$/);
      if (!match) throw new Error('Object ' + (index + 1) + ' has an invalid record.');
      const values = match[4].trim().split(/\s+/).map(Number);
      if (values.length !== 9 || values.some((n) => !Number.isFinite(n))) throw new Error('Object ' + (index + 1) + ' has invalid transforms.');
      if (values.slice(6).some((n) => n <= 0)) throw new Error('Object size must be greater than zero.');
      entities.push({ id: Number(match[1]), active: match[2] === '1', name: unesc(match[3]), position: values.slice(0,3), rotation: values.slice(3,6), scale: values.slice(6,9) });
    }
    let terrain = { enabled: false, width: 17, depth: 17, cellSize: 2, heights: Array(289).fill(0) };
    if (version === 2) {
      const section = lines[count]?.trim().split(/\s+/);
      if (!section || section[0] !== 'TERRAIN') throw new Error('Terrain section is missing.');
      const width = Number(section[2]), depth = Number(section[3]), cellSize = Number(section[4]);
      if (![0,1].includes(Number(section[1])) || !Number.isInteger(width) || !Number.isInteger(depth) || width < 2 || depth < 2 || width > 256 || depth > 256 || !Number.isFinite(cellSize) || cellSize <= 0) throw new Error('Invalid terrain settings.');
      const heights = lines.slice(count + 1).join(' ').trim().split(/\s+/).map(Number);
      if (heights.length !== width * depth || heights.some((n) => !Number.isFinite(n))) throw new Error('Invalid terrain height data.');
      terrain = { enabled: section[1] === '1', width, depth, cellSize, heights };
    }
    return { version: 2, entities, terrain };
  }
  function serialize() {
    const rows = ['CODEPILOT_SCENE 2', String(scene.entities.length)];
    for (const e of scene.entities) {
      const values = [...e.position, ...e.rotation, ...e.scale].map((n) => Number(n).toFixed(4).replace(/\.?(?:0+)$/, '') || '0');
      rows.push(`${e.id} ${e.active ? 1 : 0} "${esc(e.name)}" ${values.join(' ')}`);
    }
    const t = scene.terrain || { enabled:false,width:17,depth:17,cellSize:2,heights:Array(289).fill(0) };
    rows.push(`TERRAIN ${t.enabled ? 1 : 0} ${t.width} ${t.depth} ${t.cellSize}`);
    for (let z=0;z<t.depth;z++) rows.push(t.heights.slice(z*t.width,(z+1)*t.width).join(' '));
    return rows.join('\n') + '\n';
  }
  function setDirty() { dirty = true; $('dirtyMark').hidden = false; }
  function entity() { return scene.entities.find((item) => item.id === selectedId) || null; }
  function select(id) { selectedId = id; renderTree(); renderInspector(); render(); }
  function renderTree() {
    const tree = $('objectTree'); tree.replaceChildren();
    $('objectCount').textContent = scene.entities.length + (scene.entities.length === 1 ? ' object' : ' objects');
    for (const item of scene.entities) {
      const row = document.createElement('button'); row.type = 'button'; row.className = 'tree-row' + (item.id === selectedId ? ' selected' : '');
      row.setAttribute('role','treeitem'); row.setAttribute('aria-selected',String(item.id === selectedId));
      const glyph = document.createElement('span'); glyph.className = 'tree-glyph'; glyph.textContent = item.name.toLowerCase().includes('spawn') ? '⌖' : '▧';
      const name = document.createElement('span'); name.textContent = item.name;
      row.append(glyph,name); row.addEventListener('click',() => select(item.id)); tree.append(row);
    }
    $('duplicateButton').disabled = !entity(); $('deleteButton').disabled = !entity();
  }
  const fields = { propertyName:['name'],posX:['position',0],posY:['position',1],posZ:['position',2],rotX:['rotation',0],rotY:['rotation',1],rotZ:['rotation',2],sizeX:['scale',0],sizeY:['scale',1],sizeZ:['scale',2] };
  function renderInspector() {
    const item = entity(); $('emptyInspector').hidden = Boolean(item); $('inspectorForm').hidden = !item;
    if (!item) return;
    $('propertyName').value = item.name; $('activeToggle').checked = item.active;
    for (const [id,[key,index]] of Object.entries(fields)) if (key !== 'name') $(id).value = item[key][index];
    $('selectionLabel').textContent = item.name + ' · ID ' + item.id;
  }
  function editField(id) {
    const item = entity(); if (!item) return;
    const [key,index] = fields[id], node = $(id);
    if (key === 'name') { const value = node.value.trim(); if (!value) { node.value = item.name; return; } item.name = value.slice(0,80); }
    else { let value = Number(node.value); if (!Number.isFinite(value)) { renderInspector(); return; } if (key === 'scale') value = Math.max(.1,Math.min(1000,value)); item[key][index] = value; }
    setDirty(); renderTree(); render();
  }
  for (const id of Object.keys(fields)) $(id).addEventListener('change',() => editField(id));
  $('activeToggle').addEventListener('change',() => { const item=entity(); if(item){item.active=$('activeToggle').checked;setDirty();renderTree();render();} });
  function addObject(name='Part') {
    const id = Math.max(0,...scene.entities.map((e)=>e.id))+1;
    const item={id,active:true,name,position:[0,2,0],rotation:[0,0,0],scale:[3,3,3]};
    scene.entities.push(item); setDirty(); select(id); notify(name+' added.');
  }
  $('addObjectButton').addEventListener('click',()=>addObject());
  $('addSpawnButton').addEventListener('click',()=>addObject('Spawn'));
  $('duplicateButton').addEventListener('click',()=>{const item=entity();if(!item)return;const copy=JSON.parse(JSON.stringify(item));copy.id=Math.max(0,...scene.entities.map((e)=>e.id))+1;copy.name=(copy.name+' Copy').slice(0,80);copy.position[0]+=2;scene.entities.push(copy);setDirty();select(copy.id);});
  $('deleteButton').addEventListener('click',()=>{if(!entity())return;scene.entities=scene.entities.filter((e)=>e.id!==selectedId);selectedId=null;setDirty();renderTree();renderInspector();render();});
  function project(e,w,h) { const scale=12*zoom; return {x:w/2+panX+(e.position[0]-e.position[2])*scale,y:h*.53+panY+(e.position[0]+e.position[2])*scale*.5-e.position[1]*scale*.9}; }
  function draw() {
    const rect=canvas.getBoundingClientRect(), dpr=Math.min(window.devicePixelRatio||1,2);
    const w=rect.width,h=rect.height;if(!w||!h)return;
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    const gradient=ctx.createRadialGradient(w*.5,h*.45,30,w*.5,h*.5,Math.max(w,h)*.75);gradient.addColorStop(0,'#202a40');gradient.addColorStop(1,'#101725');ctx.fillStyle=gradient;ctx.fillRect(0,0,w,h);
    if(showGrid){
      const size=12*zoom;ctx.lineWidth=1;ctx.strokeStyle='rgba(151,169,207,.12)';
      for(let i=-25;i<=25;i++){ctx.beginPath();ctx.moveTo(w/2+panX+i*size,h*.53+panY-25*size*.5);ctx.lineTo(w/2+panX+(i-25)*size,h*.53+panY+25*size*.5);ctx.stroke();ctx.beginPath();ctx.moveTo(w/2+panX+i*size,h*.53+panY-25*size*.5);ctx.lineTo(w/2+panX+(i+25)*size,h*.53+panY+25*size*.5);ctx.stroke();}
    }
    const items=scene.entities.filter((e)=>e.active).slice().sort((a,b)=>(a.position[0]+a.position[2]-a.position[1])-(b.position[0]+b.position[2]-b.position[1]));
    for(const item of items){
      const p=project(item,w,h), sx=Math.max(2,item.scale[0]*6*zoom), sz=Math.max(2,item.scale[2]*6*zoom), height=Math.max(2,item.scale[1]*10*zoom);
      const topY=p.y-height*.5, top=[{x:p.x,y:topY-sz*.5},{x:p.x+sx*.5,y:topY},{x:p.x,y:topY+sz*.5},{x:p.x-sx*.5,y:topY}];
      let hue=220;for(const ch of item.name)hue=(hue*31+ch.charCodeAt(0))%360;
      const selected=item.id===selectedId;
      ctx.beginPath();ctx.moveTo(...Object.values(top[0]));for(let i=1;i<4;i++)ctx.lineTo(top[i].x,top[i].y);ctx.closePath();
      ctx.fillStyle=selected?'#9a82ff':`hsl(${hue} 52% 55%)`;ctx.strokeStyle=selected?'#e4dcff':'rgba(220,230,255,.35)';ctx.lineWidth=selected?2:1;ctx.fill();ctx.stroke();
      ctx.beginPath();ctx.moveTo(top[1].x,top[1].y);ctx.lineTo(top[2].x,top[2].y);ctx.lineTo(top[2].x,top[2].y+height);ctx.lineTo(top[1].x,top[1].y+height);ctx.closePath();ctx.fillStyle=selected?'#6250ae':`hsl(${hue} 45% 34%)`;ctx.fill();ctx.stroke();
      ctx.beginPath();ctx.moveTo(top[2].x,top[2].y);ctx.lineTo(top[3].x,top[3].y);ctx.lineTo(top[3].x,top[3].y+height);ctx.lineTo(top[2].x,top[2].y+height);ctx.closePath();ctx.fillStyle=selected?'#51408f':`hsl(${hue} 48% 27%)`;ctx.fill();ctx.stroke();
      if(selected){ctx.fillStyle='#fff';ctx.font='11px Segoe UI';ctx.textAlign='center';ctx.fillText(item.name,p.x,topY-height*.1-10);}
    }
  }
  function render(){draw();}
  function resize(){draw();}window.addEventListener('resize',resize);
  function frameAll(){if(!scene.entities.length){panX=panY=0;zoom=1;draw();return;}const xs=scene.entities.map(e=>e.position[0]),zs=scene.entities.map(e=>e.position[2]);const span=Math.max(8,Math.max(...xs)-Math.min(...xs),Math.max(...zs)-Math.min(...zs));zoom=Math.min(1.7,Math.max(.35,24/span));panX=panY=0;draw();}
  $('gridButton').addEventListener('click',()=>{showGrid=!showGrid;$('gridButton').classList.toggle('active',showGrid);draw();});
  $('frameButton').addEventListener('click',frameAll);
  canvas.addEventListener('wheel',(event)=>{event.preventDefault();zoom=Math.max(.25,Math.min(2.6,zoom*(event.deltaY<0?1.1:.9)));draw();},{passive:false});
  canvas.addEventListener('pointerdown',(event)=>{canvas.setPointerCapture(event.pointerId);drag={x:event.clientX,y:event.clientY,moved:false,button:event.button};});
  canvas.addEventListener('pointermove',(event)=>{if(!drag)return;const dx=event.clientX-drag.x,dy=event.clientY-drag.y;if(Math.abs(dx)+Math.abs(dy)>4)drag.moved=true;if(drag.moved){panX+=dx;panY+=dy;drag.x=event.clientX;drag.y=event.clientY;draw();}});
  canvas.addEventListener('pointerup',(event)=>{if(!drag)return;if(!drag.moved){const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;let picked=null,best=Infinity;for(const item of scene.entities.filter(e=>e.active)){const p=project(item,rect.width,rect.height),d=Math.hypot(p.x-x,p.y-item.scale[1]*4*zoom-y);if(d<best&&d<Math.max(28,(item.scale[0]+item.scale[2])*4*zoom)){best=d;picked=item;}}select(picked?.id??null);}drag=null;});
  async function save(){try{const result=await window.portalStudio.saveScene({path:filePath,content:serialize()});if(!result)return;filePath=result.path;$('fileName').textContent=filePath.split(/[\\/]/).pop();dirty=false;$('dirtyMark').hidden=true;notify('World saved.');}catch(error){notify(error.message||'Could not save this world.');}}
  $('saveButton').addEventListener('click',save);
  $('openButton').addEventListener('click',async()=>{try{const result=await window.portalStudio.openScene();if(!result)return;scene=parseWorld(result.content);filePath=result.path;selectedId=null;$('fileName').textContent=filePath.split(/[\\/]/).pop();dirty=false;$('dirtyMark').hidden=true;renderTree();renderInspector();frameAll();notify('World opened.');}catch(error){notify(error.message||'Could not open that world.');}});
  $('newButton').addEventListener('click',async()=>{if(dirty&&!await window.portalStudio.confirm('Discard unsaved changes and create a new world?'))return;scene=newScene();filePath='';selectedId=null;$('fileName').textContent='Untitled world';dirty=true;$('dirtyMark').hidden=false;renderTree();renderInspector();frameAll();});
  $('publishButton').addEventListener('click',()=>{$('publishDialog').hidden=false;$('publishName').value=filePath?filePath.split(/[\\/]/).pop().replace(/\.(cpworld|world)$/i,''):'Untitled world';});
  $('closePublish').addEventListener('click',()=>{$('publishDialog').hidden=true;});
  $('publishDialog').addEventListener('click',(event)=>{if(event.target===$('publishDialog'))$('publishDialog').hidden=true;});
  $('connectStudioButton').addEventListener('click',async()=>{
    const origin=$('portalOrigin').value.trim().replace(/\/$/,'');
    const code=$('studioPairCode').value.trim().toUpperCase();
    const status=$('studioConnectionStatus');
    status.textContent='Connecting…';
    try{
      if(!/^https?:\/\//i.test(origin))throw new Error('Enter the Portal website URL first.');
      if(!/^[A-Z0-9_-]{8}$/.test(code))throw new Error('Enter the eight-character code from your Portal account.');
      const response=await fetch(origin+'/api/studio/connect',{method:'POST',headers:{'content-type':'text/plain'},body:code});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||'Could not connect Studio.');
      studioToken=data.accessToken;
      $('studioPairCode').value='';
      $('submitReviewButton').disabled=false;
      status.textContent='Connected as '+data.username+' · expires in '+data.expiresInDays+' days';
      notify('Portal Studio connected.');
    }catch(error){status.textContent=error.message||'Connection failed.';status.style.color='#ff9b9b';}
  });
  $('submitReviewButton').addEventListener('click',async()=>{
    const button=$('submitReviewButton'),status=$('publishStatus');button.disabled=true;status.classList.remove('error');status.textContent='Saving draft to Portal…';
    try{
      const origin=$('portalOrigin').value.trim().replace(/\/$/,'');if(!/^https?:\/\//i.test(origin))throw new Error('Enter the Portal website URL first.');
      if(!studioToken)throw new Error('Connect Portal Studio to your account first.');
      const headers={'content-type':'application/json','authorization':'Bearer '+studioToken};
      const response=await fetch(origin+'/api/developer/games',{method:'POST',credentials:'include',headers,body:JSON.stringify({title:$('publishName').value.trim(),description:$('publishDescription').value.trim(),priceBytes:Number($('publishPrice').value),scene})});
      const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Could not save the game to Portal.');
      const submit=await fetch(origin+'/api/developer/games/'+encodeURIComponent(data.game.id)+'/submit',{method:'POST',credentials:'include',headers});
      const sent=await submit.json().catch(()=>({}));if(!submit.ok)throw new Error(sent.error||'Draft saved but submission failed.');
      status.textContent='Submitted for moderation. It will become public only after approval.';notify('World submitted for review.');
    }catch(error){status.textContent=error.message||'Publishing failed.';status.classList.add('error');}
    finally{button.disabled=false;}
  });
  document.addEventListener('keydown',(event)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();save();}if(event.key==='Delete'&&entity()&&document.activeElement?.tagName!=='INPUT'&&document.activeElement?.tagName!=='TEXTAREA')$('deleteButton').click();});
  renderTree();renderInspector();frameAll();
})();
