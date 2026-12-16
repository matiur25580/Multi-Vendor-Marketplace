const r=require('express').Router();
const mongoose=require('mongoose');
const { normalizeOrderItems, calculatePayoutAmount, getReturnQueryForRole, canAccessSellerResource }=require('../utils/marketplacePolicy');
const { buildRefundSettlement }=require('../utils/refundPolicy');
const Product=require('../models/Product'), Order=require('../models/Order'),
      User=require('../models/User'), Payout=require('../models/Payout'),
      Review=require('../models/Review'), Coupon=require('../models/Coupon'), Notification=require('../models/Notification'), Deal=require('../models/Deal'), Announcement=require('../models/Announcement'), Wallet=require('../models/Wallet'), Return=require('../models/Return'), KYC=require('../models/KYC'), Config=require('../models/Config'), Referral=require('../models/Referral'), Wishlist=require('../models/Wishlist');
const {protect,allow}=require('../middleware/auth');
const { createMarketplaceOrder }=require('../utils/createMarketplaceOrder');
const { cancelMarketplaceOrder }=require('../utils/cancelMarketplaceOrder');
const notify=async(userId,title,body)=>{ if(!userId) return; try{ await Notification.create({userId,title,body}); }catch(e){} };
const sendMail=require('../utils/email');
const mail=async(uid,subject,html)=>{ try{ const u=await User.findById(uid).select('email fullName'); if(u&&u.email) await sendMail(u.email,subject,html.replace('{{name}}',u.fullName||'there')); }catch(e){} };
// products
r.get('/products',async(req,res)=>res.json(await Product.find().sort({createdAt:-1}).limit(100)));
r.get('/products/mine',protect,allow('seller','admin'),async(req,res)=>{ const q=req.user.role==='admin'?{}:{sellerId:req.user.id}; res.json(await Product.find(q).sort({createdAt:-1})); });
r.post('/products',protect,allow('seller','admin'),async(req,res)=>{ const p=await Product.create({...req.body,sellerId:req.user.id}); res.json({msg:'Product added successfully!',p}); });
r.put('/products/:id',protect,allow('seller','admin'),async(req,res)=>{ const p=await Product.findById(req.params.id); if(!p) return res.status(404).json({msg:'Not found'});
  if(!canAccessSellerResource(req.user.role,req.user.id,p.sellerId)) return res.status(403).json({msg:'Not your product'});
  const updates={...req.body};
  delete updates.sellerId;
  delete updates._id;
  delete updates.__v;
  Object.assign(p,updates); await p.save(); res.json({msg:'Product updated successfully!',p}); });
r.delete('/products/:id',protect,allow('seller','admin'),async(req,res)=>{ const p=await Product.findById(req.params.id); if(!p) return res.status(404).json({msg:'Not found'});
  if(!canAccessSellerResource(req.user.role,req.user.id,p.sellerId)) return res.status(403).json({msg:'Not your product'});
  await p.deleteOne(); res.json({msg:'Product deleted successfully!'}); });
