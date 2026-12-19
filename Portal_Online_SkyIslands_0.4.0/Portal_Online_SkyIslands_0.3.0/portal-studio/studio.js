(() => {
  const $ = (id) => document.getElementById(id);
  const canvas = $('worldCanvas');
  let viewport;
  let scene = newScene(), selectedId = null, filePath = '', dirty = false, studioToken = '';
  let toastTimer;
  function notify(message) { $('toast').textContent = message; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2400); }
  function newScene() { return { version: 3, entities: [
    { id: 1, active: true, name: 'Spawn', position: [0, 0, 5], rotation: [0, 0, 0], scale: [1, 1, 1] },
    { id: 2, active: true, name: 'Baseplate', position: [0, -.5, 0], rotation: [0, 0, 0], scale: [64, 1, 64] }
  ], terrain: { enabled: false, width: 17, depth: 17, cellSize: 2, heights: Array(289).fill(0) } }; }
  function esc(value) { return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t'); }
  function unesc(value) { return value.replace(/\\([\\\"nrt])/g, (_m, ch) => ({ n: '\n', r: '\r', t: '\t' }[ch] ?? ch)); }
  function parseWorld(text) {
    if (typeof text !== 'string' || text.length > 12 * 1024 * 1024) throw new Error('World file is larger than 12 MB.');
    const lines = text.trim().split(/\r?\n/); const header = lines.shift().trim().split(/\s+/);
    if (header[0] !== 'CODEPILOT_SCENE' || ![1,2,3].includes(Number(header[1]))) throw new Error('This is not a supported Portal .cpworld file.');
    const version = Number(header[1]), count = Number(lines.shift());
    if (!Number.isInteger(count) || count < 0 || count > 20000 || lines.length < count) throw new Error('Invalid object count.');
    const entities = [];
    for (let index = 0; index < count; index++) {
      const match = lines[index].match(/^(\d+)\s+([01])\s+"((?:\\.|[^"])*)"\s+(.+)$/);
      if (!match) throw new Error('Object ' + (index + 1) + ' has an invalid record.');
      const tokens = match[4].trim().split(/\s+/);
      const values = tokens.slice(0,9).map(Number);
      if (values.length !== 9 || values.some((n) => !Number.isFinite(n))) throw new Error('Object ' + (index + 1) + ' has invalid transforms.');
      if (values.slice(6).some((n) => n <= 0)) throw new Error('Object size must be greater than zero.');
      let shape = 'box', color = null, material = 'standard';
      if (version >= 3) {
        shape = tokens[9];
        const rgb = tokens.slice(10,13).map(Number);
        material = tokens[13];
        if (!['box','sphere','cylinder','wedge'].includes(shape)) throw new Error('Object ' + (index + 1) + ' has an unsupported shape.');
        if (rgb.length !== 3 || rgb.some((v) => !Number.isFinite(v)) || !((rgb.every((v) => v === -1)) || rgb.every((v) => v >= 0 && v <= 1))) throw new Error('Object ' + (index + 1) + ' has an invalid colour.');
        if (!['standard','matte','metal','glass','neon'].includes(material)) throw new Error('Object ' + (index + 1) + ' has an unsupported material.');
        if (!rgb.every((v) => v === -1)) color = rgb;
      }
      entities.push({ id: Number(match[1]), active: match[2] === '1', name: unesc(match[3]), position: values.slice(0,3), rotation: values.slice(3,6), scale: values.slice(6,9), shape, color, material });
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
    return { version: 3, entities, terrain };
  }
  function serialize() {
    const rows = ['CODEPILOT_SCENE 3', String(scene.entities.length)];
    for (const e of scene.entities) {
      const values = [...e.position, ...e.rotation, ...e.scale].map((n) => Number(n).toFixed(4).replace(/\.?(?:0+)$/, '') || '0');
      const shape = ['box','sphere','cylinder','wedge'].includes(e.shape) ? e.shape : 'box';
      const rgb = Array.isArray(e.color) && e.color.length === 3 ? e.color.map((v) => Math.max(0,Math.min(1,Number(v)||0))) : [-1,-1,-1];
      const material = ['standard','matte','metal','glass','neon'].includes(e.material) ? e.material : 'standard';
      rows.push(`${e.id} ${e.active ? 1 : 0} "${esc(e.name)}" ${values.join(' ')} ${shape} ${rgb.join(' ')} ${material}`);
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
  const PALETTE = ['#5797c9','#9274d5','#4dbb9d','#dc9257','#91a3bd'];
  function defaultColor(item) {
    let hash=0; for(const ch of item.name) hash=(hash*31+ch.charCodeAt(0))>>>0;
    return PALETTE[hash%PALETTE.length];
  }
  function rgbToHex(rgb) { return '#'+rgb.map(v=>Math.round(Math.max(0,Math.min(1,v))*255).toString(16).padStart(2,'0')).join(''); }
  function hexToRgb(hex) { const value=String(hex||'').replace('#',''); if(!/^[0-9a-f]{6}$/i.test(value)) return null; return [0,2,4].map(i=>parseInt(value.slice(i,i+2),16)/255); }
  function renderInspector() {
    const item = entity(); $('emptyInspector').hidden = Boolean(item); $('inspectorForm').hidden = !item;
    if (!item) return;
    $('propertyName').value = item.name; $('activeToggle').checked = item.active;
    for (const [id,[key,index]] of Object.entries(fields)) if (key !== 'name') $(id).value = item[key][index];
    $('propertyShape').value = item.shape || 'box';
    $('propertyColor').value = item.color ? rgbToHex(item.color) : defaultColor(item);
    $('propertyMaterial').value = item.material || 'standard';
    $('selectionLabel').textContent = item.name + ' · ID ' + item.id;
  }
  function editField(id) {
    const item = entity(); if (!item) return;
    const [key,index] = fields[id], node = $(id);
    if (key === 'name') { const value = node.value.trim(); if (!value) { node.value = item.name; return; } item.name = value.slice(0,80); }
    else { let value = Number(node.value); if (!Number.isFinite(value)) { renderInspector(); return; } if (key === 'scale') value = Math.max(.1,Math.min(1000,value)); item[key][index] = value; }
    setDirty(); renderTree(); renderInspector(); render();
  }
  for (const id of Object.keys(fields)) $(id).addEventListener('change',() => editField(id));
  $('propertyShape').addEventListener('change', () => { const item=entity(); if(item){item.shape=$('propertyShape').value;setDirty();render();} });
  $('propertyColor').addEventListener('input', () => { const item=entity(); if(item){item.color=hexToRgb($('propertyColor').value);item.material=$('propertyMaterial').value;setDirty();render();} });
  $('propertyMaterial').addEventListener('change', () => { const item=entity(); if(item){item.material=$('propertyMaterial').value;setDirty();render();} });
  $('activeToggle').addEventListener('change',() => { const item=entity(); if(item){item.active=$('activeToggle').checked;setDirty();renderTree();render();} });
  function addObject(name='Part') {
    const id = Math.max(0,...scene.entities.map((e)=>e.id))+1;
    const item={id,active:true,name,position:[0,2,0],rotation:[0,0,0],scale:[3,3,3],shape:$('partShape').value,color:null,material:'standard'};
    scene.entities.push(item); setDirty(); select(id); notify(name+' added.');
  }
  $('addObjectButton').addEventListener('click',()=>addObject());
  $('addSpawnButton').addEventListener('click',()=>addObject('Spawn'));
  $('duplicateButton').addEventListener('click',()=>{const item=entity();if(!item)return;const copy=JSON.parse(JSON.stringify(item));copy.id=Math.max(0,...scene.entities.map((e)=>e.id))+1;copy.name=(copy.name+' Copy').slice(0,80);copy.position[0]+=2;scene.entities.push(copy);setDirty();select(copy.id);});
  $('deleteButton').addEventListener('click',()=>{if(!entity())return;scene.entities=scene.entities.filter((e)=>e.id!==selectedId);selectedId=null;setDirty();renderTree();renderInspector();render();});
  function draw() { viewport?.draw(scene, selectedId); }
  function render() { draw(); }
  viewport = new window.PortalEditorViewport(
    canvas,
    (id) => select(id),
    () => { setDirty(); renderInspector(); },
    () => { setDirty(); }
  );
  window.addEventListener('resize', draw);
  function frameAll() { viewport.frameAll(scene); draw(); }
  function setTerrainMode(mode) {
    if(mode && !scene.terrain) scene.terrain={enabled:true,width:17,depth:17,cellSize:2,heights:Array(289).fill(0)};
    if(mode && !scene.terrain.enabled) { scene.terrain.enabled=true; setDirty(); }
    const active=Boolean(mode);
    $('terrainToolButton').classList.toggle('active',active);
    $('terrainToolButton').textContent=active?'Enabled':'Enable';
    $('terrainRaiseButton').classList.toggle('active',mode==='raise');
    $('terrainLowerButton').classList.toggle('active',mode==='lower');
    $('terrainToolButton').setAttribute('aria-pressed',String(active));
    document.querySelector('.viewport').classList.toggle('terrain-active',active);
    viewport.setTerrainTool(mode,$('terrainRadius').value,$('terrainStrength').value);
    draw();
  }
  $('terrainToolButton').addEventListener('click',()=>setTerrainMode(viewport.terrainMode?null:'raise'));
  $('terrainRaiseButton').addEventListener('click',()=>setTerrainMode('raise'));
  $('terrainLowerButton').addEventListener('click',()=>setTerrainMode('lower'));
  for(const id of ['terrainRadius','terrainStrength']) $(id).addEventListener('change',()=>{
    viewport.setTerrainTool(viewport.terrainMode,$('terrainRadius').value,$('terrainStrength').value);
  });
  $('gridButton').addEventListener('click', () => {
    viewport.setGrid(!viewport.showGrid);
    $('gridButton').classList.toggle('active', viewport.showGrid);
    draw();
  });
  $('frameButton').addEventListener('click', frameAll);
  $('playButton').addEventListener('click',async()=>{
    try {
      await window.portalStudio.openPlaytest({content:serialize()});
      notify('Playtest opened.');
    } catch(error) { notify(error.message||'Could not start playtest.'); }
  });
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
