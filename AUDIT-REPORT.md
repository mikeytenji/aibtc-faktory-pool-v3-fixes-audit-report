# Audit: faktory-pool-v3 fixes (init checks, wallet-only gate, fee ceil, restrict-assets)

Bounty `mxo6zext9aafa94ba39e` · Code: `Rapha-btc/faktory-pool-v3` @ `c44f800` (newest commit when started;
contract byte-identical to the bounty-named `8e6f995`, c44f800 is docs-only) ·
`contracts/faktory-pool-v3.clar` (441 lines). README.md and README-audit-bounty-mxlb8jqz.md read first.
Standard-token model as documented; out-of-scope list honoured.

## Verdict

**No new valid finding.** All five fixes hold under an executed attack battery
(clarinet-sdk, Clarity 7, 61/61 checks pass, `poc/poc.mjs` + `poc/poc-output.txt` in this repo).
The one real residual in the changed code — `initialize-pool` accepting `asset = "*"` because
`with-ft` treats `"*"` as a wildcard — was already reported first by submission `mxo7j3lwd7a1f3f16b2d`;
independently reproduced here (test A7) and **credited to that reporter, not claimed**.

What this entry adds beyond the earlier no-finding reviews is executed completeness evidence on the
question the bounty itself asks in area 5 — *can a token still take more than the exact amount from
the user during its transfer?* — including the transfer sites the fix did **not** wrap, plus STX/LP
steal attempts and gate/router behaviour, all run, not reasoned.

PoC harness note: the pool copy in `poc/contracts/` is byte-identical to `c44f800` except 3 lines
(trait principal x2, `SBTC` constant) swapped to simnet mocks, since simnet has no sBTC. No pool
logic changed. `poc/contracts/evil-token.clar` is a token whose `transfer` tries to steal a chosen
asset (sBTC / pool LP / STX) from a chosen target mid-transfer; `poc/contracts/wrapper.clar` is an
unapproved-contract / router caller.

## Area 1 — asset-name probe (`initialize-pool`, L373-376)

- Wrong asset name aborts init at the seed `add-liquidity` pull already: the `restrict-assets?`
  allowance names the given asset while the transfer moves the real one (err u128, test A3).
  Empty asset aborts (runtime BadTokenName, A4). The 1-unit probe is a second, outbound proof.
- Correct init is unbroken at the minimum: seed 10,000 / extra 0 opens with reserves
  10,000 sBTC / 9,999 token, balances exactly equal reserves, probe unit at `FAKTORY_ADDRESS`
  (A6). No desync: `reserve-token = seed + extra - 1` matches the real balance after the probe.
- Probe callback: a token that tries to steal the deployer's sBTC during the probe transfer
  aborts init and takes nothing (A9, err u403 — inside `as-contract?` tx-sender is the pool, not
  the deployer, and the allowance is exactly 1 token unit). The aborted init leaves the pool
  unopened; retry after disarming opens cleanly (A8/A9).
- Residual (credited, not claimed): `asset = "*"` opens init and is stored permanently (A7,
  first reported by `mxo7j3lwd7a1f3f16b2d`). Suggested one-line guard from that report stands:
  reject `"*"` at init.

## Area 2 — init guards (L350-351, L360-369)

- token = sBTC aborts u408 (A1). seed 9,999 aborts u409 (A2). seed = MIN_SEED with extra = 0
  opens (A6). extra transfer only when > 0, wrapped in `restrict-assets?` on the deployer.
- token = the pool itself aborts (A5, CircularReference at the seed pull; LP supply is 0
  pre-init so the seed LP pull cannot succeed). No bypass found: the extra pull's
  `contract-caller` is forced to DEPLOYER by the L349 assert, so no third-party pull.

## Area 3 — wallet-only gate (`is-approved-caller`, L418-430)

