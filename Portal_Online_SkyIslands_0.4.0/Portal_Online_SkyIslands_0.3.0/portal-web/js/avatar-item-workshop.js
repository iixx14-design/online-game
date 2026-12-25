import { PortalRenderer } from './renderer.js';

const $ = (selector) => document.querySelector(selector);
const DEFAULT_AVATAR = Object.freeze({
  face:'face-classic', hair:'hair-short', torso:'torso-portal-tee',
  pants:'pants-classic', accessory:'accessory-none'
});
const LABELS = Object.freeze({
  face:'Face', hair:'Hair', torso:'Torso', pants:'Pants', accessory:'Accessory'
});
const STYLES = Object.freeze({
  face:[['smile','Classic smile'],['wink','Wink'],['cool','Cool shades'],['sleepy','Sleepy']],
  hair:[['short','Short'],['swept','Swept fringe'],['spiky','Spiky'],['curly','Curly']],
  torso:[['tee','T-shirt'],['hoodie','Hoodie'],['bomber','Bomber jacket']],
  pants:[['classic','Classic'],['cargo','Cargo'],['track','Track']],
  accessory:[['cap','Cap'],['headphones','Headphones'],['halo','Halo'],['headband','Headband']]
});
const FEES = Object.freeze({ face:10, hair:10, torso:25, pants:25, accessory:25 });
const svgNS = 'http://www.w3.org/2000/svg';