// orders
r.post('/orders',protect,allow('buyer'),async(req,res)=>{
  try{
    const result=await createMarketplaceOrder({
      buyerId:req.user.id,
      requestedItems:req.body.items,
      couponCode:req.body.couponCode,
      mongoose,
      Product,
      Coupon,
      Order
    });
    return res.status(201).json({
      msg:'Order placed successfully!'+(result.appliedCode?' Coupon '+result.appliedCode+' applied!':''),
      o:result.order
    });
  }catch(error){
    const status=Number.isInteger(error.status)?error.status:(error.name==='ValidationError'?400:500);
    return res.status(status).json({
      msg:status>=500?'Unable to place your order right now.':error.message
    });
  }
});
r.get('/orders',protect,async(req,res)=>{ const q=req.user.role==='buyer'?{buyerId:req.user.id}:req.user.role==='seller'?{sellerId:req.user.id}:['admin','logistics','finance'].includes(req.user.role)?{}:null; if(!q) return res.status(403).json({msg:'Access denied'}); res.json(await Order.find(q).sort({createdAt:-1}).limit(100)); });
r.patch('/orders/:id',protect,allow('logistics','admin','seller'),async(req,res)=>{ 
  const o=await Order.findById(req.params.id);
  if(!o) return res.status(404).json({msg:'Order not found'});
  if(req.user.role==='seller'&&String(o.sellerId)!==req.user.id) return res.status(403).json({msg:'Not your order'});
  if(req.user.role==='logistics'&&String(o.logisticsId||'')!==req.user.id) {
    return res.status(403).json({msg:'This shipment is not assigned to your logistics account.'});
  }
  const { isOrderStatusAllowed }=require('../utils/orderStatusPolicy');
  if(!isOrderStatusAllowed(req.user.role,req.body.status)) {
    return res.status(403).json({msg:'Your role cannot set this order status.'});
  }
  const u={status:req.body.status};
  if(typeof req.body.deliveryNote==='string') u.deliveryNote=req.body.deliveryNote.slice(0,500);
  const filter={_id:o._id,status:o.status};
  if(req.user.role==='seller') filter.sellerId=req.user.id;
  if(req.user.role==='logistics') filter.logisticsId=req.user.id;
  const updated=await Order.findOneAndUpdate(filter,{$set:u},{new:true,runValidators:true});
  if(!updated) return res.status(409).json({msg:'Order status or assignment changed concurrently. Refresh and try again.'});
  res.json({msg:'Order status updated to '+updated.status,o:updated}); });
r.post('/orders/:id/claim',protect,allow('logistics'),async(req,res)=>{
  const claimed=await Order.findOneAndUpdate(
    {_id:req.params.id,status:{$in:['placed','shipped']},$or:[{logisticsId:null},{logisticsId:{$exists:false}}]},
    {$set:{logisticsId:req.user.id}},
    {new:true,runValidators:true}
  );
  if(claimed) return res.json({msg:'Shipment assigned to your logistics account.',o:claimed});
  const existing=await Order.findById(req.params.id);
  if(!existing) return res.status(404).json({msg:'Order not found'});
  return res.status(409).json({msg:'Shipment is already assigned or is no longer available.'});
});
r.patch('/orders/:id/logistics-assignment',protect,allow('admin'),async(req,res)=>{
  if(!Object.prototype.hasOwnProperty.call(req.body,'logisticsId')) {
    return res.status(400).json({msg:'Provide logisticsId or null to unassign the shipment.'});
  }
  const logisticsId=req.body.logisticsId;
  if(logisticsId!==null) {
    if(!mongoose.isValidObjectId(logisticsId)) return res.status(400).json({msg:'A valid logisticsId or null is required.'});
    const logisticsUser=await User.findOne({_id:logisticsId,role:'logistics',isBlocked:false,isVerified:true}).select('_id');
    if(!logisticsUser) return res.status(404).json({msg:'Active, verified logistics account not found.'});
  }
  const update=logisticsId===null?{$unset:{logisticsId:1}}:{$set:{logisticsId}};
  const updated=await Order.findOneAndUpdate(
    {_id:req.params.id,status:{$in:['placed','shipped']}},
    update,
    {new:true,runValidators:true}
  );
  if(updated) return res.json({msg:logisticsId===null?'Shipment unassigned.':'Shipment assigned successfully.',o:updated});
  const existing=await Order.findById(req.params.id);
  if(!existing) return res.status(404).json({msg:'Order not found'});
  return res.status(409).json({msg:'Only placed or shipped orders can be assigned.'});
});
r.patch('/orders/:id/cancel',protect,async(req,res)=>{
  try{
    const order=await cancelMarketplaceOrder({orderId:req.params.id,buyerId:req.user.id,mongoose,Order,Product});
    return res.json({msg:'Order cancelled. Inventory restored and refund queued for processing.',o:order});
  }catch(error){
    const status=Number.isInteger(error.status)?error.status:(error.name==='ValidationError'?400:500);
    return res.status(status).json({msg:status>=500?'Unable to cancel your order right now.':error.message});
  }
});
// logistics
r.get('/logistics/shipments',protect,allow('logistics','admin'),async(req,res)=>{
  const query={status:{$in:['placed','shipped']}};
  if(req.user.role==='logistics') query.$or=[{logisticsId:req.user.id},{logisticsId:null},{logisticsId:{$exists:false}}];
  res.json(await Order.find(query).populate('buyerId','fullName').sort({createdAt:-1}).limit(100));
});
// finance
r.get('/finance',protect,allow('finance','admin'),async(req,res)=>{ const os=await Order.find({status:{$ne:'cancelled'}}); res.json({gmv:os.reduce((s,o)=>s+o.total,0),commission:os.reduce((s,o)=>s+(o.commission||0),0),orders:os.length,fraud:os.filter(o=>o.fraudFlag).length,discount:os.reduce((s,o)=>s+(o.discount||0),0)}); });
r.get('/finance/payouts',protect,allow('finance','admin'),async(req,res)=>{ const orders=await Order.find({status:'delivered'}).populate('sellerId','fullName email'); const map={};
  orders.forEach(o=>{ const sid=String(o.sellerId?._id||o.sellerId); if(!map[sid]) map[sid]={sellerId:sid,name:o.sellerId?.fullName||'Unknown',email:o.sellerId?.email||'',gross:0,commission:0,orders:0};
    map[sid].gross+=o.total; map[sid].commission+=o.commission||0; map[sid].orders++; });
  const paid=await Payout.find({status:'paid'}); const pendingPayouts=await Payout.find({status:'pending'}); const pm={}; paid.forEach(p=>pm[String(p.sellerId)]=(pm[String(p.sellerId)]||0)+p.amount); const pendingMap={}; pendingPayouts.forEach(p=>pendingMap[String(p.sellerId)]=(pendingMap[String(p.sellerId)]||0)+p.amount);
  res.json(Object.values(map).map(m=>({...m,net:+(m.gross-m.commission).toFixed(2),paid:pm[m.sellerId]||0,pendingPayout:pendingMap[m.sellerId]||0,pending:+((m.gross-m.commission)-(pm[m.sellerId]||0)-(pendingMap[m.sellerId]||0)).toFixed(2)}))); });
