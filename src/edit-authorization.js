/** Interpret only the current human message, never history, quotes or tool data.
 * This grants execution of that request's ordinary reversible document edits. */
export function editAuthorization(request){
 const review=()=>({mode:'review'});if(typeof request!=='string'||request.length>12000)return review();
 const text=request.replace(/```[\s\S]*?```/g,' ').replace(/^\s*>.*$/gm,' ').replace(/`[^`]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/g,' ');
 if(/(?:不要|别|不许|禁止|暂不)(?:直接)?(?:修改|编辑|执行|应用|更改|改动)|(?:不需要|不用|无需)(?:任何)?(?:修改|编辑)|先.{0,12}(?:让我|给我|由我).{0,8}(?:确认|预览|采纳)|先.{0,8}(?:预览|建议).{0,12}(?:采纳|确认|同意)|等(?:待)?我.{0,8}(?:确认|采纳|同意)|(?:是否正确|什么意思|含义|解释).{0,4}[?？]|^(?:请)?(?:解释|说明|告诉我如何|如何|怎么).{0,40}直接(?:修改|应用|执行)|\b(?:do not|don't)\s+(?:edit|apply|modify)|\b(?:wait for|require)\s+my\s+approval/i.test(text))return review();
 const match=/(?:不需要|无需|不用|不必|别再|不要再?)(?:再)?(?:询问|问|征求|请求|等待|等|经过)?(?:我|用户|人工)?(?:是否|要不要)?(?:需要)?(?:确认|采纳|同意|批准)|(?:不用|无需|不必)(?:生成|提供|显示)?预览|直接(?:执行|修改|改成|改为|应用|替换|调整|设置)|\b(?:apply|edit|modify)\s+directly\b|\bwithout\s+(?:asking\s+(?:for\s+)?)?(?:approval|confirmation)\b/i.exec(text);
 return match?{mode:'direct',source:'current-user-request',evidence:match[0]}:review();
}
