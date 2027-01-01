import { THREE, GLTFLoader, MeshoptDecoder } from '../vendor/portal-three.js';

const $ = (selector, root = document) => root.querySelector(selector);
const MAX_MODEL_BYTES = 12 * 1024 * 1024;
const RIGGED = new Set(['character','npc','creature']);
const categoryLabel = (category) => ({
  character:'Human character',npc:'NPC',creature:'Creature',vehicle:'Vehicle',
  building:'Building',furniture:'Furniture',prop:'Prop'
})[category] || '3D model';

export function initPortalModelLibrary({
  getToken = () => '',
  canModerate = () => false,
  getCurrentPlanetId = () => '',
  getPlayerTransform = () => null,
  onPlacementsUpdated = () => {}
} = {}) {
  const form = $('#portalModelUploadForm');
  const fileInput = $('#portalModelFile');
  const nameInput = $('#portalModelName');
  const descriptionInput = $('#portalModelDescription');
  const categoryInput = $('#portalModelCategory');
  const previewCanvas = $('#portalModelPreviewCanvas');
  const previewStatus = $('#portalModelPreviewStatus');
  const uploadStatus = $('#portalModelUploadStatus');
  const uploadButton = $('#portalModelUploadButton');
  const myModels = $('#portalMyModels');
  const moderationPanel = $('#portalModelModerationPanel');
  const moderationQueue = $('#portalModelModerationQueue');
  if (!form || !fileInput || !previewCanvas) return { refresh: async () => [], openPlacementPanel: () => {} };

  let previewRenderer = null;
  let previewScene = null;
  let previewCamera = null;
  let previewGroup = null;
  let previewMixer = null;
  let previewFrame = 0;
  let previewLastTime = 0;
  let previewUrl = '';
  let ownAssets = [];
  let queueAssets = [];
  let refreshing = false;
  let placementPanel = null;

  function setStatus(element, message, isError = false) {
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('portal-model-error', Boolean(isError));
  }

  async function api(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    const token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, { ...options, headers, cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Portal could not complete this model request.');
    return data;
  }

  function ensurePreviewRenderer() {
    if (previewRenderer) return;
    previewRenderer = new THREE.WebGLRenderer({ canvas:previewCanvas,antialias:true,alpha:true,powerPreference:'low-power' });
    previewRenderer.outputColorSpace = THREE.SRGBColorSpace;
    previewRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    previewRenderer.toneMappingExposure = 1.05;
    previewRenderer.setPixelRatio(Math.min(1.5,window.devicePixelRatio || 1));
    previewScene = new THREE.Scene();
    previewScene.background = new THREE.Color(0x10182a);
    previewScene.add(new THREE.HemisphereLight(0xdce9ff,0x263244,1.8));
    const key = new THREE.DirectionalLight(0xffffff,2.2);
    key.position.set(-4,7,6);
    previewScene.add(key);
    const fill = new THREE.DirectionalLight(0xb9d0f0,0.9);
    fill.position.set(5,3,-4);
    previewScene.add(fill);
    previewCamera = new THREE.PerspectiveCamera(38,1,0.05,100);
    previewCamera.position.set(3.1,2.2,4.1);
    previewCamera.lookAt(0,0.9,0);
    resizePreview();
  }

  function resizePreview() {
    if (!previewRenderer || !previewCamera) return;
    const rect = previewCanvas.getBoundingClientRect();
    const width = Math.max(1,Math.round(rect.width || 480));
    const height = Math.max(1,Math.round(rect.height || 300));
    previewRenderer.setSize(width,height,false);
    previewCamera.aspect = width / height;
    previewCamera.updateProjectionMatrix();
  }

  function disposePreviewGroup() {
    if (!previewGroup || !previewScene) return;
    previewScene.remove(previewGroup);
    previewGroup.traverse((node) => {
      if (!node.isMesh) return;
      node.geometry?.dispose?.();
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        if (!material) continue;
        for (const value of Object.values(material)) if (value?.isTexture) value.dispose?.();
        material.dispose?.();
      }
    });
    previewGroup = null;
    previewMixer?.stopAllAction?.();
    previewMixer = null;
  }

  function previewLoop(timestamp) {
    if (!previewGroup || !previewRenderer || !previewScene || !previewCamera) {
      previewFrame = 0;
      return;
    }
    const dt = previewLastTime ? Math.min(0.05,(timestamp-previewLastTime)/1000) : 1/60;
    previewLastTime = timestamp;
    previewGroup.rotation.y += dt * 0.23;
    previewMixer?.update(dt);
    if (!document.hidden) previewRenderer.render(previewScene,previewCamera);
    previewFrame = requestAnimationFrame(previewLoop);
  }

  async function showPreview(source, category, sourceName) {
    ensurePreviewRenderer();
    if (previewFrame) cancelAnimationFrame(previewFrame);
    previewFrame = 0;
    previewLastTime = 0;
    disposePreviewGroup();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    setStatus(previewStatus,'Reading model and preparing its 3D preview…');
    try {
      let url;
      if (source instanceof Blob) {
        url = URL.createObjectURL(source);
      } else {
        const response = await fetch(source,{headers:getToken()?{Authorization:'Bearer '+getToken()}:{},cache:'no-store'});
        if (!response.ok) throw new Error('Portal could not read this model preview.');
        url = URL.createObjectURL(await response.blob());
      }
      previewUrl = url;
      const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.loadAsync(url);
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(root);
      if (bounds.isEmpty()) throw new Error('This model has no visible 3D geometry.');
      const size = bounds.getSize(new THREE.Vector3());
      if (![size.x,size.y,size.z].every(Number.isFinite) || Math.max(size.x,size.y,size.z) < 0.001) {
        throw new Error('This model has invalid dimensions.');
      }
      const factor = (RIGGED.has(category) ? 1.8 : 2.25) / Math.max(size.y,0.01);
      root.scale.setScalar(factor);
      root.position.set(
        -((bounds.min.x+bounds.max.x)*0.5)*factor,
        -bounds.min.y*factor,
        -((bounds.min.z+bounds.max.z)*0.5)*factor
      );
      let meshCount = 0, boneCount = 0;
      root.traverse((node) => {
        if (node.isBone) boneCount++;
        if (!node.isMesh) return;
        meshCount++;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of materials) {
          if (!material) continue;
          if (material.map) material.map.colorSpace = THREE.SRGBColorSpace;
          material.needsUpdate = true;
        }
      });
      const clips = Array.isArray(gltf.animations) ? gltf.animations : [];
      previewGroup = new THREE.Group();
      previewGroup.add(root);
      previewScene.add(previewGroup);
      if (clips.length) {
        previewMixer = new THREE.AnimationMixer(root);
        previewMixer.clipAction(clips[0]).play();
      }
      previewCamera.position.set(0,Math.max(1.05,Math.min(2.2,size.y*factor*0.63)),4.1);
      previewCamera.lookAt(0,0.86,0);
      resizePreview();
      setStatus(previewStatus,
        (sourceName || 'Model')+' · '+meshCount+' mesh(es) · '+boneCount+' bone(s) · '+clips.length+' animation clip(s).');
      previewFrame = requestAnimationFrame(previewLoop);
      return { meshCount,boneCount,animationCount:clips.length };
    } catch (error) {
      disposePreviewGroup();
      setStatus(previewStatus,error.message || 'This file could not be previewed as a GLB model.',true);
      throw error;
    } finally {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        previewUrl = '';
      }
    }
  }

  function renderOwnAssets() {
    if (!myModels) return;
    myModels.replaceChildren();
    if (!ownAssets.length) {
      const empty = document.createElement('p');
      empty.className = 'creator-muted';
      empty.textContent = 'Your imported models appear here. Every upload stays private until a moderator approves it.';
      myModels.append(empty);
      return;
    }
    for (const model of ownAssets) {
      const card = document.createElement('article');
      card.className = 'portal-model-list-row';
      const text = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = model.name;
      const meta = document.createElement('small');
      meta.textContent = categoryLabel(model.category)+' · '+Math.round(model.fileSize/1024)+' KB · '+model.meshCount+' mesh(es) · '+model.skinCount+' rig(s) · '+model.animationCount+' animation(s)';
      text.append(title,meta);
      const status = document.createElement('span');
      status.className = 'portal-model-status portal-model-status-'+model.status;
      status.textContent = model.status.toUpperCase();
      card.append(text,status);
      if (model.moderatorNote) {
        const note = document.createElement('small');
        note.className = 'portal-model-review-note';
        note.textContent = 'Review note: '+model.moderatorNote;
        card.append(note);
      }
      myModels.append(card);
    }
  }

  function renderModerationQueue() {
    if (!moderationQueue) return;
    moderationQueue.replaceChildren();
    if (!queueAssets.length) {
      const empty = document.createElement('p');
      empty.className = 'creator-muted';
      empty.textContent = 'No 3D models are waiting for review.';
      moderationQueue.append(empty);
      return;
    }
    for (const model of queueAssets) {
      const card = document.createElement('article');
      card.className = 'portal-model-review-card';
      const title = document.createElement('strong');
      title.textContent = model.name+' · '+categoryLabel(model.category);
      const metadata = document.createElement('small');
      metadata.textContent = 'By '+model.creator+' · '+Math.round(model.fileSize/1024)+' KB · '+model.meshCount+' mesh(es) · '+model.skinCount+' rig(s) · '+model.animationCount+' animation(s) · '+model.textureCount+' texture(s) · '+(model.rightsConfirmed?'rights confirmed':'rights not confirmed');
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'button button-secondary';
      preview.textContent = 'Preview model';
      preview.addEventListener('click',async()=>{
        preview.disabled=true;
        try { await showPreview('/api/creator/moderation/models/'+encodeURIComponent(model.id)+'/content',model.category,model.name); }
        catch { /* preview status is shown below the canvas */ }
        finally { preview.disabled=false; }
      });
      const note = document.createElement('input');
      note.type='text'; note.maxLength=500;
      note.placeholder='Optional approval note / required rejection reason';
      note.setAttribute('aria-label','Moderator note for '+model.name);
      const actions=document.createElement('div');
      actions.className='portal-model-review-actions';
      for (const action of ['approve','reject']) {
        const button=document.createElement('button');
        button.type='button';
        button.className=action==='approve'?'button button-primary':'button button-secondary';
        button.textContent=action==='approve'?'Approve':'Reject';
        button.addEventListener('click',async()=>{
          if(action==='reject' && note.value.trim().length<3) {
            setStatus(uploadStatus,'Add a short reason before rejecting a model.',true);
            return;
          }
          button.disabled=true;
          try {
            await api('/api/creator/moderation/models/'+encodeURIComponent(model.id)+'/'+action,{
              method:'POST',body:JSON.stringify({note:note.value.trim()})
            });
            await refresh();
          } catch(error) { setStatus(uploadStatus,error.message,true); }
          finally { button.disabled=false; }
        });
        actions.append(button);
      }
      card.append(title,metadata,preview,note,actions);
      moderationQueue.append(card);
    }
  }

  async function loadModerationQueue() {
    if (!moderationPanel || !canModerate()) {
      if (moderationPanel) moderationPanel.hidden=true;
      return [];
    }
    moderationPanel.hidden=false;
    const data=await api('/api/creator/moderation/models');
    queueAssets=Array.isArray(data.models)?data.models:[];
    renderModerationQueue();
    return queueAssets;
  }

  async function refresh() {
    if (refreshing) return ownAssets;
    refreshing=true;
    try {
      if (!getToken()) {
        ownAssets=[];
        renderOwnAssets();
        if (moderationPanel) moderationPanel.hidden=true;
        return [];
      }
      const data=await api('/api/creator/models');
      ownAssets=Array.isArray(data.models)?data.models:[];
      renderOwnAssets();
      if (canModerate()) {
        try { await loadModerationQueue(); }
        catch(error) { setStatus(uploadStatus,error.message,true); }
      } else if (moderationPanel) moderationPanel.hidden=true;
      return ownAssets;
    } catch(error) {
      setStatus(uploadStatus,error.message,true);
      return ownAssets;
    } finally { refreshing=false; }
  }

  fileInput.addEventListener('change',async()=>{
    const file=fileInput.files?.[0];
    if(!file) return;
    if(!/\.glb$/i.test(file.name)) {
      fileInput.value='';
      setStatus(previewStatus,'Portal currently accepts binary .glb files only.',true);
      return;
    }
    if(file.size>MAX_MODEL_BYTES) {
      fileInput.value='';
      setStatus(previewStatus,'This file is larger than Portal’s 12 MB upload limit.',true);
      return;
    }
    try { await showPreview(file,categoryInput.value,file.name); }
    catch { /* status appears under the preview */ }
  });

  categoryInput?.addEventListener('change',async()=>{
    const file=fileInput.files?.[0];
    if(file) {
      try { await showPreview(file,categoryInput.value,file.name); }
      catch { /* status appears under the preview */ }
    }
  });

  form.addEventListener('submit',async(event)=>{
    event.preventDefault();
    if(!getToken()) { setStatus(uploadStatus,'Sign in to submit a model for review.',true); return; }
    const file=fileInput.files?.[0];
    if(!file) { setStatus(uploadStatus,'Choose a .glb file and preview it before submitting.',true); return; }
    if(file.size>MAX_MODEL_BYTES) { setStatus(uploadStatus,'This file is larger than Portal’s 12 MB upload limit.',true); return; }
    if(!$('#portalModelRightsConfirmed')?.checked) {
      setStatus(uploadStatus,'Confirm that you have permission to upload and share this model.',true);
      return;
    }
    const name=nameInput.value.trim();
    if(name.length<2 || name.length>64) { setStatus(uploadStatus,'Model names must be between 2 and 64 characters.',true); return; }
    uploadButton.disabled=true;
    setStatus(uploadStatus,'Uploading and validating your GLB…');
    try {
      const query=new URLSearchParams({name,description:descriptionInput.value.trim(),category:categoryInput.value,rightsConfirmed:'true'});
      const response=await fetch('/api/creator/models?'+query.toString(),{
        method:'POST',
        headers:{Authorization:'Bearer '+getToken(),'Content-Type':'model/gltf-binary'},
        body:file,
        cache:'no-store'
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(data.error||'Portal could not submit this model.');
      setStatus(uploadStatus,data.message||'Model submitted for review.');
      fileInput.value='';
      nameInput.value='';
      descriptionInput.value='';
      await refresh();
    } catch(error) {
      setStatus(uploadStatus,error.message||'Model upload failed.',true);
    } finally { uploadButton.disabled=false; }
  });

  function ensurePlacementPanel() {
    if(placementPanel) return placementPanel;
    placementPanel=document.createElement('section');
    placementPanel.className='portal-model-placement-panel';
    placementPanel.hidden=true;
    placementPanel.setAttribute('aria-label','Place approved models in this planet');
    const heading=document.createElement('div');
    heading.className='portal-model-placement-heading';
    const title=document.createElement('strong');
    title.textContent='PLACE AN APPROVED MODEL';
    const close=document.createElement('button');
    close.type='button';
    close.className='icon-button';
    close.textContent='×';
    close.setAttribute('aria-label','Close model placement panel');
    close.addEventListener('click',()=>{placementPanel.hidden=true;});
    heading.append(title,close);
    const status=document.createElement('p');
    status.className='portal-model-placement-status';
    status.id='portalModelPlacementStatus';
    status.textContent='Loading models you are allowed to place…';
    const placedTitle=document.createElement('strong');
    placedTitle.className='portal-model-placement-subheading';
    placedTitle.textContent='ALREADY PLACED';
    const placedList=document.createElement('div');
    placedList.className='portal-model-placement-list';
    placedList.id='portalModelPlacedList';
    const availableTitle=document.createElement('strong');
    availableTitle.className='portal-model-placement-subheading';
    availableTitle.textContent='AVAILABLE TO PLACE';
    const list=document.createElement('div');
    list.className='portal-model-placement-list';
    list.id='portalModelAvailableList';
    placementPanel.append(heading,status,placedTitle,placedList,availableTitle,list);
    $('#playerView')?.append(placementPanel);
    return placementPanel;
  }

  function renderPlacedModels(placements) {
    if(!placementPanel || placementPanel.hidden) return;
    const list=$('#portalModelPlacedList',placementPanel);
    if(!list) return;
    list.replaceChildren();
    if(!placements.length) {
      const empty=document.createElement('small');
      empty.className='portal-model-placement-empty';
      empty.textContent='Nothing has been placed on this planet yet.';
      list.append(empty);
      return;
    }
    const planetId=getCurrentPlanetId();
    for(const placement of placements) {
      const row=document.createElement('div');
      row.className='portal-model-placement-row';
      const details=document.createElement('div');
      const name=document.createElement('strong');
      name.textContent=placement.name;
      const meta=document.createElement('small');
      meta.textContent=categoryLabel(placement.category)+' · by '+placement.creator;
      details.append(name,meta);
      row.append(details);
      if(placement.canRemove) {
        const remove=document.createElement('button');
        remove.type='button';
        remove.className='portal-model-remove-button';
        remove.textContent='Remove';
        remove.addEventListener('click',async()=>{
          remove.disabled=true;
          try {
            await api('/api/universe/planets/'+encodeURIComponent(planetId)+'/models/'+encodeURIComponent(placement.id),{method:'DELETE'});
            const fresh=await refreshPlanetPlacements();
            const status=$('#portalModelPlacementStatus',placementPanel);
            if(status) status.textContent=placement.name+' removed from this planet.';
          } catch(error) {
            const status=$('#portalModelPlacementStatus',placementPanel);
            if(status) status.textContent=error.message||'Could not remove this model.';
          } finally { remove.disabled=false; }
        });
        row.append(remove);
      }
      list.append(row);
    }
  }

  async function refreshPlanetPlacements() {
    const planetId=getCurrentPlanetId();
    if(!planetId) return [];
    const data=await api('/api/universe/planets/'+encodeURIComponent(planetId)+'/models');
    const placements=Array.isArray(data.placements)?data.placements:[];
    onPlacementsUpdated(placements);
    renderPlacedModels(placements);
    return placements;
  }

  async function openPlacementPanel() {
    const planetId=getCurrentPlanetId();
    const panel=ensurePlacementPanel();
    panel.hidden=false;
    const status=$('#portalModelPlacementStatus',panel);
    const list=$('#portalModelAvailableList',panel);
    list.replaceChildren();
    if(!planetId) { status.textContent='Model placement is available inside Portal planets only.'; return; }
    if(!getToken()) { status.textContent='Sign in to place approved models.'; return; }
    status.textContent='Checking this planet’s permissions…';
    try {
      await refreshPlanetPlacements();
      const data=await api('/api/universe/planets/'+encodeURIComponent(planetId)+'/models/available');
      const models=Array.isArray(data.models)?data.models:[];
      if(!models.length) {
        status.textContent=data.canPlace
          ? 'No approved models are in your library yet. Upload one from Creator and wait for approval.'
          : 'This planet has community models disabled. Only its owner can enable them.';
        return;
      }
      status.textContent='Select an approved model. Portal will place it a few metres in front of you.';
      for(const model of models) {
        const button=document.createElement('button');
        button.type='button';
        button.className='portal-model-placement-choice';
        const strong=document.createElement('strong');
        strong.textContent=model.name;
        const small=document.createElement('small');
        small.textContent=categoryLabel(model.category)+' · '+model.animationCount+' animation(s) · by '+model.creator;
        button.append(strong,small);
        button.addEventListener('click',async()=>{
          button.disabled=true;
          try {
            const transform=getPlayerTransform();
            if(!transform || !Array.isArray(transform.position)) throw new Error('Your current player position is unavailable.');
            const yaw=Number(transform.yaw)||0;
            const position=[
              Number(transform.position[0])+Math.sin(yaw)*3,
              Number(transform.position[1])-0.9,
              Number(transform.position[2])-Math.cos(yaw)*3
            ];
            await api('/api/universe/planets/'+encodeURIComponent(planetId)+'/models',{
              method:'POST',body:JSON.stringify({modelId:model.id,position,yaw,scale:1})
            });
            await refreshPlanetPlacements();
            status.textContent=model.name+' placed in this planet.';
          } catch(error) { status.textContent=error.message||'Could not place this model.'; }
          finally { button.disabled=false; }
        });
        list.append(button);
      }
    } catch(error) { status.textContent=error.message||'Could not load approved models for this planet.'; }
  }

  window.addEventListener('resize',resizePreview);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && previewRenderer && previewGroup) resizePreview();});

  return { refresh,openPlacementPanel,refreshPlanetPlacements,closePlacementPanel:()=>{if(placementPanel)placementPanel.hidden=true;} };
}
