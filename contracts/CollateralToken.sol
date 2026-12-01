// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

// 接口只约定函数和事件的形状，不保存余额，也不是要单独部署的代币。
// 其他合约通过 IERC20 类型和已部署地址调用抵押币；import 本身不会部署合约。
interface IERC20 {
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    // 直接转账：资金来自本次调用者；不需要先 approve。
    function transfer(address to, uint256 amount) external returns (bool);
    // 代理转账：资金来自 from，但花费的是 from 授给 msg.sender 的额度。
    // 例：Trader 调 FPMM.buy 后，FPMM 再调本函数，此处 msg.sender 是 FPMM。
    // 最大 uint256 被当作无限授权，不随每笔转账扣减；其他额度按实际 amount 减少。
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    // 调用者授权 spender（常为 Factory/FPMM/Market）代扣自己的币。
    // 这里是覆盖旧额度，不是累加。成功后产生 Approval 日志供界面/脚本读取。
    function approve(address spender, uint256 amount) external returns (bool);
}

// 【职责】实验用抵押币 PRED。用于交易本金、报告保证金 B 和奖励 R/F；不是 ETH。
// 【边界】这是测试水龙头，任何人都能 mint；不能当作有稀缺性保证的正式资产。
// 【阅读提示】external：供外部调用；view：只读；pure：只计算；public 状态变量自动生成 getter。
// msg.sender 是本次直接调用者：用户直接调用时为用户地址，合约转调时为那个合约地址。
contract CollateralToken is IERC20 {
    string public constant name = "Prediction Collateral";
    string public constant symbol = "PRED";
    // 18 位小数仅约定显示单位：1 PRED = 10^18 个最小单位。函数中的 amount 都填整数最小单位。
    uint8 public constant decimals = 18;
    // 链上总发行量；mint 增加。余额与授权都是链上状态，私钥不保存在这里。
    uint256 public totalSupply;
    // 地址 → 抵押币余额；例如 balanceOf(A) 查询 A 的 PRED，和 A 的 ETH 余额不同。
    mapping(address => uint256) public balanceOf;
    // 币主 → 被授权者 → 可代扣上限。approve 只改额度，不移动资金。
    mapping(address => mapping(address => uint256)) public allowance;

    // 给 to 增发 amount。测试时可给 Creator、LP、Trader 等角色分别准备资金。
    // address(0) 代表零地址；禁止给零地址铸币。emit 只写日志，不会自动调用其他程序。
    function mint(address to, uint256 amount) external {
        require(to != address(0), "ERC20 zero recipient");
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    // 调用者授权 spender（常为 Factory/FPMM/Market）代扣自己的币。
    // 这里是覆盖旧额度，不是累加。成功后产生 Approval 日志供界面/脚本读取。
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    // 直接转账：资金来自本次调用者；不需要先 approve。
    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    // 代理转账：资金来自 from，但花费的是 from 授给 msg.sender 的额度。
    // 例：Trader 调 FPMM.buy 后，FPMM 再调本函数，此处 msg.sender 是 FPMM。
    // 最大 uint256 被当作无限授权，不随每笔转账扣减；其他额度按实际 amount 减少。
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "ERC20 allowance");
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _move(from, to, amount);
        return true;
    }

    // 内部共用转账逻辑，不能从 Remix 直接调用。
    // require 不满足会回滚整个外部交易；Solidity 0.8 的整数加减溢出也会回滚。
    // 先检查再改余额；同地址转账先减后加，净余额不变。
    function _move(address from, address to, uint256 amount) internal {
        require(to != address(0), "ERC20 zero recipient");
        require(balanceOf[from] >= amount, "ERC20 balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
