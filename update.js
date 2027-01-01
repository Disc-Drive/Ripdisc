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
  for(const id of ['checkAgain','downloadUpdate'])$(id).disabled=value;
  $('cancelUpdate').hidden=!value;
}
function render(state){
  if(state.current)$('currentVersion').textContent=state.current;
  $('updateProgressArea').hidden=true;
  $('downloadUpdate').hidden=state.state!=='available';
  available=state.state==='available';
  if(available){
    message('Ripdisc '+state.version+' is available',state.name+(state.size?' · '+Math.ceil(state.size/(1024*1024))+' MB':'')+(state.notice?'\n'+state.notice:''));
  }else if(state.state==='current')message('You’re up to date',state.notice);
  else if(state.state==='canceled')message('Update check canceled',state.message);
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
$('downloadUpdate').addEventListener('click',()=>{if(available)perform(()=>api.updateDownload(),'Downloading update…');});
$('cancelUpdate').addEventListener('click',()=>api.updateCancel());
api.onUpdateProgress(event=>{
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
