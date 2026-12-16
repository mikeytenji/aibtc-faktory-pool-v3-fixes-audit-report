// PoC battery: faktory-pool-v3 fixes audit (bounty mxo6zext9aafa94ba39e)
// Pool copy byte-identical to HEAD 5f6484f (bcdb3fd user-out, 833bb1f
// asset="*" rejection) except 3 principal-swap lines (trait + SBTC ->
// simnet mocks). Original c44f800 run: poc-output-c44f800.txt (61/61).
// Run: node poc.mjs
import { initSimnet } from "@stacks/clarinet-sdk";
import { readFileSync } from "fs";
import { Cl } from "@stacks/transactions";

const POOL = "faktory-pool-v3";
const FAKTORY = "SMH8FRN30ERW1SX26NJTJCKTDR3H27NRJ6W75WQE";
let simnet, deployer, loot, user, poolAddr, wrapperAddr;
let pass = 0, fail = 0;

function pp(r) { return Cl.prettyPrint(r.result); }
function call(c, fn, args, sender) { return simnet.callPublicFn(c, fn, args, sender); }
function expectOk(c, fn, args, sender, label) {
  const r = call(c, fn, args, sender); const s = pp(r);
  if (s.startsWith("(ok")) { pass++; console.log(`PASS ok    ${label}`); }
  else { fail++; console.log(`FAIL ok    ${label} -> ${s}`); }
  return r;
}
function expectErr(c, fn, args, sender, label, code) {
  let r;
  try { r = call(c, fn, args, sender); }
  catch (e) { pass++; console.log(`PASS err   ${label} -> runtime abort (thrown)`); return null; }
  const s = pp(r);
  const want = code ? `(err u${code})` : "(err";
  if (s.startsWith(want)) { pass++; console.log(`PASS err   ${label} -> ${s}`); }
  else { fail++; console.log(`FAIL err   ${label} -> ${s} (want ${want})`); }
  return r;
}
function read(c, fn, args) { return pp(simnet.callReadOnlyFn(c, fn, args, deployer)); }
function bal(c, who) {
  const s = read(c, "get-balance", [Cl.principal(who)]);
  return BigInt(s.match(/u(\d+)/)[1]);
}
function reserves() {
  const s = read(POOL, "get-reserves-quote", []);
  const m = [...s.matchAll(/u(\d+)/g)].map(x => BigInt(x[1]));
  return { lp: m[0], sbtc: m[1], token: m[2], raw: s };
}
function check(cond, label, extra = "") {
  if (cond) { pass++; console.log(`PASS check ${label} ${extra}`); }
  else { fail++; console.log(`FAIL check ${label} ${extra}`); }
}
async function fresh() {
  simnet = await initSimnet("./Clarinet.toml");
  const a = simnet.getAccounts();
  deployer = a.get("deployer"); loot = a.get("wallet_1"); user = a.get("wallet_2");
  for (const name of ["standard-token", "evil-token", "wrapper"]) {
    const src = readFileSync(`./contracts/${name}.clar`, "utf8");
    const d = simnet.deployContract(name, src, { clarityVersion: 7 }, deployer);
    if (!pp(d).startsWith("(ok")) throw new Error(`deploy ${name}: ${pp(d)}`);
  }
  poolAddr = `${deployer}.${POOL}`;
  wrapperAddr = `${deployer}.wrapper`;
  for (const who of [deployer, loot, user, wrapperAddr]) {
    call("mock-sbtc", "mint", [Cl.uint(10000000), Cl.principal(who)], deployer);
    call("standard-token", "mint", [Cl.uint(10000000), Cl.principal(who)], deployer);
    call("evil-token", "mint", [Cl.uint(10000000), Cl.principal(who)], deployer);
  }
}
function initArgs(tokenName, asset, seed, extra) {
  return [Cl.contractPrincipal(deployer, tokenName), Cl.stringAscii(asset),
    Cl.uint(seed), Cl.uint(extra), Cl.stringAscii("LP"), Cl.stringAscii("LP")];
}
function arm(mode, amt, target) {
  call("evil-token", "arm", [Cl.uint(mode), Cl.uint(amt), Cl.principal(target), Cl.principal(loot)], deployer);
}

