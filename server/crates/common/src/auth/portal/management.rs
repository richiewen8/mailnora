// SPDX-License-Identifier: AGPL-3.0-only
use super::*;
use store::blake3;
use sha2::{Digest,Sha256};
use registry::{
    schema::{
        enums::{Permission, StorageQuota},
        prelude::{ObjectInner, ObjectType},
    },
    types::{id::ObjectId, map::Map},
};
use serde::Serialize;
use serde_json::{Value, json};
use utils::map::vec_map::VecMap;

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    pub(super) auto_bind_verified_email: bool,
    pub(super) auto_create_verified_email: bool,
    allowed_domains: Vec<String>,
    default_quota_mib: u64,
    pub(super) receive_only: bool,
}

impl Policy {
    pub(super) fn allows(&self, host: &str) -> bool {
        self.allowed_domains
            .iter()
            .any(|d| d.eq_ignore_ascii_case(host))
    }
    pub(super) fn quotas(&self) -> VecMap<StorageQuota, u64> {
        let mut quotas = VecMap::new();
        if self.default_quota_mib > 0 {
            quotas.set(StorageQuota::MaxDiskQuota, self.default_quota_mib * 1048576);
        }
        quotas
    }
}

pub(super) fn employee_permissions(receive_only: bool) -> structs::Permissions {
    if receive_only {
        structs::Permissions::Merge(structs::PermissionsList {
            disabled_permissions: Map::new(vec![
                Permission::EmailSend,
                Permission::JmapEmailSubmissionCreate,
            ]),
            ..Default::default()
        })
    } else {
        structs::Permissions::Inherit
    }
}
pub(super) fn is_employee(u: &structs::UserAccount) -> bool {
    matches!(u.roles, structs::UserRoles::User)
        && (u.permissions == employee_permissions(false)
            || u.permissions == employee_permissions(true))
}
pub(super) fn flag(kind: SystemKind, id: u32) -> Vec<u8> {
    let mut key = vec![kind as u8];
    key.extend_from_slice(&id.to_be_bytes());
    key
}
pub(super) fn class(key: Vec<u8>) -> ValueClass {
    ValueClass::Any(AnyClass {
        subspace: Subspace::System,
        key,
    })
}
fn policy_key(p: &Portal) -> Vec<u8> {
    let mut k = vec![SystemKind::PortalPolicy as u8];
    k.extend_from_slice(
        json!([p.config.issuer, p.config.client_id])
            .to_string()
            .as_bytes(),
    );
    k
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    pub action: String,
    email: Option<String>,
    quota_mib: Option<u64>,
    policy: Option<Policy>,
    profile: Option<signature::Profile>,
    mailbox_id: Option<u32>,
    display_name: Option<String>,
    subject: Option<String>,
}

pub fn service_authorized(ip: std::net::IpAddr, secret: &str) -> bool {
    let Ok(peer) = std::env::var("MAILNORA_PROVISION_IP") else {
        return false;
    };
    let Ok(expected) = std::env::var("MAILNORA_PROVISION_HASH") else {
        return false;
    };
    peer.parse::<std::net::IpAddr>().ok() == Some(ip)
        && (32..=128).contains(&secret.len())
        && blake3::Hash::from_hex(expected).is_ok_and(|v| v == blake3::Hash::from_bytes(Sha256::digest(secret.as_bytes()).into()))
}