r.post('/finance/payouts/pay',protect,allow('finance','admin'),async(req,res)=>{
  const sellerId=String(req.body.sellerId||'');
  if(!mongoose.isValidObjectId(sellerId)) return res.status(400).json({msg:'A valid sellerId is required.'});
  const seller=await User.findOne({_id:sellerId,role:'seller'}).select('_id');
  if(!seller) return res.status(404).json({msg:'Seller not found.'});
  const now=new Date(), period=now.toISOString().slice(0,7);
  const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
  const end=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,1));
  const periodKey=sellerId+':'+period;
  const existing=await Payout.findOne({periodKey});
  if(existing) return res.status(409).json({msg:'A payout has already been recorded for this seller and period.'});
  const orders=await Order.find({sellerId,status:'delivered',createdAt:{$gte:start,$lt:end}}).select('total commission');
  const amount=calculatePayoutAmount(orders);
  if(amount<=0) return res.status(400).json({msg:'No payable delivered-order balance exists for this period.'});
  try{
    const p=await Payout.create({sellerId,amount,period,periodKey,status:'pending'});
    return res.status(201).json({msg:'Payout queued for manual settlement. It has not been marked as paid.',p});
  }catch(error){
    if(error&&error.code===11000) return res.status(409).json({msg:'A payout has already been recorded for this seller and period.'});
    throw error;
  }
});
r.get('/finance/refunds',protect,allow('finance','admin'),async(req,res)=>res.json(await Order.find({status:'cancelled'}).populate('buyerId','fullName email').sort({createdAt:-1}).limit(100)));
r.patch('/finance/refunds/:id',protect,allow('finance','admin'),async(req,res)=>{
  let settlement;
  try { settlement=buildRefundSettlement(req.body.settlementReference,req.user.id); }
  catch(error) { return res.status(400).json({msg:error.message}); }
  const o=await Order.findOneAndUpdate(
    { _id:req.params.id, status:'cancelled', refundStatus:'pending' },
    { $set:{ refundStatus:'done', ...settlement } },
    { new:true, runValidators:true }
  );
  if(!o){
    if(!await Order.exists({_id:req.params.id})) return res.status(404).json({msg:'Refund order not found'});
    return res.status(409).json({msg:'Refund is not pending or has already been settled.'});
  }
  res.json({msg:'Manual refund settlement recorded.',refund:{orderId:o._id,refundStatus:o.refundStatus,settlementReference:o.refundSettlementReference,settledAt:o.refundSettledAt}});
});
// reviews
r.get('/ratings',async(req,res)=>{ const rs=await Review.aggregate([{$group:{_id:'$productId',avg:{$avg:'$rating'},count:{$sum:1}}}]); const m={}; rs.forEach(x=>m[x._id]={avg:+x.avg.toFixed(1),count:x.count}); res.json(m); });
r.get('/reviews/:productId',async(req,res)=>res.json(await Review.find({productId:req.params.productId}).sort({createdAt:-1}).limit(50)));
r.post('/reviews',protect,allow('buyer'),async(req,res)=>{ const {productId,rating,comment}=req.body; const prod=await Product.findById(productId); if(!prod) return res.status(404).json({msg:'Product not found'});
  const bought=await Order.findOne({buyerId:req.user.id,status:'delivered','items.name':prod.name});
  if(!bought) return res.status(400).json({msg:'You can review only after delivery'});
  const me=await User.findById(req.user.id);
  const rv=await Review.create({productId,productName:prod.name,buyerId:req.user.id,buyerName:me.fullName,rating,comment});
  res.json({msg:'Review submitted! Thank you.',rv}); });
