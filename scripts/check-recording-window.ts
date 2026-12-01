// Live RPC reads only, local disposable storage, no production credentials.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import type {DB} from '../server/db';
const profile=JSON.parse(fs.readFileSync('config/free-recording-rpc.json','utf8'));
for(const key of ['DATABASE_URL','DB_BACKEND','D1_URL','D1_AUTH_TOKEN','SIGNER_URL','SIGNER_AUTH_TOKEN','OPERATOR_PRIVATE_KEY','OPERATOR_KEY_FILE','VERIFIED_MANIFEST_JSON'])delete process.env[key];
Object.assign(process.env,profile,{NODE_ENV:'test',LIVE_TRADING_ENABLED:'false',BACKGROUND_ENABLED:'false',MARKET_DATA_MODE:'recording-window',PONS_RPC_MIN_SPACING_MS:'50',PONS_START_BLOCK:'26841846',VERIFIED_MANIFEST_PATH:'artifacts/verified-self-funded-v4-manifest.json'});
const report:any={at:new Date().toISOString(),externalTransactionsSubmitted:false,productionWrites:false,success:false};
const allowed=new Set(['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getCode','eth_getLogs','eth_call','eth_getBalance','eth_estimateGas','eth_gasPrice']);
const original=globalThis.fetch;
globalThis.fetch=async(input,init)=>{const url=input instanceof Request?input.url:String(input);assert(Object.values(profile).some(v=>typeof v==='string'&&v.startsWith('https:')&&new URL(v).href===new URL(url).href));const body=JSON.parse(String(init?.body||'null'));for(const q of Array.isArray(body)?body:[body])assert(allowed.has(q.method),'Read-only probe refused '+q.method);return original(input,init);};
const release=process.env.PROBE_RELEASE_BUNDLE?await import(pathToFileURL(resolve(process.env.PROBE_RELEASE_BUNDLE)).href):null;
const {openDb,migrate}=release||await import('../server/db');
const {prepareRecordingWindow}=release||await import('../server/recording-markets');
const {indexLiveOnce,recordingMarketStore}=release||await import('../server/live-markets');
const {historyRpcClient}=release||await import('../server/history-rpc');
report.scopedReleaseBundle=Boolean(release);
const {PonsAdapter,rpcClient,loadManifest}=await import('../server/pons');
const {readMarket}=await import('../server/market-reader');
const {DEFAULT_CONFIG}=await import('../shared/config');
const {evaluate}=await import('../shared/strategy');
const {serviceFailure}=await import('../server/service-diagnostics');
const seed=JSON.parse(fs.readFileSync('artifacts/free-index-replay-seed.json','utf8'));
const db=await openDb('');const start=Date.now();
try{
 await migrate(db);
 for(const c of seed.checkpoints)await db.query('INSERT INTO live_checkpoints VALUES($1,$2,$3)',[c.name,c.block_number,c.block_hash]);
 await db.transaction(async (tx:DB)=>{for(const m of seed.markets)await tx.query('INSERT INTO live_markets(token,curve,launched_at,pool_id,supported) VALUES($1,$2,$3,$4,true)',[m.token,m.curve,m.launched_at,m.pool_id]);});
 const before=(await db.query('SELECT * FROM live_checkpoints ORDER BY name')).rows;
 const client=historyRpcClient(profile.PONS_INDEX_RPC_URL,true,profile.PONS_RPC_URL,profile.PONS_ARCHIVE_RPC_URL);
 console.log('Preparing separate current window from public market identities');
 await prepareRecordingWindow(db,client);const store=recordingMarketStore(db);report.bootstrapMs=Date.now()-start;
 report.passes=[];
 for(let pass=0;pass<5;pass++){
  await indexLiveOnce(db,client,12n,1000n,200n,store);
  const row=(await store.query("SELECT c.block_number,b.timestamp FROM checkpoints c JOIN chain_blocks b ON b.number=c.block_number WHERE c.name='pons'")).rows[0];
  const age=Date.now()/1000-Number(row.timestamp);report.passes.push({block:Number(row.block_number),age});console.log('Current index checkpoint age: '+age.toFixed(1)+' sec');
 }
 assert(report.passes.at(-1).age<30);report.syncMs=Date.now()-start;
 assert.deepEqual((await db.query('SELECT * FROM live_checkpoints ORDER BY name')).rows,before);
 assert.equal(Number((await db.query('SELECT count(*) AS n FROM live_markets')).rows[0].n),seed.markets.length);
 const adapter=new PonsAdapter(rpcClient());const manifest=await loadManifest();assert(manifest);await adapter.verify(manifest);
 const config={...DEFAULT_CONFIG,plan:'Early Bird' as const};
 report.candidates=[];
 for(const row of (await store.query('SELECT * FROM markets WHERE supported=true ORDER BY launched_at DESC')).rows){
  try{
   await indexLiveOnce(db,client,12n,1000n,200n,store);
   const market=await readMarket(store,adapter,row,'0x0000000000000000000000000000000000000001',config,{verifiedManifest:manifest});
   const decision=evaluate(config,market,{balanceWei:10n**18n,openPositions:0,dailySpendWei:0n,dailyLossWei:0n,dailyTrades:0,lastTradeAt:0},Math.floor(Date.now()/1000));
   report.candidates.push({token:row.token,phase:market.phase,decision:decision.action,reason:decision.reason});
   if(decision.action==='buy'){report.selectedToken=row.token;break;}
  }catch(e){report.candidates.push({token:row.token,error:serviceFailure(e)});}
 }
 assert(report.selectedToken,'No actual current market passed Early Bird evaluation');
 report.success=true;report.oldHistoryUnchanged=true;report.syntheticAccountUsedForDecision=true;
}catch(e){report.error=serviceFailure(e);report.details=e instanceof assert.AssertionError?e.message:undefined;process.exitCode=1;}
finally{await db.close();globalThis.fetch=original;report.totalMs=Date.now()-start;fs.writeFileSync(process.env.PROBE_RECORDING_REPORT||'artifacts/recording-window-local.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