// ---------- A: init guards + probe ----------
console.log("=== A: init guards + asset probe ===");
await fresh();
expectErr(POOL, "initialize-pool", initArgs("mock-sbtc", "sbtc-token", 100000, 0), deployer, "A1 token=SBTC", 408);
expectErr(POOL, "initialize-pool", initArgs("standard-token", "standard-token", 9999, 0), deployer, "A2 seed 9999 < MIN_SEED", 409);
expectErr(POOL, "initialize-pool", initArgs("standard-token", "wrong-name", 100000, 0), deployer, "A3 wrong asset name aborts");
expectErr(POOL, "initialize-pool", initArgs("standard-token", "", 100000, 0), deployer, "A4 empty asset aborts");
expectErr(POOL, "initialize-pool", initArgs(POOL, "lp-sbtc-token", 100000, 0), deployer, "A5 token=pool itself aborts");
expectOk(POOL, "initialize-pool", initArgs("standard-token", "standard-token", 10000, 0), deployer, "A6 seed=10000 extra=0 opens");
let r = reserves();
check(r.sbtc === 10000n && r.token === 9999n, "A6 reserves 10000/9999", r.raw);
check(bal("mock-sbtc", poolAddr) === 10000n && bal("standard-token", poolAddr) === 9999n,
  "A6 balances == reserves (probe 1 unit out, no desync)");
check(bal("standard-token", FAKTORY) === 1n, "A6 probe unit landed at FAKTORY_ADDRESS");

await fresh();
expectErr(POOL, "initialize-pool", initArgs("standard-token", "*", 10000, 0), deployer,
  "A7 asset='*' wildcard now rejected at HEAD 833bb1f (first reported mxo7j3lwd, credited)", 408);
expectErr(POOL, "initialize-pool", initArgs("standard-token", "* ", 10000, 0), deployer,
  "A7b asset='* ' (trailing space) aborts, no wildcard variant");
expectErr(POOL, "initialize-pool", initArgs("standard-token", " *", 10000, 0), deployer,
  "A7c asset=' *' (leading space) aborts, no wildcard variant");

await fresh();
arm(1, 5000, deployer); // steal deployer sBTC during a token transfer
const depSbtcBefore = bal("mock-sbtc", deployer);
expectErr(POOL, "initialize-pool", initArgs("evil-token", "evil-token", 100000, 0), deployer,
  "A8 probe/seed callback stealing deployer sBTC aborts init");
check(bal("mock-sbtc", deployer) === depSbtcBefore && bal("mock-sbtc", loot) === 10000000n,
  "A8 deployer/loot sBTC unchanged");
arm(0, 0, deployer);
expectOk(POOL, "initialize-pool", initArgs("evil-token", "evil-token", 100000, 0), deployer,
  "A8 disarmed init opens (abort left pool unopened, retry clean)");

await fresh();
arm(11, 5000, deployer); // steal only on pool-sender transfer = the probe
expectErr(POOL, "initialize-pool", initArgs("evil-token", "evil-token", 100000, 0), deployer,
  "A9 probe callback stealing deployer sBTC aborts init", 403);
check(bal("mock-sbtc", loot) === 10000000n, "A9 loot got nothing");
arm(0, 0, deployer);
expectOk(POOL, "initialize-pool", initArgs("evil-token", "evil-token", 100000, 0), deployer, "A9 disarmed init opens");

// ---------- B: gate ----------
console.log("=== B: wallet-only gate ===");
await fresh();
expectOk(POOL, "initialize-pool", initArgs("standard-token", "standard-token", 100000, 100000), deployer, "B0 init");
expectOk(POOL, "buy", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(10000), Cl.uint(0)], user, "B1 direct wallet buy");
expectErr("wrapper", "buy-direct", [Cl.uint(10000), Cl.uint(0)], user, "B2 unapproved contract buy", 403);
expectErr("wrapper", "buy-wrapped", [Cl.uint(10000), Cl.uint(0)], user, "B3 unapproved contract in as-contract? buy", 403);
expectErr("wrapper", "sell-direct", [Cl.uint(10000), Cl.uint(0)], user, "B4 unapproved contract sell", 403);
expectOk(POOL, "approve-caller", [Cl.principal(wrapperAddr)], deployer, "B5 approve wrapper");
const userTokBefore = bal("standard-token", user);
expectOk("wrapper", "buy-direct", [Cl.uint(10000), Cl.uint(0)], user, "B5 approved router buy (user funds)");
check(bal("standard-token", user) > userTokBefore, "B5 token-out landed at user, not router");
expectOk(POOL, "revoke-caller", [Cl.principal(wrapperAddr)], deployer, "B6 revoke wrapper");
expectErr("wrapper", "buy-direct", [Cl.uint(10000), Cl.uint(0)], user, "B6 revoked router buy", 403);
expectOk(POOL, "set-gated", [Cl.bool(false)], deployer, "B7 set-gated false");
expectOk("wrapper", "buy-direct", [Cl.uint(10000), Cl.uint(0)], user, "B7 ungated contract buy works (and short-circuits)");
expectOk(POOL, "set-gated", [Cl.bool(true)], deployer, "B8 set-gated true");

