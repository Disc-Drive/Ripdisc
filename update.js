(() => {
'use strict';
const $=id=>document.getElementById(id),api=window.api;
let busy=false,available=false;
function message(title,detail,error=false) {
  $('updateTitle').textContent=title;
  $('updateNotice').textContent=detail||'';
  $('updateNotice').classList.toggle('error',error);
}
function setBusy(value){
  busy=value;
  for(const id of ['checkAgain','downloadUpdate','loginGitHub','connectToken','changeAccount'])$(id).disabled=value;
  $('cancelUpdate').hidden=!value;
}
function render(state){
  if(state.current)$('currentVersion').textContent=state.current;
  $('deviceArea').hidden=true;
  $('updateProgressArea').hidden=true;
  $('authPanel').hidden=state.state!=='auth-required';
  $('downloadUpdate').hidden=state.state!=='available';
  $('changeAccount').hidden=!['available','current'].includes(state.state);
  available=state.state==='available';
  if(available){
    message('Ripdisc '+state.version+' is available',state.name+(state.size?' · '+Math.ceil(state.size/(1024*1024))+' MB':'')+'\nConnected via '+state.source+(state.notice?' · '+state.notice:''));
  }else if(state.state==='current')message('You’re up to date','Connected via '+state.source+(state.notice?' · '+state.notice:''));
  else if(state.state==='auth-required')message('GitHub connection required',state.message||'Sign in to access the private release channel.');
  else if(state.state==='installed')message('Update package opened',state.message);
  else message('Update could not be completed',state.message||'Try again.',true);
}
async function perform(action,title){
  if(busy)return;
  setBusy(true);
  message(title,'');
  try{render(await action());}catch(err){render({state:'error',message:err?.message||'Operation failed.'});}
  finally{setBusy(false);}
}
function check(){return perform(()=>api.updateCheck(),'Checking for updates…');}
$('checkAgain').addEventListener('click',check);
$('closeUpdate').addEventListener('click',()=>api.updateClose());
$('loginGitHub').addEventListener('click',()=>perform(()=>api.updateLogin(),'Connecting GitHub…'));
$('connectToken').addEventListener('click',()=>{
  const token=$('accessToken').value.trim(),remember=$('rememberToken').checked;
  $('accessToken').value='';
  if(!token){message('Enter a GitHub token','Create a read-only token using the link below.');return;}
  perform(()=>api.updateConnect(token,remember),'Verifying repository access…');
});
$('changeAccount').addEventListener('click',async()=>{
  if(busy)return;
  await api.updateForget();
  render({state:'auth-required',message:'Sign in or use a different repository token.'});
});
$('createToken').addEventListener('click',()=>api.updateOpenTokenPage());
$('openDevice').addEventListener('click',()=>api.updateOpenDevice());
$('copyCode').addEventListener('click',()=>api.copyLog($('deviceCode').value));
$('downloadUpdate').addEventListener('click',()=>{if(available)perform(()=>api.updateDownload(),'Downloading update…');});
$('cancelUpdate').addEventListener('click',()=>api.updateCancel());
api.onUpdateProgress(event=>{
  if(event.code){$('deviceCode').value=event.code;$('deviceArea').hidden=false;$('authPanel').hidden=false;}
  if(event.message)$('updateNotice').textContent=event.message;
  if(event.bytes!=null){
    $('updateProgressArea').hidden=false;
    if(event.total)$('updateProgress').value=100*event.bytes/event.total;
    else $('updateProgress').removeAttribute('value');
    $('updateProgressText').textContent=Math.floor(event.bytes/(1024*1024))+' MB downloaded';
  }
});
check();
})();
