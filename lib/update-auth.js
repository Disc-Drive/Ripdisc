'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {runProcess,resolveTool}=require('./platform');
const tokenLike=value=>typeof value==='string'&&/^[A-Za-z0-9_\-]{20,512}$/.test(value);
function credentialStore(profile,safeStorage,platform=process.platform){
  const file=path.join(profile,'update-credential.bin');
  let session='';
  function secure(){
    try{return safeStorage.isEncryptionAvailable()&&(platform!=='linux'||safeStorage.getSelectedStorageBackend()!=='basic_text');}
    catch{return false;}
  }
  return {
    read(){
      if(session)return session;
      if(!secure())return '';
      try{return safeStorage.decryptString(fs.readFileSync(file));}catch{return '';}
    },
    save(token,remember){
      if(!tokenLike(token))throw new Error('Enter a valid GitHub access token.');
      session=token;
      if(!remember||!secure()){try{fs.rmSync(file,{force:true});}catch{}return false;}
      fs.mkdirSync(profile,{recursive:true});
      const temp=file+'.tmp';
      fs.writeFileSync(temp,safeStorage.encryptString(token),{mode:0o600});
      fs.renameSync(temp,file);
      return true;
    },
    clear(){session='';try{fs.rmSync(file,{force:true});}catch{}},
    secure
  };
}
function githubCli(platform=process.platform,find=resolveTool){return find('gh',null,platform);}
async function cliToken({platform=process.platform,find=resolveTool,run=runProcess}={}){
  try {
    const exe=githubCli(platform,find);
    const env={...process.env};delete env.GH_TOKEN;delete env.GITHUB_TOKEN;
    const result=await run(exe,['auth','token','--hostname','github.com'],{timeout:10000,env});
    const token=result.stdout.trim();
    return result.code===0&&tokenLike(token)?token:'';
  }catch{return '';}
}
async function credentials(store,{env=process.env,...options}={}){
  const candidates=[];
  for(const [token,source] of [[store?.read(),'Ripdisc'],[env.GH_TOKEN,'environment'],[env.GITHUB_TOKEN,'environment'],[await cliToken(options),'GitHub CLI']]){
    if(tokenLike(token)&&!candidates.some(c=>c.token===token))candidates.push({token,source});
  }
  return candidates;
}
async function githubLogin({platform=process.platform,find=resolveTool,run=runProcess,env=process.env,onCode=()=>{},signal}={}){
  const exe=githubCli(platform,find);
  const childEnv={...env,GH_PROMPT_DISABLED:'1',NO_COLOR:'1',GH_HOST:'github.com'};
  delete childEnv.GH_TOKEN;delete childEnv.GITHUB_TOKEN;
  let code='';
  const result=await run(exe,['auth','login','--hostname','github.com','--web','--skip-ssh-key'],{
    timeout:900000,env:childEnv,signal,input:'\n',onLine:line=>{
      const match=String(line).match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/);
      if(match&&match[0]!==code){code=match[0];onCode(code);}
    }});
  if(result.code!==0)throw new Error('GitHub sign-in was not completed. Try again or use a read-only access token.');
}
module.exports={tokenLike,credentialStore,githubCli,cliToken,credentials,githubLogin};
