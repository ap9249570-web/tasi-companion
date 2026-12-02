const {app,BrowserWindow}=require('electron');const fs=require('fs'),path=require('path');
app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,webPreferences:{webSecurity:false}});
w.webContents.on('console-message',(e,l,m)=>console.log('page:',m));
await w.loadFile(path.join(__dirname,'index.html'));
while(!await w.webContents.executeJavaScript('window.ready===true'))await new Promise(r=>setTimeout(r,200));
const [mode,arg,out]=process.argv.slice(2).filter(a=>!a.startsWith('--')&&!a.endsWith('run.js')&&a!=='.');
if(mode==='list'){console.log(await w.webContents.executeJavaScript(`list(${JSON.stringify(arg)})`));}
else{const jobs=JSON.parse(fs.readFileSync(arg,'utf8'));const res={};for(const [name,...job] of jobs){const r=await w.webContents.executeJavaScript(`convert(${JSON.stringify(job)})`);res[name]=r;console.log(name,r.error||`${r.frames}f flip=${r.flip} hipsH=${r.hipsH?.toFixed(3)} dur=${r.dur?.toFixed(2)}`);}fs.writeFileSync(out,JSON.stringify(res));}
app.quit();});
