import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../src/index.js';
const db=new DatabaseSync(':memory:');for(const f of ['0001_schema.sql','0002_seed.sql','0003_admin_users.sql','0004_customer_accounts.sql'])db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
class Stmt {constructor(sql,args=[]){this.sql=sql;this.args=args}bind(...a){return new Stmt(this.sql,a)}first(){return Promise.resolve(db.prepare(this.sql).get(...this.args))}all(){return Promise.resolve({results:db.prepare(this.sql).all(...this.args)})}run(){return Promise.resolve(db.prepare(this.sql).run(...this.args))}}
const env={DB:{prepare:s=>new Stmt(s),async batch(stmts){db.exec('BEGIN');try{const rs=stmts.map(s=>/^SELECT/i.test(s.sql)?{results:db.prepare(s.sql).all(...s.args)}:db.prepare(s.sql).run(...s.args));db.exec('COMMIT');return rs}catch(e){db.exec('ROLLBACK');throw e}}},ADMIN_RECOVERY_KEY:'local-test-recovery-only-32-characters-1234567890',IMAGES:{async put(){}}};
const root='https://test.yolymax.example';let token='';const ownerEmail='owner@example.test',ownerPassword='Local-test-owner-password-123';
async function call(path,method='GET',body,auth=false){const req=new Request(root+path,{method,headers:{Origin:root,'Content-Type':'application/json',...(auth?{Cookie:token}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});const r=await worker.fetch(req,env);return {status:r.status,data:await r.json(),headers:r.headers}}
async function save(snapshot){const a=await call('/api/admin/state','PUT',snapshot,true);assert.equal(a.status,200,JSON.stringify(a.data));return a.data}
async function load(){return (await call('/api/admin/state','GET',undefined,true)).data}
const move=(s,p,delta,reason)=>{p.stock+=delta;s.moves.unshift({id:crypto.randomUUID(),productId:p.id,name:p.name,delta,stock:p.stock,reason,date:new Date().toISOString()})};
test('flujo comercial, privacidad y control de concurrencia',async()=>{
 let r=await call('/api/catalog');assert.equal(r.status,200);assert.equal(r.data.products.length,5);assert.equal(r.data.products[0].available,false);assert.equal('stock' in r.data.products[0],false);assert.equal('cost' in r.data.products[0],false);assert.equal((await call('/api/admin/state')).status,401);assert.equal((await call('/api/admin/state','PUT',{})).status,401);assert.equal((await call('/api/login','POST',{email:ownerEmail,password:'wrong'})).status,401);
 assert.equal((await call('/api/auth/setup','POST',{name:'Owner',email:ownerEmail,username:'owner123',password:ownerPassword,key:env.ADMIN_RECOVERY_KEY})).status,201);r=await call('/api/login','POST',{email:ownerEmail,password:ownerPassword});assert.equal(r.status,200);token=r.headers.get('Set-Cookie').split(';')[0];assert.match(r.headers.get('Set-Cookie'),/HttpOnly/);
 let a=await load();assert.equal(a.state.products.length,5);let p=a.state.products.find(p=>p.id==='satin-rouge');p.cost=20;move(a.state,p,8,'Compra C-0001');a.state.purchases.unshift({id:crypto.randomUUID(),code:'C-0001',date:new Date().toISOString(),supplier:'Proveedor',items:[{id:p.id,name:p.name,qty:8,price:20,cost:20,total:160}],total:160});const stale=structuredClone(a);await save(a);assert.equal((await call('/api/admin/state','PUT',stale,true)).status,409);
 r=await call('/api/catalog');assert.equal(r.data.products.find(x=>x.id===p.id).available,true);assert.equal('cost' in r.data.products.find(x=>x.id===p.id),false);
 const items=[{id:p.id,qty:2}];r=await call('/api/ops/quote','POST',{items});assert.equal(r.status,200);assert.equal(r.data.total,78);assert.equal('cost' in r.data.items[0],false);assert.equal((await call('/api/ops/quote','POST',{items:[{id:p.id,qty:9}]})).status,409);
 const payload={items,key:crypto.randomUUID(),name:'Prueba',phone:'999999999',shipping:'Recojo coordinado',payment:'Efectivo',expectedTotal:78};assert.equal((await call('/api/ops/orders','POST',{...payload,expectedTotal:1})).status,409);r=await call('/api/ops/orders','POST',payload);assert.equal(r.status,201,JSON.stringify(r.data));const order=r.data;assert.equal('cost' in order.items[0],false);const duplicate=await call('/api/ops/orders','POST',payload);assert.equal(duplicate.data.id,order.id);
 a=await load();p=a.state.products.find(p=>p.id==='satin-rouge');assert.equal(p.stock,6);let o=a.state.orders[0];assert.equal(o.reserved,true);const wrong=structuredClone(a);wrong.state.orders[0].status='Confirmado';move(wrong.state,wrong.state.products.find(p=>p.id==='satin-rouge'),-2,'Reserva '+o.code);assert.equal((await call('/api/admin/state','PUT',wrong,true)).status,400);o.status='Confirmado';o.reserved=true;await save(a);
 a=await load();p=a.state.products.find(p=>p.id==='satin-rouge');assert.equal(p.stock,6);o=a.state.orders[0];o.status='Entregado';a.state.sales.unshift({id:crypto.randomUUID(),code:'V-0001',date:new Date().toISOString(),orderId:o.id,orderCode:o.code,items:o.items,total:o.total});await save(a);a=await load();assert.equal(a.state.products.find(p=>p.id==='satin-rouge').stock,6);assert.equal(a.state.sales.length,1);
 const payload2={...payload,key:crypto.randomUUID(),items:[{id:p.id,qty:6}],expectedTotal:234};const payload3={...payload2,key:crypto.randomUUID()};const race=await Promise.all([call('/api/ops/orders','POST',payload2),call('/api/ops/orders','POST',payload3)]);assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);a=await load();p=a.state.products.find(p=>p.id==='satin-rouge');assert.equal(p.stock,0);const catalogAfter=await call('/api/catalog');assert.equal(catalogAfter.data.products.find(x=>x.id===p.id).available,false);o=a.state.orders.find(o=>o.status==='Pendiente');assert.ok(o.reserved);const badCancel=structuredClone(a);const bo=badCancel.state.orders.find(x=>x.id===o.id);bo.status='Cancelado';bo.reserved=false;assert.equal((await call('/api/admin/state','PUT',badCancel,true)).status,400);o.status='Cancelado';o.reserved=false;move(a.state,p,6,'Cancelación '+o.code);await save(a);a=await load();assert.equal(a.state.products.find(p=>p.id==='satin-rouge').stock,6);const extra=structuredClone(a);move(extra.state,extra.state.products.find(p=>p.id==='satin-rouge'),6,'Cancelación '+o.code);assert.equal((await call('/api/admin/state','PUT',extra,true)).status,400);
 const another=await call('/api/ops/orders','POST',{...payload,key:crypto.randomUUID()});assert.equal(another.status,201);a=await load();o=a.state.orders.find(o=>o.id===another.data.id);o.status='Confirmado';await save(a);a=await load();o=a.state.orders.find(o=>o.id===another.data.id);p=a.state.products.find(p=>p.id==='satin-rouge');assert.equal(p.stock,4);o.status='Cancelado';o.reserved=false;move(a.state,p,2,'Cancelación '+o.code);await save(a);a=await load();assert.equal(a.state.products.find(p=>p.id==='satin-rouge').stock,6);
 // Previous-version orders have reserved=false. Accepting them reserves once.
 const legacy={...order,id:crypto.randomUUID(),key:crypto.randomUUID(),code:'LEGACY-1',status:'Pendiente',reserved:false};db.prepare('INSERT INTO orders(id,code,request_key,data) VALUES(?,?,?,?)').run(legacy.id,legacy.code,legacy.key,JSON.stringify(legacy));a=await load();o=a.state.orders.find(o=>o.id===legacy.id);p=a.state.products.find(p=>p.id==='satin-rouge');o.status='Confirmado';o.reserved=true;move(a.state,p,-2,'Reserva '+o.code);await save(a);a=await load();assert.equal(a.state.products.find(p=>p.id==='satin-rouge').stock,4);
 a.state.sales[0].total=1;assert.equal((await call('/api/admin/state','PUT',a,true)).status,400);assert.equal((await call('/api/logout','POST',{},true)).status,200);assert.equal((await call('/api/admin/state','GET',undefined,true)).status,401);
});

test('cuentas individuales, permisos, recuperación y revocación',async()=>{
 const login=async(email,password)=>{const r=await call('/api/login','POST',{email,password});assert.equal(r.status,200,JSON.stringify(r.data));token=r.headers.get('Set-Cookie').split(';')[0];};
 await login(ownerEmail,ownerPassword);const ownerToken=token;
 assert.equal((await call('/api/auth/setup','POST',{name:'Second',email:'second@example.test',password:ownerPassword,key:env.ADMIN_RECOVERY_KEY})).status,409);
 const a=await call('/api/auth/users','POST',{name:'Admin',email:'admin@example.test',username:'admin123',password:'Admin123'},true);assert.equal(a.status,201);
 const list=await call('/api/auth/users','GET',undefined,true);const admin=list.data.users.find(x=>x.role==='admin');assert.ok(admin);assert.equal('password_hash' in admin,false);assert.equal('salt' in admin,false);
 await login(admin.email,'Admin123');const adminToken=token;assert.equal((await call('/api/admin/state','GET',undefined,true)).status,200);assert.equal((await call('/api/auth/users','GET',undefined,true)).status,403);
 token=ownerToken;assert.equal((await call('/api/auth/users/reset','POST',{id:admin.id,password:'Newadmin123'},true)).status,200);token=adminToken;assert.equal((await call('/api/admin/state','GET',undefined,true)).status,401);
 await login(admin.email,'Newadmin123');const secondToken=token;token=ownerToken;assert.equal((await call('/api/auth/users/active','POST',{id:admin.id,active:false},true)).status,200);token=secondToken;assert.equal((await call('/api/admin/state','GET',undefined,true)).status,401);
 assert.equal((await call('/api/auth/recover','POST',{email:ownerEmail,key:env.ADMIN_RECOVERY_KEY,password:'Recovered123'})).status,200);token=ownerToken;assert.equal((await call('/api/admin/state','GET',undefined,true)).status,401);
 await login(ownerEmail,'Recovered123');assert.equal((await call('/api/auth/me','GET',undefined,true)).data.user.role,'owner');
 assert.equal((await call('/api/auth/password','POST',{current:'Recovered123',password:'Changed123'},true)).status,200);assert.equal((await call('/api/admin/state','GET',undefined,true)).status,401);
});


test('clientes: registro único, aislamiento, pedidos y cambio de contraseña',async()=>{
 const reg={name:'Cliente prueba',phone:'999999999',email:'cliente@example.test',username:'cliente01',password:'Cliente1',consent:true};
 assert.equal((await call('/api/customer/register','POST',{...reg,password:'abcdef12'})).status,400);
 let r=await call('/api/customer/register','POST',reg);assert.equal(r.status,200,JSON.stringify(r.data));let ct=r.headers.get('Set-Cookie').split(';')[0];
 assert.equal((await call('/api/customer/register','POST',{...reg,email:'otro@example.test',username:'CLIENTE01'})).status,409);
 assert.equal((await call('/api/customer/register','POST',{...reg,email:ownerEmail,username:'other123'})).status,409);
 assert.equal((await call('/api/customer/register','POST',{...reg,email:'CLIENTE@EXAMPLE.TEST',username:'other123'})).status,409);
 r=await call('/api/customer/login','POST',{identifier:'CLIENTE01',password:'Cliente1'});assert.equal(r.status,200);ct=r.headers.get('Set-Cookie').split(';')[0];
 token=ct;assert.equal((await call('/api/customer/me','GET',undefined,true)).data.account.username,'cliente01');assert.equal((await call('/api/admin/state','GET',undefined,true)).status,401);
 assert.equal((await call('/api/customer/orders','GET',undefined,true)).data.orders.length,0);
 r=await call('/api/ops/orders','POST',{items:[{id:'satin-rouge',qty:1}],key:crypto.randomUUID(),name:'Cliente prueba',phone:'999999999',shipping:'Recojo coordinado',payment:'Efectivo',expectedTotal:39},true);assert.equal(r.status,201,JSON.stringify(r.data));
 const orders=await call('/api/customer/orders','GET',undefined,true);assert.equal(orders.data.orders.length,1);assert.equal('cost' in orders.data.orders[0].items[0],false);
 db.exec("DELETE FROM throttle WHERE bucket LIKE 'customer-register:%'"); // Simulate next registration window.
 r=await call('/api/customer/register','POST',{...reg,email:'other@example.test',username:'other123'});assert.equal(r.status,200,JSON.stringify(r.data));token=r.headers.get('Set-Cookie').split(';')[0];assert.equal((await call('/api/customer/orders','GET',undefined,true)).data.orders.length,0);
 token=ct;assert.equal((await call('/api/account/favorites','POST',{productId:'satin-rouge',active:true},true)).status,200);assert.equal((await call('/api/account/cart','POST',{items:{'satin-rouge':2},version:0},true)).status,200);
 assert.equal((await call('/api/customer/password','POST',{current:'Cliente1',password:'Cliente2'},true)).status,200);assert.equal((await call('/api/customer/me','GET',undefined,true)).status,401);
 r=await call('/api/login','POST',{identifier:'owner123',password:'Changed123'});assert.equal(r.status,200,JSON.stringify(r.data));token=r.headers.get('Set-Cookie').split(';')[0];assert.equal((await call('/api/admin/customers','GET',undefined,true)).data.customers.length,2);
 assert.equal((await call('/api/auth/users','POST',{name:'Test',email:'third@example.test',username:'cliente01',password:'Admin123'},true)).status,409);
 db.prepare("UPDATE admin_users SET username=NULL WHERE role='owner'").run();
 assert.equal((await call('/api/auth/username','POST',{username:'cliente01',current:'Changed123'},true)).status,409);
 assert.equal((await call('/api/auth/username','POST',{username:'propietario01',current:'Changed123'},true)).status,200);
});

// Read a STORE entry from the dependency-free XLSX generated by the Worker.
function xlsxEntry(buffer,name){const bytes=new Uint8Array(buffer),v=new DataView(buffer),decoder=new TextDecoder();let pos=0;while(pos+30<=bytes.length&&v.getUint32(pos,true)===0x04034b50){const size=v.getUint32(pos+18,true),nl=v.getUint16(pos+26,true),xl=v.getUint16(pos+28,true),start=pos+30+nl+xl;const entry=decoder.decode(bytes.subarray(pos+30,pos+30+nl));if(entry===name)return decoder.decode(bytes.subarray(start,start+size));pos=start+size;}throw Error('Missing XLSX entry '+name);}
test('Excel administrativo: productos nuevos, existencias actuales y acceso privado',async()=>{
 const path='/api/admin/products.xlsx';assert.equal((await call(path)).status,401);
 const login=await call('/api/login','POST',{identifier:'propietario01',password:'Changed123'});assert.equal(login.status,200);token=login.headers.get('Set-Cookie').split(';')[0];
 const download=async()=>{const r=await worker.fetch(new Request(root+path,{headers:{Cookie:token}}),env);assert.equal(r.status,200);assert.match(r.headers.get('Content-Type'),/spreadsheetml/);assert.match(r.headers.get('Cache-Control'),/no-store/);assert.match(r.headers.get('Content-Disposition'),/\.xlsx/);return xlsxEntry(await r.arrayBuffer(),'xl/worksheets/sheet1.xml');};
 const before=await download();assert.doesNotMatch(before,/NUEVO-001/);
 let a=await load();const product={id:crypto.randomUUID(),sku:'NUEVO-001',name:'Crema & jabón',brand:'Marca',category:'Cremas',ml:100,stock:0,regularPrice:25,price:20,cost:0,minStock:1,description:'=1+1',published:false,photo:''};a.state.products.push(product);move(a.state,product,7,'Edición de producto');await save(a);
 const first=await download();assert.match(first,/NUEVO-001/);assert.match(first,/Crema &amp; jabón/);assert.match(first,/<c r="F2"><v>7<\/v><\/c>/);assert.match(first,/<c r="H2"><v>20<\/v><\/c>/);assert.match(first,/<c r="I2"><v>0<\/v><\/c>/);assert.match(first,/<c r="L2" t="inlineStr"><is><t xml:space="preserve">NO<\/t>/);assert.doesNotMatch(first,/<f>/);
 a=await load();move(a.state,a.state.products.find(p=>p.id===product.id),-7,'Importación Excel');await save(a);
 const second=await download();assert.match(second,/<c r="F2"><v>0<\/v><\/c>/);assert.match(second,/NUEVO-001/);assert.equal((await load()).state.products.length,a.state.products.length);
});
