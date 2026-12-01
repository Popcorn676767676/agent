// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import './AgentWallet.sol';
import './PonsV4Executor.sol';
// Test-only assets/venues. Never deploy as production PONS contracts.
contract TestToken is IERC20 {
 mapping(address=>uint256) public balanceOf;mapping(address=>mapping(address=>uint256)) public allowance;
 event Transfer(address indexed from,address indexed to,uint256 value);
 function mint(address to,uint256 value) external {balanceOf[to]+=value;emit Transfer(address(0),to,value);}
 function transfer(address to,uint256 value) external returns(bool){balanceOf[msg.sender]-=value;balanceOf[to]+=value;emit Transfer(msg.sender,to,value);return true;}
 function approve(address to,uint256 value) external returns(bool){allowance[msg.sender][to]=value;return true;}
 function transferFrom(address from,address to,uint256 value) external returns(bool){allowance[from][msg.sender]-=value;balanceOf[from]-=value;balanceOf[to]+=value;emit Transfer(from,to,value);return true;}
}
contract TestFactory is IFactory {
 mapping(address=>Launch) private records;
 function add(address t,address c) external {records[t]=Launch(t,c,msg.sender,msg.sender,address(0),10 ether,0,60,0,false,0,0,0,0,true);}
 function phase(address t,uint8 p) external{records[t].phase=p;}
 function getLaunchedToken(address t) external view returns(Launch memory){return records[t];}
}
contract TestCurve is ICurve {
 uint256 public lastMinimum;
 function getReserves() external pure returns(uint256,uint256){return(100 ether,100000 ether);}
 function sellableTokens() external pure returns(uint256){return 90000 ether;}
 function feeBps() external pure returns(uint256){return 0;}
 function creatorTaxBps() external pure returns(uint256){return 0;}
 function currentSnipeTaxBps(address) external pure returns(uint256){return 0;}
 function realQuoteReserve() external view returns(uint256){return address(this).balance;}
 TestToken public token;bool public readyToGraduate;bool public attack;uint256 public cap=type(uint256).max;
 event CurveBuy(address indexed buyer,address indexed recipient,uint256 quoteIn,uint256 tokensOut,uint256 fee,uint256 tax);
 event CurveSell(address indexed seller,address indexed recipient,uint256 tokensIn,uint256 quoteOut,uint256 fee,uint256 tax);
 event CurveBuyRefunded(address indexed buyer,uint256 refund);
 constructor(address t){token=TestToken(t);}receive()external payable{}
 function setReady(bool r) external {readyToGraduate=r;}function setCap(uint256 c) external{cap=c;}function setAttack(bool a) external{attack=a;}
 function buy(uint256 amount,uint256 minimum,address recipient) external payable returns(uint256 output){lastMinimum=minimum;require(msg.value==amount&&!readyToGraduate);uint256 spent=amount>cap?cap:amount;output=spent*1000;require(spent*minimum<=amount*output);if(attack){(bool ok,)=msg.sender.call(abi.encodeWithSignature('withdraw(address,uint256)',address(0),1));require(!ok,'reentrant withdrawal succeeded');}token.mint(recipient,output);if(amount>spent){(bool ok,)=msg.sender.call{value:amount-spent}("");require(ok);emit CurveBuyRefunded(msg.sender,amount-spent);}emit CurveBuy(msg.sender,recipient,spent,output,0,0);}
 function sell(uint256 amount,uint256 minimum,address recipient) external returns(uint256 output){require(!readyToGraduate);output=amount/1000;require(output>=minimum);token.transferFrom(msg.sender,address(this),amount);(bool ok,)=recipient.call{value:output}("");require(ok);emit CurveSell(msg.sender,recipient,amount,output,0,0);}
}
contract TestV4 is IV4 {function trade(address,bool,uint256,uint256) external payable returns(uint256){revert('test-only unavailable');}}
contract TestHook {}
contract TestPoolManager is IPoolManager {
 address public caller;address public token;bool public buying;uint256 public input;uint256 public output;
 receive() external payable{}
 function unlock(bytes calldata data) external returns(bytes memory){caller=msg.sender;(bool ok,bytes memory result)=msg.sender.call(abi.encodeWithSignature('unlockCallback(bytes)',data));if(!ok)assembly{revert(add(result,32),mload(result))}caller=address(0);return abi.decode(result,(bytes));}
 function swap(PoolKey memory key,SwapParams memory p,bytes calldata) external returns(int256 delta){require(msg.sender==caller);token=key.currency1;buying=p.zeroForOne;input=uint256(-p.amountSpecified);output=buying?input*1000:input/1000;int128 d0=buying?-int128(int256(input)):int128(int256(output));int128 d1=buying?int128(int256(output)):-int128(int256(input));delta=(int256(d0)<<128)|int256(uint256(uint128(d1)));}
 function sync(address) external{}function settle() external payable returns(uint256){return msg.value;}
 function take(address currency,address to,uint256 amount) external{require(msg.sender==caller);if(currency==address(0)){(bool ok,)=to.call{value:amount}("");require(ok);}else TestToken(currency).mint(to,amount);}
}
