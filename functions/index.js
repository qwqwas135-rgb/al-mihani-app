'use strict';
const {onCall,HttpsError}=require('firebase-functions/v2/https');
const {onSchedule}=require('firebase-functions/v2/scheduler');
const admin=require('firebase-admin'),crypto=require('node:crypto');
admin.initializeApp();const db=admin.database(),bucket=admin.storage().bucket(),REGION='europe-west1',PRICE=5000,PERIOD=30*86400000;
const clean=(v,n=200)=>String(v??'').trim().slice(0,n);
async function user(req){if(!req.auth)throw new HttpsError('unauthenticated','سجّل الدخول أولاً');return req.auth.uid}
async function isAdmin(uid){if((await db.ref('admins/'+uid).get()).val()!==true)throw new HttpsError('permission-denied','للإدارة فقط')}
async function vip(uid){return {status:'active',free:true,startedAt:null,expiresAt:null,price:0,durationDays:0}}
function status(v){return {active:!!v&&v.status==='active'&&v.expiresAt>Date.now(),startedAt:v?.startedAt||null,expiresAt:v?.expiresAt||null,price:PRICE,durationDays:30}}
exports.syncAdminClaim=onCall({region:REGION},async req=>{
 const uid=await user(req);
 const allowed=(await db.ref('admins/'+uid).get()).val()===true;
 const record=await admin.auth().getUser(uid);
 const claims={...(record.customClaims||{})};
 if(allowed)claims.admin=true;else delete claims.admin;
 await admin.auth().setCustomUserClaims(uid,claims);
 return {admin:allowed};
});
exports.adminActivateVip=onCall({region:REGION},async req=>{const adminUid=await user(req);await isAdmin(adminUid);const studentUid=clean(req.data?.studentUid,128);if(!studentUid||studentUid===adminUid)throw new HttpsError('invalid-argument','UID الطالب غير صالح');const student=(await db.ref('students/'+studentUid).get()).val();let authStudent=null;try{authStudent=await admin.auth().getUser(studentUid)}catch(e){}if(!student&&!authStudent)throw new HttpsError('not-found','لم يتم العثور على حساب بهذا الرقم');const now=Date.now(),s={status:'active',startedAt:now,expiresAt:now+PERIOD,price:PRICE,method:'manual_admin',activatedBy:adminUid};await db.ref().update({['vipSubscriptions/'+studentUid]:s,['students/'+studentUid+'/vip']:{status:'active',expiresAt:s.expiresAt,price:PRICE}});return status(s)});
exports.createVipCodes=onCall({region:REGION},async req=>{const uid=await user(req);await isAdmin(uid);const n=Math.max(1,Math.min(100,Number(req.data?.count)||1)),o={},codes=[];for(let i=0;i<n;i++){let c;do{c='VIP-'+crypto.randomBytes(5).toString('hex').toUpperCase()}while(o[c]||(await db.ref('vipCodes/'+c).get()).exists());o[c]={status:'unused',price:PRICE,durationDays:30,createdAt:Date.now(),createdBy:uid};codes.push(c)}await db.ref('vipCodes').update(o);return {codes,count:n,price:PRICE,durationDays:30}});
exports.redeemVipCode=onCall({region:REGION},async req=>{const uid=await user(req),c=clean(req.data?.code,32).toUpperCase();const existing=(await db.ref('vipSubscriptions/'+uid).get()).val();if(existing?.status==='active'&&Number(existing.expiresAt)>Date.now())throw new HttpsError('already-exists','لديك اشتراك VIP فعال بالفعل');if(!/^VIP-[A-F0-9]{10}$/.test(c))throw new HttpsError('invalid-argument','صيغة الكود غير صحيحة');const ref=db.ref('vipCodes/'+c),now=Date.now(),tx=await ref.transaction(v=>v&&v.status==='unused'?{...v,status:'used',usedBy:uid,usedAt:now}:undefined);if(!tx.committed)throw new HttpsError('failed-precondition','الكود غير صالح أو مستخدم');const s={status:'active',startedAt:now,expiresAt:now+PERIOD,code:c,price:PRICE};try{await db.ref().update({['vipSubscriptions/'+uid]:s,['students/'+uid+'/vip']:{status:'active',expiresAt:s.expiresAt}})}catch(e){await ref.update({status:'support_required'});throw new HttpsError('internal','تعذر إكمال التفعيل؛ تواصل مع الإدارة مع ذكر الكود')}return status(s)});
exports.getVipStatus=onCall({region:REGION},async req=>{const uid=await user(req),v=(await db.ref('vipSubscriptions/'+uid).get()).val();if(v?.status==='active'&&v.expiresAt<=Date.now()){await db.ref().update({['vipSubscriptions/'+uid+'/status']:'expired',['students/'+uid+'/vip/status']:'expired'});return status({...v,status:'expired'})}return status(v)});
exports.adminVipOverview=onCall({region:REGION},async req=>{const uid=await user(req);await isAdmin(uid);const [a,b,c]=await Promise.all([db.ref('vipCodes').get(),db.ref('vipSubscriptions').get(),db.ref('students').get()]),codes=a.val()||{},subs=b.val()||{},students=c.val()||{};return {codes:Object.entries(codes).map(([code,v])=>({code,...v})),subscriptions:Object.entries(subs).map(([uid,v])=>({uid,...v,studentName:students[uid]?.username||students[uid]?.email||uid})),unused:Object.values(codes).filter(x=>x.status==='unused').length,active:Object.values(subs).filter(x=>x.status==='active'&&x.expiresAt>Date.now()).length}});
exports.adminStudentsOverview=onCall({region:REGION},async req=>{const uid=await user(req);await isAdmin(uid);const [studentsSnap,subsSnap,adminsSnap]=await Promise.all([db.ref('students').get(),db.ref('vipSubscriptions').get(),db.ref('admins').get()]);const students=studentsSnap.val()||{},subs=subsSnap.val()||{},admins=adminsSnap.val()||{};const accounts=[];let pageToken;do{const page=await admin.auth().listUsers(1000,pageToken);accounts.push(...page.users);pageToken=page.pageToken}while(pageToken);const rows=accounts.filter(u=>admins[u.uid]!==true).map(u=>{const p=students[u.uid]||{},v=subs[u.uid]||{};return {uid:u.uid,username:clean(p.username||u.displayName||(u.email||'').split('@')[0],100),email:clean(p.email||u.email,254),specialty:clean(p.specialty,120),createdAt:Number(p.createdAt)||Date.parse(u.metadata.creationTime)||null,vipStatus:clean(v.status,30)||'inactive',expiresAt:Number(v.expiresAt)||null}}).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));return {students:rows,total:rows.length,activeVip:rows.filter(x=>x.vipStatus==='active'&&x.expiresAt>Date.now()).length}});
exports.expireVipSubscriptions=onSchedule({region:REGION,schedule:'every 60 minutes',timeZone:'Asia/Baghdad'},async()=>{const s=await db.ref('vipSubscriptions').get(),u={},now=Date.now();s.forEach(x=>{const v=x.val();if(v?.status==='active'&&v.expiresAt<=now){u['vipSubscriptions/'+x.key+'/status']='expired';u['students/'+x.key+'/vip/status']='expired'}});if(Object.keys(u).length)await db.ref().update(u)});
exports.askSmartTeacher=onCall({region:REGION},async req=>{await user(req);throw new HttpsError('unavailable','المدرس الذكي قيد الإعداد وسيتم تفعيله لاحقاً.')});
exports.solveProblemImage=onCall({region:REGION},async req=>{await user(req);throw new HttpsError('unavailable','حل المسائل بالصور قيد الإعداد وسيتم تفعيله لاحقاً.')});
exports.getVipFeature=onCall({region:REGION},async req=>{await vip(await user(req));const f=clean(req.data?.feature,30),p={questions:'questionBank',library:'library',opportunities:'opportunities'}[f];if(!p)throw new HttpsError('invalid-argument','قسم غير معروف');const raw=(await db.ref(p).limitToLast(100).get()).val()||{};if(f!=='questions')return {items:raw};const items={};Object.entries(raw).slice(0,20).forEach(([id,q])=>{items[id]={question:q.question||'',options:Array.isArray(q.options)?q.options:[]}});return {items}});
exports.saveStudentScore=onCall({region:REGION},async req=>{const uid=await user(req);await vip(uid);const x={score:Math.max(0,Math.min(100,Number(req.data?.score)||0)),topic:clean(req.data?.topic,120),createdAt:Date.now()};await db.ref('studentScores/'+uid).push(x);return x});

