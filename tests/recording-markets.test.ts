import { it, expect, vi, afterEach } from "vitest";
import { d1Fixture } from "./d1-fixture";
import { prepareRecordingWindow } from "../server/recording-markets";
import { recordingMarketStore, indexLiveOnce, completeTransferHistory, marketStore } from "../server/live-markets";
import { zeroAddress } from "viem";
const token="0x0000000000000000000000000000000000000001",curve="0x0000000000000000000000000000000000000002";
const hash=(n:bigint)=>`0x${n.toString(16).padStart(64,"0")}`;
function rpc(){return {getChainId:async()=>4663,getBlockNumber:async()=>5000n,
  getBlock:async({blockNumber}:any)=>({number:blockNumber,hash:hash(blockNumber),parentHash:hash(blockNumber-1n),timestamp:blockNumber}),
  getLogs:vi.fn(async()=>[]),readContract:vi.fn(async()=>({exists:true,token,curve,pairToken:zeroAddress,poolFee:100,tickSpacing:1}))};}
afterEach(()=>vi.unstubAllEnvs());
it("builds separate contiguous coverage, preserves old history and never imports old samples",async()=>{
 const {db}=await d1Fixture();const client=rpc();vi.stubEnv('MARKET_DATA_MODE','recording-window');
 try{
  await db.query("INSERT INTO live_checkpoints VALUES('pons',100,'old')");
  await db.query("INSERT INTO live_markets(token,curve,launched_at,supported,snapshot) VALUES($1,$2,100,true,$3)",[token,curve,JSON.stringify({price:'999',updatedAt:1})]);
  await prepareRecordingWindow(db,client as any);
  const store=recordingMarketStore(db);
  expect((await store.query('SELECT * FROM markets')).rows[0].snapshot).toBeNull();
  expect((await store.query('SELECT * FROM market_samples')).rows).toHaveLength(0);
  expect((await store.query("SELECT * FROM checkpoints WHERE name='pons'")).rows).toHaveLength(0);
  await indexLiveOnce(db,client as any,12n,1000n,200n,store);
  const before=(await store.query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0];
  expect(before.block_number).toBe(4987);
  expect((await marketStore(db).query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0]).toEqual(before);
  expect(await completeTransferHistory(store,100)).toBe(false);
  expect(await completeTransferHistory(store,4000)).toBe(true);
  client.getLogs.mockRejectedValueOnce(new Error('provider down'));
  await expect(indexLiveOnce(db,client as any,12n,1000n,200n,store)).rejects.toThrow('provider down');
  expect((await store.query("SELECT * FROM checkpoints WHERE name='pons'")).rows[0]).toEqual(before);
  await prepareRecordingWindow(db,client as any);
  expect(client.readContract).toHaveBeenCalledTimes(1);
  expect((await db.query("SELECT * FROM live_checkpoints WHERE name='pons'")).rows[0]).toMatchObject({block_number:100,block_hash:'old'});
  expect((await db.query('SELECT * FROM live_markets')).rows[0].snapshot).toEqual({price:'999',updatedAt:1});
 }finally{await db.close();}
});
it("rejects unverified bootstrap atomically",async()=>{
 const {db}=await d1Fixture();const client=rpc();
 try{
  await db.query("INSERT INTO live_markets(token,curve,launched_at,supported) VALUES($1,$2,100,true)",[token,curve]);
  client.readContract.mockResolvedValueOnce({exists:false,token,curve,pairToken:zeroAddress,poolFee:100,tickSpacing:1});
  await expect(prepareRecordingWindow(db,client as any)).rejects.toThrow('provenance mismatch');
  expect((await recordingMarketStore(db).query('SELECT * FROM checkpoints')).rows).toHaveLength(0);
  expect((await recordingMarketStore(db).query('SELECT * FROM markets')).rows).toHaveLength(0);
 }finally{await db.close();}
});
it("requires paused agents, preserves existing holdings and refuses missing held identities",async()=>{
 const {db}=await d1Fixture();const client=rpc();
 try{
  await db.query("INSERT INTO agents(id,owner,profile,config,status) VALUES('held','owner','{}','{}','active')");
  await expect(prepareRecordingWindow(db,client as any)).rejects.toThrow('Pause agents');
  await db.query("UPDATE agents SET status='paused' WHERE id='held'");
  await db.query("INSERT INTO positions VALUES('held',$1,'10','20','2','2','2026-10-23T00:00:00Z')",[token]);
  await expect(prepareRecordingWindow(db,client as any)).rejects.toThrow('existing holding');
  await db.query("INSERT INTO live_markets(token,curve,launched_at,supported) VALUES($1,$2,100,true)",[token,curve]);
  await prepareRecordingWindow(db,client as any);
  expect((await recordingMarketStore(db).query('SELECT token FROM markets')).rows).toEqual([{token}]);
  expect((await db.query('SELECT quantity FROM positions')).rows).toEqual([{quantity:'10'}]);
 }finally{await db.close();}
});
it("cannot use a recording checkpoint guard to mutate historical or financial tables",async()=>{
 const {db}=await d1Fixture();
 try{
  for(const sql of ["INSERT INTO live_checkpoints VALUES('pons',9,'bad')","DELETE FROM agents"])
   await expect(db.transaction(async tx=>{await tx.query(sql);},{checkpoint:{table:'recording_checkpoints',number:null,hash:null}})).rejects.toThrow();
 }finally{await db.close();}
});
