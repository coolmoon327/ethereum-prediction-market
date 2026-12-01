// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "./CollateralToken.sol";

// 合约接收份额时的回调接口。EOA（普通账户）不执行接收回调。
// 这里只借用接收接口形状；本文件不是完整 ERC-1155，也不是官方 Gnosis CTF。
interface IERC1155Receiver {
    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external returns (bytes4);
    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external returns (bytes4);
}

// 【职责】托管交易抵押币，记录 YES/NO 份额，按已授权结果兑付。
// 资金关系：锁 1 PRED → 1 YES + 1 NO；完整一对可合并取回 1 PRED。
// 最终 YES 时 YES/NO 每份付 1/0，NO 时付 0/1，INVALID 时付 1/2、1/2。
// 报告/投票费用在 Market，不从这里的份额抵押储备扣。
contract ConditionalTokens {
    // oracle 是有权写入支付向量的合约地址，本项目指定 Market，而非报告人的地址。
    // outcomeCount 固定为 2；denominator=0 表示尚未确认，非零表示最终支付分母。
    struct Condition { address oracle; uint8 outcomeCount; uint256 denominator; }
    // conditionId → 事件条件；bytes32 是固定 32 字节标识，不是问题正文。
    mapping(bytes32 => Condition) public conditions;
    // conditionId → 支付权重，例如 [1,0]、[0,1]、[1,1]；归一化时除以权重总和。
    mapping(bytes32 => uint256[]) public payouts;
    // 份额 tokenId → 地址 → 数量。注意当前自定义 getter 参数为 (id, account)，
    // 不是标准 ERC-1155 的 (account, id)，前端和脚本必须与此 ABI 一致。
    mapping(uint256 => mapping(address => uint256)) public balanceOf;
    // 份额持有人 → 操作方 → 是否批准。卖出前应授权 FPMM 转走份额，
    // 它和抵押币的 approve 是两套不同资产的授权。
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    // immutable 地址仅在部署构造时赋值，以后不可改；所有条件共用该抵押币合约。
    IERC20 public immutable collateral;

    event ConditionPreparation(bytes32 indexed conditionId, address indexed oracle, uint8 outcomeCount);
    event PositionSplit(address indexed holder, bytes32 indexed conditionId, uint256 amount);
    event PositionsMerged(address indexed holder, bytes32 indexed conditionId, uint256 amount);
    event PayoutRedemption(address indexed holder, bytes32 indexed conditionId, uint256 amount);
    event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

    // 部署时指定抵押币地址；构造函数只执行一次。正常由部署脚本先部署测试币再部署本合约。
    constructor(IERC20 _collateral) {
        collateral = _collateral;
    }

    // 由条件和 outcome 编号确定份额 ID：0=YES，1=NO。
    // pure 表示不读写链上状态；同样输入得到同样 ID。这里只生成 ID，不验证条件是否存在。
    function positionId(bytes32 conditionId, uint8 outcome) public pure returns (uint256) {
        return uint256(keccak256(abi.encodePacked(conditionId, outcome)));
    }

    // 创建一个二元条件，不注资、不生成份额。正常由 Factory 调用。
    // 哈希包含 oracle、结果数、直接调用者和 salt；本项目不同市场有不同 Market 地址，因而可区分同题市场。
    // 这不是证明现实事件真实发生，只是登记最终谁能授权兑付。
    function prepareCondition(address oracle, uint8 outcomeCount, bytes32 salt) external returns (bytes32 conditionId) {
        require(outcomeCount == 2 && oracle != address(0), "invalid condition");
        conditionId = keccak256(abi.encodePacked(oracle, outcomeCount, msg.sender, salt));
        require(conditions[conditionId].oracle == address(0), "condition exists");
        conditions[conditionId] = Condition(oracle, outcomeCount, 0);
        emit ConditionPreparation(conditionId, oracle, outcomeCount);
    }

    // 份额持有人批准/撤销 operator 的整体转移权限。不会改变份额余额。
    function setApprovalForAll(address operator, bool approved) external {
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    // 调用者先对 CTF 做抵押币 approve，再锁入 amount，获得等量 YES 和 NO。
    // FPMM 在注资/买入的嵌套调用里执行时，这里的 msg.sender 为 FPMM，因此份额先记给池。
    // memory 是临时副本；这里读 condition，不修改原记录。
    function splitPosition(bytes32 conditionId, uint256 amount) external {
        Condition memory condition = conditions[conditionId];
        require(condition.oracle != address(0) && amount > 0, "invalid split");
        require(collateral.transferFrom(msg.sender, address(this), amount), "collateral transfer");
        for (uint8 i; i < condition.outcomeCount; ++i) {
            uint256 id = positionId(conditionId, i);
            balanceOf[id][msg.sender] += amount;
            emit TransferSingle(msg.sender, address(0), msg.sender, id, amount);
        }
        emit PositionSplit(msg.sender, conditionId, amount);
    }

    // 调用者交回 amount YES 和 amount NO，两边都销毁，取回 amount 抵押币。
    // 卖出时由池调用。先扣份额再转币；转账失败会回滚前面的份额销毁。
    function mergePositions(bytes32 conditionId, uint256 amount) external {
        Condition memory condition = conditions[conditionId];
        require(condition.oracle != address(0) && amount > 0, "invalid merge");
        for (uint8 i; i < condition.outcomeCount; ++i) {
            uint256 id = positionId(conditionId, i);
            require(balanceOf[id][msg.sender] >= amount, "position balance");
            balanceOf[id][msg.sender] -= amount;
            emit TransferSingle(msg.sender, msg.sender, address(0), id, amount);
        }
        require(collateral.transfer(msg.sender, amount), "collateral transfer");
        emit PositionsMerged(msg.sender, conditionId, amount);
    }

    // 只有创建条件时指定的 oracle 可以确认结果；本项目即 Market SC。
    // 只允许写一次，且总权重必须为正。这里不查看天气、不判断证据真假。
    // storage 指向原链上记录，修改 denominator 会持久保存。
    function reportPayouts(bytes32 conditionId, uint256[] calldata values) external {
        Condition storage condition = conditions[conditionId];
        require(msg.sender == condition.oracle, "only oracle");
        require(condition.denominator == 0 && values.length == condition.outcomeCount, "invalid payout");
        uint256 denominator = 0;
        for (uint8 i; i < values.length; ++i) denominator += values[i];
        require(denominator > 0, "zero payout");
        condition.denominator = denominator;
        payouts[conditionId] = values;
    }

    // 持有人在结果确认后，用 amounts=[要销毁的YES数, 要销毁的NO数] 领取抵押币。
    // 各项领取额 = floor(份额数 × 支付权重 / denominator)，再相加；烧掉的份额不能重复兑付。
    // INVALID 为半额份额兑付，不是按用户买入价格退款；整数除法可能留下极小余量。
    function redeemPositions(bytes32 conditionId, uint256[] calldata amounts) external {
        Condition memory condition = conditions[conditionId];
        require(condition.denominator > 0 && amounts.length == condition.outcomeCount, "not resolved");
        uint256 redeemed = 0;
        uint256[] memory values = payouts[conditionId];
        for (uint8 i; i < amounts.length; ++i) {
            uint256 id = positionId(conditionId, i);
            require(balanceOf[id][msg.sender] >= amounts[i], "position balance");
            balanceOf[id][msg.sender] -= amounts[i];
            redeemed += amounts[i] * values[i] / condition.denominator;
            emit TransferSingle(msg.sender, msg.sender, address(0), id, amounts[i]);
        }
        require(collateral.transfer(msg.sender, redeemed), "collateral transfer");
        emit PayoutRedemption(msg.sender, conditionId, redeemed);
    }

    // 转移某个 id 的份额：调用者必须是 from 本人或获批准的操作方。
    // 若 to 是合约，则调用其接收回调并要求返回约定 selector，否则整笔交易回滚。
    // 注意本简化实现仅在此转移入口执行接收回调，没有完整标准的批量接口和铸造接收检查。
    function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes calldata data) external {
        require(msg.sender == from || isApprovedForAll[from][msg.sender], "not approved");
        require(to != address(0) && balanceOf[id][from] >= amount, "invalid transfer");
        balanceOf[id][from] -= amount;
        balanceOf[id][to] += amount;
        emit TransferSingle(msg.sender, from, to, id, amount);
        if (to.code.length > 0) {
            require(IERC1155Receiver(to).onERC1155Received(msg.sender, from, id, amount, data) == IERC1155Receiver.onERC1155Received.selector, "unsafe recipient");
        }
    }
}