exports.saveStudySchedule=onCall({region:REGION},async req=>{const uid=await user(req);await vip(uid);const items=Array.isArray(req.data?.items)?req.data.items.slice(0,30).map(x=>({task:clean(x.task,120),day:clean(x.day,30),minutes:Math.max(5,Math.min(600,Number(x.minutes)||30))})):[];if(!items.length)throw new HttpsError('invalid-argument','أضف مادة واحدة على الأقل');await db.ref('studySchedules/'+uid).set({items,updatedAt:Date.now()});return {ok:true,items};});
exports.getStudySchedule=onCall({region:REGION},async req=>{const uid=await user(req);await vip(uid);return (await db.ref('studySchedules/'+uid).get()).val()||{items:[]};});
exports.getStudentAnalytics=onCall({region:REGION},async req=>{const uid=await user(req);await vip(uid);const v=(await db.ref('studentScores/'+uid).get()).val()||{},a=Object.values(v);const scores=a.map(x=>Number(x.score)||0);return {count:a.length,average:scores.length?Math.round(scores.reduce((x,y)=>x+y,0)/scores.length):0,best:scores.length?Math.max(...scores):0,recent:a.sort((x,y)=>(y.createdAt||0)-(x.createdAt||0)).slice(0,20)};});
exports.getVipNotifications=onCall({region:REGION},async req=>{const uid=await user(req);await vip(uid);const [a,l]=await Promise.all([db.ref('announcements').limitToLast(20).get(),db.ref('lectures').limitToLast(20).get()]);return {announcements:a.val()||{},lectures:l.val()||{}};});
exports.submitVipQuiz=onCall({region:REGION},async req=>{const uid=await user(req);await vip(uid);const answers=req.data?.answers||{};const raw=(await db.ref('questionBank').limitToLast(100).get()).val()||{};const qs=Object.entries(raw).slice(0,20);const total=qs.length;let correct=0;for(const [id,q] of qs){if(Array.isArray(q.options)&&String(answers[id])===String(q.correctIndex))correct++;}if(!total)throw new HttpsError('failed-precondition','لا توجد أسئلة متاحة في بنك الأسئلة');const score=Math.round(correct/total*100),record={score,total:100,correct,questions:total,topic:clean(req.data?.topic,120),createdAt:Date.now()};await db.ref('studentScores/'+uid).push(record);return record;});

