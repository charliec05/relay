const { contextBridge, ipcRenderer }=require('electron')
contextBridge.exposeInMainWorld('relayDesktop',{
  pickProject:()=>ipcRenderer.invoke('relay:pick'),
  openBrowser:()=>ipcRenderer.invoke('relay:browser'),
  updates:command=>ipcRenderer.invoke('relay:updates',command),
  onShowUpdates:fn=>{
    const listener=()=>fn()
    ipcRenderer.on('relay:show-updates',listener)
    return ()=>ipcRenderer.removeListener('relay:show-updates',listener)
  },
  onUpdate:fn=>{
    const listener=(_,state)=>fn(state)
    ipcRenderer.on('relay:update-state',listener)
    return ()=>ipcRenderer.removeListener('relay:update-state',listener)
  }
})
