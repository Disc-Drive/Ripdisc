'use strict';
// Shared by the main-process ripper and the isolated renderer. No filesystem
// or Electron access is required to calculate the directory names.
(function(root,factory){
  const layout=factory();
  if(typeof module==='object'&&module.exports)module.exports=layout;
  else root.ripdiscLayout=layout;
})(globalThis,()=>{
  const pad=n=>String(n).padStart(2,'0');
  function seasonFolder(season){return 'Season '+pad(season);}
  function discFolder(disc,first,last){
    return 'Disc '+pad(disc)+' - E'+pad(first)+(last==null?' onwards':last>first?'-E'+pad(last):'');
  }
  function parts(job,first,last,{working=false}={}){
    const result=[job.discName];
    if(job.isTV){
      result.push(seasonFolder(job.season));
      if(working||job.destinationType!=='nas'||job.nas?.discFolders!==false)
        result.push(discFolder(job.discNumber??1,first,last));
    }
    return result;
  }
  return {seasonFolder,discFolder,parts};
});
