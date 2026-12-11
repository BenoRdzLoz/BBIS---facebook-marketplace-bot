export function validateDraft(d={}){
 const missing=[];
 if(d.operation!=="sale"||d.property_type!=="house")missing.push("sale_house");
 if(typeof d.property_key!=="string"||!/^[A-Za-z0-9_-]{3,120}$/.test(d.property_key))missing.push("property_key");
 if(!Number.isInteger(d.price_mxn)||d.price_mxn<=0)missing.push("price_mxn");
 if(typeof d.description!=="string"||!d.description.trim()||d.description.length>5000)missing.push("description");
 if(typeof d.location_label!=="string"||!d.location_label.trim()||d.location_verified!==true)missing.push("verified_location");
 if(!Number.isInteger(d.bedrooms)||d.bedrooms<1||d.bedrooms>40)missing.push("bedrooms");
 if(typeof d.bathrooms!=="number"||!Number.isFinite(d.bathrooms)||d.bathrooms<0.5||d.bathrooms>40||!Number.isInteger(d.bathrooms*2))missing.push("bathrooms");
 if(d.marketing_authorized!==true||d.available!==true)missing.push("authorization_availability");
 if(typeof d.asset_path!=="string"||!d.asset_path.startsWith("REAL_ESTATE_ADVISOR/")||d.asset_path.length>400||d.asset_path.split("/").some(p=>!p||p==="."||p===".."||/[\\?#%]/.test(p)))missing.push("asset_path");
 if(typeof d.asset_sha256!=="string"||!/^[a-f0-9]{64}$/.test(d.asset_sha256))missing.push("asset_sha256");
 return {ready:missing.length===0,missing,status:missing.length?"blocked_missing_fields":"validated"};
}

export function signedAssetUrl(raw,origin,path){
 const u=new URL(raw),base=new URL(origin),prefix="/storage/v1/object/sign/bbis-social-media/";
 if(base.protocol!=="https:"||!base.hostname.endsWith(".supabase.co")||base.pathname!=="/"||base.search||base.hash||u.origin!==base.origin||u.username||u.password||u.hash)throw Error("STORAGE_ORIGIN_INVALID");
 if(typeof path!=="string"||!path.startsWith("REAL_ESTATE_ADVISOR/")||path.length>400||path.split("/").some(p=>!p||p==="."||p===".."||/[\\?#%]/.test(p)))throw Error("STORAGE_PATH_INVALID");
 if(!u.pathname.startsWith(prefix)||decodeURIComponent(u.pathname.slice(prefix.length))!==path||!u.searchParams.get("token"))throw Error("STORAGE_OBJECT_INVALID");
 return u.href;
}

export function imageInfo(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.length<32||bytes.length>8000000)throw Error("MEDIA_SIZE_INVALID");
 if([137,80,78,71,13,10,26,10].every((x,i)=>bytes[i]===x)){
  if(bytes[12]!==73||bytes[13]!==72||bytes[14]!==68||bytes[15]!==82)throw Error("INVALID_PNG");
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  return {width:v.getUint32(16),height:v.getUint32(20),mimeType:"image/png",extension:"png"};
 }
 if(bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)throw Error("UNSUPPORTED_IMAGE");
 let i=2;
 while(i+9<bytes.length){
  if(bytes[i++]!==255)continue;
  while(bytes[i]===255)i++;
  const marker=bytes[i++];
  if(marker===217||marker===218)break;
  if(marker===1||(marker>=208&&marker<=216))continue;
  const n=(bytes[i]<<8)|bytes[i+1];if(n<2||i+n>bytes.length)break;
  if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&n>=7)return {width:(bytes[i+5]<<8)|bytes[i+6],height:(bytes[i+3]<<8)|bytes[i+4],mimeType:"image/jpeg",extension:"jpg"};
  i+=n;
 }
 throw Error("JPEG_DIMENSIONS_UNREADABLE");
}

export function partnerReadiness(country,config={}){
 const countries="AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK".split(" ");
 const region=String(country||"").toUpperCase(),missing=[];
 if(!countries.includes(region))missing.push("COUNTRY_NOT_SUPPORTED_BY_PUBLIC_PROGRAM");
 if(config.partner_approved!==true)missing.push("META_PARTNER_APPROVAL_REQUIRED");
 if(typeof config.catalog_id!=="string"||!/^[0-9]+$/.test(config.catalog_id))missing.push("APPROVED_CATALOG_ID_REQUIRED");
 if(config.catalog_country!==region)missing.push("CATALOG_COUNTRY_MISMATCH");
 if(!/^v[0-9]+\.0$/.test(String(config.graph_version||"")))missing.push("APPROVED_GRAPH_VERSION_REQUIRED");
 return {ready:missing.length===0,country:region,missing,mode:"dry_run",network_request:false};
}

export function buildPartnerPlan(item={},config={}){
 const ready=partnerReadiness(item.country,config);
 if(!ready.ready)return {...ready,requests:[]};
 const secureUrl=v=>{try{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password&&!u.hash&&!u.search&&!u.pathname.includes("/storage/v1/object/sign/")}catch{return false}};
 const missing=[],str=(v,max)=>typeof v==="string"&&v.trim()&&v.length<=max&&!/[<>]/.test(v);
 for(const [k,max] of [["id",100],["seller_id",100],["seller_name",200],["title",200],["description",9999]])if(!str(item[k],max))missing.push(k);
 if(!["new","refurbished","used","used_like_new","used_good","used_fair","cpo","open_box_new"].includes(item.condition))missing.push("verified_condition");
 if(!/^[0-9]+(?:\.[0-9]{1,2})? [A-Z]{3}$/.test(String(item.price||""))||Number(String(item.price).split(" ")[0])<=0)missing.push("price");
 if(!secureUrl(item.link)||!secureUrl(item.image_link))missing.push("stable_public_urls");
 if(!["in stock","out of stock"].includes(item.availability)||item.marketing_authorized!==true)missing.push("availability_authorization");
 if(missing.length)return {...ready,ready:false,missing,requests:[]};
 const prefix="https://graph.facebook.com/"+config.graph_version+"/"+config.catalog_id;
 return {...ready,requests:[
 {method:"POST",url:prefix+"/marketplace_partner_sellers_details",body:{requests:[{method:"CREATE",data:{seller_id:item.seller_id,seller_name:item.seller_name}}]}},
 {method:"POST",url:prefix+"/items_batch",body:{item_type:"PRODUCT_ITEM",requests:[{method:"CREATE",data:{id:item.id,title:item.title,description:item.description,condition:item.condition,brand:"N/A",price:item.price,availability:item.availability,link:item.link,image_link:item.image_link,partner_listing_type:"real_estate",partner_seller_id:item.seller_id,partner_item_country:ready.country}}]}}
 ]};
}