// ---------- C: fee ceil ----------
console.log("=== C: fee ceil ===");
function quoteFee(amount, isBuy) {
  const s = read(POOL, "get-exchange-quote", [Cl.uint(amount), Cl.bool(isBuy)]);
  return BigInt(s.match(/fee: u(\d+)/)[1]);
}
check(quoteFee(1, true) === 1n && quoteFee(999, true) === 1n && quoteFee(1000, true) === 1n && quoteFee(1001, true) === 2n,
  "C1 buy fee ceil: 1->1 999->1 1000->1 1001->2");
const uSbtc = bal("mock-sbtc", user), uTok = bal("standard-token", user);
expectErr(POOL, "buy", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(1), Cl.uint(0)], user, "C2 buy 1 sat aborts (0 to pool)");
expectErr(POOL, "buy", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(2), Cl.uint(0)], user, "C3 buy 2 sats aborts (token-out 0)");
expectErr(POOL, "sell", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(1), Cl.uint(0)], user, "C4 sell 1 token unit aborts clean");
check(bal("mock-sbtc", user) === uSbtc && bal("standard-token", user) === uTok, "C2-C4 dust aborts moved nothing");
const fakBefore = bal("mock-sbtc", FAKTORY); r = reserves();
expectOk(POOL, "buy", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(100000), Cl.uint(0)], user, "C5 buy 100000");
check(bal("mock-sbtc", FAKTORY) - fakBefore === 100n, "C5 Faktory fee exactly 100 (ceil 0.1%)");
check(reserves().sbtc - r.sbtc === 99900n, "C5 reserve-sbtc += in - fee");
check(bal("mock-sbtc", poolAddr) === reserves().sbtc && bal("standard-token", poolAddr) === reserves().token,
  "C5 balances == reserves after trades");

// ---------- D: restrict-assets on inbound pulls ----------
console.log("=== D: restrict-assets? inbound pulls (evil token) ===");
await fresh();
expectOk(POOL, "initialize-pool", initArgs("evil-token", "evil-token", 100000, 100000), deployer, "D0 init evil pool");
expectOk(POOL, "add-liquidity", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(50000), Cl.uint(1000000), Cl.uint(1000000)], user, "D0 user add-liquidity (gets LP)");
for (const [mode, label] of [[1, "sBTC"], [2, "LP"], [3, "STX"]]) {
  arm(mode, 5000, user);
  const before = [bal("mock-sbtc", user), bal(POOL, user), bal("evil-token", user), bal("mock-sbtc", loot)];
  expectErr(POOL, "sell", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(10000), Cl.uint(0)], user,
    `D sell pull stealing seller ${label} aborts`);
  const after = [bal("mock-sbtc", user), bal(POOL, user), bal("evil-token", user), bal("mock-sbtc", loot)];
  check(before.join() === after.join(), `D sell ${label} steal: balances unchanged`);
}
arm(1, 5000, user);
expectErr(POOL, "add-liquidity", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(10000), Cl.uint(1000000), Cl.uint(1000000)], user,
  "D add-liquidity pull stealing LP sBTC aborts");
arm(0, 0, user);
expectOk(POOL, "sell", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(10000), Cl.uint(0)], user, "D disarmed sell ok");

