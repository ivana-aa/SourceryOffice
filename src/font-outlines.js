// Same installed face and original hmtx tables; bypass only its size-specific
// punctuation bitmaps. Fractional outline advances can differ from GDI's rounded
// bitmap advances. Await before native measurement/editor construction.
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
    if(!Array.isArray(face.families)||face.families.some(family=>!['SimSun','宋体'].includes(family))||face.unicodeRange!=='U+3000-303F'||!(face.data instanceof Uint8Array)||face.data.byteLength>64*1024*1024)throw Error('Invalid local outline face');
    // A partial web-font face otherwise suppresses the same system family for
    // all other characters and makes Han fall through to generic fallback.
    for(const family of face.families)faces.push(
     new document.defaultView.FontFace(family,'local("SimSun")',{unicodeRange:'U+0-2FFF,U+3040-10FFFF'}),
     new document.defaultView.FontFace(family,face.data,{unicodeRange:face.unicodeRange})
    );
   }
   await Promise.all(faces.map(face=>face.load()));
   for(const face of faces){document.fonts.add(face);added.push(face);}
   return added.length>0;
  }catch{for(const face of added)document.fonts.delete(face);return false;}
 })();installations.set(document,promise);return promise;
}
