const { RELAY_REPO: source, RELAY_UPDATE_PUBLIC_KEY: key, RELAY_WIN_PUBLISHER: publisher } = process.env
if (source && !/^[\w.-]+\/[\w.-]+$/.test(source)) throw Error('RELAY_REPO must be owner/repository')
if (source && !key) throw Error('Release builds require RELAY_UPDATE_PUBLIC_KEY')
const [owner,repo]=(source||'').split('/')
const local=!source
const preview=process.env.RELAY_PREVIEW==='1'
if (source && preview) throw Error('Choose one update channel')
const previewSettings=preview ? {
  relayPreviewPublicKey: require('./preview-public-key.json'),
  relayPreviewUniversal: process.env.RELAY_MAC_UNIVERSAL==='1'
} : {}
module.exports={
  appId:'io.relayagents.desktop',
  productName:'Relay',
  asar:true,
  npmRebuild:false,
  artifactName:'Relay-${version}-${arch}.${ext}',
  directories:{output:'dist'},
  files:['server/**/*.mjs','web/**/*','desktop/*.cjs','!desktop/build.cjs','desktop/icon.png','THIRD_PARTY.md','LICENSE','package.json'],
  extraMetadata: source ? {relayRepo:source,relayUpdatePublicKey:key} : previewSettings,
  publish:source?[{provider:'github',owner,repo,releaseType:'draft'}]:null,
  mac:{
    category:'public.app-category.developer-tools',icon:'desktop/icon.png',
    target:['dmg','zip'],
    ...(local?{identity:'-',hardenedRuntime:false,notarize:false}:{hardenedRuntime:true,notarize:true})
  },
  win:{
    icon:'desktop/icon.png',target:['nsis'],
    ...(publisher?{publisherName:publisher}:{}),
    ...(local?{signExecutable:false}:{})
  },
  nsis:{oneClick:true,perMachine:false,runAfterFinish:true,deleteAppDataOnUninstall:false},
  linux:{
    target:['AppImage'],executableName:'relay',syncDesktopName:true,category:'Development',icon:'desktop/icon.png',
    maintainer:'Relay',synopsis:'A shared workspace for coding agents'
  }
}
