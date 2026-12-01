import { bigIntText, fmt, fmtGwei, formatValue, fullTime, rawJson, short, timeText } from "./display.js";
import { summarizeCosts } from "./chain.js";

function ContractName({ name }) {
  return <code className="contract-name">{name}</code>;
}

function TransactionTable({ transactions, onTransaction, onBlock, onEntity }) {
  if (!transactions.length) return <p className="empty">No transactions match this view.</p>;
  return <div className="table-wrap explorer-table"><table><thead><tr><th>Transaction</th><th>Block</th><th>Entity</th><th>Step</th><th>Contract function</th><th>Status</th><th>Gas used</th><th>Fee ETH</th></tr></thead><tbody>
    {transactions.map(tx => <tr key={tx.hash}>
      <td><button className="table-link mono" onClick={() => onTransaction(tx.hash)}>{short(tx.hash)}</button></td>
      <td>{onBlock ? <button className="table-link" onClick={() => onBlock(tx.blockNumber)}>{tx.blockNumber}</button> : tx.blockNumber}</td>
      <td>{onEntity ? <button className="table-link" onClick={() => onEntity(tx.from)}>{tx.actor.name}</button> : tx.actor.name}</td>
      <td>{tx.step}</td>
      <td><ContractName name={`${tx.displayContract}.${tx.displayFunction}`}/></td>
      <td><span className={`tx-status ${tx.success ? "success" : "failed"}`}>{tx.status}</span></td>
      <td>{bigIntText(tx.gasUsed)}</td>
      <td>{fmt(tx.fee, 10)}</td>
    </tr>)}
  </tbody></table></div>;
}

function DetailRows({ rows }) {
  return <dl className="detail-list">{rows.map(([label, value, mono]) => <div key={label}><dt>{label}</dt><dd className={mono ? "mono wrap-value" : "wrap-value"}>{value}</dd></div>)}</dl>;
}

