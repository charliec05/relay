import {$,esc,icon,modal,notify} from './base.js'

const desktop=window.relayDesktop
let snapshot
function installLabel({channel,platform}){
  if(channel==='preview'){
    if(platform==='darwin')return 'Open disk image'
    if(platform==='win32')return 'Open installer'
  }
  return 'Restart and install'
}
function previewNote(platform){
  const note={
    darwin:'Apple has not notarized this preview. Open the disk image and drag Relay into Applications.',
    win32:'This preview installer has no Windows publisher signature.',
    linux:'Relay closes and restarts only when you choose Restart and install.'
  }[platform]
  return 'Relay verifies the release signature and the downloaded file.'+(note?' '+note:'')
}
function update(state){
  snapshot=state
  const badge=$('#update-badge')
  badge.hidden=!['available','downloaded','downloading'].includes(state.status)
  if(!badge.hidden){
    const ready=state.channel==='preview'?installLabel(state):'Restart to update'
    const text=state.status==='downloaded'?ready:state.status==='downloading'?'Downloading '+(state.percent??0)+'%':'Update available'
    badge.innerHTML=icon('download',16)+esc(text)
  }
  if($('#dialog').open && $('#updates-panel'))draw()
}
export function initDesktop(){
  if(!desktop)return
  document.body.classList.add('desktop')
  desktop.onUpdate(update)
  desktop.onShowUpdates?.(showUpdates)
  desktop.updates('state').then(update).catch(()=>notify('Unable to check the desktop version.'))
}
function draw(){
  const state=snapshot||{}
  const {status,version,current,message,percent,channel,platform}=state
  const preview=channel==='preview'
  const action=({available:'download',downloaded:'install',idle:'check',current:'check',error:'check'})[status]
  const title=({download:'Download update',install:installLabel(state),check:'Check for updates'})[action]
  $('#updates-panel').innerHTML=`<div class="app-version"><img src="/relay.svg" width="42" alt=""><div><strong>Relay ${esc(current||'')}</strong><p>${preview?'Desktop preview':'Desktop app'}</p></div></div>
    <div>${version?'<strong>Version '+esc(version)+'</strong>':''}<p>${esc(message||'Reading update status…')}</p></div>
    ${status==='downloading'?`<progress aria-label="Update progress" value="${Number(percent)||0}" max="100"></progress>`:''}
    ${preview && ['available','downloading','downloaded'].includes(status)?'<p>'+esc(previewNote(platform))+'</p>':''}
    ${status==='downloaded'?'<p>Save drafts first. Reconnect API keys after the restart.</p>':''}
    <div class="end"><button class="soft" data-do="browser">${icon('globe',15)}Open in browser</button>
    ${action?`<button class="primary" id="update-action">${title}</button>`:''}</div>`
  const btn=$('#update-action')
  if(btn)btn.onclick=async()=>{
    btn.disabled=true
    try{
      update(await desktop.updates(action))
    }catch{notify('Relay could not complete the update.')}
    finally{btn.disabled=false}
  }
}
export function showUpdates(){
  if(!desktop)return
  modal('Desktop updates','<div id="updates-panel" class="pad stack"></div>')
  draw()
}
