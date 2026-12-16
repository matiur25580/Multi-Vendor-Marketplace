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
