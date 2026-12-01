// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import './AgentWallet.sol';
interface IPoolManager {
 struct PoolKey {address currency0;address currency1;uint24 fee;int24 tickSpacing;address hooks;}
 struct SwapParams {bool zeroForOne;int256 amountSpecified;uint160 sqrtPriceLimitX96;}
 function unlock(bytes calldata) external returns(bytes memory);
 function swap(PoolKey memory,SwapParams memory,bytes calldata) external returns(int256);
 function sync(address) external;
 function settle() external payable returns(uint256);
 function take(address,address,uint256) external;
}
/// @notice Exact-input native ETH only. Immutable verified factory/hook/manager. No arbitrary calldata.
contract PonsV4Executor is IV4 {
 IFactory public immutable factory;IPoolManager public immutable manager;address public immutable hook;
 bytes32 public immutable managerHash;bytes32 public immutable hookHash;bool private busy;
 error Invalid();
 event TradeSettled(address indexed recipient,address indexed token,bool buy,uint256 input,uint256 output);
 constructor(address f,address m,address h){if(f.code.length==0||m.code.length==0||h.code.length==0)revert Invalid();factory=IFactory(f);manager=IPoolManager(m);hook=h;managerHash=m.codehash;hookHash=h.codehash;}
 receive() external payable {if(msg.sender!=address(manager))revert Invalid();}
 function trade(address token,bool buy,uint256 amount,uint256 minimum) external payable returns(uint256 output){
  if(busy||amount==0||minimum==0||amount>uint256(type(int256).max)||msg.value!=(buy?amount:0)||address(manager).codehash!=managerHash||hook.codehash!=hookHash)revert Invalid();busy=true;
  IFactory.Launch memory l=factory.getLaunchedToken(token);if(!l.exists||l.token!=token||l.phase!=2||l.pairToken!=address(0))revert Invalid();
  if(!buy&&!IERC20(token).transferFrom(msg.sender,address(this),amount))revert Invalid();
  bytes memory result=manager.unlock(abi.encode(msg.sender,token,buy,amount,minimum,l.poolFee,l.tickSpacing));
  output=abi.decode(result,(uint256));busy=false;
 }
 function unlockCallback(bytes calldata data) external returns(bytes memory){
  if(msg.sender!=address(manager)||!busy)revert Invalid();
  (address recipient,address token,bool buy,uint256 amount,uint256 minimum,uint24 fee,int24 spacing)=abi.decode(data,(address,address,bool,uint256,uint256,uint24,int24));
  IPoolManager.PoolKey memory key=IPoolManager.PoolKey(address(0),token,fee,spacing,hook);
  int256 delta=manager.swap(key,IPoolManager.SwapParams(buy,-int256(amount),buy?uint160(4295128740):uint160(1461446703485210103287273052203988822378723970341)),"");
  int128 d0=int128(delta>>128);int128 d1=int128(delta);
  int128 paid=buy?d0:d1;int128 received=buy?d1:d0;
  if(paid>=0||received<=0||uint256(uint128(received))<minimum||uint256(-int256(paid))>amount)revert Invalid();
  uint256 input=uint256(-int256(paid));uint256 output=uint256(uint128(received));
  if(buy){manager.settle{value:input}();manager.take(token,recipient,output);if(amount>input){(bool ok,)=recipient.call{value:amount-input}("");if(!ok)revert Invalid();}}
  else{manager.sync(token);if(!IERC20(token).transfer(address(manager),input))revert Invalid();manager.settle();manager.take(address(0),recipient,output);if(amount>input&&!IERC20(token).transfer(recipient,amount-input))revert Invalid();}
  emit TradeSettled(recipient,token,buy,input,output);return abi.encode(output);
 }
}
