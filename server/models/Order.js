const mongoose=require('mongoose');
const orderSchema=new mongoose.Schema({
  buyerId:{type:mongoose.Schema.Types.ObjectId,ref:'User'},
  sellerId:{type:mongoose.Schema.Types.ObjectId,ref:'User'},
  logisticsId:{type:mongoose.Schema.Types.ObjectId,ref:'User',default:null},
  items:[{productId:{type:mongoose.Schema.Types.ObjectId,ref:'Product'},name:String,price:Number,qty:Number}],
  total:Number, commission:Number,
  status:{type:String,enum:['placed','shipped','delivered','cancelled'],default:'placed'},
  fraudFlag:{type:Boolean,default:false},
  trackingId:String, warehouse:{type:String,default:'WH-Dhaka'},
  subtotal:{type:Number,default:0}, discount:{type:Number,default:0}, couponCode:String,
  walletUsed:{type:Number,default:0},
  refundSettlementReference:{type:String,default:null,maxlength:120},
  refundSettledBy:{type:mongoose.Schema.Types.ObjectId,ref:'User',default:null},
  refundSettledAt:{type:Date,default:null},
  deliveryNote:String, refundStatus:{type:String,enum:['none','pending','done'],default:'none'}
},{timestamps:true});
orderSchema.index({logisticsId:1,status:1,createdAt:-1});
module.exports=mongoose.model('Order',orderSchema);
