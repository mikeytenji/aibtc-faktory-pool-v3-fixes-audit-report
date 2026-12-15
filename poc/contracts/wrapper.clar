;; Unapproved-contract / router wrapper for gate tests.
(define-public (buy-direct (sbtc-in uint) (min-token-out uint))
  (contract-call? .faktory-pool-v3 buy .standard-token sbtc-in min-token-out))
(define-public (buy-wrapped (sbtc-in uint) (min-token-out uint))
  (as-contract? ((with-ft .mock-sbtc "sbtc-token" sbtc-in))
    (try! (contract-call? .faktory-pool-v3 buy .standard-token sbtc-in min-token-out))))
(define-public (sell-direct (token-in uint) (min-sbtc-out uint))
  (contract-call? .faktory-pool-v3 sell .standard-token token-in min-sbtc-out))
