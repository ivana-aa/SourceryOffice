const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function createImageClipboardWriter({nativeImage,clipboard,ClipboardItem}) {
  return async request=>{
    if(!request||typeof request.dataUrl!=='string'||request.dataUrl.length>14*1024*1024)throw new Error('图片剪贴板内容过大或无效');
    const match=/^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(request.dataUrl);
    if(!match||match[1].length%4!==0)throw new Error('仅支持有效的PNG或JPEG图片');
    for(const field of ['width','height'])if(!Number.isFinite(request[field])||request[field]<=0||request[field]>10000)throw new Error('图片显示尺寸无效');
    if(request.alt!==undefined&&(typeof request.alt!=='string'||request.alt.length>1000))throw new Error('图片说明无效');
    const bytes=Buffer.from(match[1],'base64');if(bytes.length>10*1024*1024||bytes.toString('base64')!==match[1])throw new Error('图片编码无效');
    const image=nativeImage.createFromBuffer(bytes);
    if(image.isEmpty())throw new Error('系统无法解码此图片，剪贴板未修改');
    const size=image.getSize();if(size.width>16384||size.height>16384||size.width*size.height>40000000)throw new Error('图片像素尺寸过大');
    await require('./clipboard-compat.cjs').writeClipboard({clipboard,ClipboardItem},{image,html:`<img src="${request.dataUrl}" width="${Math.round(request.width)}" height="${Math.round(request.height)}" alt="${escapeHtml(request.alt??'')}">`});
    return {ok:true};
  };
}
module.exports={createImageClipboardWriter};