r.get('/reviews/mine/seller',protect,allow('seller','admin'),async(req,res)=>{ const ps=await Product.find(req.user.role==='admin'?{}:{sellerId:req.user.id}).select('_id'); const ids=ps.map(p=>p._id);
  res.json(await Review.find({productId:{$in:ids}}).sort({createdAt:-1}).limit(100)); });
r.get('/reviews/all/list',protect,allow('admin'),async(req,res)=>res.json(await Review.find().sort({createdAt:-1}).limit(100)));
r.delete('/reviews/:id',protect,async(req,res)=>{ const rv=await Review.findById(req.params.id); if(!rv) return res.status(404).json({msg:'Not found'});
  if(req.user.role!=='admin'){ const prod=await Product.findById(rv.productId); if(!prod||String(prod.sellerId)!==req.user.id) return res.status(403).json({msg:'Not allowed'}); }
  await rv.deleteOne(); res.json({msg:'Review deleted'}); });
// coupons
r.post('/coupons',protect,allow('seller','admin'),async(req,res)=>{ const {code,percent,minOrder}=req.body;
  const c=await Coupon.create({code:String(code).toUpperCase(),percent:+percent,minOrder:+minOrder||0,sellerId:req.user.role==='admin'?null:req.user.id});
  res.json({msg:'Coupon created!',c}); });
r.get('/coupons/mine',protect,allow('seller','admin'),async(req,res)=>{ const q=req.user.role==='admin'?{}:{sellerId:req.user.id}; res.json(await Coupon.find(q).sort({createdAt:-1})); });
r.get('/coupons/active',async(req,res)=>res.json(await Coupon.find({active:true}).select('code percent minOrder sellerId')));
r.get('/coupons/all/list',protect,allow('admin'),async(req,res)=>res.json(await Coupon.find().sort({createdAt:-1})));
r.patch('/coupons/:id/toggle',protect,allow('seller','admin'),async(req,res)=>{ const c=await Coupon.findById(req.params.id); if(!c) return res.status(404).json({msg:'Not found'});
  if(!canAccessSellerResource(req.user.role,req.user.id,c.sellerId)) return res.status(403).json({msg:'Not allowed'});
  c.active=!c.active; await c.save(); res.json({msg:'Coupon '+(c.active?'activated':'deactivated')}); });
r.delete('/coupons/:id',protect,allow('seller','admin'),async(req,res)=>{ const c=await Coupon.findById(req.params.id); if(!c) return res.status(404).json({msg:'Not found'});
  if(!canAccessSellerResource(req.user.role,req.user.id,c.sellerId)) return res.status(403).json({msg:'Not allowed'});
  await c.deleteOne(); res.json({msg:'Coupon deleted'}); });
