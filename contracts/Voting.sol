// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Market, IVoting} from "./Market.sol";

// 【职责】应用层事件裁决：固定委员会对 YES/NO/INVALID 投公开票。
// 不是 Ethereum PoS/PoA 区块共识；登记地址不等于已验证独立身份或动态信誉。
// 一个 Voting 实例只对应一个 Market；每地址最多一票，一轮结束后不能重开。
contract Voting is IVoting {
    // 固定的回调接收者。达到阈值时 Voting 调它的 onDecision。
    Market public immutable market;
    // 严格多数阈值 floor(n/2)+1；例：n=3 时至少 2 张同选项票。
    uint256 public immutable threshold;
    // 数组便于遍历，registered 便于按地址快速判断资格；名单部署后不能修改。
    address[] internal votersList;
    mapping(address => bool) public registered;
    // hasVoted 明确记录是否投过；voteOf 的默认 0=YES 不能单独当作已投票。
    mapping(address => bool) public hasVoted;
    // 每种结果各有一个票数；必须同选项达到阈值，不能只看总投票人数。
    mapping(Market.Outcome => uint256) public tally;
    mapping(address => Market.Outcome) public voteOf;
    // 0 表示尚未开启；开启后保存执行截止 a。decided 表示已形成唯一决定。
    uint256 public deadline;
    bool public decided;

    event VoterRegistered(address indexed voter);
    event VoteOpened(uint256 deadline);
    event VoteCast(address indexed voter, Market.Outcome choice, uint256 tally);
    event DecisionReached(Market.Outcome outcome, address[] deciders);

    // Factory 创建时传 Market、委员会数组和阈值；至少 3 人，非零且不重复。
    // 投票资格的来源是创建条款，不是交易量或抵押币持有量。
    constructor(Market _market, address[] memory committee, uint256 _threshold) {
        require(committee.length >= 3 && _threshold == committee.length / 2 + 1, "invalid committee");
        market = _market;
        threshold = _threshold;
        for (uint256 i; i < committee.length; ++i) {
            require(committee[i] != address(0) && !registered[committee[i]], "invalid voter");
            registered[committee[i]] = true;
            votersList.push(committee[i]);
            emit VoterRegistered(committee[i]);
        }
    }

    // 返回完整地址名单。memory 为返回用副本，调用者拿到它不能改链上名单。
    function voters() external view returns (address[] memory) { return votersList; }

    // 只有 Market 在 challenge 流程中可开放一轮投票；deadline!=0 后拒绝再开。
    // 本函数使用 Market 给出的截止时间，V 的正值和计算由 Market 保证。
    function openVote(uint256 voteDeadline) external override {
        require(msg.sender == address(market) && deadline == 0, "cannot open");
        deadline = voteDeadline;
        emit VoteOpened(voteDeadline);
    }

    // 由 voter 自己签名调用，choice 为 0/1/2。需有资格、未投过、已开票且 now<a。
    // 公开且不可改票；enum 解码本身会拒绝超出定义范围的输入。
    function castVote(Market.Outcome choice) external {
        require(registered[msg.sender] && !hasVoted[msg.sender], "not eligible");
        require(deadline != 0 && block.timestamp < deadline && !decided, "voting closed");
        // 先记票再判断阈值；若后面 Market 回调失败，本次记票也一起回滚。
        hasVoted[msg.sender] = true;
        voteOf[msg.sender] = choice;
        tally[choice] += 1;
        emit VoteCast(msg.sender, choice, tally[choice]);
        // 达到同选项阈值立即决定，不必等所有人投票或等到 a。
        // 先置 decided，后续投票被拒绝；不在这里直接转保证金或奖励。
        if (tally[choice] >= threshold) {
            decided = true;
            // 仅收集已投且选择本结果的地址，作为费用接收者。
            // 一定同时检查 hasVoted，否则未投者的默认 YES 会被误算，甚至导致数组越界。
            address[] memory deciders = new address[](tally[choice]);
            uint256 count = 0;
            uint256 voterCount = votersList.length;
            for (uint256 i; i < voterCount; ++i) {
                address voter = votersList[i];
                if (hasVoted[voter] && voteOf[voter] == choice) deciders[count++] = voter;
            }
            // 同步回调 Market：Market 记账并调用 CTF。所有嵌套步骤属于触发决定的同一笔投票交易。
            market.onDecision(choice, deciders);
            emit DecisionReached(choice, deciders);
        }
    }
}
