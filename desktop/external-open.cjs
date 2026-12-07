const path=require('node:path');

function parseDocumentArguments(argv,cwd=process.cwd()) {
  const result=[],seen=new Set();
  for(let index=0;index<argv.length;index++) {
    let value=argv[index];
    if(typeof value!=='string')continue;
    if(value==='--open-docx')value=argv[++index];
    else if(['--user-data-dir','--inspect-port','--remote-debugging-port'].includes(value)){index++;continue;}
    if(typeof value!=='string'||!value||value.startsWith('-')||/[\u0000-\u001f]/.test(value)||/^[a-z][a-z\d+.-]*:\/\//i.test(value)||path.extname(value).toLowerCase()!=='.docx')continue;
    const file=path.resolve(cwd,value),key=process.platform==='win32'?file.toLowerCase():file;
    if(!seen.has(key)){seen.add(key);result.push(file);}if(result.length===16)break;
  }
  return result;
}
function createExternalOpenQueue({openPath}) {
  const paths=[];let busy=false;
  return {get size(){return paths.length;},add(files){for(const file of files){if(paths.length>=16)break;if(!paths.includes(file))paths.push(file);}},
    async next(){
      if(busy)throw new Error('外部文件请求正在执行');
      if(!paths.length)return {canceled:true};
      busy=true;const file=paths.shift();
      try{return await openPath(file);}finally{busy=false;}
    },
  };
}
module.exports={parseDocumentArguments,createExternalOpenQueue};
