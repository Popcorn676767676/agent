// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, IFactory, IV4} from "./AgentWallet.sol";

struct MontraPoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

interface IMontraLens {
    struct PoolConfig {
        uint24 totalFeePips;
        uint24 lpFeePips;
        uint24 protocolFeePips;
        bool exists;
        bool quoteIsCurrency0;
        bool liquiditySealed;
        bool seeded;
        bool feeLocked;
        uint40 earlyBuyFeeUntil;
        int24 graduationTick;
        int24 lpLineTick;
        uint8 stage;
        uint32 lpCrossedAt;
        uint16 lpHeldSeconds;
        uint24 totalFeeMinPips;
        uint24 totalFeeMaxPips;
        address liquidityPolicy;
        int24 seedTickLower;
        int24 seedTickUpper;
        uint24 earlyBuyFeeStartPips;
        uint32 earlyBuyFeeWindow;
        uint128 seedLiquidity;
        address recipient;
    }

    struct PoolHead {
        MontraPoolKey key;
        PoolConfig config;
        uint160 sqrtPriceX96;
    }

    // The full Montra PoolView is static. Decode only the leading fields this
    // adapter needs. Return types do not affect the tokenView selector.
    function tokenView(address token) external view returns (PoolHead memory);
}

interface IMontraRouter {
    struct ExactIn {
        MontraPoolKey key;
        bool zeroForOne;
        uint128 amountIn;
        uint128 minAmountOut;
        address recipient;
        uint256 deadline;
    }

    function quoteExactIn(MontraPoolKey calldata key, bool zeroForOne, uint128 amountIn)
        external returns (uint256);
    function swapExactIn(ExactIn calldata swap) external payable returns (uint256);
}

/// @notice Montra native-HYPE execution behind the existing restricted wallet interfaces.
/// @dev A reviewed deployment pins one hook, its lens and router. The registry cannot
///      silently widen a funded wallet's venue permissions.
contract MontraExecution is IFactory, IV4 {
    address public immutable lens;
    address public immutable router;
    address public immutable hook;
    bytes32 public immutable lensCodeHash;
    bytes32 public immutable routerCodeHash;
    bytes32 public immutable hookCodeHash;
    bool private trading;

    error InvalidMarket();
    error InvalidTrade();

    event TradeSettled(address indexed recipient, address indexed token, bool buy, uint256 input, uint256 output);

    constructor(address lens_, address router_, address hook_) {
        if (
            block.chainid != 99901 ||
            lens_.code.length == 0 ||
            router_.code.length == 0 ||
            hook_.code.length == 0 ||
            lens_ == router_ ||
            lens_ == hook_ ||
            router_ == hook_
        ) revert InvalidMarket();
        lens = lens_;
        router = router_;
        hook = hook_;
        lensCodeHash = lens_.codehash;
        routerCodeHash = router_.codehash;
        hookCodeHash = hook_.codehash;
    }

    function getLaunchedToken(address token) external view returns (Launch memory launch) {
        MontraPoolKey memory key = _pool(token);
        launch.token = token;
        launch.poolFee = key.fee;
        launch.tickSpacing = key.tickSpacing;
        // Pools support trading from launch. A graduation milestone does not
        // relocate their liquidity or alter the execution route.
        launch.phase = 2;
        launch.exists = true;
    }

    function quote(address token, bool buy, uint256 amount) external returns (uint256 input, uint256 output) {
        if (amount == 0 || amount > type(uint128).max) revert InvalidTrade();
        output = IMontraRouter(router).quoteExactIn(_pool(token), buy, uint128(amount));
        if (output == 0) revert InvalidTrade();
        return (amount, output);
    }

    function trade(address token, bool buy, uint256 amount, uint256 minimum)
        external payable returns (uint256 output)
    {
        if (
            trading ||
            amount == 0 || amount > type(uint128).max ||
            minimum == 0 || minimum > type(uint128).max ||
            msg.value != (buy ? amount : 0)
        ) revert InvalidTrade();
        trading = true;
        MontraPoolKey memory key = _pool(token);
        IERC20 asset = IERC20(token);
        uint256 tokenBalance;
        if (!buy) {
            tokenBalance = asset.balanceOf(address(this));
            if (
                !asset.transferFrom(msg.sender, address(this), amount) ||
                asset.balanceOf(address(this)) != tokenBalance + amount ||
                !asset.approve(router, amount)
            ) revert InvalidTrade();
        }
        output = IMontraRouter(router).swapExactIn{value: msg.value}(IMontraRouter.ExactIn({
            key: key,
            zeroForOne: buy,
            amountIn: uint128(amount),
            minAmountOut: uint128(minimum),
            recipient: msg.sender,
            deadline: block.timestamp
        }));
        if (output < minimum) revert InvalidTrade();
        if (!buy && (!asset.approve(router, 0) || asset.balanceOf(address(this)) != tokenBalance))
            revert InvalidTrade();
        trading = false;
        emit TradeSettled(msg.sender, token, buy, amount, output);
    }

    function _pool(address token) private view returns (MontraPoolKey memory) {
        if (
            token == address(0) ||
            lens.codehash != lensCodeHash ||
            router.codehash != routerCodeHash ||
            hook.codehash != hookCodeHash
        ) revert InvalidMarket();
        IMontraLens.PoolHead memory pool = IMontraLens(lens).tokenView(token);
        if (
            !pool.config.exists ||
            !pool.config.seeded ||
            !pool.config.quoteIsCurrency0 ||
            pool.key.currency0 != address(0) ||
            pool.key.currency1 != token ||
            pool.key.hooks != hook ||
            pool.sqrtPriceX96 == 0
        ) revert InvalidMarket();
        return pool.key;
    }
}
