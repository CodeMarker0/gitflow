import * as v from 'vscode'
import {randomBytes,createHash} from 'node:crypto'
import {basename,relative,sep} from 'node:path'
import {Git} from './git/cli'
import {metadata,history,authors} from './git/history'
import {review,diff,patch} from './git/review'
import {blame,type Attribution} from './git/blame'
import {relative as ago} from './time'
import {envelope,type Target,type Meta,type Response,type Change} from './protocol'

interface NativeRepo {rootUri:v.Uri;state:{HEAD?:{commit?:string};onDidChange:v.Event<void>}}
interface API {git:{path:string};repositories:NativeRepo[];onDidOpenRepository:v.Event<NativeRepo>;onDidCloseRepository:v.Event<NativeRepo>}
const zh=v.env.language.toLowerCase().startsWith('zh')
const t=(en:string,cn:string)=>zh?cn:en
const error=(e:unknown)=>e instanceof Error?e.message:String(e)
const keyOf=(path:string)=>createHash('sha256').update(path).digest('hex').slice(0,24)
const command='gitflow.'
const here=(cwd:string,file:string)=>relative(cwd,file).split(sep).join('/')
const trust=()=>{if(!v.workspace.isTrusted)throw Error(t('Trust the workspace to run Git.','请先信任工作区再使用 Git。'))}