impl Server {
    pub(super) async fn portal_read(&self, key: Vec<u8>) -> trc::Result<Option<String>> {
        self.store()
            .get_value_fresh::<String>(AnyKey {
                subspace: Subspace::System,
                key,
            })
            .await
    }
    pub(super) async fn portal_policy(&self, p: &Portal) -> trc::Result<Policy> {
        if let Some(data) = self.portal_read(policy_key(p)).await? {
            return serde_json::from_str(&data).map_err(|_| {
                trc::AuthEvent::Error
                    .into_err()
                    .reason("Invalid SSO policy")
            });
        }
        let c = &p.config;
        Ok(Policy {
            auto_bind_verified_email: c.auto_bind_verified_email,
            auto_create_verified_email: c.auto_create_verified_email,
            allowed_domains: if c.allowed_domains.is_empty() {
                vec![self.core.email.default_domain_name.clone()]
            } else {
                c.allowed_domains.clone()
            },
            default_quota_mib: c.default_quota_mib,
            receive_only: c.receive_only,
        })
    }
    pub async fn enterprise_command(
        &self,
        cmd: Command,
        machine: bool,
        actor: u32,
    ) -> trc::Result<Value> {
        let fail = |code: &str| json!({"error":code});
        let Some(p) = self.portal() else {
            return Ok(fail("sso_unavailable"));
        };
        let mut policy = self.portal_policy(p).await?;
        let action = cmd.action.as_str();
        if !machine && matches!(action, "settings" | "save" | "test") {
            if action == "test"
                && !matches!(tokio::time::timeout(std::time::Duration::from_secs(12),Portal::load()).await,Ok(Some(ref provider)) if provider.config.issuer==p.config.issuer && provider.config.client_id==p.config.client_id)
            {
                return Ok(fail("connection_failed"));
            }
            if action == "save" {
                let Some(next) = cmd.policy else {
                    return Ok(fail("invalid_policy"));
                };
                if next.allowed_domains.is_empty()
                    || next.allowed_domains.len() > 64
                    || next.default_quota_mib > 1048576
                    || (next.auto_create_verified_email
                        && (!next.auto_bind_verified_email
                            || !self.store().is_same(self.registry().store())))
                {
                    return Ok(fail("invalid_policy"));
                }
                for name in &next.allowed_domains {
                    if !self
                        .domain(name)
                        .await?
                        .is_some_and(|d| d.names.first().map(AsRef::as_ref) == Some(name.as_str()))
                    {
                        return Ok(fail("invalid_domain"));
                    }
                }
                let mut b = BatchBuilder::new();
                b.set(class(policy_key(p)), json!(next).to_string().into_bytes());
                self.store().write_batch(&mut b).await?;
                policy = next;
                trc::event!(
                    Auth(trc::AuthEvent::Success),
                    AccountId = actor,
                    Details = "SSO policy updated"
                );
            }
            return Ok(
                json!({"issuer":p.config.issuer,"client_id":p.config.client_id,"required_role":p.config.required_role,
            "policy":policy,"default_domain":self.core.email.default_domain_name,"shared_store":self.store().is_same(self.registry().store())}),
            );
        }
        if !(if machine {
            matches!(action, "create" | "status" | "freeze" | "restore" | "quota" | "signature_profile" | "display_name")
        } else {
            matches!(action, "status" | "suspend" | "resume")
        }) {
            return Ok(fail("forbidden"));
        }
        let email = cmd.email.unwrap_or_default().to_ascii_lowercase();
        let Some((name, host)) = email.split_once('@') else {
            return Ok(fail("invalid_mailbox"));
        };
        if !policy.allows(host)
            || !valid_new_mailbox(name)
            || p.config
                .accounts
                .values()
                .any(|e| e.eq_ignore_ascii_case(&email))
        {
            return Ok(fail("invalid_mailbox"));
        }
        let Some(domain) = self.domain(host).await? else {
            return Ok(fail("invalid_domain"));
        };
        if domain.names.first().map(AsRef::as_ref) != Some(host)
            || !self.registry().store().is_same(self.store())
        {
            return Ok(fail("invalid_domain"));
        }
        let found = self.account_id_from_parts(name, domain.id).await?;
        if action == "create" {
            if found.is_some() {
                return Ok(fail("already_exists"));
            }
            let obj = Object::from(structs::Account::User(structs::UserAccount {
                name: name.to_owned(),
                domain_id: domain.id.into(),
                created_at: UTCDateTime::now(),
                quotas: policy.quotas(),
                permissions: employee_permissions(policy.receive_only),
                roles: structs::UserRoles::User,
                ..Default::default()
            }));
            let RegistryWriteResult::Success(new_id) =
                self.registry().write(RegistryWrite::insert(&obj)).await?
            else {
                return Ok(fail("conflict"));
            };
            let mut inv = CacheInvalidationBuilder::default();
            inv.process_create(&obj);
            self.invalidate_caches(inv).await?;
            trc::event!(
                Auth(trc::AuthEvent::Success),
                AccountId = new_id.document_id(),
                Details = "Provisioning API created mailbox"
            );
            return Ok(json!({"created":true,"id":new_id.document_id()}));
        }
        let Some(id) = found else {
            return Ok(fail("not_found"));
        };
        let Some(old) = self
            .registry()
            .get(ObjectId::new(ObjectType::Account, id.into()))
            .await?
        else {
            return Ok(fail("not_found"));
        };
        let ObjectInner::Account(account) = &old.inner else {
            return Ok(fail("invalid_mailbox"));
        };
        let structs::Account::User(mut user) = account.as_ref().clone() else {
            return Ok(fail("invalid_mailbox"));
        };
        let frozen_key = flag(SystemKind::PortalFrozen, id);
        let prior = self.portal_read(frozen_key.clone()).await?;
        let frozen = prior.is_some()
            && user.permissions == structs::Permissions::Replace(Default::default());
        if user.name != name
            || user.domain_id.document_id() != domain.id
            || !matches!(user.roles, structs::UserRoles::User)
            || !(frozen || (prior.is_none() && is_employee(&user)))
        {
            return Ok(fail("invalid_mailbox"));
        }
        let block = flag(SystemKind::PortalSuspended, id);
        let bound = self
            .portal_read(mailbox_key(id))
            .await?
            .and_then(|s| serde_json::from_str::<(String, String, String, i64)>(&s).ok())
            .filter(|(issuer, _, addr, t)| {
                issuer == &p.config.issuer && addr == &email && *t == user.created_at.timestamp()
            });
        if machine && action=="signature_profile" {
            if cmd.mailbox_id!=Some(id) || frozen {return Ok(fail("conflict"));}
            let Some(profile)=cmd.profile else{return Ok(fail("invalid_profile"));};
            return self.save_signature_profile(id,user.created_at.timestamp(),&email,profile,actor).await;
        }
        if action == "status" {
            return Ok(
                json!({"id":id,"email":email,"display_name":user.description,"frozen":frozen,"bound":bound.is_some(),
         "subject":if machine{None}else{bound.map(|v|v.1)},"suspended":self.portal_read(block).await?.is_some(),
         "quota_mib":user.quotas.get(&StorageQuota::MaxDiskQuota).map(|q|q/1048576)}),
            );
        }
        if !machine {
            if bound.is_none() {
                return Ok(fail("not_bound"));
            }
            let mut b = BatchBuilder::new();
            if action == "suspend" {
                b.set(class(block), vec![1u8]);
            } else {
                b.clear(class(block));
            }
            self.store().write_batch(&mut b).await?;
        } else {
            let was_receive_only = user.permissions == employee_permissions(true);
            match action {
                "display_name" if !frozen && cmd.mailbox_id==Some(id) && bound.as_ref().is_some_and(|v|Some(&v.1)==cmd.subject.as_ref()) => {
                    let Some(value)=cmd.display_name else{return Ok(fail("conflict"));};
                    if value.trim().is_empty() || value.chars().count()>80 || value.chars().any(char::is_control) {return Ok(fail("conflict"));}
                    user.description=Some(value);
                }
                "freeze" if !frozen => {
                    user.permissions = structs::Permissions::Replace(Default::default())
                }
                "restore" if frozen => {
                    user.permissions = employee_permissions(prior.as_deref() == Some("receive"))
                }
                "quota" => {
                    let Some(q @ 1..=1048576) = cmd.quota_mib else {
                        return Ok(fail("invalid_quota"));
                    };
                    user.quotas.set(StorageQuota::MaxDiskQuota, q * 1048576);
                }
                _ => return Ok(fail("conflict")),
            }
            let new = Object::from(structs::Account::User(user));
            let outcome = self
                .registry()
                .write_with_batch(RegistryWrite::update(id.into(), &new, &old), |_, batch| {
                    if action == "freeze" {
                        let k = class(frozen_key);
                        batch.assert_value(k.clone(), AssertValue::None).set(
                            k,
                            if was_receive_only {
                                b"receive".to_vec()
                            } else {
                                b"normal".to_vec()
                            },
                        );
                    } else if action == "restore" {
                        batch.clear(class(frozen_key));
                    }
                })
                .await?;
            if !matches!(outcome, RegistryWriteResult::Success(_)) {
                return Ok(fail("conflict"));
            }
            let mut inv = CacheInvalidationBuilder::default();
            inv.process_update(id.into(), &old, &new);
            self.invalidate_caches(inv).await?;
            if action == "freeze" {
                let mut inv = CacheInvalidationBuilder::default();
                self.revoke_oauth_grants(id, &mut inv).await?;
                self.invalidate_caches(inv).await?;
            }
        }
        trc::event!(
            Auth(trc::AuthEvent::Success),
            AccountId = id,
            Details = action.to_owned(),
            Reason = "Enterprise mailbox management"
        );
        Ok(json!({"ok":true}))
    }
}

impl Command { pub fn target(&self)->String{ self.email.clone().unwrap_or_else(||"configuration".to_string()) } }