// admin
r.get('/admin/stats',protect,allow('admin'),async(req,res)=>{ const [users,products,orders,reviews,coupons]=await Promise.all([User.find().select('-password'),Product.find(),Order.find(),Review.find(),Coupon.find()]);
  const byRole={}; users.forEach(u=>byRole[u.role]=(byRole[u.role]||0)+1); const byStatus={}; orders.forEach(o=>byStatus[o.status]=(byStatus[o.status]||0)+1);
  res.json({users:users.length,byRole,products:products.length,orders:orders.length,byStatus,reviews:reviews.length,coupons:coupons.length,
    gmv:orders.filter(o=>o.status!=='cancelled').reduce((s,o)=>s+o.total,0), commission:orders.reduce((s,o)=>s+(o.commission||0),0), fraud:orders.filter(o=>o.fraudFlag).length}); });
r.get('/admin/users',protect,allow('admin'),async(req,res)=>res.json(await User.find().select('-password').sort({createdAt:-1}).limit(100)));
r.patch('/admin/users/:id',protect,allow('admin'),async(req,res)=>{ const u=await User.findById(req.params.id); if(!u) return res.status(404).json({msg:'Not found'});
  u.isBlocked=!u.isBlocked; await u.save(); res.json({msg:u.isBlocked?'User blocked':'User unblocked'}); });
// seed
r.get('/seed',protect,allow('admin'),async(req,res)=>{ if(await Product.countDocuments()>0) return res.json({msg:'already seeded'});
  const demo=[['Wireless Headphone',2500,'Electronics'],['Cotton Panjabi',1800,'Fashion'],['Smart Watch',4200,'Electronics'],['Leather Wallet',950,'Fashion'],['Rice Cooker',3100,'Home'],['Running Shoes',2800,'Fashion']];
  await Product.insertMany(demo.map(d=>({name:d[0],price:d[1],category:d[2],stock:50}))); res.json({msg:'Seeded 6 products!'}); });
// ===== auto-repair routes =====
r.get('/notifications',protect,async(req,res)=>{ try{ res.json(await Notification.find({userId:req.user.id}).sort({createdAt:-1}).limit(30)); }catch(e){ res.status(500).json({msg:'Server error'}); } });
r.patch('/notifications/read-all',protect,async(req,res)=>{ await Notification.updateMany({userId:req.user.id},{read:true}); res.json({msg:'ok'}); });
r.post('/deals',protect,allow('seller','admin'),async(req,res)=>{ const p=await Product.findById(req.body.productId); if(!p) return res.status(404).json({msg:'Product not found'});
  if(!canAccessSellerResource(req.user.role,req.user.id,p.sellerId)) return res.status(403).json({msg:'Not your product'});
  const percent=+req.body.percent||0; const dealPrice=+(p.price*(1-percent/100)).toFixed(2);
  const d=await Deal.create({productId:p._id,productName:p.name,sellerId:p.sellerId||req.user.id,percent,dealPrice,endsAt:req.body.endsAt});
  try{ const _w=await Wishlist.find({productId:p._id}).select('userId');
    for(const _x of _w){ if(String(_x.userId)!==String(req.user.id)) notify(_x.userId,'\u26a1 Price drop!','"'+p.name+' in your wishlist is now '+percent+'% OFF!'); } }catch(_e){}
  res.json({msg:'Flash deal created!',d}); });
r.get('/deals/active',async(req,res)=>{ res.json(await Deal.find({active:true,endsAt:{$gt:new Date()}}).sort({endsAt:1}).limit(20)); });
r.get('/deals/mine',protect,allow('seller','admin'),async(req,res)=>{ const q=req.user.role==='admin'?{}:{sellerId:req.user.id}; res.json(await Deal.find(q).sort({createdAt:-1})); });
r.delete('/deals/:id',protect,allow('seller','admin'),async(req,res)=>{ const d=await Deal.findById(req.params.id); if(!d) return res.status(404).json({msg:'Not found'});
  if(!canAccessSellerResource(req.user.role,req.user.id,d.sellerId)) return res.status(403).json({msg:'Not allowed'});
  await d.deleteOne(); res.json({msg:'Deal deleted'}); });