export function activate(context:v.ExtensionContext){
 const {subscriptions}=context
 let api:API|undefined
 let panel:v.WebviewPanel|undefined,initial:Target|undefined
 const repos=new Map<string,Git>()
 const states=new Map<string,Meta>()
 const jobs=new Map<number,AbortController>()
 let files=new Set<string>()
 const cancel=()=>{for(const job of jobs.values())job.abort();jobs.clear()}
 const send=(res:Response,id=0)=>panel?.webview.postMessage({id,res})
 const remember=(path:string)=>{
  const key=keyOf(path)
  if(!repos.has(key))repos.set(key,new Git(path,api?.git.path,zh))
  return key
 }
 function locate(uri:v.Uri){
  const entry=[...repos.entries()].filter(([,g])=>{const p=here(g.cwd,uri.fsPath);return p!=='..'&&!p.startsWith('../')&&!/^[A-Za-z]:/.test(p)}).sort((a,b)=>b[1].cwd.length-a[1].cwd.length)[0]
  if(!entry)throw Error(t('Open a file in a Git repository.','请打开 Git 仓库内的文件。'))
  return {repo:entry[0],g:entry[1],path:here(entry[1].cwd,uri.fsPath)}
 }
 async function discover(){
  trust()
  api??= (await v.extensions.getExtension('vscode.git')?.activate())?.getAPI(1)
  for(const r of api?.repositories??[])remember(r.rootUri.fsPath)
  for(const dir of v.workspace.workspaceFolders??[]){
   if(dir.uri.scheme!=='file'||repos.has(keyOf(dir.uri.fsPath)))continue
   try{remember(await new Git(dir.uri.fsPath,api?.git.path,zh).line(['rev-parse','--show-toplevel']))}
   catch(e){if(!error(e).includes('not a git repository'))throw e}
  }
 }
 async function init(id=0,target?:Target){
  await discover()
  send({type:'init',zh,repos:[...repos].map(([key,g])=>({key,name:basename(g.cwd)})),target},id)
 }

 const docs=new Map<string,string>()
 subscriptions.push(v.workspace.registerTextDocumentContentProvider('gitflow-blob',{provideTextDocumentContent:uri=>docs.get(uri.toString())??''}),v.workspace.onDidCloseTextDocument(doc=>docs.delete(doc.uri.toString())))
 async function editor(g:Git,f:Change,signal:AbortSignal){
  const blob=async (rev:string|null,file:string,side:string)=>{
   const uri=v.Uri.from({scheme:'gitflow-blob',path:'/'+file,query:keyOf(g.cwd)+'-'+(rev??'empty')+side})
   const text=rev?await g.run(['cat-file','blob',rev+':'+file],{max:8000000,signal}):''
   if(text.includes('\0'))throw Error(t('Binary content','二进制文件'))
   if(docs.size>50)docs.delete(docs.keys().next().value!)
   docs.set(uri.toString(),text)
   return uri
  }
  const left=await blob(f.status==='A'?null:f.base,f.old,'left')
  const right=await blob(f.status==='D'?null:f.tip,f.path,'right')
  signal.throwIfAborted()
  await v.commands.executeCommand('vscode.diff',left,right,basename(f.path)+' · '+f.tip.slice(0,8),{preview:true})
 }

 async function handle(raw:unknown){
  const msg=envelope.safeParse(raw)
  if(!msg.success)return
  const {id,root,req}=msg.data
  if(req.op==='cancel'){jobs.get(req.key)?.abort();return}
  const ctl=new AbortController(),signal=ctl.signal
  jobs.get(id)?.abort();jobs.set(id,ctl)
  const emit=(res:Response)=>{if(!signal.aborted)send(res,id)}
  try{
   trust()
   if(req.op==='init'){const target=initial;initial=undefined;return await init(id,target)}
   const g=repos.get(root)
   if(!g)throw Error(t('Repository closed','仓库已关闭'))
   if(req.op==='meta'){
    const meta=await metadata(g,signal)
    signal.throwIfAborted()
    states.set(root,meta)
    return emit({type:'meta',meta})
   }
   const m=states.get(root)
   if(!m)throw Error('Refresh repository')
   switch(req.op){
    case 'authors':return emit({type:'authors',names:await authors(g,m,signal)})
    case 'log':return await history(g,m,req,signal,emit)
    case 'review':{
      const data=await review(g,req.ids,req.parent,signal)
      signal.throwIfAborted()
      files=new Set(data.files.map(f=>root+JSON.stringify(f)))
      return emit({type:'review',data})
    }
    case 'diff':case 'editor':{
     if(!files.has(root+JSON.stringify(req.file)))throw Error(t('Reselect the commit.','请重新选择提交。'))
     if(req.op==='diff')return emit({type:'diff',...await diff(g,req.file,req.ignore,req.large,signal)})
     await editor(g,req.file,signal);break
    }
    case 'copy':await v.env.clipboard.writeText(req.text);return emit({type:'notice',text:t('Copied','已复制'),refresh:false})
    case 'patch':{
      const uri=await v.window.showSaveDialog({defaultUri:v.Uri.file(g.cwd+'/changes.patch'),filters:{Patch:['patch']}})
      if(uri)await v.workspace.fs.writeFile(uri,await patch(g,req.ids,signal))
      break
    }
    default:throw Error('Unsupported operation')
   }
   emit({type:'notice',text:'',refresh:false})
  }catch(e){emit({type:'error',message:error(e)})}
  finally{if(jobs.get(id)===ctl)jobs.delete(id)}
 }

 function open(target?:Target){
  if(panel){panel.reveal();if(target)void init(0,target);return}
  initial=target
  const dir=v.Uri.joinPath(context.extensionUri,'dist')
  const p=panel=v.window.createWebviewPanel('gitflow.graph','Git Flow',v.ViewColumn.Active,{enableScripts:true,localResourceRoots:[dir],retainContextWhenHidden:true})
  const w=p.webview
  const nonce=randomBytes(18).toString('hex')
  const uri=(file:string)=>w.asWebviewUri(v.Uri.joinPath(dir,file)).toString()
  const listener=w.onDidReceiveMessage(handle)
  p.onDidDispose(()=>{listener.dispose();cancel();states.clear();files.clear();panel=undefined})
  w.html='<!DOCTYPE html><html lang="'+(zh?'zh-CN':'en')+'"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; font-src '+w.cspSource+'; style-src '+w.cspSource+' \'unsafe-inline\'; script-src \'nonce-'+nonce+'\'"><link rel="stylesheet" href="'+uri('style.css')+'"></head><body><div id="app"></div><script type="module" nonce="'+nonce+'" src="'+uri('ui.js')+'"></script></body></html>'
 }
 subscriptions.push({dispose:()=>panel?.dispose()})
 const register=(name:string,run:(uri?:v.Uri)=>unknown)=>subscriptions.push(v.commands.registerCommand(command+name,async uri=>{
  try{await run(uri)}catch(e){void v.window.showErrorMessage('Git Flow · '+error(e))}
 }))
 register('open',()=>open())
 register('history',async uri=>{
  await discover()
  const file=uri??v.window.activeTextEditor?.document.uri
  if(file){const {repo,path}=locate(file);open({repo,path})}else open()
 })

 let pending:AbortController|undefined,timer:NodeJS.Timeout|undefined,last:v.TextEditor|undefined
 const decoration=v.window.createTextEditorDecorationType({after:{color:new v.ThemeColor('descriptionForeground'),margin:'0 0 0 3em',fontStyle:'italic'}})
 const active=()=>{
  const opt=v.workspace.getConfiguration('gitflow').get<string>('inlineBlame','auto')
  return opt==='on'||opt==='auto'&&!v.workspace.getConfiguration('git').get('blame.editorDecoration.enabled',false)
 }
 let cache:{file:string;version:number;first:number;last:number;rows:Map<number,Attribution>}|undefined
 async function lookup(ed:v.TextEditor,signal:AbortSignal){
  trust()
  const doc=ed.document,ln=ed.selection.active.line+1,version=doc.version
  if(doc.isDirty)throw Error(t('Save the file before tracing this line.','请保存后再定位此行。'))
  if(doc.lineCount>150000||doc.offsetAt(doc.lineAt(doc.lineCount-1).range.end)>6000000)throw Error(t('File too large for line attribution.','文件过大，已停用行级定位。'))
  if(!doc.lineAt(ln-1).text.trim())throw Error(t('Choose a non-blank line.','请选中非空白行。'))
  const {path,repo,g}=locate(doc.uri)
  const file=doc.uri.toString()
  if(!cache||cache.file!==file||cache.version!==version||cache.first>ln||cache.last<ln){
   const first=Math.max(1,ln-20),end=Math.min(ln+20,doc.lineCount-(doc.lineAt(doc.lineCount-1).range.isEmpty?1:0))
   const rows=await blame(g,path,first,end,signal)
   signal.throwIfAborted()
   cache={file,version,first,last:end,rows}
  }
  const item=cache.rows.get(ln)
  if(!item||doc.version!==version)throw Error(t('Line is uncommitted or changed.','此行尚未提交或已更改。'))
  return {item,repo,ln}
 }
 function schedule(){
  clearTimeout(timer);pending?.abort()
  if(last&&!last.document.isClosed)last.setDecorations(decoration,[])
  const ed=last=v.window.activeTextEditor
  if(!active()||!ed||ed.document.uri.scheme!=='file'||!v.workspace.isTrusted)return
  const ctl=pending=new AbortController()
  timer=setTimeout(async()=>{
   try{
    const {item,ln}=await lookup(ed,ctl.signal)
    if(ctl.signal.aborted)return
    const hover=new v.MarkdownString()
    hover.appendText(item.author+' · '+item.title+'\n\n')
    hover.appendMarkdown('['+t('Show in commit graph','在提交图中查看此行')+'](command:gitflow.line)')
    hover.isTrusted={enabledCommands:['gitflow.line']}
    const end=ed.document.lineAt(ln-1).range.end
    ed.setDecorations(decoration,[{range:new v.Range(end,end),hoverMessage:hover,renderOptions:{after:{contentText:item.author+' · '+ago(item.date,zh)+' · '+item.title.slice(0,120)}}}])
   }catch{ /* Inline blame stays quiet for unmapped lines. */ }
  },350)
 }
 register('line',async()=>{
  await discover()
  const ed=v.window.activeTextEditor
  if(!ed)return
  const {item,repo}=await lookup(ed,new AbortController().signal)
  open({repo,id:item.id,path:item.path,line:item.line})
 })
 register('toggleBlame',()=>v.workspace.getConfiguration('gitflow').update('inlineBlame',active()?'off':'on',v.ConfigurationTarget.Workspace))
 subscriptions.push(decoration,v.window.onDidChangeTextEditorSelection(schedule),v.window.onDidChangeActiveTextEditor(schedule),v.workspace.onDidChangeConfiguration(schedule),v.workspace.onDidChangeTextDocument(e=>{if(e.document===last?.document)schedule()}),v.workspace.onDidSaveTextDocument(()=>{cache=undefined;schedule()}))
 const watchers=new Map<NativeRepo,v.Disposable>()
 let debounce:NodeJS.Timeout|undefined
 const watch=(r:NativeRepo)=>{
  remember(r.rootUri.fsPath)
  if(watchers.has(r))return
  let head=r.state.HEAD?.commit
  watchers.set(r,r.state.onDidChange(()=>{
    if(head===r.state.HEAD?.commit)return
    head=r.state.HEAD?.commit;cache=undefined;schedule()
    clearTimeout(debounce);debounce=setTimeout(()=>send({type:'refresh'}),450)
  }))
 }
 async function start(){
  await discover()
  if(api){
   api.repositories.forEach(watch)
   subscriptions.push(api.onDidOpenRepository(r=>{watch(r);if(panel)void init();schedule()}),api.onDidCloseRepository(r=>{watchers.get(r)?.dispose();watchers.delete(r);repos.delete(keyOf(r.rootUri.fsPath));if(panel)void init()}))
  }
  schedule()
 }
 subscriptions.push(v.workspace.onDidGrantWorkspaceTrust(()=>void start()),{dispose:()=>{clearTimeout(debounce);clearTimeout(timer);pending?.abort();watchers.forEach(d=>d.dispose())}})
 if(v.workspace.isTrusted)void start().catch(()=>{})
}