function TransactionDetail({ tx, onBack, onBlock, onEntity }) {
  return <section className="card explorer-detail">
    <button className="back-button" onClick={onBack}>← All transactions</button>
    <div className="detail-heading"><div><div className="eyebrow">TRANSACTION DETAIL</div><h2>{tx.step}</h2><p>{tx.actor.name} · {tx.displayContract}.{tx.displayFunction}</p></div><span className={`tx-status large ${tx.success ? "success" : "failed"}`}>{tx.status}</span></div>
    <div className="preview-metrics three">
      <div><span>Gas used · G</span><strong>{bigIntText(tx.gasUsed)}</strong></div>
      <div><span>Effective gas price · q</span><strong>{fmtGwei(tx.effectiveGasPrice)} gwei</strong></div>
      <div className="highlight"><span>Transaction fee · C_ETH</span><strong>{fmt(tx.fee, 10)} ETH</strong></div>
    </div>
    <p className="section-copy">C_ETH = G × q × 10⁻⁹. This receipt covers the complete outer transaction, including nested contract calls.</p>
    <DetailRows rows={[
      ["Transaction hash", tx.hash, true],
      ["Block", <button className="table-link" onClick={() => onBlock(tx.blockNumber)}>{tx.blockNumber}</button>],
      ["Block time", fullTime(tx.timestamp)],
      ["Entity / sender", <button className="table-link" onClick={() => onEntity(tx.from)}>{tx.actor.name} · {tx.from}</button>],
      ["Target contract", tx.to ? `${tx.contractName} · ${tx.to}` : "Contract creation"],
      ["Deployed contract", tx.contractAddress || "—", true],
      ["Nonce / transaction index", `${tx.nonce} / ${tx.transactionIndex}`],
      ["Gas limit", bigIntText(tx.gasLimit)],
      ["Native value", `${fmt(tx.value, 10)} ETH`],
      ["Event count", tx.logs.length],
      ...(tx.contractName === "MarketFactory" ? [["Raw experiment-helper call", `${tx.contractName}.${tx.functionName}`, true]] : [])
    ]}/>
    {tx.helperNote && <p className="helper-note">{tx.helperNote}</p>}
    {tx.protocolOperations.length > 0 && <div className="detail-section"><h3>Actual protocol operations</h3><p className="section-copy">These are the business effects of one atomic Creator transaction. Their total receipt cost is shown above; no per-contract gas split is invented.</p><ol className="protocol-operation-list">{tx.protocolOperations.map((operation, index) => <li key={index}><span>{index + 1}</span><div><strong>{operation.entity}</strong><p>{operation.action}</p></div></li>)}</ol></div>}
    <div className="detail-section"><h3>Decoded call arguments</h3>{tx.args.length ? <div className="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Value</th></tr></thead><tbody>{tx.args.map((arg, index) => <tr key={`${arg.name}-${index}`}><td>{arg.name}</td><td><code>{arg.type}</code></td><td className="wrap-value">{formatValue(arg.value)}</td></tr>)}</tbody></table></div> : <p className="empty">No decodable arguments. Raw calldata is preserved below.</p>}</div>
    <div className="detail-section"><h3>All receipt events</h3>{tx.logs.length ? tx.logs.map(log => <div className="event-detail" key={`${log.logIndex}-${log.address}`}>
      <div><strong>{log.contractName}.{log.name}</strong><span>Log index {log.logIndex}</span></div>
      {log.signature && <code>{log.signature}</code>}
      {log.args.length > 0 && <dl>{log.args.map((arg, index) => <div key={`${arg.name}-${index}`}><dt>{arg.name} · {arg.type}</dt><dd className="wrap-value">{formatValue(arg.value)}</dd></div>)}</dl>}
      <details><summary>Raw topics and data</summary><pre>{rawJson(log.raw)}</pre></details>
    </div>) : <p className="empty">This transaction emitted no events.</p>}</div>
    <details className="raw-data"><summary>Raw calldata</summary><pre>{tx.input}</pre></details>
    <details className="raw-data"><summary>Raw transaction and receipt JSON</summary><pre>{rawJson({ transaction: tx.rawTx, receipt: tx.rawReceipt })}</pre></details>
  </section>;
}

function BlockDetail({ block, transactions, onBack, onTransaction, onEntity }) {
  return <section className="card explorer-detail">
    <button className="back-button" onClick={onBack}>← All blocks</button>
    <div className="detail-heading"><div><div className="eyebrow">BLOCK DETAIL</div><h2>Block {block.number}</h2><p>{fullTime(block.timestamp)}</p></div><span className="status">{transactions.length} transactions</span></div>
    <DetailRows rows={[
      ["Block hash", block.hash, true],
      ["Parent hash", block.parentHash, true],
      ["Miner / fee recipient", block.miner, true],
      ["Gas used / limit", `${bigIntText(block.gasUsed)} / ${bigIntText(block.gasLimit)}`],
      ["Base fee", block.baseFeePerGas === null ? "—" : `${fmtGwei(block.baseFeePerGas)} gwei`],
      ["Timestamp", `${block.timestamp} · ${fullTime(block.timestamp)}`]
    ]}/>
    <div className="detail-section"><h3>Transactions in this block</h3><TransactionTable transactions={transactions} onTransaction={onTransaction} onEntity={onEntity}/></div>
    <details className="raw-data"><summary>Raw block JSON</summary><pre>{rawJson(block.raw)}</pre></details>
  </section>;
}

export function EntityCostCard({ address, roleName, history, onOpen, onGroup, detail = false }) {
  const summary = summarizeCosts(history?.transactions || [], address);
  return <section className={detail ? "card role-cost detail-cost" : "card role-card role-cost"}>
    <div className="card-title">{roleName} chain costs <span className="status">Actual receipts</span></div>
    <div className="preview-metrics three">
      <div><span>Transactions</span><strong>{summary.count}</strong></div>
      <div><span>Total gas used</span><strong>{bigIntText(summary.gasUsed)}</strong></div>
      <div className="highlight"><span>Total network fees</span><strong>{fmt(summary.fee, 10)} ETH</strong></div>
    </div>
    {roleName === "Creator" && <div className="creator-costs">
      <div><span>Direct protocol deployments · Collateral + CTF</span><strong>{bigIntText(summary.deploymentGas)} gas · {fmt(summary.deploymentFee, 10)} ETH</strong></div>
      <div><span>Market creation and internal deployments</span><strong>{bigIntText(summary.marketCreationGas)} gas · {fmt(summary.marketCreationFee, 10)} ETH</strong></div>
      <div><span>Experiment infrastructure · Factory deployment</span><strong>{bigIntText(summary.experimentGas)} gas · {fmt(summary.experimentFee, 10)} ETH</strong></div>
    </div>}
    <p className="section-copy">Network fees are ETH, not PRED. Each row groups the outer function calls; nested calls are included in that transaction's receipt rather than counted again.</p>
    {summary.groups.length > 0 && <div className="table-wrap"><table><thead><tr><th>Step</th><th>Function</th><th>Calls</th><th>Gas</th><th>Fee ETH</th></tr></thead><tbody>
      {summary.groups.map(group => <tr key={group.key}><td><button className="table-link" onClick={() => onGroup(group)}>{group.step}</button></td><td><ContractName name={`${group.contractName}.${group.functionName}`}/></td><td>{group.count}</td><td>{bigIntText(group.gasUsed)}</td><td>{fmt(group.fee, 10)}</td></tr>)}
    </tbody></table></div>}
    {!summary.count && <p className="empty">No submitted transactions for this entity yet.</p>}
    {!detail && <button className="secondary-btn full" onClick={onOpen}>{summary.count ? "Inspect this entity on chain" : "Open chain explorer"}</button>}
  </section>;
}

function EntityDetail({ address, roles, history, data, onBack, onTransaction, onBlock, onGroup }) {
  const account = data.accounts.find(row => row.address.toLowerCase() === address.toLowerCase());
  const actor = history.transactions.find(tx => tx.from.toLowerCase() === address.toLowerCase())?.actor;
  const roleName = account ? roles[account.index][0] : actor?.name || "Unknown entity";
  const transactions = history.transactions.filter(tx => tx.from.toLowerCase() === address.toLowerCase()).reverse();
  return <>
    <section className="card explorer-detail">
      <button className="back-button" onClick={onBack}>← All entities</button>
      <div className="detail-heading"><div><div className="eyebrow">ENTITY DETAIL</div><h2>{roleName}</h2><p className="mono">{address}</p></div></div>
      <DetailRows rows={[
        ["PRED balance", account ? `${fmt(account.balance, 6)} PRED` : "—"],
        ["ETH balance", account ? `${fmt(account.eth, 8)} ETH` : "—"],
        ["YES / NO", account ? `${fmt(account.yesShares, 6)} / ${fmt(account.noShares, 6)}` : "—"],
        ["LP shares", account ? fmt(account.lpBalance, 6) : "—"],
        ["Claimable Market credit", account ? `${fmt(account.credit, 6)} PRED` : "—"]
      ]}/>
    </section>
    <EntityCostCard address={address} roleName={roleName} history={history} detail onOpen={() => {}} onGroup={onGroup}/>
    <section className="card explorer-detail"><h3>Transactions from this entity</h3><TransactionTable transactions={transactions} onTransaction={onTransaction} onBlock={onBlock}/></section>
  </>;
}

export function ChainExplorer({ history, deployment, data, roles, focus, onFocus }) {
  const transactions = history?.transactions || [];
  const blocks = history?.blocks || [];
  const selectedTx = focus.txHash ? transactions.find(tx => tx.hash === focus.txHash) : null;
  const selectedBlock = focus.blockNumber !== undefined ? blocks.find(block => block.number === focus.blockNumber) : null;
  const selectedEntity = focus.entityAddress;
  const openTransaction = txHash => onFocus({ tab: "transactions", txHash });
  const openBlock = blockNumber => onFocus({ tab: "blocks", blockNumber });
  const openEntity = entityAddress => onFocus({ tab: "entities", entityAddress });
  const back = tab => onFocus({ tab });
  const openGroup = group => onFocus({ tab: "transactions", filters: { step: group.step, contractName: group.contractName, functionName: group.functionName, ...(selectedEntity ? { address: selectedEntity } : {}) } });

  if (focus.txHash && selectedTx) return <TransactionDetail tx={selectedTx} onBack={() => back("transactions")} onBlock={openBlock} onEntity={openEntity}/>;
  if (focus.blockNumber !== undefined && selectedBlock) return <BlockDetail block={selectedBlock} transactions={transactions.filter(tx => tx.blockNumber === selectedBlock.number)} onBack={() => back("blocks")} onTransaction={openTransaction} onEntity={openEntity}/>;
  if (selectedEntity) return <EntityDetail address={selectedEntity} roles={roles} history={history} data={data} onBack={() => back("entities")} onTransaction={openTransaction} onBlock={openBlock} onGroup={openGroup}/>;

  const filters = focus.filters || {};
  const filtered = transactions.filter(tx => (!filters.address || tx.from.toLowerCase() === filters.address.toLowerCase()) && (!filters.step || tx.step === filters.step) && (!filters.contractName || tx.displayContract === filters.contractName) && (!filters.functionName || tx.displayFunction === filters.functionName)).reverse();
  const total = summarizeCosts(transactions);
  const contracts = [
    ["CollateralToken", deployment.collateral], ["ConditionalTokens", deployment.ctf], ["MarketFactory · experiment helper", deployment.factory],
    ["Market", deployment.market], ["Voting", deployment.voting], ["FPMM", deployment.fpmm]
  ];
  return <>
    <div className="preview-metrics four explorer-stats">
      <div><span>Latest block</span><strong>{history?.latestBlock ?? "—"}</strong></div>
      <div><span>Total transactions</span><strong>{transactions.length}</strong></div>
      <div><span>Total gas used</span><strong>{bigIntText(total.gasUsed)}</strong></div>
      <div className="highlight"><span>Total network fees</span><strong>{fmt(total.fee, 10)} ETH</strong></div>
    </div>
    <div className="explorer-tabs" role="tablist" aria-label="Chain explorer sections">
      {["transactions", "blocks", "entities", "node"].map(tab => <button key={tab} role="tab" aria-selected={focus.tab === tab} className={focus.tab === tab ? "active" : ""} onClick={() => back(tab)}>{tab[0].toUpperCase() + tab.slice(1)}</button>)}
    </div>
    {Object.keys(filters).length > 0 && <div className="filter-banner"><span>Filtered by {filters.step || "entity"}{filters.functionName ? ` · ${filters.contractName}.${filters.functionName}` : ""}</span><button onClick={() => back("transactions")}>Clear filter ×</button></div>}
    {focus.tab === "transactions" && <section className="card explorer-list"><div className="card-title">All mined transactions <span className="status">Newest first</span></div><TransactionTable transactions={filtered} onTransaction={openTransaction} onBlock={openBlock} onEntity={openEntity}/></section>}
    {focus.tab === "blocks" && <section className="card explorer-list"><div className="card-title">All blocks from genesis <span className="status">{blocks.length} blocks</span></div><div className="table-wrap explorer-table"><table><thead><tr><th>Block</th><th>Time</th><th>Transactions</th><th>Gas used</th><th>Gas limit</th><th>Hash</th></tr></thead><tbody>{[...blocks].reverse().map(block => <tr key={block.hash}><td><button className="table-link" onClick={() => openBlock(block.number)}>{block.number}</button></td><td>{timeText(block.timestamp)}</td><td>{block.transactionHashes.length}</td><td>{bigIntText(block.gasUsed)}</td><td>{bigIntText(block.gasLimit)}</td><td><code>{short(block.hash)}</code></td></tr>)}</tbody></table></div></section>}
    {focus.tab === "entities" && <section className="card explorer-list"><div className="card-title">Known entities and cumulative costs</div><div className="table-wrap explorer-table"><table><thead><tr><th>Entity</th><th>Address</th><th>PRED</th><th>Credit</th><th>Transactions</th><th>Gas used</th><th>Fee ETH</th></tr></thead><tbody>{data.accounts.map(account => {
      const summary = summarizeCosts(transactions, account.address);
      return <tr key={account.address}><td><button className="table-link" onClick={() => openEntity(account.address)}>{roles[account.index][0]}</button></td><td><code>{short(account.address)}</code></td><td>{fmt(account.balance, 4)}</td><td>{fmt(account.credit, 4)}</td><td>{summary.count}</td><td>{bigIntText(summary.gasUsed)}</td><td>{fmt(summary.fee, 10)}</td></tr>;
    })}</tbody></table></div></section>}
    {focus.tab === "node" && <>
      <section className="card explorer-detail"><div className="card-title">Current Hardhat node <span className="live"><i/>CONNECTED</span></div><DetailRows rows={[
        ["RPC endpoint", "http://127.0.0.1:8545", true],
        ["Client", history?.clientVersion || "—", true],
        ["Chain ID", deployment.chainId],
        ["Latest block", history?.latestBlock ?? "—"],
        ["Known blocks / transactions", `${blocks.length} / ${transactions.length}`],
        ["Market conditionId", deployment.conditionId, true]
      ]}/></section>
      <section className="card explorer-list"><div className="card-title">Connected contract instances</div><div className="table-wrap"><table><thead><tr><th>Contract</th><th>Address</th></tr></thead><tbody>{contracts.map(([name, address]) => <tr key={name}><td>{name}</td><td><code>{address}</code></td></tr>)}</tbody></table></div></section>
      <section className="card explorer-list"><div className="card-title">Node accounts</div><div className="table-wrap"><table><thead><tr><th>Entity</th><th>Address</th><th>ETH</th><th>PRED</th></tr></thead><tbody>{data.accounts.map(account => <tr key={account.address}><td><button className="table-link" onClick={() => openEntity(account.address)}>{roles[account.index][0]}</button></td><td><code>{short(account.address)}</code></td><td>{fmt(account.eth, 6)}</td><td>{fmt(account.balance, 4)}</td></tr>)}</tbody></table></div></section>
    </>}
    <div className="prototype-note"><span>Every block, mined transaction, receipt, and emitted log is read from the local node. Raw data is available in each detail view; opcode-level EVM traces are not exposed by this interface.</span></div>
  </>;
}
