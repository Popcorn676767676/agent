import {it,expect} from 'vitest';
import {build} from 'esbuild';
it('forwards actual Cloudflare worker settings into engine and web container starts',async()=>{
 const bundle=await build({entryPoints:['cloudflare/worker.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'worker-host-fixture',setup(b){b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'host',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export class DurableObject { constructor(ctx, env) { this.ctx=ctx; this.env=env; } }'}));}}]});
 const worker=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
 const input={APP_ORIGIN:'https://app.test',DATABASE_URL:'postgres://test:test@db/test',PONS_RPC_URL:'https://state.test',PONS_INDEX_RPC_URL:'https://logs.test',PONS_ARCHIVE_RPC_URL:'https://archive.test',PONS_START_BLOCK:'1',PONS_RPC_MIN_SPACING_MS:'250',ENGINE_RPC_MIN_SPACING_MS:'50',AGENT_BUNDLER_URL:'https://bundler.test',AGENT_BUNDLER_PROVIDER:'pimlico',MARKET_DATA_MODE:'recording-window',BACKGROUND_ENABLED:'true',DEPLOYMENT_REVISION:'ui-test',ENGINE_DEPLOYMENT_REVISION:'engine-test'};
 for(const [role,Constructor]of [['web',worker.WebContainer],['engine',worker.EngineContainer]] as const){
  let actual:any;const ctx={storage:{get:async()=>undefined,put:async()=>{},setAlarm:async()=>{},deleteAlarm:async()=>{}},container:{running:false,start:({env}:any)=>{actual=env;},setInactivityTimeout:async()=>{},getTcpPort:()=>({fetch:async()=>Response.json({revision:actual.DEPLOYMENT_REVISION,live:false,marketDataMode:actual.MARKET_DATA_MODE})})}};
  const instance=new Constructor(ctx,input);await instance.ready();
  expect(actual.PONS_ARCHIVE_RPC_URL).toBe(input.PONS_ARCHIVE_RPC_URL);
  expect(actual.AGENT_BUNDLER_PROVIDER).toBe('pimlico');
  expect(actual.PONS_RPC_MIN_SPACING_MS).toBe(role==='engine'?'50':'250');
  expect(actual.MARKET_DATA_MODE).toBe('recording-window');
 }
});