r.get('/announcements/active',async(req,res)=>{ res.json(await Announcement.find({active:true}).sort({createdAt:-1}).limit(3)); });
r.get('/announcements/all',protect,allow('admin'),async(req,res)=>{ res.json(await Announcement.find().sort({createdAt:-1})); });
r.post('/announcements',protect,allow('admin'),async(req,res)=>{ const a=await Announcement.create(req.body); res.json({msg:'Announcement published!',a}); });
r.delete('/announcements/:id',protect,allow('admin'),async(req,res)=>{ await Announcement.findByIdAndDelete(req.params.id); res.json({msg:'Deleted'}); });
r.get('/recommendations',protect,async(req,res)=>{ const myOrders=await Order.find({buyerId:req.user.id,status:{$ne:'cancelled'}});
  const boughtNames=new Set(); myOrders.forEach(o=>o.items.forEach(i=>boughtNames.add(i.name)));
  const prods=await Product.find().limit(100); const nameCat={}; prods.forEach(p=>nameCat[p.name]=p.category);
  const catScore={}; myOrders.forEach(o=>o.items.forEach(i=>{ const c=nameCat[i.name]; if(c) catScore[c]=(catScore[c]||0)+i.qty; }));
  const allOrders=await Order.find({status:{$ne:'cancelled'}}).limit(300); const pop={};
  allOrders.forEach(o=>o.items.forEach(i=>pop[i.name]=(pop[i.name]||0)+i.qty));
  const scored=prods.filter(p=>!boughtNames.has(p.name)).map(p=>({p,score:(catScore[p.category]||0)*2+(pop[p.name]||0)}));
  scored.sort((a,b)=>b.score-a.score); res.json(scored.slice(0,8).map(x=>x.p)); });
r.get('/bought-together/:name',async(req,res)=>{ const name=decodeURIComponent(req.params.name);
  const os=await Order.find({'items.name':name}).limit(100); const freq={};
  os.forEach(o=>o.items.forEach(i=>{ if(i.name!==name) freq[i.name]=(freq[i.name]||0)+1; }));
  const top=Object.entries(freq).sort((a,b)=>b[1]-a[1]).slice(0,4).map(x=>x[0]);
  res.json(await Product.find({name:{$in:top}})); });
r.get('/product-stats',async(req,res)=>{ const os=await Order.find({status:{$ne:'cancelled'}}).limit(500); const m={};
  os.forEach(o=>o.items.forEach(i=>m[i.name]=(m[i.name]||0)+i.qty)); res.json(m); });
r.get('/admin/activity',protect,allow('admin'),async(req,res)=>{ const [us,ps,os,rs]=await Promise.all([
  User.find().sort({createdAt:-1}).limit(5).select('fullName role createdAt'),Product.find().sort({createdAt:-1}).limit(5).select('name createdAt'),
  Order.find().sort({createdAt:-1}).limit(5).select('trackingId total status createdAt'),Review.find().sort({createdAt:-1}).limit(5).select('productName rating createdAt')]);
  const feed=[...us.map(u=>({icon:'\u{1F464}',text:u.fullName+' registered as '+u.role,at:u.createdAt})),
    ...ps.map(p=>({icon:'\u{1F4E6}',text:'Product "'+p.name+'" added',at:p.createdAt})),
    ...os.map(o=>({icon:'\u{1F9FE}',text:'Order '+o.trackingId+' \u2014 \u09f3'+o.total+' ('+o.status+')',at:o.createdAt})),
    ...rs.map(x=>({icon:'\u2B50',text:x.rating+'\u2605 review on "'+x.productName+'"',at:x.createdAt}))];
  feed.sort((a,b)=>new Date(b.at)-new Date(a.at)); res.json(feed.slice(0,20)); });
r.patch('/products/:id/feature',protect,allow('admin'),async(req,res)=>{ const p=await Product.findById(req.params.id);
  if(!p) return res.status(404).json({msg:'Not found'}); p.featured=!p.featured; await p.save();
  res.json({msg:p.featured?'Marked as featured':'Removed from featured'}); });
