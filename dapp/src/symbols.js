export const SYMBOL_GROUPS = [
  {
    id: "lifecycle",
    title: "Lifecycle and outcome",
    context: "Creator, reporting, voting, and settlement",
    entries: [
      ["t", "t", "Current execution block timestamp, in Unix seconds."],
      ["Tc", "T_c", "Trading close. FPMM buy, sell, and addFunding require t < T_c."],
      ["Tr", "T_r", "Reporting opens. Reports require T_r ≤ t < T_p."],
      ["Tp", "T_p", "Last reporting time. At or after T_p, an unreported market can finalize as INVALID."],
      ["W", "W", "Full challenge window in seconds."],
      ["V", "V", "Full committee voting window in seconds."],
      ["d", "d = t + W", "Challenge deadline, measured from the report execution time."],
      ["a", "a = t + V", "Voting deadline, measured from the challenge execution time."],
      ["omega", "ω ∈ {Y, N}", "Event outcome in the paper's binary settlement model; this prototype also has an INVALID exit."],
      ["Y", "Y", "YES outcome."],
      ["N", "N", "NO outcome."]
    ]
  },
  {
    id: "fpmm",
    title: "FPMM pricing and trading",
    context: "Trader and liquidity pages",
    entries: [
      ["bY", "b_Y", "Pool YES inventory in the paper's inventory notation."],
      ["bN", "b_N", "Pool NO inventory in the paper's inventory notation."],
      ["k", "k = b_Y × b_N", "Current inventory product used as the trading constraint."],
      ["pY", "p_Y", "Marginal YES price: b_N / (b_Y + b_N)."],
      ["pN", "p_N = 1 − p_Y", "Marginal NO price."],
      ["Delta", "Δ", "Collateral split into a complete YES/NO bundle in the paper's before-fee example."],
      ["qY", "q_Y(Δ)", "YES shares received in the paper's before-fee purchase formula."],
      ["f", "f", "FPMM fee in basis points; f = 30 means 0.3%."],
      ["S", "S", "Pool inventory of the selected outcome before a trade."],
      ["O", "O", "Pool inventory of the opposite outcome before a trade."],
      ["amount", "amount", "Buyer's total collateral input, including the FPMM fee."],
      ["netAmount", "netAmount", "Buyer input remaining after fee and then split into YES/NO."],
      ["fee", "fee", "FPMM collateral fee allocated to LPs; it is not ETH gas."],
      ["returnAmount", "returnAmount", "Seller's requested net collateral receipt."],
      ["gross", "gross", "Collateral released by merging complete pairs during a sale, before paying the seller."],
      ["shares", "shares", "Outcome shares received by a buyer or required from a seller."],
      ["minShares", "minShares", "Buyer slippage bound: minimum acceptable shares."],
      ["maxShares", "maxShares", "Seller slippage bound: maximum acceptable share input."],
      ["ceil", "⌈x⌉", "Round x upward to the next whole token base unit."],
      ["floor", "⌊x⌋", "Round x downward to a whole token base unit."]
    ]
  },
  {
    id: "lp",
    title: "Liquidity display notation",
    context: "LP deposit and withdrawal previews",
    entries: [
      ["L", "L", "Total internal LP shares before the displayed operation."],
      ["M", "M = max(y, n)", "Larger pool-side inventory used to price a subsequent liquidity deposit."],
      ["lpShares", "lpShares", "Internal LP balance burned during removal; not an outcome share."],
      ["y", "y", "Current YES inventory in the LP formulas."],
      ["nLp", "n", "Current NO inventory in the LP formulas; distinct from committee size n."]
    ]
  },
  {
    id: "governance",
    title: "Committee and incentives",
    context: "Creator, Reporter, Challenger, and Voter pages",
    entries: [
      ["nCommittee", "n", "Number of registered committee voters; n ≥ 3."],
      ["m", "m = ⌊n/2⌋ + 1", "Matching votes required for a committee decision."],
      ["B", "B", "Collateral bond posted by the reporter and by the challenger."],
      ["R", "R", "Reporting reward prefunded by the creator."],
      ["F", "F", "Voting budget prefunded by the creator and shared by deciding voters."]
    ]
  },
  {
    id: "cost",
    title: "Gas and transaction fees",
    context: "Chain explorer and every entity's cost summary",
    entries: [
      ["G", "G", "Gas used by the complete outer transaction, including nested contract calls."],
      ["q", "q", "Effective gas price in gwei/gas; distinct from q_Y(Δ), which denotes shares."],
      ["Ceth", "C_ETH = Gq × 10⁻⁹", "Actual transaction fee in ETH when q is expressed in gwei/gas."],
      ["ETH", "ETH", "Native token used for local transaction fees."],
      ["PRED", "PRED", "Test collateral used for trading, bonds, and protocol rewards; not ETH."],
      ["gwei", "gwei", "10⁹ gwei = 1 ETH; gas price is shown in gwei per gas unit."]
    ]
  },
  {
    id: "background",
    title: "Background-model notation",
    context: "Symbols used in the paper's comparison, not parameters of this FPMM",
    entries: [
      ["beta", "β > 0", "LMSR liquidity parameter controlling price sensitivity."],
      ["nLmsr", "n", "Number of outcomes in the paper's LMSR background formula; distinct from committee size."],
      ["ln", "ln", "Natural logarithm in the LMSR worst-case subsidy β ln n."]
    ]
  }
].map(group => ({ ...group, entries: group.entries.map(([id, symbol, meaning]) => ({ id, symbol, meaning })) }));

export const SYMBOL_INDEX = Object.fromEntries(SYMBOL_GROUPS.flatMap(group => group.entries.map(entry => [entry.id, { ...entry, group: group.title }])));
