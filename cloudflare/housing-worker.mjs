import { launch } from "@cloudflare/playwright";
import { Buffer } from "node:buffer";
import { validateDraft,signedAssetUrl,imageInfo,partnerReadiness,buildPartnerPlan } from "./housing-core.mjs";
const VERSION="bbis-housing-20261210-v1";
const result=(x,s=200)=>Response.json({version:VERSION,...x},{status:s,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
const stop=code=>{throw Error(code)};
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("");
async function readAsset(env,b){
 if(!env.BBIS_STORAGE_ORIGIN)stop("STORAGE_ORIGIN_NOT_CONFIGURED");
 if(typeof b.asset_sha256!=="string"||!/^[a-f0-9]{64}$/.test(b.asset_sha256))stop("EXPECTED_SHA256_REQUIRED");
 const url=signedAssetUrl(b.signed_url,env.BBIS_STORAGE_ORIGIN,b.asset_path);
 const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(18000)});
 if(!response.ok||!response.body)stop("STORAGE_DOWNLOAD_FAILED");
 if(Number(response.headers.get("content-length")||0)>8000000)stop("MEDIA_TOO_LARGE");
 const reader=response.body.getReader(),chunks=[];let total=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>8000000)stop("MEDIA_TOO_LARGE");chunks.push(value)}}finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
 const bytes=Buffer.concat(chunks.map(x=>Buffer.from(x)),total),info=imageInfo(bytes);
 if(info.width<500||info.height<500||info.width*info.height>20000000)stop("MEDIA_DIMENSIONS_INVALID");
 const sha=await hash(bytes);if(sha!==b.asset_sha256)stop("MEDIA_HASH_MISMATCH");
 return {bytes,meta:{...info,sha256:sha,size:total}};
}
async function attach(input,asset){
 if(await input.count()!==1||!await input.isEnabled())stop("FILE_INPUT_UNAVAILABLE");
 if(await input.evaluate(e=>e.files?.length||0))stop("INPUT_ALREADY_HAS_FILES");
 await input.setInputFiles({name:"property."+asset.meta.extension,mimeType:asset.meta.mimeType,buffer:asset.bytes});
 const observed=await input.evaluate(async e=>{
  const f=e.files?.[0];if(!f||e.files.length!==1)return null;
  const sha256=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await f.arrayBuffer()))).map(x=>x.toString(16).padStart(2,"0")).join("");
  return {size:f.size,mimeType:f.type,sha256};
 }).catch(()=>null);
 if(!observed||observed.size!==asset.meta.size||observed.sha256!==asset.meta.sha256||observed.mimeType!==asset.meta.mimeType)stop("BROWSER_FILE_NOT_VERIFIED");
 return observed;
}
async function exact(locator){
 if(await locator.count()!==1||!await locator.isVisible())stop("FORM_CONTROL_NOT_VERIFIED");
 return locator;
}
async function openHousing(page,env){
 await page.goto("https://www.facebook.com/login/",{waitUntil:"domcontentloaded",timeout:20000});
 const url=new URL(page.url());if(url.origin!=="https://www.facebook.com")stop("FACEBOOK_ORIGIN_INVALID");
 if(/checkpoint|challenge|recover|two_step/.test(url.pathname))stop("FACEBOOK_VERIFICATION_REQUIRED");
 const pass=page.locator('input[name="pass"]');
 if(await pass.count()){
  if(!env.FB_ACCOUNT||!env.FB_PASS)stop("FACEBOOK_LOGIN_NOT_CONFIGURED");
  const email=await exact(page.locator('input[name="email"]'));
  const password=await exact(pass);
  const submit=await exact(page.locator('button[name="login"],input[name="login"]'));
  await email.fill(env.FB_ACCOUNT);await password.fill(env.FB_PASS);
  await Promise.all([page.waitForNavigation({waitUntil:"domcontentloaded",timeout:20000}).catch(()=>null),submit.click()]);
 }
 if(/login|checkpoint|challenge|recover|two_step/.test(new URL(page.url()).pathname))stop("FACEBOOK_LOGIN_OR_VERIFICATION_REQUIRED");
 await page.goto("https://www.facebook.com/marketplace/create/",{waitUntil:"domcontentloaded",timeout:20000});
 if(new URL(page.url()).origin!=="https://www.facebook.com"||!new URL(page.url()).pathname.startsWith("/marketplace/create"))stop("MARKETPLACE_NOT_AVAILABLE");
 let category;
 for(const label of ["Propiedad en venta o alquiler","Property for sale or rent","Home for sale or rent"]){
  const a=page.getByText(label,{exact:true});if(await a.count()===1&&await a.isVisible()){category=a;break}
 }
 if(!category)stop("HOUSING_CATEGORY_UNAVAILABLE");
 await category.click();
 await page.getByText(/Nueva vivienda|New home/i).first().waitFor({timeout:12000}).catch(()=>stop("HOUSING_FORM_NOT_CONFIRMED"));
 if(new URL(page.url()).origin!=="https://www.facebook.com"||!new URL(page.url()).pathname.startsWith("/marketplace/create"))stop("HOUSING_ROUTE_INVALID");
}
export async function housing(request,env){
 const route=new URL(request.url).pathname;
 if(route==="/housing/version"&&request.method==="GET")return result({ok:true,mode:"validation_only",publish_enabled:false,features:["storage_hash","browser_file_payload","housing_form_check","partner_dry_run"]});
 if(request.method!=="POST")return result({ok:false,error:"METHOD_NOT_ALLOWED"},405);
 if(!env.PILOT_ACCESS_TOKEN||request.headers.get("Authorization")!=="Bearer "+env.PILOT_ACCESS_TOKEN)return result({ok:false,error:"UNAUTHORIZED"},401);
 if(request.headers.has("Origin")&&request.headers.get("Origin")!==new URL(request.url).origin)return result({ok:false,error:"ORIGIN_DENIED"},403);
 let b;
 try{if(Number(request.headers.get("Content-Length")||0)>14000)return result({ok:false,error:"REQUEST_TOO_LARGE"},413);const raw=await request.text();if(raw.length>14000)return result({ok:false,error:"REQUEST_TOO_LARGE"},413);b=JSON.parse(raw)}catch{return result({ok:false,error:"INVALID_JSON"},400)}
 if(!b||typeof b!=="object"||Array.isArray(b))return result({ok:false,error:"INVALID_JSON"},400);
 const cfg={partner_approved:env.META_MARKETPLACE_PARTNER_APPROVED==="true",catalog_id:env.META_PARTNER_CATALOG_ID,catalog_country:env.META_PARTNER_CATALOG_COUNTRY,graph_version:env.META_GRAPH_VERSION};
 if(route==="/housing/validate")return result({ok:true,...validateDraft(b)});
 if(route==="/housing/partner-readiness")return result({ok:true,...partnerReadiness(b.country,cfg)});
 if(route==="/housing/partner-plan")return result({ok:true,...buildPartnerPlan(b,cfg)});
 if(route==="/housing/publish")return result({ok:false,error:"LIVE_PUBLISH_DISABLED_PENDING_CERTIFICATION"},409);
 if(!["/housing/asset-check","/housing/browser-asset-test","/housing/form-check"].includes(route))return result({ok:false,error:"UNKNOWN_ROUTE"},404);
 let browser,stage="preflight";
 try{
  const asset=await readAsset(env,b);
  if(route==="/housing/asset-check")return result({ok:true,status:"storage_bytes_verified",asset:asset.meta,published:false});
  if(!env.BROWSER)stop("BROWSER_BINDING_MISSING");
  stage="browser_launch";browser=await launch(env.BROWSER);const page=await browser.newPage();
  stage="browser_form";
  if(route==="/housing/browser-asset-test"){
   await page.route("https://bbis-fixture.invalid/",r=>r.fulfill({status:200,contentType:"text/html",body:'<!doctype html><title>BBIS file fixture</title><input type="file" accept="image/*">'}));
   await page.goto("https://bbis-fixture.invalid/",{waitUntil:"domcontentloaded"});
   return result({ok:true,status:"browser_file_verified",receipt:await attach(page.locator('input[type="file"]'),asset),asset:asset.meta,published:false,facebook_test:false});
  }
  await openHousing(page,env);
  return result({ok:true,status:"housing_form_inspected",file_input_count:await page.locator('input[type="file"]').count(),asset:asset.meta,publication:validateDraft(b),published:false,photo_attached_to_facebook:false});
 }catch(e){const s=String(e?.message||"");const code=/429|quota|rate.?limit|concurren/i.test(s)?"BROWSER_LIMIT":/^[A-Z0-9_]{3,90}$/.test(s)?s:"OPERATION_FAILED";return result({ok:false,stage,error:code,published:false},409)}
 finally{if(browser)await browser.close().catch(()=>{})}
}