// ---------- E: payout callbacks (buy / remove) ----------
console.log("=== E: token callback during payouts ===");
for (const [mode, target, label] of [
  [2, user, "buyer LP"], [1, user, "buyer sBTC"], [1, poolAddr, "pool sBTC"]]) {
  arm(mode, 5000, target);
  const before = [bal("mock-sbtc", user), bal(POOL, user), bal("mock-sbtc", poolAddr), bal("mock-sbtc", loot)];
  expectErr(POOL, "buy", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(10000), Cl.uint(0)], user,
    `E buy payout stealing ${label} aborts`);
  const after = [bal("mock-sbtc", user), bal(POOL, user), bal("mock-sbtc", poolAddr), bal("mock-sbtc", loot)];
  check(before.join() === after.join(), `E buy ${label}: balances unchanged`);
}
for (const [mode, label] of [[1, "remover sBTC (incl. just-paid leg)"], [2, "remover remaining LP"]]) {
  arm(mode, 5000, user);
  const before = [bal("mock-sbtc", user), bal(POOL, user), bal("mock-sbtc", loot)];
  expectErr(POOL, "remove-liquidity", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(10000), Cl.uint(0), Cl.uint(0)], user,
    `E remove payout stealing ${label} aborts`);
  const after = [bal("mock-sbtc", user), bal(POOL, user), bal("mock-sbtc", loot)];
  check(before.join() === after.join(), `E remove ${label}: balances unchanged`);
}
arm(0, 0, user);
expectOk(POOL, "buy", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(10000), Cl.uint(0)], user, "E disarmed buy ok");
expectOk(POOL, "remove-liquidity", [Cl.contractPrincipal(deployer, "evil-token"), Cl.uint(10000), Cl.uint(0), Cl.uint(0)], user, "E disarmed remove ok");
check(bal("mock-sbtc", poolAddr) === reserves().sbtc && bal("evil-token", poolAddr) === reserves().token,
  "E final balances == reserves");

// ---------- F: HEAD additions (bcdb3fd user-out) + interactions ----------
console.log("=== F: user-out quote vs execution, dust boundary, router sell ===");
await fresh();
expectOk(POOL, "initialize-pool", initArgs("standard-token", "standard-token", 10000, 0), deployer, "F0 init min-seed 10000/9999");
function quote(amount, isBuy) {
  const s = read(POOL, "get-exchange-quote", [Cl.uint(amount), Cl.bool(isBuy)]);
  const g = (k) => BigInt(s.match(new RegExp(k + ": u(\\d+)"))[1]);
  return { amountOut: g("amount-out"), fee: g("fee"), userOut: g("user-out") };
}
check(quote(3, true).userOut === 0n && quote(3, false).userOut === 0n,
  "F1 dust quote user-out=0 both sides at amount 3 (10000/9999)");
check(quote(4, true).userOut === 1n && quote(4, false).userOut === 1n,
  "F1 min viable trade user-out=1 both sides at amount 4");
const fSbtc = bal("mock-sbtc", user), fTok = bal("standard-token", user);
expectErr(POOL, "buy", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(3), Cl.uint(0)], user, "F2 buy 3 aborts atomically");
expectErr(POOL, "sell", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(3), Cl.uint(0)], user, "F2 sell 3 aborts atomically");
check(bal("mock-sbtc", user) === fSbtc && bal("standard-token", user) === fTok, "F2 dust aborts moved nothing");
let q = quote(4, true);
const tokBefore4 = bal("standard-token", user);
expectOk(POOL, "buy", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(4), Cl.uint(q.userOut)], user,
  "F3 buy 4 with min-token-out = user-out passes (frontend guidance safe)");
check(bal("standard-token", user) - tokBefore4 === q.userOut, "F3 buy delivered exactly user-out");
q = quote(4, false);
const sbtcBefore4 = bal("mock-sbtc", user);
expectOk(POOL, "sell", [Cl.contractPrincipal(deployer, "standard-token"), Cl.uint(4), Cl.uint(q.userOut)], user,
  "F4 sell 4 with min-sbtc-out = user-out passes");
check(bal("mock-sbtc", user) - sbtcBefore4 === q.userOut, "F4 sell delivered exactly user-out (gross - fee)");
for (const amt of [100, 999, 1000, 1001, 10000]) {
  const qb = quote(amt, true);
  check(qb.userOut === qb.amountOut, `F5 buy user-out == amount-out at ${amt}`);
  const qs = quote(amt, false);
  check(qs.userOut === qs.amountOut - qs.fee && qs.userOut >= 0n, `F5 sell user-out == gross - fee at ${amt}`);
}
expectOk(POOL, "approve-caller", [Cl.principal(wrapperAddr)], deployer, "F6 approve wrapper");
const uTok6 = bal("standard-token", user), uSbtc6 = bal("mock-sbtc", user);
expectOk("wrapper", "sell-direct", [Cl.uint(1000), Cl.uint(0)], user, "F6 approved router sell settles");
check(bal("standard-token", user) < uTok6 && bal("mock-sbtc", user) > uSbtc6,
  "F6 router sell pulled user token, paid user sBTC (restrict-assets sender = user)");
check(bal("mock-sbtc", poolAddr) === reserves().sbtc && bal("standard-token", poolAddr) === reserves().token,
  "F7 final balances == reserves at HEAD");

console.log(`\nTOTAL: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
