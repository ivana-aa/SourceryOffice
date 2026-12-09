// Use the installed face and its hmtx tables without integer bitmap advances.
// Await installation before native measurement and editor construction.
const installations=new WeakMap();
export function installFontOutlines({document=globalThis.document,load}={}){
 if(!document?.fonts||!document.defaultView?.FontFace||typeof load!=='function')return Promise.resolve(false);
 if(installations.has(document))return installations.get(document);
 const promise=(async()=>{
  const added=[];
  try{
   const source=await load();if(source?.version!==1||!Array.isArray(source.faces)||!source.faces.length)return false;
   const faces=[];
   for(const face of source.faces){
    if(!Array.isArray(face.families)||face.families.some(family=>!['SimSun','宋体'].includes(family))||face.unicodeRange!=='U+0-10FFFF'||!(face.data instanceof Uint8Array)||face.data.byteLength>64*1024*1024)throw Error('Invalid local outline face');
    for(const family of face.families)faces.push(new document.defaultView.FontFace(family,face.data,{unicodeRange:face.unicodeRange}));
   }
   await Promise.all(faces.map(face=>face.load()));
   for(const face of faces){document.fonts.add(face);added.push(face);}
   return added.length>0;
  }catch{for(const face of added)document.fonts.delete(face);return false;}
 })();installations.set(document,promise);return promise;
}
