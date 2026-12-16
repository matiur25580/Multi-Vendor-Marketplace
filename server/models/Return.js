const mongoose=require('mongoose');
const returnSchema=new mongoose.Schema({
  orderId:{type:mongoose.Schema.Types.ObjectId,ref:'Order',required:true},
  trackingId:{type:String,required:true,trim:true,maxlength:120},
  buyerId:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true},
  sellerId:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true},
  reason:{type:String,required:true,trim:true,minlength:5,maxlength:500},
  status:{type:String,enum:['pending','approved','rejected','completed'],default:'pending'}
},{timestamps:true});
module.exports=mongoose.model('Return',returnSchema);
