'use strict';
// 仓库内的隔离演练。两个同源码构建复用本机已安装依赖，不加载正式启动入口。
const fs = require('node:fs');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const repo = path.resolve(__dirname,'../..');
const backend = [
  'index.js','package.json','package-lock.json',
  ...['app','application','config','db','gateway','portal','schema','routes/crud','routes/history',
    'services/auth','services/backup','services/channels','services/dates','services/reminders',
    'services/restore','services/scheduler','services/sync'].map(n=>`src/${n}.js`),
].map(n=>'server/'+n);
const publicFiles = ['index.html','sw.js','manifest.webmanifest','icon.svg','icon-192.png','icon-512.png'];
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
const read = (root,file)=>fs.readFileSync(path.join(root,file));

function inventory(root,files) {
  const expected = new Set(files);
  const dirs = new Set();
  for(const name of files) {
    for(let dir=path.posix.dirname(name);dir!=='.';dir=path.posix.dirname(dir)) dirs.add(dir);
  }
  const hashes = {};
  function walk(prefix) {
    for(const entry of fs.readdirSync(path.join(root,prefix),{withFileTypes:true})) {
      const file = prefix+entry.name;
      if (entry.isDirectory() && dirs.has(file)) walk(file+'/');
      else {
        assert(entry.isFile() && expected.delete(file),'发现清单外文件或链接');
        hashes[file]=sha(read(root,file));
      }
    }
  }
  walk('');
  assert.equal(expected.size,0,'缺少清单内文件');
  return hashes;
}

function build(work,version) {
  const root = path.join(work,version);
  const out = path.join(root,'web/dist');
  execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build','--outDir',out],{
    cwd:path.join(repo,'web'),env:{...process.env,RIZI_RELEASE_NAME:version},stdio:'pipe',
  });
  for(const file of backend) {
    const source = path.join(repo,file);
    assert.equal(fs.realpathSync(source),source);
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.copyFileSync(source,path.join(root,file),fs.constants.COPYFILE_EXCL);
  }
  const html = read(out,'index.html').toString();
  const assets = [...html.matchAll(/(?:href|src)="\/(assets\/index-[\w-]{8,}\.(?:js|css))"/g)].map(m=>m[1]);
  assert.deepEqual(assets.map(a=>path.extname(a)).sort(),['.css','.js']);
  const files = [...backend,...[...publicFiles,...assets].map(n=>'web/dist/'+n)];
  const hashes = inventory(root,files);
  for(const file of backend) assert.equal(hashes[file],sha(read(repo,file)));
  const hash = hashes['web/dist/index.html'].slice(0,16);
  fs.writeFileSync(path.join(work,version+'.json'),JSON.stringify({version,hash,hashes},null,2),{flag:'wx'});
  console.log(`${version}：${files.length} 个文件，首页 SHA-256 ${hashes['web/dist/index.html']}`);
  return {root,version,hash,files,hashes,assets};
}

async function checkWorker(stage) {
  let fetchHandler;
  const network = [];
  const context = {
    URL, self:{location:{origin:'https://demo.invalid'},addEventListener(type,fn){if(type==='fetch') fetchHandler=fn;}},
    caches:{open:async()=>{throw Error('缓存被禁用');}},
    fetch:async req=>{network.push(req.url);return 'online';},
  };
  vm.runInNewContext(read(stage.root,'web/dist/sw.js').toString(),context);
  for(const file of [...stage.assets,'api/sync','api/backup/export','']) {
    let result;
    const request = {method:'GET',url:'https://demo.invalid/'+file,destination:file.endsWith('.js')?'script':'style'};
    fetchHandler({request,respondWith(p){result=p;}});
    assert.equal(await result,'online');
    assert.equal(network.at(-1),request.url);
  }
}

