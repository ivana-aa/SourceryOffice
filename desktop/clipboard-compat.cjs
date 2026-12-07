/** Electron 44 uses async ClipboardItem; older runtimes expose readImage/readHTML. */
async function readClipboardImage(clipboard,nativeImage){
 if(typeof clipboard.readImage==='function')return clipboard.readImage();
 const items=await clipboard.read();
 for(const item of items){const type=['image/png','image/jpeg','image/webp'].find(type=>item.types.includes(type));if(!type)continue;const blob=await item.getType(type);if(blob.size>10*1024*1024)throw new Error('剪贴板图片超过 10 MiB');return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));}
 throw new Error('剪贴板没有可读取的图片');
}
async function readClipboardText(clipboard){
 if(typeof clipboard.readHTML==='function'){const text=await clipboard.readText(),html=await clipboard.readHTML();if(text.length>1000000||html.length>2000000)throw new Error('剪贴板内容过大，请分段粘贴');return{text,html};}
 let text='',html='';for(const item of await clipboard.read())for(const [type,max]of [['text/plain',1000000],['text/html',2000000]])if(item.types.includes(type)){const blob=await item.getType(type);if(blob.size>max*4)throw new Error('剪贴板内容过大，请分段粘贴');const value=await blob.text();if(value.length>max)throw new Error('剪贴板内容过大，请分段粘贴');if(type==='text/plain')text=value;else html=value;}
 return{text,html};
}
async function writeClipboard({clipboard,ClipboardItem},data){
 if(!ClipboardItem)return clipboard.write(data);
 const payload={};if(data.text!==undefined)payload['text/plain']=data.text;if(data.html!==undefined)payload['text/html']=data.html;if(data.image&&!data.image.isEmpty())payload['image/png']=new Blob([data.image.toPNG()],{type:'image/png'});
 await clipboard.write([new ClipboardItem(payload)]);
}
module.exports={readClipboardImage,readClipboardText,writeClipboard};
