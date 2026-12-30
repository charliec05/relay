import {$,esc,icon,modal,notify} from './base.js'

const desktop=window.relayDesktop
let snapshot
export function initDesktop(){
  if(!desktop)return
  document.body.classList.add('desktop')
  const update=state=>{
    snapshot=state
    const badge=$('#update-badge')
    const show=['available','downloaded','downloading'].includes(state.status)
    badge.hidden=!show
    if(show){
      const text=state.status==='downloaded'?'Restart to update':state.status==='downloading'?'Downloading '+(state.percent??0)+'%':'Update available'
      badge.innerHTML=icon('download',16)+esc(text)
    }
    if($('#dialog').open && $('#updates-panel'))draw()
  }
  desktop.onUpdate(update)
  desktop.updates('state').then(update).catch(()=>notify('Unable to check the desktop version.'))
}
function draw(){
  const {status,version,current,message,percent}=snapshot||{}
  const action=({available:'download',downloaded:'install',idle:'check',current:'check',error:'check'})[status]
  const title=({download:'Download update',install:'Restart and install',check:'Check for updates'})[action]
  $('#updates-panel').innerHTML=`<div class="app-version"><img src="/relay.svg" width="42" alt=""><div><strong>Relay ${esc(current||'')}</strong><p>Desktop app</p></div></div>
    <div>${version?'<strong>Version '+esc(version)+'</strong>':''}<p>${esc(message||'Reading update status…')}</p></div>
    ${status==='downloading'?`<progress aria-label="Update progress" value="${Number(percent)||0}" max="100"></progress>`:''}
    ${status==='downloaded'?'<p>Save drafts first. Reconnect API keys after the restart.</p>':''}
    <div class="end"><button class="soft" data-do="browser">${icon('globe',15)}Open in browser</button>
    ${action?`<button class="primary" id="update-action">${title}</button>`:''}</div>`
  const btn=$('#update-action')
  if(btn)btn.onclick=async()=>{
    btn.disabled=true
    try{
      snapshot=await desktop.updates(action)
      if($('#updates-panel'))draw()
    }catch{notify('Relay could not complete the update.')}
    finally{btn.disabled=false}
  }
}
export function showUpdates(){
  if(!desktop)return
  modal('Desktop updates','<div id="updates-panel" class="pad stack"></div>')
  draw()
}
