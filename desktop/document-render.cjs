'use strict';
const {validatePrintSnapshot,renderPrintHtml}=require('./print-service.cjs');
const {splitPageImages}=require('./document-images.cjs');
const {randomUUID}=require('node:crypto');
function createDocumentRenderer({createWindow,prepareFonts=async()=>{},timeoutMs=20000}){
 let busy=false;
 return{async render(value){
  if(!value||Object.keys(value).some(key=>!['snapshot','documentId','revision','pageNumbers','totalPages'].includes(key)))throw new Error('页面渲染参数无效');
  const {snapshot,documentId,revision,pageNumbers,totalPages}=value;validatePrintSnapshot(snapshot);
  if(typeof documentId!=='string'||!documentId||documentId.length>100||!Number.isInteger(revision)||revision<0||!Number.isInteger(totalPages)||totalPages<1||totalPages>500||!Array.isArray(pageNumbers)||pageNumbers.length!==snapshot.pages.length||pageNumbers.length>2||new Set(pageNumbers).size!==pageNumbers.length||pageNumbers.some(n=>!Number.isInteger(n)||n<1||n>totalPages))throw new Error('页面身份或范围无效');
  if(busy)throw new Error('页面渲染正在进行，请稍后重试');busy=true;
  const pages=[];try{for(let i=0;i<snapshot.pages.length;i++){
   const page=snapshot.pages[i];let win,timer;
   try{
    win=createWindow({show:false,frame:false,enableLargerThanScreen:true,skipTaskbar:true,focusable:false,useContentSize:true,width:Math.ceil(page.widthPx),height:Math.ceil(page.heightPx),webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,javascript:true,offscreen:true,backgroundThrottling:false,partition:'so-document-render-'+randomUUID()}});win.setMenu?.(null);win.setContentSize?.(Math.ceil(page.widthPx),Math.ceil(page.heightPx),false);win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',event=>event.preventDefault());
    const capture=async()=>{await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(renderPrintHtml({title:snapshot.title,pages:[page]})));await prepareFonts(win);await win.webContents.executeJavaScript("Promise.all([document.fonts.ready,...Array.from(document.images,img=>img.complete?(img.naturalWidth?Promise.resolve():Promise.reject(new Error('图片加载失败'))):new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(new Error('图片加载失败'))}))]).then(()=>{document.body.style.background='white';document.documentElement.style.overflow='hidden';document.body.style.overflow='hidden';document.querySelector('.office-print-page').style.margin='0';return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))})");let bitmap=await win.webContents.capturePage({x:0,y:0,width:Math.ceil(page.widthPx),height:Math.ceil(page.heightPx)});let size=bitmap.getSize();if(size.width!==Math.ceil(page.widthPx)||size.height!==Math.ceil(page.heightPx))throw new Error('页面捕获尺寸不完整，已拒绝裁切图像 '+JSON.stringify({expected:[Math.ceil(page.widthPx),Math.ceil(page.heightPx)],actual:size}));let width=Math.min(1100,Math.max(1,Math.floor(size.width*Math.min(1,1800/size.height))));bitmap=bitmap.resize({width,quality:'best'});let bytes=bitmap.toJPEG(82);for(const quality of [70,55,40]){if(bytes.length<=180000)break;bytes=bitmap.toJPEG(quality);}if(bytes.length>180000){bitmap=bitmap.resize({width:Math.min(800,Math.max(1,Math.floor(bitmap.getSize().width*.75))),quality:'best'});bytes=bitmap.toJPEG(55);}if(bytes.length>180000)throw new Error('当前页面图像过大，请缩小复核范围');size=bitmap.getSize();return{page:pageNumbers[i],width:size.width,height:size.height,dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64')};};
    pages.push(await Promise.race([capture(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('页面渲染超时')),timeoutMs);})]));
   }finally{clearTimeout(timer);if(win&&!win.isDestroyed())win.destroy();}
  }const result={kind:'so-page-images',documentId,revision,totalPages,pages};splitPageImages(result);return result;}finally{busy=false;}
 }};
}
module.exports={createDocumentRenderer};
