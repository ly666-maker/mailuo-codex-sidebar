import { mkdirSync, writeFileSync, unlinkSync, renameSync } from 'node:fs';
import { createWorkspace } from './workspace.mjs';
import { makeServer,secret } from './http.mjs';
import { createHistory } from './history.mjs';
import { createCatalog } from './catalog.mjs';
import { openDesktop } from './desktop.mjs';
import { home, dataDir, infoPath, readInfo } from './runtime.mjs';

const catalog = createCatalog(home);
const binding = catalog.bind(process.argv[2]);
const history = createHistory(home);
const file = infoPath(binding.profile);
mkdirSync(dataDir,{recursive:true,mode:0o700});
const workspace = createWorkspace({catalog,history,binding});
const admin = secret();
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  if (readInfo(file)?.admin === admin) unlinkSync(file);
  server.close(() => { history.close(); catalog.close(); });
}
const server = makeServer({
  workspace,admin,shutdown,navigate:openDesktop,
  getThread(id) {
    const target = catalog.bind(id);
    if (target.profile !== binding.profile) return null;
    if (target.scope) binding.scope = target.scope;
    return target.id;
  }
});
server.listen(0,'127.0.0.1',() => {
  const tmp = file+'.'+process.pid;
  writeFileSync(tmp, JSON.stringify({port:server.address().port,admin,pid:process.pid}), {mode:0o600});
  renameSync(tmp,file);
});
process.once('SIGTERM',shutdown);
process.once('SIGINT',shutdown);