Executed, gated pool (tests B1-B8):
- Direct wallet buy passes (B1).
- Unapproved contract calling buy/sell directly: u403 (B2, B4). Same contract wrapping the call
  in `as-contract?` (tx-sender == contract-caller == wrapper): still u403 (B3), because
  `principal-destruct?` gives a contract name, so `is-standard-wallet` is false.
- Approved router passes and the trade settles on the user's funds: sBTC pulled from the user,
  token-out delivered to the user, not the router (B5). Revoke restores u403 (B6).
- `set-gated false` genuinely ungates contract callers (B7 — the `(and (var-get gated) ...)`
  short-circuits), and re-gating works (B8). No legit path blocked that the design promises:
  direct wallets, approved routers, and ungated mode all behave as documented. Smart-wallet
  contracts remain blocked unless approved, as the triage decision states.

## Area 4 — fee ceil (`get-exchange-quote`, L279-293)

- Buy fee = ceil(in/1000): 1->1, 999->1, 1000->1, 1001->2 (C1). Sell fee = ceil(gross/1000).
  Model check: fee <= amount for every amount >= 1 (1..200,000), so `sbtc-in - fee` and
  `gross - fee` never underflow.
- Dust trades abort atomically and move nothing: buy 1 sat (0 reaches the pool, err u3, C2),
  buy 2 sats (token-out 0, C3), sell 1 token unit (C4). Balances verified unchanged.
- Accounting exact: buy 100,000 pays Faktory exactly 100, `reserve-sbtc += 99,900`, balances ==
  reserves after the trade sequence (C5).
- Integer model sweep (`model-output.txt`): buy->sell and sell->buy roundtrips and
  add->remove roundtrips over five reserve shapes (incl. MIN_SEED pool 10,000/9,999 and skewed
  10,000/10,000,000) show best extraction profit 0. The ceil only ever increases the fee; no
  rounding leak introduced.

## Area 5 — `restrict-assets?` on inbound pulls (L153, L203, L361) and everywhere else token code runs

Inbound pulls, evil token armed mid-transfer (tests D): during `sell` and `add-liquidity` token
pulls, attempts to move the user's sBTC, pool LP, or STX to a loot address all abort the whole
transaction (err u128) with every balance unchanged. The wrapper covers STX and LP too, not just
FTs of the token contract. A standard token is unaffected (D0, disarmed sell/add pass).

The unwrapped transfer sites were attacked the same way (tests E), because token code also runs
there:
- `buy` token payout (L112-114): stealing the buyer's LP or sBTC aborts u403 (inside
  `as-contract?` tx-sender is the pool, so the LP/sBTC sender asserts fail); stealing the
  pool's own sBTC aborts u128 (allowance is exactly `token-out` of the pool token).
- `remove-liquidity` payout (L238-248): stealing the remover's sBTC — including the sBTC leg
  that lands immediately before the token leg — or their remaining LP aborts u403, balances
  unchanged.
- Init probe: see A9 above.
- Disarmed buy/remove/sell/add all succeed and final balances equal reserves exactly.

So the answer to the bounty question is: no — under the standard-token model, and even against a
token that actively tries, no transfer site in the contract lets the token take more than the
exact intended amount from the user, the deployer, or the pool. Inbound sites are covered by
`restrict-assets?`; outbound sites by `as-contract?` tx-sender switching plus exact allowances.

## Checked clean / not claimed

- Reserves vs balances: equal after init, buys, sells, add, remove (A6, C5, E final). Donations
  sent directly to the pool stay untracked surplus (pre-existing design, noted by earlier
  entries; not introduced by these fixes).
- Reserves can never reach 0 after init (amount-out is strictly below reserve-out), so the
  quote denominator cannot be 0 post-init; pre-init div-by-zero is already triaged/rejected.
- Admin surface (`approve-caller`, `revoke-caller`, `set-gated`, `set-token-uri`) is
  contract-caller == DEPLOYER only; a token callback cannot reach it (contract-caller is the
  token). Documented deployer powers, out of scope.
