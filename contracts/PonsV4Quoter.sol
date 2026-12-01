// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import './PonsV4Executor.sol';
/// @notice Quotes by reverting a swap inside unlock, so neither funds nor state change.
contract PonsV4Quoter {
 IPoolManager public immutable manager;IFactory public immutable factory;address public immutable hook;
 error Quote(uint256 input,uint256 output);error Invalid();
 constructor(address m,address f,address h){manager=IPoolManager(m);factory=IFactory(f);hook=h;}
 function quote(address token,bool buy,uint256 amount) external returns(uint256 input,uint256 output){
  try manager.unlock(abi.encode(token,buy,amount)) returns(bytes memory){revert Invalid();}
  catch(bytes memory reason){if(reason.length!=68)assembly{revert(add(reason,32),mload(reason))}bytes4 selector;assembly{selector:=mload(add(reason,32))}if(selector!=Quote.selector)assembly{revert(add(reason,32),mload(reason))}assembly{input:=mload(add(reason,36)) output:=mload(add(reason,68))}}
 }
 function unlockCallback(bytes calldata data) external returns(bytes memory){
  if(msg.sender!=address(manager))revert Invalid();(address token,bool buy,uint256 amount)=abi.decode(data,(address,bool,uint256));
  IFactory.Launch memory l=factory.getLaunchedToken(token);if(!l.exists||l.phase!=2||l.pairToken!=address(0)||amount==0||amount>uint256(type(int256).max))revert Invalid();
  int256 delta=manager.swap(IPoolManager.PoolKey(address(0),token,l.poolFee,l.tickSpacing,hook),IPoolManager.SwapParams(buy,-int256(amount),buy?uint160(4295128740):uint160(1461446703485210103287273052203988822378723970341)),"");
  int128 d0=int128(delta>>128);int128 d1=int128(delta);int128 paid=buy?d0:d1;int128 received=buy?d1:d0;
  if(paid>=0||received<=0)revert Invalid();revert Quote(uint256(-int256(paid)),uint256(uint128(received)));
 }
}