async function serve(stage,state,action) {
  assert.deepEqual(inventory(stage.root,stage.files),stage.hashes);
  Object.assign(process.env,{RIZI_RELEASE_NAME:stage.version,RIZI_RELEASE_SHA16:stage.hash});
  const app = require(path.join(stage.root,'server/src/app.js'));
  const db = require(path.join(stage.root,'server/src/db.js'));
  const server = app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const origin = 'http://127.0.0.1:'+server.address().port;
    const get = async (url,status=200,opts={})=>{
      const res = await fetch(origin+url,{redirect:'error',signal:AbortSignal.timeout(5000),...opts});
      assert.equal(res.status,status,url);
      return res;
    };
    const home = await get('/');
    assert.match(home.headers.get('cache-control'),/no-store/);
    assert.equal(sha(Buffer.from(await home.arrayBuffer())),stage.hashes['web/dist/index.html']);
    for (const file of [...stage.assets,'sw.js','manifest.webmanifest']) {
      const response=await get('/'+file);
      assert.equal(sha(Buffer.from(await response.arrayBuffer())),stage.hashes['web/dist/'+file]);
    }
    for (const file of ['/assets/missing.js','/server/index.js','/package-lock.json','/data/mock.db']) await get(file,404);
    await get('/api/release',401);
    if (!state.cookie) {
      const setup = await get('/api/auth/setup',200,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({password:randomUUID()})});
      state.cookie=setup.headers.get('set-cookie').split(';')[0];
    }
    const headers={Cookie:state.cookie,'Content-Type':'application/json'};
    const api = async url=>(await get('/api/'+url,200,{headers})).json();
    const release=await api('release');
    assert.equal(release.state,'verified');
    assert.equal(release.hash,stage.hash);
    assert.equal(release.version,stage.version);
    const before=await api('sync');
    const add = (tag,status)=>get('/api/dates',status,{method:'POST',headers:{...headers,'If-Match':tag},
      body:JSON.stringify({name:action,event_date:'2027-01-01'})});
    if(state.tag) await add(state.tag,409);
    if(action!=='回退') {
      await add(before.tag,201);
      state.names.push(action);
    }
    const after=await api('sync');
    assert.deepEqual(after.dates.map(d=>d.name).sort(),[...state.names].sort());
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
    state.tag=after.tag;
    console.log(`${action}：标记正确，保留 ${state.names.length} 条模拟记录`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    db.close();
    for(const id of Object.keys(require.cache)) if(id.startsWith(stage.root+path.sep)) delete require.cache[id];
  }
}

async function main() {
  assert.equal(process.argv.length,2);
  assert.equal(process.versions.node.split('.')[0],'22');
  const work = fs.mkdtempSync(path.join(repo,'server','.release-'));
  try {
    Object.assign(process.env,{DB_PATH:path.join(work,'mock.db'),BACKUP_DIR:path.join(work,'snapshots'),
      RIZI_REMINDER_MODE:'off',RIZI_ALLOW_SEND:'false',RIZI_AUTH_MODE:'local',RIZI_LIFEHUB_URL:'',
      COOKIE_SECURE:'false',SETUP_KEY:'',SESSION_DAYS:'1',APP_NAME:'时间管理局'});
    for (const dir of ['server','web']) {
      const pkg=JSON.parse(read(repo,dir+'/package.json'));
      const lock=JSON.parse(read(repo,dir+'/package-lock.json'));
      for(const field of ['dependencies','devDependencies']) {
        assert.deepEqual(lock.packages[''][field],pkg[field]);
        for(const name of Object.keys(pkg[field]||{})) {
          const installed=JSON.parse(read(repo,`${dir}/node_modules/${name}/package.json`));
          assert.equal(installed.version,lock.packages[`node_modules/${name}`].version,name);
        }
      }
    }
    const a=build(work,'demo-a'), b=build(work,'demo-b');
    assert.notEqual(a.hash,b.hash);
    await checkWorker(b);
    const state={names:[]};
    await serve(a,state,'初始版本');
    await serve(b,state,'候选版本');
    await serve(a,state,'回退');
    const extra=path.join(b.root,'web/dist/unexpected.txt');
    fs.writeFileSync(extra,'demo',{flag:'wx'});
    assert.throws(()=>inventory(b.root,b.files),/清单外/);
    fs.unlinkSync(extra);
    fs.appendFileSync(path.join(b.root,'web/dist/index.html'),' ');
    assert.notDeepEqual(inventory(b.root,b.files),b.hashes);
    console.log('通过：直接依赖锁、清单、响应摘要、禁用缓存、版本回退、旧写入拒绝、异常文件及内容变化检测');
  } finally { fs.rmSync(work,{recursive:true,force:true,maxRetries:3}); }
}
module.exports = {build,inventory};
if (require.main===module) main().catch(err=>{console.error(err.message);process.exitCode=1;});