exports.adminSaveVipItem=onCall({region:REGION},async req=>{
 const uid=await user(req);await isAdmin(uid);
 const type=clean(req.data?.type,30),id=clean(req.data?.id,100)||crypto.randomUUID();
 const allowed={questions:'questionBank',library:'library',opportunities:'opportunities'};
 const path=allowed[type];if(!path)throw new HttpsError('invalid-argument','نوع المحتوى غير صحيح');
 const x=req.data?.item||{};
 const item={title:clean(x.title,180),description:clean(x.description,3000),createdAt:Date.now(),updatedBy:uid};
 if(!item.title)throw new HttpsError('invalid-argument','العنوان مطلوب');
 if(type==='questions'){
  item.question=clean(x.question||x.title,1200);
  item.options=Array.isArray(x.options)?x.options.slice(0,6).map(v=>clean(v,300)):[];
  item.correctIndex=Math.max(0,Math.min(item.options.length-1,Number(x.correctIndex)||0));
  item.subject=clean(x.subject,100);
  if(item.options.length<2)throw new HttpsError('invalid-argument','أدخل خيارين على الأقل');
 } else {
  item.url=clean(x.url,1000);item.subject=clean(x.subject,100);
  if(item.url&&!/^https:\/\//i.test(item.url))throw new HttpsError('invalid-argument','الرابط يجب أن يبدأ https://');
 }
 await db.ref(path+'/'+id).set(item);return {ok:true,id,item};
});
exports.adminDeleteVipItem=onCall({region:REGION},async req=>{
 const uid=await user(req);await isAdmin(uid);
 const type=clean(req.data?.type,30),id=clean(req.data?.id,100);
 const allowed={questions:'questionBank',library:'library',opportunities:'opportunities'};
 const path=allowed[type];if(!path||!id)throw new HttpsError('invalid-argument','بيانات الحذف غير صحيحة');
 await db.ref(path+'/'+id).remove();return {ok:true};
});

exports.adminDeleteStudent=onCall({region:REGION},async req=>{
 const adminUid=await user(req);await isAdmin(adminUid);
 const studentUid=clean(req.data?.studentUid,128);
 if(!studentUid||studentUid===adminUid)throw new HttpsError('invalid-argument','حساب الطالب غير صالح');
 if((await db.ref('admins/'+studentUid).get()).val()===true)throw new HttpsError('permission-denied','لا يمكن حذف حساب إداري من هذه اللوحة');
 let authExists=true;try{await admin.auth().getUser(studentUid)}catch(e){if(e.code==='auth/user-not-found')authExists=false;else throw e}
 if(!authExists && !(await db.ref('students/'+studentUid).get()).exists())throw new HttpsError('not-found','الحساب غير موجود');
 const paths=['students/'+studentUid,'vipSubscriptions/'+studentUid,'studentScores/'+studentUid,'studySchedules/'+studentUid];
 const updates={};for(const p of paths)updates[p]=null;
 await db.ref().update(updates);
 if(authExists)await admin.auth().deleteUser(studentUid);
 return {ok:true,deletedUid:studentUid};
});
