const {app,BrowserWindow,dialog,ipcMain,Menu,Tray,nativeImage,shell,session}=require('electron')
const {join,delimiter}=require('node:path')
const {homedir}=require('node:os')
const {createUpdates}=require('./updates.cjs')
const {createPreviewUpdates}=require('./preview-updates.cjs')
const {createDownloader}=require('./preview-download.cjs')
const {relayPreviewPublicKey,relayPreviewUniversal}=require('../package.json')
const isMac=process.platform==='darwin'
let service,url,updates,windowRef,tray,quitting=false,ending=false

app.setName('Relay')
app.enableSandbox()
if(!app.requestSingleInstanceLock())app.quit()
else {
  app.on('second-instance',showWindow)
  app.on('activate',showWindow)
  app.on('window-all-closed',()=>{if(!isMac&&!tray)app.quit()})
  app.on('before-quit',event=>{
    quitting=true
    if(!service||ending)return
    event.preventDefault()
    ending=true
    updates?.dispose()
    service.shutdown().finally(()=>app.quit())
  })
  app.whenReady().then(launch).catch(error=>{
    dialog.showErrorBox('Relay could not start',error.message)
    app.quit()
  })
}

function showWindow(){
  if(!url || quitting)return
  if(!windowRef || windowRef.isDestroyed())createWindow()
  else {
    if(windowRef.isMinimized())windowRef.restore()
    windowRef.show()
    windowRef.focus()
  }
}
function createWindow(){
  const win=windowRef=new BrowserWindow({
    title:'Relay',width:1180,height:800,minWidth:730,minHeight:510,
    backgroundColor:'#ffffff',show:false,autoHideMenuBar:!isMac,
    icon:join(__dirname,'icon.png'),
    webPreferences:{
      preload:join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,
      sandbox:true,webSecurity:true,webviewTag:false,devTools:!app.isPackaged
    }
  })
  win.webContents.on('will-navigate',(event,link)=>{
    if(link!==url+'/')event.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({url:link})=>{
    try { if(new URL(link).protocol==='https:')void shell.openExternal(link).catch(()=>{}) }catch{}
    return {action:'deny'}
  })
  win.once('ready-to-show',()=>win.show())
  win.on('close',event=>{
    if(!quitting && (service.hasSchedules() || service.isBusy()) && (tray||isMac)){
      event.preventDefault()
      win.hide()
    }
  })
  win.once('closed',()=>{
    windowRef=null
    if(!isMac&&!quitting)app.quit()
  })
  win.loadURL(url).catch(error=>{
    if(!quitting)dialog.showErrorBox('Relay could not load',error.message)
  })
}

function handle(name,fn){
  ipcMain.handle('relay:'+name,(event,...args)=>{
    if(!windowRef||windowRef.isDestroyed()||event.sender!==windowRef.webContents||
      event.senderFrame!==windowRef.webContents.mainFrame || event.senderFrame.url!==url+'/')
      throw Error('This action requires the local Relay window.')
    return fn(...args)
  })
}
async function launch(){
  process.env.RELAY_PORT='0'
  process.env.RELAY_DATA_DIR=join(app.getPath('userData'),'workspace')
  if(process.platform!=='win32'){
    process.env.PATH=[process.env.PATH,join(homedir(),'.local/bin'),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'].filter(Boolean).join(delimiter)
  }
  service=await import('../server/main.mjs')
  url=await service.ready
  if(quitting)return
  session.defaultSession.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false))
  session.defaultSession.setPermissionCheckHandler(()=>false)
  const updateOptions={
    app,busy:service.isBusy,
    notify:state=>{
      if(windowRef&&!windowRef.isDestroyed())windowRef.webContents.send('relay:update-state',state)
    }
  }
  if(app.isPackaged && relayPreviewPublicKey){
    updates=createPreviewUpdates({
      ...updateOptions,key:relayPreviewPublicKey,universal:relayPreviewUniversal,
      download:createDownloader(session.fromPartition('relay-preview-downloads',{cache:false})),
      openPath:file=>shell.openPath(file)
    })
  }else{
    updates=createUpdates({...updateOptions,autoUpdater:require('electron-updater').autoUpdater})
  }
  handle('updates',command=>command==='state'?updates.state():updates.action(command))
  handle('browser',()=>shell.openExternal(url+'/'))
  handle('pick',async()=>{
    const result=await dialog.showOpenDialog(windowRef,{title:'Choose a Git repository',properties:['openDirectory']})
    return result.filePaths[0]||''
  })
  const menu=[
    {label:'Show Relay',click:showWindow},
    {label:'Open in browser',click:()=>shell.openExternal(url+'/')},
    {type:'separator'},
    {label:'Quit Relay',click:()=>app.quit()}
  ]
  try {
    const size=isMac?18:24
    tray=new Tray(nativeImage.createFromPath(join(__dirname,'icon.png')).resize({width:size,height:size}))
    tray.setContextMenu(Menu.buildFromTemplate(menu))
    tray.setToolTip('Relay')
    if(!isMac)tray.on('click',showWindow)
  }catch{tray=null}
  const actions=[
    {label:'Open in browser',click:()=>shell.openExternal(url+'/')},
    {label:'Check for updates…',click:()=>{
      showWindow()
      const contents=windowRef.webContents
      const show=()=>contents.send('relay:show-updates')
      if(contents.isLoadingMainFrame())contents.once('did-finish-load',show)
      else show()
      updates.action('check').catch(()=>{})
    }},
    {type:'separator'},
    ...(isMac?[{role:'hide'},{role:'hideOthers'},{type:'separator'}]:[]),
    {role:'quit'}
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'Relay',submenu:actions},{role:'editMenu'},
    {label:'View',submenu:[{role:'reload'},{role:'resetZoom'},{role:'zoomIn'},{role:'zoomOut'},{role:'togglefullscreen'}]},
    {role:'windowMenu'}
  ]))
  createWindow()
  // Isolated packaging checks use a temporary user-data-dir and never send prompts.
  if(process.argv.includes('--relay-smoke-test')){
    const win=windowRef
    win.webContents.once('did-finish-load',async()=>{
      try{
        const state=await win.webContents.executeJavaScript(`(async()=>{
          const status=await window.relayDesktop.updates('state')
          const response=await fetch('/api/state',{headers:{'X-Relay':'1'}})
          const db=await response.json()
          return {status:status.status,agentCount:db.agents.length,web:!!document.querySelector('[data-do="schedules"]')}
        })()`)
        if(process.argv.includes('--relay-check-preview') && relayPreviewPublicKey){
          const result=await updates.action('check')
          state.updateCheck=result.status
          if(!['current','available'].includes(result.status))process.exitCode=1
        }
        console.log('Relay desktop smoke',JSON.stringify(state))
        if(!state.web||!state.agentCount)process.exitCode=1
      }catch(error){console.error(error.message);process.exitCode=1}
      app.quit()
    })
  }
}