r.get('/wallet',protect,async(req,res)=>{ let w=await Wallet.findOne({userId:req.user.id}); if(!w) w={balance:0,txns:[]}; res.json(w); });
r.post('/returns',protect,allow('buyer'),async(req,res)=>{
  const orderId=String(req.body.orderId||'');
  const reason=typeof req.body.reason==='string'?req.body.reason.trim():'';
  if(!mongoose.isValidObjectId(orderId)) return res.status(400).json({msg:'A valid orderId is required.'});
  if(reason.length<5||reason.length>500) return res.status(400).json({msg:'Return reason must be between 5 and 500 characters.'});
  const o=await Order.findById(orderId);
  if(!o||String(o.buyerId)!==req.user.id) return res.status(403).json({msg:'Not allowed'});
  if(o.status!=='delivered') return res.status(400).json({msg:'Only delivered orders can be returned'});
  const ex=await Return.findOne({orderId:o._id});
  if(ex) return res.status(409).json({msg:'Return already requested'});
  let rt;
  try{
    rt=await Return.create({orderId:o._id,trackingId:o.trackingId,buyerId:o.buyerId,sellerId:o.sellerId,reason});
  }catch(error){
    if(error&&error.code===11000) return res.status(409).json({msg:'Return already requested'});
    throw error;
  }
  if(o.sellerId) notify(o.sellerId,'↩️ Return requested',o.trackingId+' — '+reason);
  return res.status(201).json({msg:'Return request submitted!',rt});
});
r.get('/returns',protect,async(req,res)=>{
  const q=getReturnQueryForRole(req.user.role,req.user.id);
  if(!q) return res.status(403).json({msg:'Access denied'});
  res.json(await Return.find(q).sort({createdAt:-1}).limit(100));
});
r.patch('/returns/:id',protect,allow('seller','admin'),async(req,res)=>{
  const rt=await Return.findById(req.params.id);
  if(!rt) return res.status(404).json({msg:'Not found'});
  if(!canAccessSellerResource(req.user.role,req.user.id,rt.sellerId)) return res.status(403).json({msg:'Not your return'});
  const { isReturnTransitionAllowed }=require('../utils/returnStatusPolicy');
  if(!isReturnTransitionAllowed(rt.status,req.body.status)) return res.status(409).json({msg:'Invalid return status transition.'});
  const updated=await Return.findOneAndUpdate(
    {_id:rt._id,status:rt.status},
    {$set:{status:req.body.status}},
    {new:true,runValidators:true}
  );
  if(!updated) return res.status(409).json({msg:'Return status changed concurrently. Refresh and try again.'});
  if(updated.status==='approved'){
    await Order.findByIdAndUpdate(updated.orderId,{refundStatus:'pending'});
    notify(updated.buyerId,'↩️ Return approved','Refund for '+updated.trackingId+' will be processed');
  }else{
    notify(updated.buyerId,'↩️ Return update','Return for '+updated.trackingId+': '+updated.status);
  }
  res.json({msg:'Return '+updated.status,rt:updated});
});
r.get('/kyc',protect,allow('seller','admin'),async(req,res)=>{ res.json(await KYC.findOne({userId:req.user.id})||{}); });
r.post('/kyc',protect,allow('seller'),async(req,res)=>{ const k=await KYC.findOneAndUpdate({userId:req.user.id},
  {userId:req.user.id,shopName:req.body.shopName,shopDesc:req.body.shopDesc,kycStatus:'pending'},{upsert:true,new:true});
  res.json({msg:'Shop submitted for verification!',k}); });
r.get('/admin/kyc',protect,allow('admin'),async(req,res)=>{ res.json(await KYC.find().sort({createdAt:-1}).limit(100)); });
r.patch('/admin/kyc/:id',protect,allow('admin'),async(req,res)=>{ if(!['verified','rejected'].includes(req.body.status)) return res.status(400).json({msg:'KYC status must be verified or rejected.'});
  const k=await KYC.findByIdAndUpdate(req.params.id,{kycStatus:req.body.status},{new:true,runValidators:true});
  if(!k) return res.status(404).json({msg:'KYC record not found.'});
  notify(k.userId,req.body.status==='verified'?'\u2705 Shop verified!':'\u274C KYC update','Your shop KYC status: '+req.body.status);
  res.json({msg:'KYC '+req.body.status}); });
