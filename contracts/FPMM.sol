// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "./CollateralToken.sol";
import {ConditionalTokens, IERC1155Receiver} from "./ConditionalTokens.sol";

// 【职责】二元固定乘积做市池：以库存 y=YES、n=NO 的乘积作为定价约束。
// 池持有的份额余额实际记在 CTF；本合约只读取库存，不复制一套份额账本。
// LP 份额是本合约的内部记账，不能像标准 ERC-20 那样自由转让。
// 费用留作池的抵押币余额，按历史 LP 份额累计；份额抵押储备在 CTF。
contract FPMM is IERC1155Receiver {
    error CollateralApprovalFailed();
    // 费用使用基点 bps：分母 10000；30 表示 0.30%，不是 30%。
    uint256 public constant FEE_DENOMINATOR = 10000;
    // 以下五项部署后固定：抵押币、CTF、条件、交易截止时间和费率。
    IERC20 public immutable collateral;
    ConditionalTokens public immutable ctf;
    bytes32 public immutable conditionId;
    uint256 public immutable tradingClose;
    uint256 public immutable feeBps;
    // 所有 LP 内部份额之和；lpBalance[provider]/totalLpSupply 决定其库存比例。
    uint256 public totalLpSupply;
    mapping(address => uint256) public lpBalance;
    // 从池诞生起累计的“每 LP 份额赚取的费用指标”，按 SCALE 放大。
    // checkpoint 是各账户上次结算时的指标；feeCredit 是已经结算、尚未领取的费用。
    uint256 public feePerShare;
    mapping(address => uint256) public feeCheckpoint;
    mapping(address => uint256) public feeCredit;
    // 放大倍数减少整数截断，但不能消除最小单位余量；这不是代币 decimals。
    uint256 private constant SCALE = 1e36;
    bool private entered;

    event FundingAdded(address indexed provider, uint256 amount, uint256 lpMinted);
    event FundingRemoved(address indexed provider, uint256 sharesBurned, uint256 yesAmount, uint256 noAmount);
    event Trade(address indexed trader, uint8 outcome, bool isBuy, uint256 collateralAmount, uint256 shareAmount);
    event PositionReceived(address indexed from, uint256 indexed positionId, uint256 amount);
    event FeesClaimed(address indexed provider, uint256 amount);

    // 交易采用半开区间：执行时 timestamp < Tc 才允许；恰好到 Tc 也拒绝。
    // 不依赖网页倒计时或 Timer 先发一笔“关市”交易。
    modifier beforeClose() { require(block.timestamp < tradingClose, "trading closed"); _; }
    // 简单重入锁：外部转账/份额回调期间，不允许再次进入带此锁的入口。
    // _; 表示执行被修饰的函数体。回滚时锁状态也回滚。
    modifier nonReentrant() { require(!entered, "reentrant"); entered = true; _; entered = false; }

    // 把池连接到同一套抵押币、CTF 和 condition；允许最高 10% 费率。
    // 池提前授权 CTF 代扣抵押币，所以后续 split 可在同一笔交易里完成。
    constructor(IERC20 _collateral, ConditionalTokens _ctf, bytes32 _conditionId, uint256 _tradingClose, uint256 _feeBps) {
        require(_feeBps <= 1000, "fee too high");
        collateral = _collateral; ctf = _ctf; conditionId = _conditionId; tradingClose = _tradingClose; feeBps = _feeBps;
        if (!collateral.approve(address(_ctf), type(uint256).max)) revert CollateralApprovalFailed();
    }

    // 查询池在 CTF 中持有的某一边库存。address(this) 是池自身地址。
    function reserve(uint8 outcome) public view returns (uint256) {
        return ctf.balanceOf(ctf.positionId(conditionId, outcome), address(this));
    }

    // 返回交易前、不含手续费的 YES 边际价格，放大 1e18；不是任意订单的成交均价。
    // pYES = n/(y+n)：YES 库存相对越少，YES 越贵。
    function yesPrice() external view returns (uint256) {
        uint256 yes = reserve(0); uint256 no = reserve(1);
        require(yes + no > 0, "no liquidity");
        return no * 1e18 / (yes + no);
    }

    // LP 先对池 approve 抵押币，再调用此函数。初始注资 amount 生成等量两边库存和 LP 份额。
    // 后续注资保持原库存比例，避免注资改变连续模型下的价格；整数计算有极小舍入。
    function addFunding(uint256 amount) external beforeClose nonReentrant {
        require(amount > 0, "zero funding");
        uint256 yes = reserve(0); uint256 no = reserve(1);
        // 最大库存边作为比例基准；新 LP 份额 = amount × 旧LP总数 / 最大边库存。
        // 首次注资走三元表达式的第一支，不对初始为 0 的 largest 做除法。
        uint256 largest = yes > no ? yes : no;
        uint256 minted = totalLpSupply == 0 ? amount : amount * totalLpSupply / largest;
        require(minted > 0, "zero LP shares");
        // 先按旧 LP 数量记下历史费用，再改变 LP 数量；防止新资金分享旧收益。
        _settleFees(msg.sender);
        // 先完成 LP 记账；外部调用失败时会回滚，重入锁保护经济入口。
        bool initialFunding = totalLpSupply == 0;
        totalLpSupply += minted; lpBalance[msg.sender] += minted;
        require(collateral.transferFrom(msg.sender, address(this), amount), "collateral transfer");
        ctf.splitPosition(conditionId, amount);
        // 例如旧库存 50 YES/100 NO，新注入 10 抵押币拆成 10/10：
        // 池只留下 5 YES/10 NO，另 5 YES 退给新 LP；LP 不会凭空损失这部分资产。
        // Retain proportional inventory; return excess shares to the new LP.
        if (!initialFunding) {
            ctf.safeTransferFrom(address(this), msg.sender, ctf.positionId(conditionId, 0), amount - amount * yes / largest, "");
            ctf.safeTransferFrom(address(this), msg.sender, ctf.positionId(conditionId, 1), amount - amount * no / largest, "");
        }
        emit FundingAdded(msg.sender, amount, minted);
    }

    // 销毁自己的内部 LP 份额，按比例取回两种库存；截止后仍允许退出。
    // 取回的是 YES/NO，不保证原价返还抵押币；最终结果出来后可在 CTF 兑付。
    // 先结算费用再减 LP，已赚费用保留在 feeCredit，之后另调 claimFees。
    function removeFunding(uint256 shares) external nonReentrant {
        require(shares > 0 && lpBalance[msg.sender] >= shares, "LP balance");
        uint256 yes = reserve(0) * shares / totalLpSupply;
        uint256 no = reserve(1) * shares / totalLpSupply;
        // 先按旧 LP 数量记下历史费用，再改变 LP 数量；防止新资金分享旧收益。
        _settleFees(msg.sender);
        lpBalance[msg.sender] -= shares; totalLpSupply -= shares;
        ctf.safeTransferFrom(address(this), msg.sender, ctf.positionId(conditionId, 0), yes, "");
        ctf.safeTransferFrom(address(this), msg.sender, ctf.positionId(conditionId, 1), no, "");
        emit FundingRemoved(msg.sender, shares, yes, no);
    }

    // 买入指定 outcome：amount 为含费总投入，minShares 是用户可接受的最少份额。
    // 卖给用户的是被选中的一边；另一边留在池内，不能把两边份额都当作收入。
    function buy(uint8 outcome, uint256 amount, uint256 minShares) external beforeClose nonReentrant returns (uint256 shares) {
        require(outcome < 2 && amount > 0, "invalid buy");
        // 先从总投入扣交易费，只把 netAmount 交 CTF 拆成完整份额组合。
        uint256 fee = amount * feeBps / FEE_DENOMINATOR;
        uint256 netAmount = amount - fee;
        require(netAmount > 0, "amount below fee");
        uint256 oppositeBefore = reserve(1 - outcome);
        uint256 targetBefore = reserve(outcome);
        require(totalLpSupply > 0 && targetBefore > 0 && oppositeBefore > 0, "no liquidity");
        // 手续费先记账；后续转账、拆分或滑点检查失败时整笔回滚。
        feePerShare += fee * SCALE / totalLpSupply;
        require(collateral.transferFrom(msg.sender, address(this), amount), "collateral transfer");
        ctf.splitPosition(conditionId, netAmount);
        // 设买前所选库存 t、另一边 o，买后另一边为 o+net。
        // 池至少保留 ceil(t×o/(o+net)) 份所选结果；用户获得 net+t-保留数。
        // 向上舍入池内余量，避免向下截断使库存乘积不断减少。
        uint256 targetAfter = _ceilDiv(targetBefore * oppositeBefore, oppositeBefore + netAmount);
        shares = netAmount + targetBefore - targetAfter;
        // 滑点保护：价格变化使可得份额低于下限时整笔回滚，包括前面的币转入与拆分。
        require(shares >= minShares, "slippage");
        ctf.safeTransferFrom(address(this), msg.sender, ctf.positionId(conditionId, outcome), shares, "");
        emit Trade(msg.sender, outcome, true, amount, shares);
    }

    // 卖出指定 outcome：returnAmount 是实际收到的净抵押币，maxShares 是最多愿付的份额。
    // 先在 CTF 中 setApprovalForAll(pool,true)，而不是仅对抵押币 approve。
    function sell(uint8 outcome, uint256 returnAmount, uint256 maxShares) external beforeClose nonReentrant returns (uint256 shares) {
        require(outcome < 2 && returnAmount > 0, "invalid sell");
        uint256 targetBefore = reserve(outcome);
        uint256 oppositeBefore = reserve(1 - outcome);
        // 为实际支付 r，需要合并 gross=ceil(r/(1-fee)) 对完整份额；差额留作 LP 手续费。
        uint256 gross = _ceilDiv(returnAmount * FEE_DENOMINATOR, FEE_DENOMINATOR - feeBps);
        require(totalLpSupply > 0 && targetBefore > 0 && gross < oppositeBefore, "insufficient reserve");
        // 合并后另一边库存为 o-gross；所选边需保留 ceil(t×o/(o-gross))。
        // 转入 s 份所选边再合并 gross 对：t+s-gross=目标余量，因此 s=gross+余量-t。
        shares = gross + _ceilDiv(targetBefore * oppositeBefore, oppositeBefore - gross) - targetBefore;
        require(shares <= maxShares, "slippage");
        feePerShare += (gross - returnAmount) * SCALE / totalLpSupply;
        ctf.safeTransferFrom(msg.sender, address(this), ctf.positionId(conditionId, outcome), shares, "");
        ctf.mergePositions(conditionId, gross);
        require(collateral.transfer(msg.sender, returnAmount), "collateral transfer");
        emit Trade(msg.sender, outcome, false, returnAmount, shares);
    }

    // LP 主动提取已赚手续费，先结算最新指标再清零额度、最后转账。
    // 退出后仍可领取；重复领取时因额度为 0 而拒绝。不会消耗 CTF 内的份额抵押储备。
    function claimFees() external nonReentrant {
        // 把上次结算以来的费用计入可领额度；领取本身不改变 LP 数量。
        _settleFees(msg.sender);
        uint256 amount = feeCredit[msg.sender];
        require(amount > 0, "no fees");
        feeCredit[msg.sender] = 0;
        require(collateral.transfer(msg.sender, amount), "fee transfer");
        emit FeesClaimed(msg.sender, amount);
    }

    // 新增费用 = 当前LP数 ×（全局累计指标-个人上次指标）/ SCALE。
    // 只记账不转账；每次都更新 checkpoint，使同段收益不会重复计算。
    function _settleFees(address provider) private {
        feeCredit[provider] += lpBalance[provider] * (feePerShare - feeCheckpoint[provider]) / SCALE;
        feeCheckpoint[provider] = feePerShare;
    }

    // 整数向上取整除法；普通 Solidity 除法向下取整。调用方确保 divisor>0。
    // value=0 单独处理，避免 value-1 下溢。
    function _ceilDiv(uint256 value, uint256 divisor) private pure returns (uint256) {
        return value == 0 ? 0 : (value - 1) / divisor + 1;
    }

    // CTF 把份额转给池时调用此回调；只接受已绑定 CTF，记录日志并返回接收标识。
    // 这里不负责定价，也不会自动执行一笔 buy/sell。
    function onERC1155Received(address, address from, uint256 id, uint256 amount, bytes calldata) external returns (bytes4) {
        require(msg.sender == address(ctf), "unknown token");
        emit PositionReceived(from, id, amount);
        return this.onERC1155Received.selector;
    }

    // 预留批量接收接口形状，当前自写 CTF 没有批量转移入口。
    // 返回 selector 不能被当作已实现完整 ERC-1155 的证明。
    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155BatchReceived.selector;
    }
}
