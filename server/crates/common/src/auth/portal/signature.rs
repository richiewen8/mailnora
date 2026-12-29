// SPDX-License-Identifier: AGPL-3.0-only
use super::*;
use serde::Serialize;
use serde_json::{Value,json};

#[derive(Default,Deserialize,Serialize)]
#[serde(deny_unknown_fields)]
pub struct Profile{
 name:String,department:String,title:String,phone:String,
}
#[derive(Default,Deserialize,Serialize)]
#[serde(deny_unknown_fields)]
struct Template{
 enabled:bool,template:String,logo:String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignatureRequest{
 pub action:String,
 domain:Option<String>,email:Option<String>,settings:Option<Template>,profile:Option<Profile>
}
// Portal policies use JSON array keys. A different prefix isolates these records.
fn key(s:String)->Vec<u8>{
 let mut k=vec![SystemKind::PortalPolicy as u8];
 k.extend_from_slice(b"signature/v1/");
 k.extend_from_slice(s.as_bytes());k
}
fn person(id:u32,time:i64,email:&str)->Vec<u8>{key(format!("profile/{id}/{time}/{email}"))}
fn valid_logo(s:&str)->bool{
 if s.is_empty(){return true}
 let Some(encoded)=s.strip_prefix("data:image/png;base64,") else{return false};
 if encoded.len()>96000{return false}
 let Ok(data)=encodify::base64::STANDARD.decode(encoded) else{return false};
 data.len()>=24 && data.starts_with(b"\x89PNG\r\n\x1a\n") && &data[12..16]==b"IHDR"
 && (1..=320).contains(&u32::from_be_bytes(data[16..20].try_into().unwrap()))
 && (1..=120).contains(&u32::from_be_bytes(data[20..24].try_into().unwrap()))
}
impl Server{
 async fn read_signature<T:serde::de::DeserializeOwned+Default>(&self,k:Vec<u8>)->trc::Result<T>{
 if let Some(raw)=self.portal_read(k).await?{
 serde_json::from_str(&raw).map_err(|_|trc::AuthEvent::Error.into_err().reason("Invalid signature record"))
 }else{Ok(T::default())}
 }
 async fn write_signature(&self,k:Vec<u8>,value:Value,actor:u32)->trc::Result<()>{
 let mut batch=BatchBuilder::new();
 batch.set(management::class(k),value.to_string().into_bytes());
 self.store().write_batch(&mut batch).await?;
 trc::event!(Auth(trc::AuthEvent::Success),AccountId=actor,Details="Mail signature configuration updated");
 Ok(())
 }
 pub(super) async fn save_signature_profile(&self,id:u32,time:i64,email:&str,p:Profile,actor:u32)->trc::Result<Value>{
 if [&p.name,&p.department,&p.title,&p.phone].iter().any(|v|v.len()>256||v.chars().any(char::is_control)){return Ok(json!({"error":"invalid_profile"}))}
 self.write_signature(person(id,time,email),json!(p),actor).await?;
 Ok(json!({"saved":true,"id":id}))
 }
 pub async fn signature_request(&self,cmd:SignatureRequest,actor:u32,admin:bool)->trc::Result<Value>{
 let action=cmd.action.as_str();
 if action!="mine"&&!admin{return Ok(json!({"error":"forbidden"}))}
 let bad=||json!({"error":"bad_request"});
 if matches!(action,"settings"|"save"){
 let zone=cmd.domain.unwrap_or_else(||self.core.email.default_domain_name.clone()).to_ascii_lowercase();
 let Some(domain)=self.domain(&zone).await? else{return Ok(bad())};
 if domain.names.first().map(AsRef::as_ref)!=Some(zone.as_str()){return Ok(bad())}
 let k=key(format!("domain/{}/{zone}",domain.id));
 let settings:Template=if action=="save"{
 let Some(t)=cmd.settings else{return Ok(bad())};
 let mut rest=t.template.clone();
 for field in ["name","department","title","phone","email"]{rest=rest.replace(&format!("{{{{{field}}}}}"),"");}
 if rest.contains(['{','}'])||t.template.len()>8192||!valid_logo(&t.logo)||(t.enabled&&t.template.trim().is_empty()){return Ok(bad())}
 self.write_signature(k,json!(t),actor).await?;t
 }else{self.read_signature(k).await?};
 return Ok(json!({"domain":zone,"settings":settings}))
 }
 let id=if action=="mine"{actor}else if matches!(action,"profile"|"save_profile"){
 let Some(email)=cmd.email.as_ref() else{return Ok(bad())};
 let Some((local,host))=email.split_once('@') else{return Ok(bad())};
 let Some(d)=self.domain(host).await? else{return Ok(bad())};
 let Some(id)=self.account_id_from_parts(local,d.id).await? else{return Ok(json!({"error":"not_found"}))};id
 }else{return Ok(bad())};
 let Some(user)=self.registry().object::<structs::Account>(id.into()).await?.and_then(|a|a.into_user()) else{return Ok(bad())};
 let Some(d)=self.domain_by_id(user.domain_id.document_id()).await? else{return Ok(bad())};
 let Some(zone)=d.names.first().map(AsRef::as_ref) else{return Ok(bad())};
 let email=format!("{}@{zone}",user.name);
 if action!="mine" && cmd.email.as_deref()!=Some(email.as_str()){return Ok(bad())}
 let timestamp=user.created_at.timestamp();
 if action=="save_profile"{
 let Some(profile)=cmd.profile else{return Ok(bad())};
 return self.save_signature_profile(id,timestamp,&email,profile,actor).await
 }
 let mut profile:Profile=self.read_signature(person(id,timestamp,&email)).await?;
 if action=="profile"{return Ok(json!({"profile":profile,"email":email,"id":id}))}
 let settings:Template=self.read_signature(key(format!("domain/{}/{zone}",d.id))).await?;
 if !settings.enabled{return Ok(json!({"enabled":false}))}
 if profile.name.trim().is_empty(){profile.name=user.description.filter(|v|!v.is_empty()).unwrap_or(user.name);}
 Ok(json!({"enabled":true,"settings":settings,"email":email,"profile":profile}))
 }
}

impl SignatureRequest { pub fn target(&self)->String{ self.email.clone().or_else(||self.domain.clone()).unwrap_or_else(||"configuration".to_string()) } }