r.get('/seller-badges',async(req,res)=>{ const ks=await KYC.find({kycStatus:'verified'}).select('userId');
  const m={}; ks.forEach(k=>m[String(k.userId)]='verified'); res.json(m); });
r.get('/sellers/:id',async(req,res)=>{ const seller=await User.findById(req.params.id).select('fullName createdAt');
  if(!seller) return res.status(404).json({msg:'Not found'});
  const products=await Product.find({sellerId:req.params.id});
  const revs=await Review.find({productId:{$in:products.map(p=>p._id)}});
  const orders=await Order.find({sellerId:req.params.id,status:{$ne:'cancelled'}});
  res.json({seller,products,rating:revs.length?+(revs.reduce((a,b)=>a+b.rating,0)/revs.length).toFixed(1):0,reviews:revs.length,sales:orders.length}); });
r.get('/loyalty',protect,async(req,res)=>{ const os=await Order.find({buyerId:req.user.id,status:'delivered'});
  const spent=os.reduce((a,o)=>a+ +o.total,0);
  const t=spent>=50000?{name:'Gold',rate:2,icon:'\u{1F947}'}:spent>=10000?{name:'Silver',rate:1.5,icon:'\u{1F948}'}:{name:'Bronze',rate:1,icon:'\u{1F949}'};
  res.json({spent:+spent.toFixed(2),tier:t.name,rate:t.rate,icon:t.icon}); });
r.get('/config',async(req,res)=>{ let c=await Config.findOne(); if(!c) c=await Config.create({}); res.json(c); });
r.patch('/admin/config',protect,allow('admin'),async(req,res)=>{ const c=await Config.findOneAndUpdate({},
  {commissionPct:+req.body.commissionPct||10,cashbackPct:+req.body.cashbackPct||1,referralBonus:+req.body.referralBonus||50},
  {upsert:true,new:true}); res.json({msg:'Settings saved!',c}); });
r.get('/referral/mine',protect,async(req,res)=>{ let m=await Referral.findOne({userId:req.user.id});
  if(!m){ m=await Referral.create({userId:req.user.id,code:'REF'+Math.random().toString(36).slice(2,8).toUpperCase()}); }
  const used=await Referral.countDocuments({referredBy:req.user.id});
  const cfg=await Config.findOne(); res.json({code:m.code,referredBy:m.referredBy,used,bonus:cfg?cfg.referralBonus:50}); });
r.post('/referral/apply',protect,async(req,res)=>{ const code=(req.body.code||'').trim().toUpperCase();
  const ref=await Referral.findOne({code}); if(!ref) return res.status(400).json({msg:'Invalid referral code'});
  if(String(ref.userId)===req.user.id) return res.status(400).json({msg:'Cannot use your own code'});
  let mine=await Referral.findOne({userId:req.user.id});
  if(!mine) mine=await Referral.create({userId:req.user.id,code:'REF'+Math.random().toString(36).slice(2,8).toUpperCase()});
  if(mine.referredBy) return res.status(400).json({msg:'Already used a referral code'});
  const cfg=await Config.findOne(); const bonus=cfg?+cfg.referralBonus:50;
  const credit=async(uid)=>{ let w=await Wallet.findOne({userId:uid}); if(!w) w=await Wallet.create({userId:uid,balance:0,txns:[]});
    w.balance=+(w.balance+bonus).toFixed(2); w.txns.push({type:'earn',amount:bonus,note:'Referral bonus'}); await w.save(); };
  await credit(req.user.id); await credit(ref.userId);
  mine.referredBy=ref.userId; await mine.save();
  notify(ref.userId,'\u{1F381} Referral bonus!','Someone used your code \u2014 \u09f3'+bonus+' added to your wallet');
  res.json({msg:'\u{1F389} \u09f3'+bonus+' bonus added to both wallets!'}); });
module.exports=r;