export function initAvatarItemWorkshop({ getToken, onChanged = () => {} }) {
  const category = $('#avatarItemCategory');
  const style = $('#avatarItemStyle');
  const canvas = $('#avatarItemPreviewCanvas');
  const status = $('#avatarItemStatus');
  const mineHost = $('#myAvatarItems');
  const queueHost = $('#avatarItemModerationQueue');
  const moderationPanel = $('#creatorAvatarModerationPanel');
  const saveButton = $('#avatarItemSaveDraftButton');
  const submitButton = $('#avatarItemSubmitButton');
  const resetButton = $('#avatarItemResetButton');
  let activeDraftId = '';
  let busy = false;
  let renderer = null;
  let frame = 0;
  let lastFrame = 0;
  let yaw = -.18;
  let dragging = false;
  let lastPointerX = 0;
  let ownItems = [];

  function setStatus(message = '', kind = '') {
    status.textContent = message;
    status.classList.toggle('error', kind === 'error');
    status.classList.toggle('success', kind === 'success');
  }

  function selectedStyle() { return style.value; }
  function selectedCategory() { return category.value; }
  function selectedColor() { return $('#avatarItemColor').value; }
  function selectedSecondary() { return $('#avatarItemSecondaryColor').value; }

  function updateStyles() {
    const choices = STYLES[selectedCategory()] || STYLES.accessory;
    const previous = selectedStyle();
    style.replaceChildren();
    for (const [value, label] of choices) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      style.append(option);
    }
    style.value = choices.some(([value]) => value === previous) ? previous : choices[0][0];
    renderPreview();
    updateFeeText();
  }

  function updateFeeText() {
    const fee = FEES[selectedCategory()] || 25;
    $('#avatarItemFee').textContent = 'Review fee: ' + fee + ' Bytes. Drafts and previews are free; the fee is reserved when you submit and refunded if rejected.';
  }

  function draftPayload() {
    return {
      name:$('#avatarItemName').value.trim(),
      description:$('#avatarItemDescription').value.trim(),
      category:selectedCategory(),
      style:selectedStyle(),
      color:selectedColor(),
      secondaryColor:selectedSecondary(),
      priceBytes:Number($('#avatarItemPrice').value)
    };
  }

  function previewItemId(payload) {
    return 'ugc_' + payload.category + '_' + payload.style + '_'
      + payload.color.slice(1).toLowerCase() + '_'
      + payload.secondaryColor.slice(1).toLowerCase() + '_00000000';
  }

  function drawPreviewFrame(now) {
    frame = 0;
    if (document.hidden || $('#creatorView').hidden || !canvas) return;
    if (!renderer) {
      try { renderer = new PortalRenderer(canvas); }
      catch (error) {
        setStatus(error.message || 'The 3D item preview could not start.', 'error');
        return;
      }
    }
    const dt = lastFrame ? Math.min((now - lastFrame) / 1000, .05) : 1 / 60;
    lastFrame = now;
    const payload = draftPayload();
    const avatar = { ...DEFAULT_AVATAR, [payload.category]:previewItemId(payload) };
    renderer.renderAvatarPreview(avatar, yaw, dt);
    frame = requestAnimationFrame(drawPreviewFrame);
  }

  function startPreview() {
    if (!frame) {
      lastFrame = 0;
      frame = requestAnimationFrame(drawPreviewFrame);
    }
  }

  function stopPreview() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    lastFrame = 0;
  }

  function renderPreview() {
    if (!canvas) return;
    if (!frame && !$('#creatorView').hidden) startPreview();
  }

  async function api(url, options = {}) {
    const token = getToken();
    if (!token) throw new Error('Sign in to create and publish avatar items.');
    const response = await fetch(url, {
      ...options,
      headers:{
        ...(options.headers || {}),
        Authorization:'Bearer ' + token,
        ...(options.body ? {'Content-Type':'application/json'} : {})
      },
      cache:'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Portal could not complete that request.');
    return data;
  }

  function emptyMessage(message) {
    const p = document.createElement('p');
    p.className = 'creator-muted';
    p.textContent = message;
    return p;
  }

  function makeButton(text, variant, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button ' + variant;
    button.textContent = text;
    button.addEventListener('click', handler);
    return button;
  }

  function editItem(item) {
    activeDraftId = item.id;
    $('#avatarItemName').value = item.name;
    $('#avatarItemDescription').value = item.description || '';
    category.value = item.category;
    updateStyles();
    style.value = item.style;
    $('#avatarItemColor').value = item.color;
    $('#avatarItemSecondaryColor').value = item.secondaryColor;
    $('#avatarItemPrice').value = String(item.priceBytes);
    $('#avatarItemEditorTitle').textContent = 'Edit ' + item.name;
    $('#avatarItemSaveDraftButton').textContent = 'Save changes';
    saveButton.disabled = false;
    submitButton.disabled = false;
    setStatus(item.status === 'rejected'
      ? 'This item was rejected. Edit it and save it as a new draft before resubmitting.'
      : 'Editing your private draft. Changes are not published until review approval.');
    renderPreview();
    $('#avatarItemName').focus({preventScroll:true});
  }

  function clearEditor() {
    activeDraftId = '';
    $('#avatarItemName').value = '';
    $('#avatarItemDescription').value = '';
    category.value = 'hair';
    updateStyles();
    style.value = 'swept';
    $('#avatarItemColor').value = '#49352E';
    $('#avatarItemSecondaryColor').value = '#B1F4F4';
    $('#avatarItemPrice').value = '100';
    $('#avatarItemEditorTitle').textContent = 'Create an avatar item';
    saveButton.textContent = 'Save draft';
    submitButton.disabled = true;
    setStatus('Ready to create. Your draft stays private until you submit it for review.');
    renderPreview();
  }

  function renderOwnItems(items) {
    ownItems = items;
    mineHost.replaceChildren();
    if (!items.length) {
      mineHost.append(emptyMessage('You have no avatar items yet. Create your first item above.'));
      return;
    }
    for (const item of items) {
      const row = document.createElement('article');
      row.className = 'avatar-item-draft-row';
      const swatch = document.createElement('span');
      swatch.className = 'avatar-item-draft-swatch';
      swatch.style.background = 'linear-gradient(135deg,' + item.color + ',' + item.secondaryColor + ')';
      const details = document.createElement('div');
      details.className = 'avatar-item-draft-details';
      const name = document.createElement('strong');
      name.textContent = item.name;
      const meta = document.createElement('small');
      meta.textContent = LABELS[item.category] + ' · ' + item.style + ' · ' + Number(item.priceBytes).toLocaleString() + ' B · ' + item.status;
      details.append(name,meta);
      if (item.moderatorNote) {
        const note = document.createElement('small');
        note.className = 'avatar-item-review-note';
        note.textContent = 'Review note: ' + item.moderatorNote;
        details.append(note);
      }
      const actions = document.createElement('div');
      actions.className = 'avatar-item-row-actions';
      if (item.status === 'draft' || item.status === 'rejected') {
        actions.append(makeButton('Edit','button-secondary',() => editItem(item)));
      }
      if (item.status === 'draft') {
        actions.append(makeButton('Submit','button-primary',() => submitDraft(item)));
      }
      if (['draft','rejected','pending'].includes(item.status)) {
        actions.append(makeButton(item.status === 'pending' ? 'Cancel request' : 'Delete','button-quiet',() => deleteItem(item)));
      }
      row.append(swatch,details,actions);
      mineHost.append(row);
    }
  }

  function miniPreview(item) {
    const svg = document.createElementNS(svgNS,'svg');
    svg.setAttribute('viewBox','0 0 120 90');
    svg.setAttribute('class','avatar-review-mini');
    svg.setAttribute('aria-label',item.name + ' preview');
    const el = (tag,attrs) => {
      const node = document.createElementNS(svgNS,tag);
      for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
      svg.append(node);
    };
    if (item.category === 'face') {
      el('circle',{cx:60,cy:43,r:28,fill:item.color});
      el('circle',{cx:50,cy:39,r:3,fill:'#20283b'});
      el('circle',{cx:70,cy:39,r:3,fill:'#20283b'});
      el('path',{d:'M50 54 Q60 62 70 54',fill:'none',stroke:'#20283b','stroke-width':3,'stroke-linecap':'round'});
    } else if (item.category === 'hair') {
      el('circle',{cx:60,cy:55,r:24,fill:'#D9A780'});
      if (item.style === 'spiky') el('path',{d:'M32 49 L38 16 L53 35 L61 10 L70 35 L84 18 L90 51 Z',fill:item.color});
      else if (item.style === 'curly') {
        for (const [x,y] of [[40,39],[50,29],[62,25],[74,30],[83,40]]) el('circle',{cx:x,cy:y,r:12,fill:item.color});
      } else el('path',{d:'M34 51 Q28 15 61 19 Q91 20 86 52 L72 43 L48 43 Z',fill:item.color});
    } else if (item.category === 'torso') {
      el('rect',{x:30,y:15,width:60,height:64,rx:10,fill:item.color});
      el('rect',{x:43,y:48,width:34,height:17,rx:5,fill:item.secondaryColor});
    } else if (item.category === 'pants') {
      el('path',{d:'M34 12 H86 L82 79 H62 L60 42 L56 79 H36 Z',fill:item.color});
      el('rect',{x:58,y:12,width:4,height:66,fill:item.secondaryColor});
    } else {
      el('ellipse',{cx:60,cy:47,rx:35,ry:14,fill:'none',stroke:item.color,'stroke-width':8});
      el('path',{d:'M27 43 Q30 12 60 14 Q90 12 93 43',fill:'none',stroke:item.secondaryColor,'stroke-width':7,'stroke-linecap':'round'});
    }
    return svg;
  }

  function renderModerationQueue(items) {
    moderationPanel.hidden = false;
    queueHost.replaceChildren();
    if (!items.length) {
      queueHost.append(emptyMessage('No avatar items are waiting for review.'));
      return;
    }
    for (const item of items) {
      const card = document.createElement('article');
      card.className = 'avatar-item-moderation-card';
      const previewWrap = document.createElement('div');
      previewWrap.className = 'avatar-item-review-preview';
      previewWrap.append(miniPreview(item));
      const body = document.createElement('div');
      body.className = 'avatar-item-review-details';
      const title = document.createElement('h3');
      title.textContent = item.name;
      const meta = document.createElement('p');
      meta.textContent = 'By ' + item.creator + ' · ' + LABELS[item.category] + ' · ' + Number(item.priceBytes).toLocaleString() + ' B listing price · ' + Number(item.feeBytes).toLocaleString() + ' B review fee';
      const description = document.createElement('p');
      description.textContent = item.description || 'No description supplied.';
      const buttons = document.createElement('div');
      buttons.className = 'avatar-item-row-actions';
      buttons.append(
        makeButton('Approve and publish','button-primary',() => reviewItem(item,'approve')),
        makeButton('Reject','button-secondary',() => reviewItem(item,'reject'))
      );
      body.append(title,meta,description,buttons);
      card.append(previewWrap,body);
      queueHost.append(card);
    }
  }

  async function loadMine() {
    const result = await api('/api/creator/avatar-items');
    renderOwnItems(result.items || []);
  }

  async function loadModeration() {
    try {
      const result = await api('/api/creator/moderation/avatar-items');
      renderModerationQueue(result.items || []);
    } catch (error) {
      moderationPanel.hidden = true;
      if (error.message.includes('Moderator access')) return;
      throw error;
    }
  }

  async function refresh() {
    if (!getToken()) {
      mineHost.replaceChildren(emptyMessage('Sign in to save and publish avatar items.'));
      moderationPanel.hidden = true;
      setStatus('Sign in to use the avatar item workshop.');
      stopPreview();
      return;
    }
    startPreview();
    try {
      await Promise.all([loadMine(),loadModeration()]);
    } catch (error) {
      setStatus(error.message || 'Could not load your avatar items.','error');
    }
  }

  async function saveDraft() {
    if (busy) return null;
    const payload = draftPayload();
    if (!payload.name || payload.name.length < 3) {
      setStatus('Give your avatar item a name of at least 3 characters.','error');
      $('#avatarItemName').focus();
      return null;
    }
    if (!Number.isSafeInteger(payload.priceBytes) || payload.priceBytes < 1 || payload.priceBytes > 1000000) {
      setStatus('Choose a listing price between 1 and 1,000,000 Bytes.','error');
      return null;
    }
    busy = true;
    saveButton.disabled = submitButton.disabled = true;
    setStatus('Saving your private draft…');
    try {
      const result = await api('/api/creator/avatar-items',{
        method:'POST',
        body:JSON.stringify({...payload,...(activeDraftId ? {id:activeDraftId} : {})})
      });
      activeDraftId = result.item.id;
      saveButton.textContent = 'Save changes';
      setStatus(result.message || 'Draft saved. It is not public yet.','success');
      await loadMine();
      return result.item;
    } catch (error) {
      setStatus(error.message || 'Could not save your draft.','error');
      return null;
    } finally {
      busy = false;
      saveButton.disabled = false;
      submitButton.disabled = !activeDraftId;
    }
  }

  async function submitDraft(item) {
    if (!item?.id || busy) return;
    busy = true;
    saveButton.disabled = submitButton.disabled = true;
    const fee = FEES[item.category] || 25;
    setStatus('Submitting for review. ' + fee + ' Bytes will be reserved…');
    try {
      await api('/api/creator/avatar-items/' + encodeURIComponent(item.id) + '/submit',{method:'POST',body:'{}'});
      if (activeDraftId === item.id) clearEditor();
      setStatus(item.name + ' is now waiting for Portal review. It is not in the shop yet.','success');
      await refresh();
      onChanged();
    } catch (error) {
      setStatus(error.message || 'Could not submit this item.','error');
    } finally {
      busy = false;
      saveButton.disabled = false;
      submitButton.disabled = !activeDraftId;
    }
  }

  async function deleteItem(item) {
    if (!item?.id || busy) return;
    const promptText = item.status === 'pending'
      ? 'Cancel this review request? Any reserved review fee will be returned.'
      : 'Delete this avatar item?';
    if (!window.confirm(promptText)) return;
    busy = true;
    try {
      const result = await api('/api/creator/avatar-items/' + encodeURIComponent(item.id),{method:'DELETE'});
      if (activeDraftId === item.id) clearEditor();
      setStatus(result.refunded ? 'Request cancelled. ' + result.refunded + ' Bytes returned to your wallet.' : 'Avatar item removed.','success');
      await refresh();
      onChanged();
    } catch (error) {
      setStatus(error.message || 'Could not remove this item.','error');
    } finally {
      busy = false;
    }
  }

  async function reviewItem(item, action) {
    if (busy) return;
    const note = action === 'reject'
      ? window.prompt('Reason for rejecting this avatar item:')?.trim() || ''
      : window.prompt('Optional note for the creator:')?.trim() || '';
    if (action === 'reject' && !note) {
      setStatus('A reason is required before rejecting an item.','error');
      return;
    }
    busy = true;
    try {
      const result = await api('/api/creator/moderation/avatar-items/' + encodeURIComponent(item.id) + '/' + action,{
        method:'POST',body:JSON.stringify({note})
      });
      setStatus(result.message || 'Review saved.','success');
      await refresh();
      onChanged();
    } catch (error) {
      setStatus(error.message || 'Could not review this avatar item.','error');
    } finally {
      busy = false;
    }
  }

  saveButton.addEventListener('click',() => void saveDraft());
  submitButton.addEventListener('click',async () => {
    if (!activeDraftId) {
      setStatus('Save your item as a draft before submitting it.','error');
      return;
    }
    const saved = await saveDraft();
    if (saved) await submitDraft(saved);
  });
  resetButton.addEventListener('click',clearEditor);
  for (const selector of ['#avatarItemName','#avatarItemDescription','#avatarItemPrice','#avatarItemColor','#avatarItemSecondaryColor']) {
    $(selector).addEventListener('input',renderPreview);
  }
  category.addEventListener('change',() => { updateStyles(); });
  style.addEventListener('change',renderPreview);
  canvas?.addEventListener('pointerdown',event => {
    dragging = true;
    lastPointerX = event.clientX;
    canvas.setPointerCapture?.(event.pointerId);
    canvas.classList.add('is-dragging');
  });
  canvas?.addEventListener('pointermove',event => {
    if (!dragging) return;
    yaw += (event.clientX - lastPointerX) * .012;
    lastPointerX = event.clientX;
  });
  const endDrag = () => { dragging = false; canvas?.classList.remove('is-dragging'); };
  canvas?.addEventListener('pointerup',endDrag);
  canvas?.addEventListener('pointercancel',endDrag);
  canvas?.addEventListener('lostpointercapture',endDrag);
  document.addEventListener('visibilitychange',() => {
    if (document.hidden || $('#creatorView').hidden) stopPreview();
    else startPreview();
  });
  updateStyles();
  clearEditor();
  return { refresh, stopPreview, startPreview };
}
