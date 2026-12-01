import fs from 'node:fs';import assert from 'node:assert/strict';
process.env.NODE_ENV='test';delete process.env.DB_BACKEND;delete process.env.DATABASE_URL;
Object.assign(process.env,JSON.parse(fs.readFileSync('config/free-recording-rpc.json','utf8')));
if(process.env.PROBE_STATE_RPC)process.env.PONS_RPC_URL=process.env.PROBE_STATE_RPC;
if(process.env.PROBE_HISTORY_RPC)process.env.PONS_INDEX_RPC_URL=process.env.PROBE_HISTORY_RPC;
if(process.env.PROBE_ARCHIVE_RPC)process.env.PONS_ARCHIVE_RPC_URL=process.env.PROBE_ARCHIVE_RPC;
if(process.env.PROBE_RPC_SPACING)process.env.PONS_RPC_MIN_SPACING_MS=process.env.PROBE_RPC_SPACING;
const {openDb,migrate}=await import('../server/db');
const {indexLiveOnce,liveMarketStore}=await import('../server/live-markets');
const {historyRpcClient}=await import('../server/history-rpc');
const {serviceFailure}=await import('../server/service-diagnostics');
const seed=JSON.parse(fs.readFileSync('artifacts/free-index-replay-seed.json','utf8'));
const db=await openDb('');const report:any={at:new Date().toISOString(),externalTransactionsSubmitted:false,productionWrites:false,storage:'local PGlite with D1 batch-size constraints',requests:0};
const originalFetch=globalThis.fetch;
report.methods={};
globalThis.fetch=async(input,init)=>{report.requests++;let body:any;try{body=JSON.parse(String(init?.body||'{}'));}catch{}const key=new URL(String(input)).hostname+':'+(Array.isArray(body)?'batch-'+body.length:body?.method);report.methods[key]=(report.methods[key]||0)+1;const response=await originalFetch(input,init);return response;};
const progress=setInterval(()=>console.log('Local replay RPC requests: '+JSON.stringify(report.methods)),20000);
try {
 await migrate(db);const store=liveMarketStore(db);
 for(const c of seed.checkpoints)await store.query('INSERT INTO checkpoints VALUES($1,$2,$3)',[c.name,c.block_number,c.block_hash]);
 for(const b of seed.blocks)await store.query('INSERT INTO chain_blocks VALUES($1,$2,$3)',[b.number,b.hash,b.timestamp]);
 await store.transaction(async tx=>{for(const m of seed.markets)await tx.query('INSERT INTO markets(token,curve,launched_at,pool_id,supported) VALUES($1,$2,$3,$4,true)',[m.token,m.curve,m.launched_at,m.pool_id]);});
 const before=seed.checkpoints.find((x:any)=>x.name==='pons');const start=Date.now();
 // Exercise the production indexer's conservative commit-size split. Storage
 // stays entirely in local PGlite; this is not a remote D1 connection.
 db.kind='d1';
 await indexLiveOnce(db,historyRpcClient(process.env.PONS_INDEX_RPC_URL!,true,process.env.PONS_RPC_URL!,process.env.PONS_ARCHIVE_RPC_URL || process.env.PONS_RPC_URL!),12n,BigInt(process.env.PROBE_LOG_BLOCKS||10000),200n);
 const after=(await store.query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0];
 assert(Number(after.block_number)>Number(before.block_number));
 assert(Number(after.block_number)-Number(before.block_number)<=10000);
 const anchor=(await store.query("SELECT * FROM checkpoints WHERE name='coverage-start'")).rows[0];
 assert.equal(Number(anchor.block_number),Number(seed.checkpoints.find((x:any)=>x.name==='coverage-start').block_number));
 report.counts={};for(const table of ['chain_blocks','chain_events','transfers','markets','market_samples'])report.counts[table]=Number((await store.query('SELECT count(*) AS n FROM '+table)).rows[0].n);
 report.checkpoint=after;report.spacingMs=Number(process.env.PONS_RPC_MIN_SPACING_MS);
 Object.assign(report,{success:true,markets:seed.markets.length,from:Number(before.block_number)+1,to:Number(after.block_number),durationMs:Date.now()-start});
}catch(e){report.success=false;report.error=serviceFailure(e);if(e instanceof assert.AssertionError)report.assertion=e.message;report.causes=[];let c:any=e;for(let i=0;c&&i<8;i++,c=c.cause)report.causes.push({name:c.name,code:c.code,details:String(c.details||c.shortMessage||'').replace(/https?:\/\/\S+/g,'[endpoint]').slice(0,500)});process.exitCode=1;}
finally{clearInterval(progress);globalThis.fetch=originalFetch;await db.close();fs.writeFileSync(process.env.PROBE_REPORT_PATH||'artifacts/free-index-replay-check.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