- Lying / fee-on-transfer tokens remain out of the documented model; nothing in these five
  changes widens that exposure — if anything `restrict-assets?` narrows it.
- `asset = "*"` wildcard: real, reproduced, credited to `mxo7j3lwd7a1f3f16b2d`, not claimed.

## Coverage

Full read of the 441-line contract at c44f800, diffed against the round-1 audited version;
README + triage decisions applied as scope. Executed: 61-check clarinet-sdk battery
(init guards/probe, gate incl. router/revoke/ungated, fee boundaries + dust aborts,
restrict-assets steal attempts sBTC/LP/STX, payout/probe callback steal attempts,
reserve/balance equality) — 61 pass, 0 fail. Integer model sweep for extraction cycles.
All 5 prior submissions to this bounty read first for dedup.

---

## Revision 2026-12-16 — re-audit at HEAD 5f6484f, full-board dedup (14 entries)

Since this entry was submitted (mxodhi9s58ae72339e1a, #6 of what is now 14), the poster
triaged the board (`README-audit-bounty-mxo6zext.md`, commit 5f6484f): the `asset = "*"`
wildcard is **VALID Low, fixed** in 833bb1f (init now rejects `"*"` with u408), credited to
first reporter mxo7j3lwd7a1f3f16b2d — as credited above, not claimed here. The other triaged
items were rejected: upgradeable-token freeze (mxouuug2 F-1, outside the standard-token
model, handled by listing vetting), pool-as-own-token unreachable, fee-ceil dust boundary
by design, version-byte claim disproved on stxer, pre-init donations by design, `err u1`
ambiguity info. Entries #12-#14 (mxphv86m, mxpicna1, mxq095kc) add no new valid finding:
mxphv86m's dust dead-band is the rejected dust class with corrected boundary arithmetic,
its `"*"` interaction is item 1; the other two are no-finding reviews (static/model).

This revision re-ran the full battery against the current HEAD contract (5f6484f =
c44f800 + bcdb3fd `user-out` quote field + 833bb1f `"*"` rejection; pool copy again
byte-identical except the 3 simnet principal-swap lines) and extended it with section F.
**87/87 checks pass** (`poc/poc.mjs`, `poc/poc-output.txt`; original c44f800 run kept as
`poc/poc-output-c44f800.txt`, 61/61). New executed results:

- `asset = "*"` now aborts init with u408 before any state write; `"* "` / `" *"` variants
  abort too — no wildcard spelling bypasses the fix (A7-A7c).
- `user-out` (bcdb3fd) equals execution exactly: buy `user-out = amount-out`, sell
  `user-out = gross - fee`, checked at 100/999/1000/1001/10000 both sides; setting
  `min-token-out` / `min-sbtc-out` from `user-out` as the README directs passes and
  delivers exactly `user-out` (F3-F5). No underflow (fee-out <= gross, equality only at
  gross = 1, user-out = 0).
- Dust boundary at the minimum pool (10000/9999): amount 3 quotes `user-out = 0` and
  aborts atomically (err u3) on both sides moving nothing; amount 4 is the minimum
  viable trade both sides, `user-out = 1` (F1-F4). This confirms mxphv86m's corrected
  boundary; it remains the by-design dust behaviour already triaged, not a new finding.
- Gate x restrict-assets interaction: an approved router selling for a user settles on
  the user's funds (token pulled from user under `restrict-assets?`, sBTC paid to user,
  not the router) (F6). All prior sections A-E re-pass unchanged at HEAD, final
  balances == reserves (F7).

Deeper hunt this round (interactions between fixes, evil-token variants, gate bypass via
special principals, fee-ceil split/rounding extraction, init-guard variants) found no
new valid finding under the standard-token model beyond triaged item 1. Verdict unchanged:
no new valid finding claimed; `"*"` credited to mxo7j3lwd7a1f3f16b2d.
