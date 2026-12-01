// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "./CollateralToken.sol";
import {ConditionalTokens} from "./ConditionalTokens.sol";

// Market 只需要知道 Voting.openVote 的调用接口；不必把 Voting 的实现导入本文件。
interface IVoting {
    function openVote(uint256 deadline) external;
}

// 【职责】一个实例对应一个预测事件，保存条款、报告、争议、裁决状态和奖励账本。
// 交易抵押储备在 CTF；本合约只托管创建预算 R+F 和报告/挑战保证金 B。
// 本合约是 CTF 的 payout oracle：只能按本协议流程提交结果，不自行观察现实事件。
// 金额用抵押币最小单位，时间用 Unix 秒；block.timestamp 是执行所在区块时间。
contract Market {
    // 部署/关联时拒绝零地址；自定义错误避免额外保存长错误字符串。
    error ZeroAddress();
    // 状态编号 0/1/2/3：尚无报告、待挑战、有争议、已终结。
    // Open 只表示未报告，不表示当前时刻一定允许交易；交易由 FPMM 的 Tc 判断。
    enum State { Open, Proposed, Disputed, Resolved }
    // 结果编号 0=YES、1=NO、2=INVALID。INVALID 用于无法给出唯一二元结论的出口。
    enum Outcome { Yes, No, Invalid }
    // 一个市场最多接纳一份报告；evidence 为非空引用，不代表合约已验证外部内容。
    // deadline 是该次报告执行时刻+W，不是 reportingClose。
    struct Report { address reporter; Outcome outcome; string evidence; uint256 deadline; }

    // creator 是原始创建者；factory 是部署本实例的工厂，二者通常不同。
    address public immutable creator;
    address public immutable factory;
    IERC20 public immutable collateral;
    ConditionalTokens public immutable ctf;
    // 由 Factory 在创建交易内绑定 Voting、FPMM；register 只允许一次。
    address public voting;
    address public fpmm;
    // 公开可读的市场问题和判定/证据来源约定，不是私密存储。
    string public question;
    string public evidenceSource;
    // Tc：停止交易；Tr：开始允许报告；Tp：无报告情况下的最后报告截止时刻。
    uint256 public immutable tradingClose;
    uint256 public immutable reportingStart;
    uint256 public immutable reportingClose;
    // W：每份报告完整挑战期；V：每次争议完整投票期。
    uint256 public immutable challengeWindow;
    uint256 public immutable votingWindow;
    // B：报告人与挑战者各交的保证金；R：报告成功奖励；F：委员会预算。
    uint256 public immutable bond;
    uint256 public immutable reportReward;
    uint256 public immutable votingBudget;
    // 关联 CTF 条件，Market 通过该 ID 提交支付向量。
    bytes32 public conditionId;
    // 枚举默认值为 Open；finalOutcome 的默认 YES 只有在 Resolved 后才有结果意义。
    State public state;
    Report public report;
    address public challenger;
    string public challengeEvidence;
    uint256 public votingDeadline;
    Outcome public finalOutcome;
    // 地址 → 可提取金额。先记账、后由用户 claim，避免收款问题阻塞整批分配。
    // 用 += 支持 creator/reporter/voter 等角色地址重叠时正确累加。
    mapping(address => uint256) public credit;

    event MarketRegistered(bytes32 indexed conditionId, string question, string evidenceSource, uint256 tradingClose);
    event ReportProposed(address indexed reporter, Outcome outcome, string evidence, uint256 challengeDeadline);
    event ReportChallenged(address indexed challenger, Outcome outcome, string evidence, uint256 votingDeadline);
    event MarketResolved(Outcome outcome, string reason);
    event CreditClaimed(address indexed recipient, uint256 amount);

    // 状态机入口检查，拒绝跳阶段、重复报告和重复挑战。
    modifier onlyState(State expected) { require(state == expected, "wrong state"); _; }

    // 参数数组顺序：times=[Tc,Tr,Tp]，windows=[W,V]，economics=[B,R,F]。
    // 要求 now<Tc<=Tr<Tp，各窗口/预算为正且条款非空。immutable 参数此后不可改。
    // 此时 msg.sender 为 Factory；_creator 才是创建市场的原始用户。
    constructor(
        address _creator, IERC20 _collateral, ConditionalTokens _ctf, string memory _question,
        string memory _evidenceSource, uint256[3] memory times, uint256[2] memory windows,
        uint256[3] memory economics
    ) {
        require(block.timestamp < times[0] && times[0] <= times[1] && times[1] < times[2], "invalid times");
        require(windows[0] > 0 && windows[1] > 0 && economics[0] > 0 && economics[1] > 0 && economics[2] > 0, "zero parameter");
        require(bytes(_question).length > 0 && bytes(_evidenceSource).length > 0, "empty terms");
        if (_creator == address(0)) revert ZeroAddress();
        creator = _creator;
        factory = msg.sender;
        collateral = _collateral;
        ctf = _ctf;
        question = _question;
        evidenceSource = _evidenceSource;
        tradingClose = times[0]; reportingStart = times[1]; reportingClose = times[2];
        challengeWindow = windows[0]; votingWindow = windows[1];
        bond = economics[0]; reportReward = economics[1]; votingBudget = economics[2];
    }

    // Factory 完成条件、投票合约和池的创建后，一次性登记它们的关联。
    // 这是创建交易里的内部流程，普通用户不应手工调用；没有独立 Registration SC。
    function register(bytes32 newConditionId, address newVoting, address newFpmm) external {
        require(msg.sender == factory && conditionId == bytes32(0), "only factory");
        if (newVoting == address(0) || newFpmm == address(0)) revert ZeroAddress();
        conditionId = newConditionId;
        voting = newVoting;
        fpmm = newFpmm;
        emit MarketRegistered(newConditionId, question, evidenceSource, tradingClose);
    }

    // 任何有保证金的账户都能提交第一个 YES/NO 报告；不接受主动提议 INVALID。
    // 执行前先在抵押币里 approve(Market,B)。报告窗口为 [Tr,Tp)，Tp 恰好时拒绝。
    function propose(Outcome outcome, string calldata evidence) external onlyState(State.Open) {
        require(outcome != Outcome.Invalid && block.timestamp >= reportingStart && block.timestamp < reportingClose, "reporting closed");
        require(bytes(evidence).length > 0, "evidence required");
        // 先记录报告和状态，再调用代币；若转账失败，整笔交易连同状态一起回滚。
        // 挑战期从报告实际执行时刻开始，因此接近 Tp 的报告仍拥有完整 W。
        report = Report(msg.sender, outcome, evidence, block.timestamp + challengeWindow);
        state = State.Proposed;
        require(collateral.transferFrom(msg.sender, address(this), bond), "bond transfer");
        emit ReportProposed(msg.sender, outcome, evidence, report.deadline);
    }

    // 仅待挑战状态可用：另一地址交同额 B，提出相反结果并给出证据引用。
    // 禁止的是同地址自挑战，不是识别同一个自然人控制的多个地址。
    // 必须在 d 之前执行；挑战成功后开启独立 V 窗口，旧 d 不再授权结算。
    function challenge(Outcome outcome, string calldata evidence) external onlyState(State.Proposed) {
        require(msg.sender != report.reporter, "self challenge");
        require(outcome != Outcome.Invalid && outcome != report.outcome && block.timestamp < report.deadline, "invalid challenge");
        require(bytes(evidence).length > 0, "evidence required");
        // 同样先完成挑战记账，避免外部调用期间仍暴露可被再次挑战的旧状态。
        challenger = msg.sender;
        challengeEvidence = evidence;
        votingDeadline = block.timestamp + votingWindow;
        state = State.Disputed;
        require(collateral.transferFrom(msg.sender, address(this), bond), "bond transfer");
        // 同步合约调用：在当前交易中立即让 Voting 开放投票。
        // 下面 emit 只是日志，不是靠事件自动启动 Voting。
        IVoting(voting).openVote(votingDeadline);
        emit ReportChallenged(msg.sender, outcome, evidence, votingDeadline);
    }

    // 只接受登记的 Voting 回调；外部用户不能冒充委员会直接决定结果。
    // deciders 由可信、固定的 Voting 实现产生；本函数不重新遍历验证选票。
    function onDecision(Outcome outcome, address[] calldata deciders) external {
        require(msg.sender == voting, "only voting");
        require(state == State.Disputed, "wrong state");
        require(block.timestamp < votingDeadline, "voting closed");
        _recordDecisionPayments(outcome, deciders);
        _resolve(outcome, "committee decision");
    }

    // 任何地址都可在合法出口调用，Timer 只是帮助发送这笔交易的链下脚本。
    // 时间过去不会自动执行此函数；先检查当前状态，再检查对应截止时间。
    function finalize() external {
        // 出口一：报告未被挑战且 d 已到。报告人得 B+R，creator 取回未使用的 F。
        if (state == State.Proposed) {
            require(block.timestamp >= report.deadline, "challenge active");
            credit[report.reporter] += bond + reportReward;
            credit[creator] += votingBudget;
            _resolve(report.outcome, "unchallenged report");
        // 出口二：Tp 已到且始终无人报告。结果 INVALID，creator 取回 R+F。
        } else if (state == State.Open) {
            require(block.timestamp >= reportingClose, "reporting active");
            credit[creator] += reportReward + votingBudget;
            _resolve(Outcome.Invalid, "no report");
        // 出口三：a 已到仍未形成委员会决定。各退 B，creator 取回 R+F；结果 INVALID。
        } else if (state == State.Disputed) {
            require(block.timestamp >= votingDeadline, "voting active");
            credit[report.reporter] += bond;
            credit[challenger] += bond;
            credit[creator] += reportReward + votingBudget;
            _resolve(Outcome.Invalid, "voting timeout");
        } else revert("wrong state");
    }

    // 委员会决策的分账：明确 YES/NO 时，胜者取走两份保证金及 R。
    // 若判 INVALID，双方各退 B，R 退 creator。形成决定的同选项 voter 平分 F，余数退 creator。
    function _recordDecisionPayments(Outcome outcome, address[] calldata deciders) internal {
        if (outcome == Outcome.Invalid) {
            credit[report.reporter] += bond;
            credit[challenger] += bond;
            credit[creator] += reportReward;
        } else {
            address winner = outcome == report.outcome ? report.reporter : challenger;
            credit[winner] += 2 * bond + reportReward;
        }
        // 只有触发决定时投给最终结果的账户分 F；不是给所有登记 voter 或所有已投票者。
        require(deciders.length > 0, "no deciders");
        uint256 share = votingBudget / deciders.length;
        for (uint256 i; i < deciders.length; ++i) credit[deciders[i]] += share;
        credit[creator] += votingBudget % deciders.length;
    }

    // 所有终局共用出口：先记终结状态，再以 Market 身份写 CTF 支付向量。
    // 若 CTF 调用失败，本交易的状态和 credits 也一起回滚，不会只记结果不提交支付。
    function _resolve(Outcome outcome, string memory reason) internal {
        state = State.Resolved;
        finalOutcome = outcome;
        // YES=[1,0]、NO=[0,1]、INVALID=[1,1]；CTF 会除以权重和。
        uint256[] memory values = new uint256[](2);
        if (outcome == Outcome.Yes) values[0] = 1;
        else if (outcome == Outcome.No) values[1] = 1;
        else { values[0] = 1; values[1] = 1; }
        ctf.reportPayouts(conditionId, values);
        emit MarketResolved(outcome, reason);
    }

    // 调用者只领自己的 credit；先归零再转账。
    // 转账失败则本次领取回滚，credit 恢复，但先前已完成的结算不受影响。
    // 本原型使用可信、无手续费、无回调抵押币，不宣称支持任意恶意 token。
    function claimCredit() external {
        uint256 amount = credit[msg.sender];
        require(amount > 0, "nothing to claim");
        credit[msg.sender] = 0;
        require(collateral.transfer(msg.sender, amount), "credit transfer");
        emit CreditClaimed(msg.sender, amount);
    }
}
