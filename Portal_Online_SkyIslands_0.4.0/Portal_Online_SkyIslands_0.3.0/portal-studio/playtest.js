import { parseScene } from './js/scene.js';
import { createPlayer, stepPlayer } from './js/player-runtime.js';
import { PortalRenderer } from './js/renderer.js';

const $ = (id) => document.getElementById(id);
const canvas = $('gameCanvas');
const keys = new Set();
let player, renderer, scene, previousTime = 0, lookX = 0, lookY = 0, lookPointer = null, lastLook = null;
function showError(message) {
  const panel=$('errorPanel');
  panel.textContent=message;
  panel.hidden=false;
}
function inputState() {
  const left=keys.has('KeyA')||keys.has('ArrowLeft');
  const right=keys.has('KeyD')||keys.has('ArrowRight');
  const forward=keys.has('KeyW')||keys.has('ArrowUp');
  const back=keys.has('KeyS')||keys.has('ArrowDown');
  return {
    moveX:(right?1:0)-(left?1:0),
    moveZ:(forward?1:0)-(back?1:0),
    jump:keys.has('Space'),
    lookX,lookY
  };
}
function frame(time) {
  if(!renderer||!scene||!player) return;
  const dt=Math.max(0,Math.min(.05,(time-previousTime)/1000||0));
  previousTime=time;
  const input=inputState();
  lookX=0;lookY=0;
  player=stepPlayer(scene,player,input,dt);
  renderer.render(scene,player,dt,[]);
  requestAnimationFrame(frame);
}
async function start() {
  try {
    const source=await window.portalStudio.getPlaytestScene();
    if(typeof source!=='string'||!source.trim()) throw new Error('Studio did not provide a world to play.');
    scene=parseScene(source);
    if(!scene.entities.some(e=>e.active&&!/^Spawn(?:\\s+\\d+)?$/i.test(e.name))) {
      $('playStatus').textContent='EMPTY WORLD';
    }
    player=createPlayer(scene);
    renderer=new PortalRenderer(canvas);
    $('playStatus').textContent='PLAYTEST RUNNING';
    requestAnimationFrame(frame);
  } catch(error) {
    showError(error.message||'Could not start this playtest.');
  }
}
window.addEventListener('keydown',event=>{
  if(['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.code)) event.preventDefault();
  keys.add(event.code);
  if(event.code==='Escape') window.close();
});
window.addEventListener('keyup',event=>keys.delete(event.code));
window.addEventListener('blur',()=>keys.clear());
canvas.addEventListener('contextmenu',event=>event.preventDefault());
canvas.addEventListener('pointerdown',event=>{
  lookPointer=event.pointerId;lastLook={x:event.clientX,y:event.clientY};
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove',event=>{
  if(event.pointerId!==lookPointer||!lastLook) return;
  lookX+=(event.clientX-lastLook.x)*.32;
  lookY+=(event.clientY-lastLook.y)*.32;
  lastLook={x:event.clientX,y:event.clientY};
});
const releaseLook=event=>{if(event.pointerId===lookPointer){lookPointer=null;lastLook=null;}};
canvas.addEventListener('pointerup',releaseLook);
canvas.addEventListener('pointercancel',releaseLook);
$('closeButton').addEventListener('click',()=>window.close());
void start();
