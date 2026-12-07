/** Install the same host-owned local faces in isolated print/review workers. */
function createFontWindowSetup(service){return async win=>{
 const value=await service.load();if(!value.faces.length)return;
 const faces=value.faces.map(face=>({families:face.families,unicodeRange:face.unicodeRange,data:Buffer.from(face.data).toString('base64')}));
 await win.webContents.executeJavaScript(`(async()=>{const faces=${JSON.stringify(faces)},ready=[];for(const face of faces){const bytes=Uint8Array.from(atob(face.data),c=>c.charCodeAt(0));for(const family of face.families){const local=new FontFace(family,'local("SimSun")',{unicodeRange:'U+0-2FFF,U+3040-10FFFF'}),font=new FontFace(family,bytes,{unicodeRange:face.unicodeRange});ready.push(local.load().then(value=>document.fonts.add(value)),font.load().then(value=>document.fonts.add(value)));}}await Promise.all(ready);await document.fonts.ready;return true;})()`);
};}
module.exports={createFontWindowSetup};
