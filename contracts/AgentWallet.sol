// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {function balanceOf(address) external view returns(uint256);function transfer(address,uint256) external returns(bool);function approve(address,uint256) external returns(bool);function transferFrom(address,address,uint256) external returns(bool);}
interface IFactory {
 struct Launch {address token;address curve;address deployer;address creatorFeeRecipient;address pairToken;uint256 graduationThreshold;uint24 poolFee;int24 tickSpacing;uint16 creatorTaxBps;bool buybackEnabled;uint8 phase;uint256 sweptQuote;uint256 sweptTokens;uint256 sweptAt;bool exists;}
 function getLaunchedToken(address) external view returns(Launch memory);
}
interface ICurve {function buy(uint256,uint256,address) external payable returns(uint256);function sell(uint256,uint256,address) external returns(uint256);function readyToGraduate() external view returns(bool);}
interface IV4 {function trade(address token,bool buy,uint256 amount,uint256 minimum) external payable returns(uint256);}

/// @notice Unreviewed owner-controlled wallet. No generic execute or operator withdrawal.
contract AgentWallet {
 address public immutable owner; IFactory public immutable factory; IV4 public immutable v4;
 uint256 public immutable chain; bytes32 public immutable factoryCodeHash; bytes32 public immutable v4CodeHash;
 address public operator; bool public paused=true; uint256 private entered;
 bytes32 public configHash; uint256 public expiry; uint256 public perTrade; uint256 public dailyLimit; uint256 public totalLimit; uint256 public reserveFloor; uint256 public maxDailyTrades;
 uint256 public spent; uint256 public dailySpent; uint256 public day; uint256 public tradesToday; uint256 public nonce;
 struct MarketPolicy {bool allowed;uint256 minBuyTokensPerEth;uint256 minSellWeiPerToken;uint256 maxTokens;}
 mapping(address=>MarketPolicy) public markets;
 event PolicyChanged(bytes32 indexed configHash,address operator,uint256 expiry);
 event Trade(address indexed token,bool buy,uint256 input,uint256 output,uint256 indexed tradeNonce);
 event Paused(bool paused); event Withdrawal(address indexed asset,uint256 amount);
 error Denied();error Limit();error Venue();error Failed();
 modifier onlyOwner(){if(msg.sender!=owner)revert Denied();_;}
 modifier nonReentrant(){if(entered!=0)revert Denied();entered=1;_;entered=0;}
 constructor(address owner_,address factory_,address v4_,uint256 chain_){if(owner_==address(0)||factory_.code.length==0||v4_.code.length==0||block.chainid!=chain_)revert Denied();owner=owner_;factory=IFactory(factory_);v4=IV4(v4_);chain=chain_;factoryCodeHash=factory_.codehash;v4CodeHash=v4_.codehash;}
 receive() external payable {}
 function setPolicy(address op,bytes32 hash,uint256 expires,uint256 tradeLimit,uint256 daily,uint256 total,uint256 reserve,uint256 rate) external onlyOwner {
   if(!paused||op==address(0)||expires<=block.timestamp||tradeLimit==0||tradeLimit>daily||daily>total||rate==0)revert Limit();
   operator=op;configHash=hash;expiry=expires;perTrade=tradeLimit;dailyLimit=daily;totalLimit=total;reserveFloor=reserve;maxDailyTrades=rate;emit PolicyChanged(hash,op,expires);
 }
 function allowMarket(address token,MarketPolicy calldata policy) external onlyOwner {
   if(!paused)revert Denied();IFactory.Launch memory launch=factory.getLaunchedToken(token);
   if(!launch.exists||launch.token!=token||launch.pairToken!=address(0))revert Venue();
   if(policy.allowed&&(policy.minBuyTokensPerEth==0||policy.minSellWeiPerToken==0||policy.maxTokens==0))revert Limit();markets[token]=policy;
 }
 function setPaused(bool value) external onlyOwner {if(!value&&(operator==address(0)||expiry<=block.timestamp))revert Denied();paused=value;emit Paused(value);}
 function revoke() external onlyOwner {paused=true;operator=address(0);emit Paused(true);}
 function withdraw(address asset,uint256 amount) external onlyOwner nonReentrant {
   if(!paused)revert Denied();if(asset==address(0)){(bool ok,)=owner.call{value:amount}("");if(!ok)revert Failed();}else if(!IERC20(asset).transfer(owner,amount))revert Failed();emit Withdrawal(asset,amount);
 }
 function trade(address token,bool buy,uint256 amount,uint256 minimum,uint256 deadline,uint256 expectedNonce,bytes32 expectedConfig) external nonReentrant returns(uint256 output){
   if(msg.sender!=operator||paused||block.chainid!=chain||block.timestamp>expiry||block.timestamp>deadline||deadline>block.timestamp+300||expectedNonce!=nonce||expectedConfig!=configHash)revert Denied();
   if(address(factory).codehash!=factoryCodeHash||address(v4).codehash!=v4CodeHash)revert Venue();
   MarketPolicy memory p=markets[token];if(!p.allowed||amount==0||minimum==0)revert Denied();
   uint256 currentDay=block.timestamp/1 days;if(day!=currentDay){day=currentDay;dailySpent=0;tradesToday=0;}
   if(tradesToday>=maxDailyTrades)revert Limit();
   if(buy){if(amount>perTrade||dailySpent+amount>dailyLimit||spent+amount>totalLimit||address(this).balance<amount+reserveFloor||minimum*1e18<amount*p.minBuyTokensPerEth)revert Limit();spent+=amount;dailySpent+=amount;}
   else if(minimum*1e18<amount*p.minSellWeiPerToken)revert Limit();
   IFactory.Launch memory l=factory.getLaunchedToken(token);if(!l.exists||l.token!=token||l.pairToken!=address(0))revert Venue();
   nonce++;tradesToday++;
   if(l.phase==0){
     if(ICurve(l.curve).readyToGraduate())revert Venue();
     if(buy)output=ICurve(l.curve).buy{value:amount}(amount,minimum,address(this));
     else{_approve(token,l.curve,amount);output=ICurve(l.curve).sell(amount,minimum,address(this));_approve(token,l.curve,0);}
   }else if(l.phase==2){
     if(!buy)_approve(token,address(v4),amount);
     output=v4.trade{value:buy?amount:0}(token,buy,amount,minimum);
     if(!buy)_approve(token,address(v4),0);
   }else revert Venue();
   if(buy&&IERC20(token).balanceOf(address(this))>p.maxTokens)revert Limit();
   emit Trade(token,buy,amount,output,expectedNonce);
 }
 function _approve(address token,address spender,uint256 amount) private {if(!IERC20(token).approve(spender,amount))revert Failed();}
}

contract AgentWalletFactory {
 event WalletCreated(address indexed owner,address indexed wallet,bytes32 indexed salt);
 address public immutable ponsFactory;address public immutable v4;uint256 public immutable chain;
 constructor(address factory_,address v4_,uint256 chain_){ponsFactory=factory_;v4=v4_;chain=chain_;}
 function create(bytes32 salt) external returns(address wallet){wallet=address(new AgentWallet{salt:keccak256(abi.encode(msg.sender,salt))}(msg.sender,ponsFactory,v4,chain));emit WalletCreated(msg.sender,wallet,salt);}
}
