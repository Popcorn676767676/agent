import { currentObservedMarket } from "./observed-market";
import {
  submitAgentOperation,
  prepareAgentOperation,
  recoverAgentOperations,
  hasPendingAgentOperation,
  AgentOperationPending,
  resumeResolvedAgentOperations,
} from "./self-funded-execution";
import {
  AGENT_ENTRY_POINT,
  operationCost,
  entryPointAbi,
  operationHash,
} from "../shared/self-funded";
import { randomUUID } from "node:crypto";
import { ELYSIUM_CHAIN_ID } from "../shared/network";
import { walletExecutionProblem } from "../shared/wallet-version";
import {
  decodeEventLog,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { type DB, json, heartbeat } from "./db";
import { readiness } from "./readiness";
import {
  rpcClient,
  PonsAdapter,
  walletAbi,
  quoteBuy,
  quoteSell,
  rateMinimum,
  loadManifest,
  HOOK,
} from "./pons";
import { readMarket, v4Quote } from "./market-reader";
import {
  marketFailure,
  StaleMarketCheckpoint,
  type MarketStage,
} from "./market-failure";
import { marketStore } from "./live-markets";
import {
  evaluate,
  entryLiquidityAllowed,
  quoteLimitsAllowed,
  type Account,
  type Position,
} from "../shared/strategy";
import type { Agent } from "../shared/config";
import { configHash } from "./config-hash";
import { recoverUncertain } from "./recovery";
import { autoWalletMode } from "./auto-wallet";
import { discoveryCandidates } from "./discovery";
import { unrealizedQuote } from "./accounting";
import {
  resumeServiceOutages,
  suspendForRecovery,
  transientServiceError,
  TEMPORARY_OUTAGE,
  finishAgentScan,
} from "./service-recovery";
export async function claimJob(db: DB, owner: string) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(
      "SELECT j.agent_id FROM jobs j JOIN agents a ON a.id=j.agent_id WHERE a.status='active' AND j.due_at<=now() AND (j.lease_until IS NULL OR j.lease_until<now()) ORDER BY j.due_at FOR UPDATE OF j SKIP LOCKED LIMIT 1",
    );
    if (!rows[0]) return null;
    await tx.query(
      "UPDATE jobs SET lease_owner=$1,lease_until=now()+interval '120 seconds',attempts=attempts+1 WHERE agent_id=$2",
      [owner, rows[0].agent_id],
    );
    return rows[0].agent_id as string;
  });
}
export async function recordDecision(
  db: DB,
  a: Agent,
  action: string,
  reason: string,
  token?: string,
) {
  await db.query(
    "INSERT INTO decisions(agent_id,version,token,action,reason) VALUES($1,$2,$3,$4,$5)",
    [a.id, a.version, token || null, action, reason],
  );
}
export async function settleFill(
  db: DB,
  tx: any,
  fill: {
    tokens: bigint;
    quote: bigint;
    fees: bigint;
    gas: bigint;
    feeAsset?: string;
    feeAmount?: bigint;
  },
  receipt: any,
) {
  await db.transaction(async (d) => {
    const existing = (
      await d.query(
        "SELECT id,status FROM transactions WHERE id=$1 FOR UPDATE",
        [tx.id],
      )
    ).rows[0];
    if (existing.status === "confirmed") return;
    const p = (
      await d.query(
        "SELECT * FROM positions WHERE agent_id=$1 AND token=$2 FOR UPDATE",
        [tx.agent_id, tx.token],
      )
    ).rows[0];
    let realized = 0n;
    if (tx.side === "buy") {
      const agent = (
        await d.query("SELECT config FROM agents WHERE id=$1", [tx.agent_id])
      ).rows[0];
      const quantity = BigInt(p?.quantity || 0) + fill.tokens;
      const cost = BigInt(p?.cost_wei || 0) + fill.quote + fill.gas;
      // Early Bird's fixed percentages track the actual purchase price.
      // Network gas remains in cost_wei for PnL but cannot trigger a price stop.
      const price =
        agent.config.plan === "Early Bird"
          ? (BigInt(p?.entry_price || 0) * BigInt(p?.quantity || 0) +
              fill.quote * 10n ** 18n) /
            quantity
          : (cost * 10n ** 18n) / quantity;
      await d.query(
        "INSERT INTO positions(agent_id,token,quantity,cost_wei,entry_price,high_water,opened_at) VALUES($1,$2,$3,$4,$5,$5,now()) ON CONFLICT(agent_id,token) DO UPDATE SET quantity=$3,cost_wei=$4,entry_price=$5",
        [
          tx.agent_id,
          tx.token,
          quantity.toString(),
          cost.toString(),
          price.toString(),
        ],
      );
    } else {
      if (!p || BigInt(p.quantity) < fill.tokens)
        throw new Error(
          "Fill exceeds recorded holdings; manual reconciliation required",
        );
      const cost = (BigInt(p.cost_wei) * fill.tokens) / BigInt(p.quantity);
      realized = fill.quote - fill.gas - cost;
      const quantity = BigInt(p.quantity) - fill.tokens;
      if (quantity === 0n)
        await d.query("DELETE FROM positions WHERE agent_id=$1 AND token=$2", [
          tx.agent_id,
          tx.token,
        ]);
      else
        await d.query(
          "UPDATE positions SET quantity=$1,cost_wei=$2 WHERE agent_id=$3 AND token=$4",
          [
            quantity.toString(),
            (BigInt(p.cost_wei) - cost).toString(),
            tx.agent_id,
            tx.token,
          ],
        );
    }
    await d.query(
      "INSERT INTO fills(tx_id,agent_id,token,side,tokens,quote_wei,fees_wei,gas_wei,realized_wei) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
      [
        tx.id,
        tx.agent_id,
        tx.token,
        tx.side,
        fill.tokens.toString(),
        fill.quote.toString(),
        fill.fees.toString(),
        fill.gas.toString(),
        realized.toString(),
      ],
    );
    await d.query(
      "UPDATE fills SET fee_asset=$1,fee_amount=$2 WHERE tx_id=$3",
      [
        fill.feeAsset || zeroAddress,
        (fill.feeAmount ?? fill.fees).toString(),
        tx.id,
      ],
    );
    await d.query(
      "UPDATE transactions SET status='confirmed',receipt=$1,raw_tx=NULL,updated_at=now() WHERE id=$2",
      [json(receipt), tx.id],
    );
  });
}
export async function reconcile(db: DB, adapter: PonsAdapter) {
  const deployment = await loadManifest();
  const rows = (
    await db.query(
      "SELECT t.*,a.wallet FROM transactions t JOIN agents a ON a.id=t.agent_id WHERE t.status IN ('signed','submitted')",
    )
  ).rows;
  for (const t of rows) {
    if (t.intent.selfFunded && !t.intent.transactionHash) continue;
    let receipt;
    try {
      receipt = await adapter.client.getTransactionReceipt({
        hash: t.intent.selfFunded ? t.intent.transactionHash : t.hash,
      });
    } catch (e: any) {
      if (e.name === "TransactionReceiptNotFoundError") continue;
      throw e;
    }
    let operationEvent: any;
    let attributedLogs = receipt.logs;
    if (t.intent.selfFunded) {
      if ((await adapter.client.getBlockNumber()) < receipt.blockNumber + 12n)
        continue;
      if (
        (await adapter.client.getBlock({ blockNumber: receipt.blockNumber }))
          .hash !== receipt.blockHash
      )
        throw new Error("Receipt was reorganized");
      let previousOperationIndex = -1;
      for (const [logIndex, log] of receipt.logs.entries()) {
        if (log.address.toLowerCase() !== AGENT_ENTRY_POINT.toLowerCase())
          continue;
        try {
          const event = decodeEventLog({
            abi: entryPointAbi,
            data: log.data,
            topics: log.topics,
          });
          if (
            event.eventName === "UserOperationEvent" &&
            event.args.userOpHash === operationHash(t.intent.operation, deployment?.chainId) &&
            event.args.sender.toLowerCase() === t.wallet.toLowerCase() &&
            event.args.nonce === BigInt(t.intent.operation.nonce)
          ) {
            operationEvent = event.args;
            attributedLogs = receipt.logs.slice(
              previousOperationIndex + 1,
              logIndex + 1,
            );
          }
          if (event.eventName === "UserOperationEvent")
            previousOperationIndex = logIndex;
        } catch {}
      }
      if (!operationEvent)
        throw new Error("Receipt has no attributable agent operation");
    }
    if (receipt.status === "reverted" || operationEvent?.success === false) {
      await db.query(
        "UPDATE transactions SET status='reverted',receipt=$1,error='On-chain transaction reverted',raw_tx=NULL WHERE id=$2",
        [json(receipt), t.id],
      );
      await db.query(
        "UPDATE agents SET status='error',error='Transaction reverted. Review before resuming' WHERE id=$1",
        [t.agent_id],
      );
      continue;
    }
    if ((await adapter.client.getBlockNumber()) < receipt.blockNumber + 12n)
      continue;
    if (
      (await adapter.client.getBlock({ blockNumber: receipt.blockNumber }))
        .hash !== receipt.blockHash
    )
      throw new Error("Receipt was reorganized");
    let trade: any;
    for (const log of attributedLogs)
      if (log.address.toLowerCase() === t.wallet.toLowerCase())
        try {
          const e = decodeEventLog({
            abi: walletAbi,
            data: log.data,
            topics: log.topics,
          });
          if (
            e.eventName === "Trade" &&
            e.args.token.toLowerCase() === t.token.toLowerCase() &&
            e.args.tradeNonce === BigInt(t.intent.nonce)
          )
            trade = e.args;
        } catch {}
    if (!trade) throw new Error("Receipt has no attributable wallet trade");
    const gas = operationEvent
      ? operationEvent.actualGasCost
      : receipt.gasUsed * receipt.effectiveGasPrice;
    let tokens: bigint,
      quote: bigint,
      fees = 0n,
      feeAsset: string = zeroAddress,
      feeAmount = 0n;
    if (t.intent.phase === "curve") {
      const f = adapter.reconcileCurve(
        attributedLogs,
        t.intent.curve,
        t.wallet,
      );
      tokens = t.side === "buy" ? f.tokensOut : f.tokensIn;
      quote = t.side === "buy" ? f.quoteIn : f.quoteOut;
      fees = f.fee + f.tax;
    } else {
      const manifest = deployment;
      if (!manifest)
        throw new Error(
          "Manifest unavailable during v4 receipt reconciliation",
        );
      let actual: any;
      for (const log of attributedLogs) {
        try {
          if (log.address.toLowerCase() === manifest.v4Executor.toLowerCase()) {
            const e = decodeEventLog({
              abi: parseAbi([
                "event TradeSettled(address indexed recipient,address indexed token,bool buy,uint256 input,uint256 output)",
              ]),
              data: log.data,
              topics: log.topics,
            });
            if (
              e.args.recipient.toLowerCase() === t.wallet.toLowerCase() &&
              e.args.token.toLowerCase() === t.token.toLowerCase() &&
              e.args.buy === (t.side === "buy")
            )
              actual = e.args;
          }
          if (manifest.chainId === ELYSIUM_CHAIN_ID &&
              log.address.toLowerCase() === manifest.contracts.hook.address.toLowerCase()) {
            const { args } = decodeEventLog({
              abi: parseAbi([
                "event FeeAccrued(bytes32 indexed poolId,bool zeroForOne,int256 amountSpecified,uint256 fee,uint256 protocolPart)",
              ]),
              data: log.data,
              topics: log.topics,
            });
            if (args.poolId === t.intent.poolId && args.zeroForOne === (t.side === "buy"))
              feeAmount += args.fee;
          } else if (log.address.toLowerCase() === HOOK.toLowerCase()) {
            const e = decodeEventLog({
              abi: parseAbi([
                "event HookFeeCollected(bytes32 indexed poolId,address currency,uint256 feeAmount,uint256 taxAmount)",
              ]),
              data: log.data,
              topics: log.topics,
            });
            feeAsset = e.args.currency;
            feeAmount += e.args.feeAmount + e.args.taxAmount;
          }
        } catch {}
      }
      if (!actual) throw new Error("Missing attributable v4 settlement event");
      tokens = t.side === "buy" ? actual.output : actual.input;
      quote = t.side === "buy" ? actual.input : actual.output;
      if (feeAsset === zeroAddress) fees = feeAmount;
    }
    await settleFill(
      db,
      t,
      {
        tokens,
        quote,
        fees,
        gas,
        feeAsset,
        feeAmount: t.intent.phase === "curve" ? fees : feeAmount,
      },
      { ...receipt, blockNumber: receipt.blockNumber.toString() },
    );
  }
}
export async function workerOnce(db: DB, requestSigner = fetch) {
  if (!process.env.PONS_RPC_URL) {
    await heartbeat(db, "worker", false, "Execution RPC is not configured");
    return;
  }
  const adapter = new PonsAdapter(rpcClient());
  await recoverAgentOperations(db);
  await reconcile(db, adapter);
  await recoverUncertain(db, adapter, requestSigner);
  const r = await readiness(db, { checkWorker: false });
  if (!r.ready) {
    await heartbeat(db, "worker", false, r.blockers.join("; "));
    await suspendForRecovery(db);
    return;
  }
  await heartbeat(
    db,
    "worker",
    true,
    "Scheduler and receipt reconciliation running",
  );
  await resumeServiceOutages(db);
  await resumeResolvedAgentOperations(db);
  const lease = randomUUID(),
    id = await claimJob(db, lease);
  if (!id) return;
  let a: Agent | undefined;
  try {
    a = (await db.query<Agent>("SELECT * FROM agents WHERE id=$1", [id]))
      .rows[0];
    if (!a.wallet) throw new Error("No agent wallet");
    if (await hasPendingAgentOperation(db, id)) {
      await recordDecision(
        db,
        a,
        "skip",
        "Waiting for the previous agent operation to be reconciled",
      );
      return;
    }
    const walletProblem = walletExecutionProblem(
      (await autoWalletMode(adapter.client, a.wallet as Address)).version,
    );
    if (walletProblem) throw new Error(walletProblem);
    const index = (
      await db.query("SELECT * FROM heartbeats WHERE service='indexer'")
    ).rows[0];
    if (!index?.ok || Date.now() - new Date(index.updated_at).getTime() > 60000)
      throw new Error("Indexer is unavailable or stale");
    const positions = (
      await db.query("SELECT * FROM positions WHERE agent_id=$1", [id])
    ).rows;
    const totals = (
      await db.query(
        "SELECT COALESCE(sum(CASE WHEN side='buy' THEN quote_wei ELSE 0 END),0)::text AS spent,COALESCE(sum(CASE WHEN realized_wei<0 THEN -realized_wei ELSE 0 END),0)::text AS loss,count(*)::int AS trades,extract(epoch FROM max(at)) AS last FROM fills WHERE agent_id=$1 AND at>=date_trunc('day',now() AT TIME ZONE 'UTC')",
        [id],
      )
    ).rows[0];
    const last = (
      await db.query(
        "SELECT extract(epoch FROM max(at)) AS last FROM fills WHERE agent_id=$1",
        [id],
      )
    ).rows[0];
    const account: Account = {
      balanceWei: await adapter.client.getBalance({
        address: a.wallet as Address,
      }),
      openPositions: positions.length,
      dailySpendWei: BigInt(totals.spent),
      dailyLossWei: BigInt(totals.loss),
      dailyTrades: totals.trades,
      lastTradeAt: Number(last.last || 0),
    };
    // Strategy budgeting reserves maxGasWei. Count the already prepaid part
    // once, so gas held by EntryPoint is not reserved a second time in the wallet.
    const gasDeposit = await adapter.client.readContract({
      address: AGENT_ENTRY_POINT,
      abi: entryPointAbi,
      functionName: "balanceOf",
      args: [a.wallet as Address],
    });
    const gasCap = BigInt(a.config.maxGasWei);
    account.balanceWei += gasDeposit < gasCap ? gasDeposit : gasCap;
    const valuation = await unrealizedQuote(a, positions);
    const entriesBlocked = valuation.value === null;
    if (valuation.value !== null && BigInt(valuation.value) < 0n)
      account.dailyLossWei += -BigInt(valuation.value);
    const marketDb = marketStore(db);
    const markets = (
      await marketDb.query(
        "SELECT * FROM markets WHERE supported=true ORDER BY launched_at DESC",
      )
    ).rows;
    if (!markets.length)
      await recordDecision(
        db,
        a,
        "skip",
        "No verified native-ETH markets have been indexed",
      );
    const selection = await autoWalletMode(adapter.client, a.wallet as Address);
    const checks = selection.automatic
      ? (
          await db.query(
            "SELECT token,max(id) AS checked FROM decisions WHERE agent_id=$1 GROUP BY token",
            [a.id],
          )
        ).rows
      : [];
    const candidates = selection.automatic
      ? discoveryCandidates(
          markets,
          positions,
          checks,
          a.config,
          Math.floor(Date.now() / 1000),
        ).filter(
          (row) =>
            positions.some(
              (p) => p.token.toLowerCase() === row.token.toLowerCase(),
            ) ||
            a!.config.plan === "Early Bird" ||
            (row.snapshot &&
              entryLiquidityAllowed(
                a!.config,
                BigInt(row.snapshot.liquidity || 0),
              )),
        )
      : markets;
    if (selection.automatic && !candidates.length)
      await recordDecision(
        db,
        a,
        "skip",
        "Automatic discovery: no observed markets currently pass the configured entry age and liquidity filters; collection continues independently",
      );
    const scanStarted = Date.now();
    for (const row of candidates) {
      if (Date.now() - scanStarted > 60000) {
        await recordDecision(
          db,
          a,
          "skip",
          "Discovery scan will continue with remaining markets on the next cycle",
        );
        break;
      }
      let submissionStarted = false;
      let stage: MarketStage = "wallet permission";
      try {
        const policy = selection.automatic
          ? [true]
          : selection.version === 2
            ? [false]
            : await adapter.client.readContract({
                address: a.wallet as Address,
                abi: parseAbi([
                  "function markets(address) view returns(bool,uint256,uint256,uint256)",
                ]),
                functionName: "markets",
                args: [row.token],
              });
        if (!policy[0]) {
          await recordDecision(
            db,
            a,
            "skip",
            "Token is not in the owner-approved wallet allowlist",
            row.token,
          );
          continue;
        }
        stage = "market data";
        // Collector snapshots reject ineligible entries without repeating RPC
        // reads. Every potential trade still re-reads and evaluates live data.
        const held = positions.some(
          (p) => p.token.toLowerCase() === row.token.toLowerCase(),
        );
        let m =
          (!held && selection.automatic && a.config.plan !== "Early Bird"
            ? await currentObservedMarket(marketDb, row, a.config.staleAfterSec)
            : null) ||
          (await readMarket(
            marketDb,
            adapter,
            row,
            a.wallet as Address,
            a.config,
            { verifiedManifest: r.manifest! },
          ));
        stage = "strategy evaluation";
        const p = positions.find((p) => p.token === row.token);
        const position: Position | undefined = p
          ? {
              token: p.token,
              quantity: BigInt(p.quantity),
              costWei: BigInt(p.cost_wei),
              entryPrice: BigInt(p.entry_price),
              highWater: BigInt(p.high_water),
              openedAt: new Date(p.opened_at).getTime() / 1000,
            }
          : undefined;
        if (entriesBlocked && !position) {
          await recordDecision(
            db,
            a,
            "skip",
            "New entries blocked: existing holdings cannot be valued with fresh exit quotes",
            row.token,
          );
          continue;
        }
        let decision = evaluate(
          a.config,
          { ...m, gasWei: 0n },
          account,
          Math.floor(Date.now() / 1000),
          position,
        );
        if ("highWater" in decision && decision.highWater && position)
          await db.query(
            "UPDATE positions SET high_water=$1 WHERE agent_id=$2 AND token=$3",
            [decision.highWater.toString(), id, row.token],
          );
        if (decision.action !== "buy" && decision.action !== "sell") {
          await recordDecision(
            db,
            a,
            decision.action,
            decision.reason,
            row.token,
          );
          continue;
        }
        // Zero gas above is a prefilter only. No signing is allowed until the
        // paid bundler estimate passes the full strategy below.
        m = await readMarket(
          marketDb,
          adapter,
          row,
          a.wallet as Address,
          a.config,
          { verifiedManifest: r.manifest! },
        );
        decision = evaluate(
          a.config,
          { ...m, gasWei: 0n },
          account,
          Math.floor(Date.now() / 1000),
          position,
        );
        if (decision.action !== "buy" && decision.action !== "sell") {
          await recordDecision(
            db,
            a,
            decision.action,
            decision.reason,
            row.token,
          );
          continue;
        }
        const buy = decision.action === "buy";
        stage = "fresh quote";
        const fresh = await adapter.state(row.token, a.wallet as Address, undefined, r.manifest ?? undefined);
        if (fresh.phase !== m.phase)
          throw new Error("Market phase changed before simulation");
        const currentFeeBps = fresh.montra
          ? Number(((buy ? fresh.montra.buyFeePips : fresh.montra.sellFeePips) + 99n) / 100n)
          : fresh.curve
          ? Number(
              fresh.curve.feeBps +
                fresh.curve.creatorTaxBps +
                (buy ? fresh.curve.snipeBps : 0n),
            )
          : 0;
        if (!quoteLimitsAllowed(a.config, currentFeeBps, 0n)) {
          await recordDecision(
            db,
            a,
            "skip",
            "Current recipient-specific taxes and fees exceed the limit",
            row.token,
          );
          continue;
        }
        const q = fresh.curve
          ? buy
            ? quoteBuy(fresh.curve, decision.amount)
            : quoteSell(fresh.curve, decision.amount)
          : await v4Quote(adapter.client, row.token, buy, decision.amount);
        const impact = buy
          ? 10000n - (q.output * m.price * 10000n) / (q.spent * 10n ** 18n)
          : 10000n -
            (q.output * 10n ** 18n * 10000n) / (decision.amount * m.price);
        if (!quoteLimitsAllowed(a.config, currentFeeBps, impact)) {
          await recordDecision(
            db,
            a,
            "skip",
            "Current quote impact and fees exceed the limit",
            row.token,
          );
          continue;
        }
        const minimum =
          fresh.curve && buy
            ? rateMinimum(
                q.output,
                decision.amount,
                q.spent,
                a.config.maxSlippageBps,
              )
            : (q.output * BigInt(10000 - a.config.maxSlippageBps)) / 10000n;
        stage = "wallet nonce";
        const nonce = await adapter.client.readContract({
          address: a.wallet as Address,
          abi: walletAbi,
          functionName: "nonce",
        });
        // Include gas estimation, signer checks and bundler inclusion time.
        // Stay below the wallet's immutable 300-second maximum.
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 240);
        stage = "transaction simulation";
        await adapter.simulateWallet(
          a.wallet as Address,
          AGENT_ENTRY_POINT,
          row.token,
          buy,
          decision.amount,
          minimum,
          deadline,
          nonce,
          configHash(a.config),
        );
        const call = adapter.buildWalletCall(
          a.wallet as Address,
          row.token,
          buy,
          decision.amount,
          minimum,
          deadline,
          nonce,
          configHash(a.config),
        );
        stage = "gas estimation";
        const operation = await prepareAgentOperation(a, call.data);
        const finalDecision = evaluate(
          a.config,
          { ...m, gasWei: operationCost(operation) },
          account,
          Math.floor(Date.now() / 1000),
          position,
        );
        if (
          finalDecision.action !== decision.action ||
          !("amount" in finalDecision) ||
          finalDecision.amount !== decision.amount
        ) {
          await recordDecision(db, a, "skip", finalDecision.reason, row.token);
          continue;
        }
        submissionStarted = true;
        await submitAgentOperation(
          db,
          a,
          call,
          {
            token: row.token,
            buy,
            phase: fresh.phase,
            ...(fresh.montra && { poolId: fresh.montra.poolId }),
            curve: fresh.launch.curve,
            nonce,
          },
          lease,
          operation,
          requestSigner,
        );
        await recordDecision(
          db,
          a,
          "pending",
          `${buy ? "Buy" : "Sell"} operation prepared; waiting for verified inclusion`,
          row.token,
        );
        break;
      } catch (error) {
        if (!selection.automatic || submissionStarted) throw error;
        // Never retry an ambiguous signature/broadcast. Only pre-submission
        // market failures can be skipped while discovery checks other tokens.
        await recordDecision(
          db,
          a,
          "skip",
          marketFailure(stage, error),
          row.token,
        );
        // All tokens share this checkpoint; avoid repeating the same failed read.
        if (
          error instanceof StaleMarketCheckpoint ||
          transientServiceError(error)
        )
          break;
      }
    }
    await finishAgentScan(db, id, a.version);
  } catch (e) {
    if (e instanceof AgentOperationPending) {
      if (a) await recordDecision(db, a, "pending", e.message);
      return;
    }
    const message = transientServiceError(e)
      ? TEMPORARY_OUTAGE
      : e instanceof Error
        ? e.message
        : "Execution failed";
    await db.query(
      "UPDATE agents SET status='error',error=$1 WHERE id=$2 AND version=$3 AND status='active'",
      [message, id, a?.version ?? -1],
    );
    if (a) await recordDecision(db, a, "error", message);
  } finally {
    await db.query(
      "UPDATE jobs SET lease_owner=NULL,lease_until=NULL,due_at=now()+interval '15 seconds' WHERE agent_id=$1 AND lease_owner=$2",
      [id, lease],
    );
  }
}
