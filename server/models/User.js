const mongoose=require('mongoose');

const USER_ROLES = ['buyer', 'seller', 'logistics', 'finance', 'admin'];

const userSchema=new mongoose.Schema({
  fullName:{type:String,required:true,trim:true},
  email:{type:String,required:true,lowercase:true,trim:true},
  contact:{type:String,required:true,trim:true},
  dob:{type:String,required:true},
  role:{type:String,required:true,enum:USER_ROLES},
  password:{type:String,required:true},
  uniqueId:{type:String,unique:true},
  isVerified:{type:Boolean,default:false},
  isBlocked:{type:Boolean,default:false}
},{timestamps:true});
userSchema.index({email:1,role:1},{unique:true});

module.exports=mongoose.model('User',userSchema);
module.exports.USER_ROLES=USER_ROLES;
