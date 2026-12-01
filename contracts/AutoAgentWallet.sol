// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import './AgentWallet.sol';

interface IAutoCurve is ICurve {
 function getReserves() external view returns(uint256,uint256);
 function sellableTokens() external view returns(uint256);
 function feeBps() external view returns(uint256);
 function creatorTaxBps() external view returns(uint256);
 function currentSnipeTaxBps(address) external view returns(uint256);
 function realQuoteReserve() external view returns(uint256);
}
interface IAutoQuoter { function quote(address,bool,uint256) external returns(uint256,uint256); }

/// @notice Owner-authorized discovery within the pinned native-ETH PONS venue.
/// No generic execute, operator withdrawal, arbitrary routing or per-token approval.
contract AutoAgentWallet {
 struct Policy {address operator;bytes32 configHash;uint256 expiry;uint256 perTrade;uint256 dailyLimit;uint256 totalLimit;uint256 reserveFloor;uint256 maxDailyTrades;uint256 maxSlippageBps;uint256 maxPositions;}
 address public immutable owner; IFactory public immutable factory; IV4 public immutable v4; IAutoQuoter public immutable quoter;
 uint256 public immutable chain; bytes32 public immutable agentId;
 bytes32 public immutable factoryCodeHash;bytes32 public immutable v4CodeHash;bytes32 public immutable quoterCodeHash;
 address public operator;bytes32 public configHash;uint256 public expiry;bool public paused=true;uint256 private entered;
 uint256 public perTrade;uint256 public dailyLimit;uint256 public totalLimit;uint256 public reserveFloor;uint256 public maxDailyTrades;
 uint256 public maxSlippageBps;uint256 public maxPositions;uint256 public spent;uint256 public dailySpent;uint256 public day;uint256 public tradesToday;uint256 public nonce;
 address[] private held;
 event PolicyChanged(bytes32 indexed configHash,address operator,uint256 expiry);
 event Trade(address indexed token,bool buy,uint256 input,uint256 output,uint256 indexed tradeNonce);
 event Paused(bool paused);event Withdrawal(address indexed asset,uint256 amount);
 error Denied();error Limit();error Venue();error Failed();
 modifier onlyOwner(){if(msg.sender!=owner)revert Denied();_;}
 modifier nonReentrant(){if(entered!=0)revert Denied();entered=1;_;entered=0;}
 constructor(address owner_,address factory_,address v4_,address quoter_,uint256 chain_,bytes32 agentId_,Policy memory p){
  if(owner_==address(0)||factory_.code.length==0||v4_.code.length==0||quoter_.code.length==0||block.chainid!=chain_)revert Denied();
  owner=owner_;factory=IFactory(factory_);v4=IV4(v4_);quoter=IAutoQuoter(quoter_);chain=chain_;agentId=agentId_;
  factoryCodeHash=factory_.codehash;v4CodeHash=v4_.codehash;quoterCodeHash=quoter_.codehash;
  _policy(p);paused=false;
 }
 receive() external payable {}
 function walletVersion() external pure returns(uint256){return 2;}
 function autoDiscoveryEnabled() external view returns(bool){return operator!=address(0)&&expiry>block.timestamp;}
 function openPositions() external view returns(uint256){return held.length;}
 function setAutoPolicy(Policy calldata p) external onlyOwner {if(!paused)revert Denied();_policy(p);}
 function _policy(Policy memory p) private {
  if(p.operator==address(0)||p.expiry<=block.timestamp||p.expiry>block.timestamp+30 days||p.perTrade==0||p.perTrade>p.dailyLimit||p.dailyLimit>p.totalLimit||p.maxDailyTrades==0||p.maxSlippageBps==0||p.maxSlippageBps>1000||p.maxPositions==0||p.maxPositions>20)revert Limit();
  operator=p.operator;configHash=p.configHash;expiry=p.expiry;perTrade=p.perTrade;dailyLimit=p.dailyLimit;totalLimit=p.totalLimit;reserveFloor=p.reserveFloor;maxDailyTrades=p.maxDailyTrades;maxSlippageBps=p.maxSlippageBps;maxPositions=p.maxPositions;
  emit PolicyChanged(configHash,operator,expiry);
 }
 function setPaused(bool value) external onlyOwner {if(!value&&(operator==address(0)||expiry<=block.timestamp))revert Denied();paused=value;emit Paused(value);}
 function revoke() external onlyOwner {paused=true;operator=address(0);emit Paused(true);}
 function withdraw(address asset,uint256 amount) external onlyOwner nonReentrant {
  if(!paused)revert Denied();if(asset==address(0)){(bool ok,)=owner.call{value:amount}("");if(!ok)revert Failed();}else{if(!IERC20(asset).transfer(owner,amount))revert Failed();_prune();}emit Withdrawal(asset,amount);
 }
 function _prune() private {uint256 i;while(i<held.length){if(IERC20(held[i]).balanceOf(address(this))==0){held[i]=held[held.length-1];held.pop();}else{i++;}}}
 function _quote(IFactory.Launch memory l,address token,bool buy,uint256 amount) private returns(uint256 output,uint256 input){
  if(l.phase==2){(input,output)=quoter.quote(token,buy,amount);if(input==0||input>amount||output==0)revert Venue();return(output,input);}
  if(l.phase!=0)revert Venue();IAutoCurve c=IAutoCurve(l.curve);if(c.readyToGraduate())revert Venue();
  (uint256 q,uint256 t)=c.getReserves();uint256 fee=c.feeBps();uint256 tax=c.creatorTaxBps();if(q==0||t==0||fee+tax>9900)revert Venue();input=amount;
  if(buy){
   uint256 snipe=c.currentSnipeTaxBps(address(this));if(snipe>9900-fee-tax)snipe=9900-fee-tax;
   uint256 net=amount-amount*fee/10000-amount*tax/10000-amount*snipe/10000;
   output=net*t/(q+net);uint256 sellable=c.sellableTokens();if(sellable==0)revert Venue();
   if(output>sellable){output=sellable;uint256 needed=output*q/(t-output)+1;uint256 divisor=10000-fee-tax-snipe;input=(needed*10000+divisor-1)/divisor;if(input>amount)input=amount;}
  }else{uint256 gross=amount*q/(t+amount);if(gross>c.realQuoteReserve())revert Venue();output=gross-gross*fee/10000-gross*tax/10000;}
  if(output==0||input==0)revert Venue();
 }
 function trade(address token,bool buy,uint256 amount,uint256 minimum,uint256 deadline,uint256 expectedNonce,bytes32 expectedConfig) external nonReentrant returns(uint256 output){
  if(msg.sender!=operator||paused||block.chainid!=chain||block.timestamp>expiry||block.timestamp>deadline||deadline>block.timestamp+300||expectedNonce!=nonce||expectedConfig!=configHash||amount==0||minimum==0)revert Denied();
  if(address(factory).codehash!=factoryCodeHash||address(v4).codehash!=v4CodeHash||address(quoter).codehash!=quoterCodeHash)revert Venue();
  IFactory.Launch memory l=factory.getLaunchedToken(token);if(!l.exists||l.token!=token||l.pairToken!=address(0))revert Venue();
  _prune();bool tracked;for(uint256 i;i<held.length;i++)if(held[i]==token)tracked=true;
  uint256 currentDay=block.timestamp/1 days;if(day!=currentDay){day=currentDay;dailySpent=0;tradesToday=0;}
  if(tradesToday>=maxDailyTrades)revert Limit();
  if(buy){if((!tracked&&held.length>=maxPositions)||amount>perTrade||dailySpent+amount>dailyLimit||spent+amount>totalLimit||address(this).balance<amount+reserveFloor)revert Limit();}
  (uint256 quoted,uint256 quotedInput)=_quote(l,token,buy,amount);
  uint256 floor=l.phase==0&&buy?quoted*amount*(10000-maxSlippageBps)/(quotedInput*10000):quoted*(10000-maxSlippageBps)/10000;
  if(floor==0)revert Limit();if(minimum<floor)minimum=floor;
  if(buy){spent+=amount;dailySpent+=amount;}nonce++;tradesToday++;
  if(l.phase==0){if(buy)output=ICurve(l.curve).buy{value:amount}(amount,minimum,address(this));else{_approve(token,l.curve,amount);output=ICurve(l.curve).sell(amount,minimum,address(this));_approve(token,l.curve,0);}}
  else{if(!buy)_approve(token,address(v4),amount);output=v4.trade{value:buy?amount:0}(token,buy,amount,minimum);if(!buy)_approve(token,address(v4),0);}
  if(buy&&!tracked&&IERC20(token).balanceOf(address(this))>0)held.push(token);if(!buy)_prune();
  emit Trade(token,buy,amount,output,expectedNonce);
 }
 function _approve(address token,address spender,uint256 amount) private {if(!IERC20(token).approve(spender,amount))revert Failed();}
}
