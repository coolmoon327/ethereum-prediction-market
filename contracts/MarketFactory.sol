// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "./CollateralToken.sol";
import {ConditionalTokens} from "./ConditionalTokens.sol";
import {Market} from "./Market.sol";
import {Voting} from "./Voting.sol";
import {FPMM} from "./FPMM.sol";

// 【职责】共享工厂：为每个事件创建并连接 Market、Voting、FPMM 三个实例。
// CollateralToken/CTF 由多个市场共用；每个市场有独立委员会、池和规则。
// new 会真的部署合约；import 只是引入编译依赖。整次 createMarket 是原子交易。
// 【报告与仿真的对应】本合约是便于快速启动本地仿真的部署工具，
// 将 Creator 发起的部署、奖励注资与合约连接打包为一笔原子交易。
// 它不作为报告中的核心业务模块；报告按 Creator 的部署与配置职责描述。
// 当前代码中 Creator 需 approve(Factory, R+F)，Market 的 setup 权限也绑定本工具；
// 若改为逐个直接部署，必须同步调整 setup 权限和授权对象，不能仅绕过本合约。
contract MarketFactory {
    // 部署工厂时固定公共底座；后续不能随意换抵押币或 CTF。
    IERC20 public immutable collateral;
    ConditionalTokens public immutable ctf;
    // 登记本工厂创建的 Market 实例，public getter 按索引读取，不是市场数据全集。
    address[] public markets;

    // 一次给出新实例地址，脚本/Remix 从日志取地址，再用各自 ABI 载入并操作。
    event MarketCreated(address indexed creator, address indexed market, address fpmm, address voting, bytes32 conditionId, string question);

    // 先部署抵押币，再部署 CTF，再把二者地址传给 Factory。
    // 检查代币地址有代码且 CTF 绑定同一个币；不是对任意底座的安全审计。
    constructor(IERC20 _collateral, ConditionalTokens _ctf) {
        require(address(_collateral).code.length > 0 && address(_ctf.collateral()) == address(_collateral), "invalid collateral");
        collateral = _collateral;
        ctf = _ctf;
    }

    // Creator 发起：先 approve(Factory,R+F)，再提交下列条款。
    // question：事件问题；evidenceSource：判定来源/规则；times=[Tc,Tr,Tp]。
    // windows=[W,V]；economics=[B,R,F]，金额均为抵押币最小单位。
    // voters：固定地址名单，非零且不重复；threshold：严格多数 floor(n/2)+1。
    // feeBps：池交易费，30=0.3%。各构造函数检查各自参数，失败会整笔回滚。
    // calldata 是外部输入的只读数据区；returns 既声明返回值，也声明下面可赋值的变量。
    function createMarket(
        string calldata question, string calldata evidenceSource, uint256[3] calldata times,
        uint256[2] calldata windows, uint256[3] calldata economics,
        address[] calldata voters, uint256 threshold, uint256 feeBps
    ) external returns (Market market, FPMM fpmm, Voting voting, bytes32 conditionId) {
        // 1. 创建独立 Market。原始调用者作为 creator 传入；Market 看到的部署者是 Factory。
        market = new Market(msg.sender, collateral, ctf, question, evidenceSource, times, windows, economics);
        // 2. 从 Creator 扣 R+F，直接放进 Market，不放进 CTF 份额抵押储备。
        // 此处在代币里执行的授权检查是 allowance[Creator][Factory]。
        require(collateral.transferFrom(msg.sender, address(market), economics[1] + economics[2]), "reward funding");
        // 3. 准备二元 CTF 条件，指定该 Market 是唯一 payout oracle；问题哈希作为 salt。
        conditionId = ctf.prepareCondition(address(market), 2, keccak256(bytes(question)));
        // 4. 创建 Voting 并登记委员会；该实例只服务这个 Market。
        voting = new Voting(market, voters, threshold);
        // 5. 创建 FPMM，绑定同一 condition、关闭时间和费用。
        fpmm = new FPMM(collateral, ctf, conditionId, times[0], feeBps);
        // 6. 回填实例之间的链接。任何后续步骤失败，之前 new 的实例和转入资金均回滚。
        market.register(conditionId, address(voting), address(fpmm));
        markets.push(address(market));
        emit MarketCreated(msg.sender, address(market), address(fpmm), address(voting), conditionId, question);
    }

    // 返回已成功创建的市场数；view 查询不修改链状态。
    function marketCount() external view returns (uint256) { return markets.length; }
}
