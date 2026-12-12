// Trusted operator CLI. Config and private key paths never come from the agent.
import {readFile} from 'node:fs/promises';
import {serveRetention} from './retention.mjs';
const c=JSON.parse(await readFile(process.argv[2],'utf8'));
const get=async name=>readFile(c[name]);
const s=await serveRetention({directory:c.directory,initialize:c.initialize===true,host:c.host,port:c.port,cert:await get('cert'),key:await get('key'),clientCA:await get('clientCA'),receiptPrivateKey:await get('receiptPrivateKey')});
console.log(JSON.stringify({ready:true,port:s.port}));
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>s.server.close(()=>process.exit(0)));
